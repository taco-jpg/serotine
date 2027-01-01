// Stage-1 Durable Object storage adapter. No external HTTP surface, no relay
// credentials, no crypto downgrade. The caller must supply a verified client
// and enforce the Rust policy. The only deployed storage interface needed is
// DurableObjectStorage.{get,put,delete,transaction} (SQLite-backed).
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal:true});
export const LIMIT = Object.freeze({page:50, packet:128_000, response:8*1024*1024,
  updates:8, updateBytes:64*1024, journal:5000, stateRows:5000, stateBytes:32*1024*1024, group:8, replyBytes:8000});
const validPeer = x => typeof x === 'string' && /^04[0-9a-f]{128}$/.test(x);
const validId = x => typeof x === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const validHash = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const safe = n => Number.isSafeInteger(n) && n >= 0;
const bytes = x => encoder.encode(JSON.stringify(x));
const fail = () => { throw Error('Managed storage operation refused'); };
export async function boundedJson(response, max=LIMIT.response) {
  if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')) fail();
  const advertised = response.headers.get('content-length');
  if (advertised !== null && (!/^\d+$/.test(advertised) || Number(advertised)>max)) fail();
  const reader=response.body?.getReader(); if(!reader) fail();
  const chunks=[]; let total=0;
  try {
    for (;;) { const {done,value}=await reader.read(); if(done)break;
      total+=value.byteLength; if(total>max || chunks.length>=8192) fail(); chunks.push(value); }
  } catch(e) { await reader.cancel().catch(()=>{}); throw e; }
  finally { reader.releaseLock(); }
  const buffer=new Uint8Array(total); let offset=0;
  for(const chunk of chunks){buffer.set(chunk,offset);offset+=chunk.byteLength;}
  return JSON.parse(decoder.decode(buffer));
}
export async function importVaultKey(raw) {
  if (!(raw instanceof Uint8Array) || raw.byteLength!==32) fail();
  return crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']);
}
export class Vault {
  constructor(key, profile) {
    if (!validPeer(profile) || key?.algorithm?.name!=='AES-GCM' || key.algorithm.length!==256 || key.extractable) fail();
    this.key=key; this.profile=profile;
  }
  aad(name){return encoder.encode(JSON.stringify(['serotine-managed-storage-v1',this.profile,name]));}
  async seal(name, value, max=LIMIT.updateBytes){
    const plain=bytes(value); if(plain.length>max)fail();
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:this.aad(name)},this.key,plain);
    return {version:1,iv,ciphertext:new Uint8Array(ciphertext)};
  }
  async open(name,value,max=LIMIT.updateBytes){
    if(value?.version!==1 || !(value.iv instanceof Uint8Array) || value.iv.length!==12 ||
       !(value.ciphertext instanceof Uint8Array) || value.ciphertext.length<16 || value.ciphertext.length>max+16)fail();
    return JSON.parse(decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:value.iv,additionalData:this.aad(name)},this.key,value.ciphertext)));
  }
}
const fresh=()=>({cursor:0,page:null,completeSyncAt:0,journalCount:0,attempts:[],stateRows:0,stateBytes:0});
export class PageStore {
  constructor(storage,vault){this.s=storage;this.v=vault;this.bot=vault.profile;}
  async read(tx,name,max){const value=await tx.get(name);return value===undefined?undefined:this.v.open(name,value,max);}
  async write(tx,name,value,max){await tx.put(name,await this.v.seal(name,value,max));}
  async meta(tx){const m=await this.read(tx,'meta');if(!m)fail();return m;}
  // Explicit one-time initialization. Never recreate a missing profile on boot.
  async initialize(){return this.s.transaction(async tx=>{if(await tx.get('meta')!==undefined)fail();await this.write(tx,'meta',fresh());});}
  async state(){return this.s.transaction(async tx=>{const m=await this.meta(tx);return {cursor:m.cursor,backlog:!!m.page||m.completeSyncAt===0,completeSyncAt:m.completeSyncAt};});}
  // Mark a sync incomplete BEFORE requesting the relay. A network failure or
  // process death cannot leave an old "fresh" gate open.
  async beginSync(){return this.s.transaction(async tx=>{const m=await this.meta(tx);if(m.page)fail();m.completeSyncAt=0;await this.write(tx,'meta',m);return m.cursor;});}
  async stagePage(after,page,requestedScopes=[]){
    if(!safe(after)||page?.success!==true||!Array.isArray(page.messages)||page.messages.length>LIMIT.page||
       typeof page.hasMore!=='boolean'||(page.hasMore&&page.messages.length!==LIMIT.page)||!safe(page.nextCursor)||
       !Array.isArray(requestedScopes)||requestedScopes.length>100||!requestedScopes.every(validHash))fail();
    const closed=page.closedScopes??[], boundaries=page.relationshipBoundaries??[];
    if(!Array.isArray(closed)||closed.length>100||!closed.every(x=>requestedScopes.includes(x))||
       !Array.isArray(boundaries)||boundaries.length>100||!boundaries.every(x=>requestedScopes.includes(x?.scopeId)&&safe(x.boundaryAt)))fail();
    let prev=after;
    for(const row of page.messages){if(!safe(row?.sequence)||row.sequence<=prev||!validId(row.id)||!validPeer(row.senderPubKey)||
       !validPeer(row.recipientPubKey)||(row.senderPubKey!==this.bot&&row.recipientPubKey!==this.bot)||!safe(row.createdAt)||
       typeof row.encryptedData!=='string'||row.encryptedData.length>LIMIT.packet)fail();prev=row.sequence;}
    if(prev!==page.nextCursor)fail();
    // Encrypt outside the storage transaction, then commit all rows plus page
    // metadata together. No cursor is advanced merely because fetch succeeded.
    const rows=[]; for(const row of page.messages){const name='row:'+row.sequence;rows.push([name,await this.v.seal(name,row,2*LIMIT.packet)]);}
    return this.s.transaction(async tx=>{
      const m=await this.meta(tx);if(m.page||m.cursor!==after||m.completeSyncAt!==0)fail();
      for(const [name,record] of rows)await tx.put(name,record);
      m.page={sequences:page.messages.map(x=>x.sequence),next:page.nextCursor,hasMore:page.hasMore,closed,boundaries};
      await this.write(tx,'meta',m);
    });
  }
  async next(){return this.s.transaction(async tx=>{
    const m=await this.meta(tx);if(!m.page||!m.page.sequences.length)return null;
    const seq=m.page.sequences[0]; const row=await this.read(tx,'row:'+seq,2*LIMIT.packet);if(!row||row.sequence!==seq)fail();return row;
  });}
  // Only the ordinary client may call this after exact v4 verification and
  // durable pin checks, or definitive rejection. Uncertain verification/I/O
  // failures must leave the row queued. The update whitelist prevents journal
  // or cursor overwrite, and per-row size and count are bounded.
  async applyUpdates(tx,m,updates){
    if(!Array.isArray(updates)||updates.length>LIMIT.updates)fail();
    for(const entry of updates){if(!Array.isArray(entry)||entry.length!==2)fail();const [name,value]=entry;
      if(typeof name!=='string'||!(/^(pin|control|event|grant):[0-9a-f]{64}$/.test(name)))fail();
      if(name.startsWith('pin:')){const old=await this.read(tx,name);if(typeof value!=='string'||!/^[0-9a-f]{128}$/.test(value)|| (old!==undefined&&old!==value))fail();}
      const prior=await tx.get(name), record=await this.v.seal(name,value);
      const delta=record.ciphertext.length+12-(prior===undefined?0:prior.ciphertext.length+12);
      if(prior===undefined)m.stateRows++;m.stateBytes+=delta;
      if(m.stateRows>LIMIT.stateRows||m.stateBytes>LIMIT.stateBytes)fail();
      await tx.put(name,record);
    }
  }
  async commitOne(sequence,updates=[]){return this.s.transaction(async tx=>{
    const m=await this.meta(tx);if(!m.page||m.page.sequences[0]!==sequence)fail();
    await this.applyUpdates(tx,m,updates); await tx.delete('row:'+sequence);
    m.cursor=sequence;m.page.sequences.shift(); await this.write(tx,'meta',m);
  });}
  async retentionFences(){return this.s.transaction(async tx=>{const m=await this.meta(tx);if(!m.page||m.page.sequences.length)fail();return {closed:m.page.closed,boundaries:m.page.boundaries};});}
  // Internal client must have applied all authenticated retention fences and
  // membership changes before finalizing. No connector authority while more
  // pages or control updates remain. Never use event timestamps as cursors.
  async finishPage(now,updates=[]){return this.s.transaction(async tx=>{
    const m=await this.meta(tx);if(!safe(now)||now===0||!m.page||m.page.sequences.length||m.cursor!==m.page.next)fail();
    // Persist relay fences before marking this page complete. The consumer
    // must incorporate this monotone per-scope state in every policy snapshot.
    const old=await this.read(tx,'retention')??{closed:[],boundaries:{}};
    for(const id of m.page.closed)if(!old.closed.includes(id))old.closed.push(id);
    for(const b of m.page.boundaries)old.boundaries[b.scopeId]=Math.max(old.boundaries[b.scopeId]??0,b.boundaryAt);
    if(old.closed.length>5000||Object.keys(old.boundaries).length>5000)fail();
    await this.write(tx,'retention',old);
    await this.applyUpdates(tx,m,updates); const more=m.page.hasMore;
    m.page=null;m.completeSyncAt=more?0:now;await this.write(tx,'meta',m);return {more};
  });}
  // All callers MUST pass an internally derived route from the Rust gate and
  // recheck the gate/membership/retention at dispatch. Never retry a reserved
  // or ambiguous send, even if the relay response was lost.
  async reserveReply(ticket,route,now){return this.s.transaction(async tx=>{
    if(!validHash(ticket)||!safe(now)||!validId(route?.reply_to)||!Array.isArray(route.recipients)||route.recipients.length<1||
      route.recipients.length>=LIMIT.group||!route.recipients.every(validPeer)||route.recipients.includes(this.bot)||
      new Set(route.recipients).size!==route.recipients.length||typeof route.conversation!=='string'||
      !(validPeer(route.conversation)?route.recipients.length===1&&route.recipients[0]===route.conversation:route.conversation.startsWith('group:')&&validId(route.conversation.slice(6))))fail();
    const m=await this.meta(tx);if(m.page||!m.completeSyncAt||now<m.completeSyncAt||now-m.completeSyncAt>30_000||m.journalCount>=LIMIT.journal||await tx.get('ticket:'+ticket)!==undefined)fail();
    if(m.attempts.some(x=>x.at>now))fail();m.attempts=m.attempts.filter(x=>x.at>now-3_600_000);
    const minute=m.attempts.filter(x=>x.at>now-60_000);
    if(m.attempts.length>=60||minute.length>=10||minute.filter(x=>x.cid===route.conversation).length>=4)fail();
    const outgoingId=crypto.randomUUID();
    await this.write(tx,'ticket:'+ticket,{status:'reserved-no-retry',outgoingId,route,at:now});
    m.journalCount++;m.attempts.push({cid:route.conversation,at:now});await this.write(tx,'meta',m);return outgoingId;
  });}
}
// No count, sender, conversation, ticket, or body in a notification payload.
export function genericNotification(hasEligible){return Object.freeze({pending:hasEligible===true});}
