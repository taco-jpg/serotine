// Direct-only managed qualification adapter. Uses the original v4 client
// implementation supplied by the isolated local test bundle. No public entrypoint,
// live relay configuration, automatic provisioning, group admission, or downgrade.
import {PageStore,Vault} from './page-store.mjs';
const DISCLOSURE='Moshenic is Bowen’s managed assistant; messages are end-to-end encrypted and the owner may review DMs.';
const peer=x=>typeof x==='string'&&/^04[0-9a-f]{128}$/.test(x);
const hash=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(x)))),b=>b.toString(16).padStart(2,'0')).join('');
const refuse=()=>{throw Error('Managed direct operation unavailable');};
const wait=()=>new Promise(r=>setTimeout(r,2));
export class QualificationDirect {
  // Provisioning is a test/operator-only operation. Persist independent private
  // identity BEFORE registration. Crash or missing profile is never regenerated.
  static async provision(wire,storage,vaultKey,owner,authorize){
    if(!peer(owner))refuse();
    await wire.importPublicKeyFromHex(owner,'signing');
    const pair=await wire.generateEncryptionKeyPair();
    const identity={version:2,publicKey:await wire.exportPublicKeyToHex(pair.publicKey),privateKey:await wire.exportKey(pair.privateKey)};
    if(identity.publicKey===owner||!identity.privateKey.serotinePQ)refuse();
    const store=new PageStore(storage,new Vault(vaultKey,identity.publicKey));
    await store.initialize();
    const profile={identity,owner,salt:crypto.randomUUID()};
    await storage.transaction(async tx=>{if(await tx.get('profile')!==undefined)refuse();await store.write(tx,'profile',profile);});
    return QualificationDirect.restore(wire,storage,vaultKey,identity.publicKey,owner,authorize);
  }
  static async restore(wire,storage,vaultKey,address,owner,authorize){
    if(!peer(address)||!peer(owner)||owner===address||typeof authorize!=='function')refuse();
    const store=new PageStore(storage,new Vault(vaultKey,address));
    const profile=await storage.transaction(async tx=>{await store.meta(tx);return store.read(tx,'profile');});
    if(!profile||profile.identity?.publicKey!==address||profile.owner!==owner||!profile.identity.privateKey?.serotinePQ||typeof profile.salt!=='string')refuse();
    await wire.validateIdentity(profile.identity);
    const key=await wire.importKey(profile.identity.privateKey,'encryption','private');
    const c=new QualificationDirect(wire,store,profile,key,authorize);
    const own=await wire.deviceFor(key);
    if(own.bundle.address!==address)refuse();
    // Check the durable pin BEFORE any directory enrollment; never replace seeds.
    await c.#assertPin(address,own.id);
    await wire.confirmDeviceEnrollment(key);
    await c.#persist([['pin:'+await hash(address),own.id]]);
    return c;
  }
  #wire;#store;#profile;#key;#authorize;
  constructor(wire,store,profile,key,authorize){this.#wire=wire;this.#store=store;this.#profile=profile;this.#key=key;this.#authorize=authorize;}
  get address(){return this.#profile.identity.publicKey;}
  async #read(name){return this.#store.s.transaction(tx=>this.#store.read(tx,name));}
  async #persist(updates){return this.#store.s.transaction(async tx=>{const m=await this.#store.meta(tx);await this.#store.applyUpdates(tx,m,updates);await this.#store.write(tx,'meta',m);});}
  async #assertPin(address,id){const prior=await this.#read('pin:'+await hash(address));if(prior!==undefined&&prior!==id)refuse();}
  async #proof(action,data){return this.#wire.createRequestProof(action,data,this.#profile.identity.privateKey,this.address);}
  async #directory(address){
    const data={address},result=await this.#wire.readPeerKey(data,await this.#proof('keys:read',data));
    if(!result.success||!result.bundle||!await this.#wire.verifyBundle(result.bundle,address))refuse();
    const id=await this.#wire.bundleId(result.bundle);await this.#assertPin(address,id);return id;
  }
  async #send(recipient,content,id,replyTo){
    if(!peer(recipient)||recipient===this.address)refuse();
    const idOfPeer=await this.#directory(recipient);
    await this.#persist([['pin:'+await hash(recipient),idOfPeer]]);
    const w=this.#wire,timestamp=Date.now(),author=this.address;
    const event=await w.signMessagingEvent({version:3,id,author,conversationId:recipient,recipients:[recipient],timestamp,kind:'message',payload:{content,...(replyTo?{replyTo}:{})}},this.#profile.identity);
    const encryptedData=await w.encryptForPeer(JSON.stringify(event),this.#key,recipient);
    const packet=JSON.parse(encryptedData);
    if(packet.version!==4||packet.recipient!==recipient||packet.recipientId!==idOfPeer)refuse();
    const data={id,recipientPubKey:recipient,encryptedData,retention:w.retentionDescriptor(recipient,author,timestamp)};
    const result=await w.storeEncryptedEvent(data,await this.#proof('event:send',data));
    if(!result.success)refuse();return event;
  }
  // Internal synthetic owner approval; not exported as an HTTP/MCP operation.
  // One peer only. Reserve disclosure ID durably before attempting ordinary send.
  async approveForQualification(address){
    if(!peer(address)||address===this.address||await this.#read('control:'+await hash('approved')))refuse();
    const grant={conversation:address,revision:crypto.randomUUID(),approved_at:Date.now(),notice_confirmed_at:null};
    const noticeId=crypto.randomUUID(),name='grant:'+await hash(address);
    await this.#persist([['control:'+await hash('approved'),address],[name,{grant,noticeId}]]);
    const notice=await this.#send(address,DISCLOSURE,noticeId);
    await wait();
    grant.notice_confirmed_at=Date.now();
    await this.#persist([[name,{grant,noticeId}]]);
    return notice;
  }
  async #grant(){
    const address=await this.#read('control:'+await hash('approved'));
    if(!peer(address))refuse();
    const record=await this.#read('grant:'+await hash(address));if(!record?.grant||record.grant.conversation!==address)refuse();
    return record.grant;
  }
  // One bounded page acquisition or one packet per work unit. Unknown controls,
  // unsupported group/private traffic or verification failures halt the slice
  // without advancing the cursor or exposing any stale connector result.
  async step(){
    const w=this.#wire,g=await this.#grant(),p=g.conversation;
    const scope=await w.retentionScopeId(w.retentionDescriptor(p,this.address,Date.now()));
    const active=await this.#store.s.transaction(async tx=>!!(await this.#store.meta(tx)).page);
    if(!active){
      const after=await this.#store.beginSync(),data={after,retentionScopes:[scope]};
      const page=await w.getEventFeed(data,await this.#proof('event:sync',data));
      await this.#store.stagePage(after,page,[scope]);return {done:false};
    }
    const row=await this.#store.next();
    if(!row){const {more}=await this.#store.finishPage(Date.now());return {done:!more};}
    const outgoing=row.senderPubKey===this.address;
    const address=outgoing?row.recipientPubKey:row.senderPubKey;
    if(address!==p||(outgoing?row.senderPubKey!==this.address:row.recipientPubKey!==this.address))refuse();
    const packet=JSON.parse(row.encryptedData);
    const directoryId=await this.#directory(address);
    const expected=outgoing?packet.recipientId:await w.bundleId(packet.sender);
    if(directoryId!==expected)refuse();
    const event=JSON.parse(await w.decryptFromPeer(row.encryptedData,this.#key,address,outgoing?'outgoing':'incoming'));
    if(!await w.validateMessagingEvent(event,row)||event.kind!=='message'||event.group||event.route||
       event.conversationId!==(outgoing?address:this.address)||Object.keys(event.payload).some(k=>!['content','replyTo','mentions'].includes(k)))refuse();
    const updates=[['pin:'+await hash(address),directoryId]];
    let ticket;
    if(!outgoing){
      ticket=await hash([this.#profile.salt,event.author,event.id,g.revision]);
      updates.push(['event:'+ticket,{event,received_at:row.createdAt,sequence:row.sequence,revision:g.revision}]);
    }
    await this.#store.commitOne(row.sequence,updates);
    return {done:false,...(ticket?{ticket}:{})};
  }
  async #route(ticket,role,action,ownReservation=false){
    if(typeof ticket!=='string'||!/^[0-9a-f]{64}$/.test(ticket))refuse();
    const g=await this.#grant(),p=g.conversation,source=await this.#read('event:'+ticket);
    if(!source)refuse();
    const {event,received_at,sequence,revision}=source;
    const sync=await this.#store.state(),retention=await this.#read('retention')??{closed:[],boundaries:{}};
    const scope=await this.#wire.retentionScopeId(this.#wire.retentionDescriptor(p,this.address,Date.now()));
    const check={role,action,owner:this.#profile.owner,bot:this.address,now:Date.now(),complete_sync_at:sync.completeSyncAt,backlog:sync.backlog,grant:g,
      conversation:{id:p,kind:'direct',members:[this.address,p],owner_admin:false,revision:g.revision,accepted:true,blocked:false,archived:false,muted:false,mentions_only:false,private_or_direct_only:false,closed:retention.closed.includes(scope),boundary_at:retention.boundaries[scope]??0},
      event:{id:event.id,conversation:p,revision,author:event.author,recipients:event.recipients,received_at,timestamp:event.timestamp,sequence,verified:true,ordinary_text:true,mentioned_bot:false,deleted_or_edited:false,local_or_legacy:false},
      handled:!ownReservation&&!!await this.#read('ticket:'+ticket)};
    const route=JSON.parse(this.#authorize(JSON.stringify(check)));
    if(!route||route.conversation!==p||route.reply_to!==event.id||route.recipients.length!==1||route.recipients[0]!==p)refuse();
    return {route,event};
  }
  async read(ticket,role='agent'){
    const {event}=await this.#route(ticket,role,role==='owner'?'owner_review':'read');
    return {kind:'direct',text:event.payload.content};
  }
  async reply(ticket,text,recheck){
    if(typeof text!=='string'||!text.trim()||new TextEncoder().encode(text).length>8000||typeof recheck!=='function'||!await recheck())refuse();
    const {route}=await this.#route(ticket,'agent','reply');
    const outgoingId=await this.#store.reserveReply(ticket,route,Date.now());
    if(!await recheck())refuse();
    const verified=await this.#route(ticket,'agent','reply',true);
    if(JSON.stringify(route)!==JSON.stringify(verified.route))refuse();
    return this.#send(route.conversation,'Moshenic (Bowen’s managed assistant): '+text,outgoingId,route.reply_to);
  }
}
