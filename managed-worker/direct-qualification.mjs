// Single-conversation direct/group managed qualification adapter. Uses the original v4 client
// implementation supplied by the isolated local test bundle. No public entrypoint,
// live relay configuration, automatic provisioning, general admission, or downgrade.
import {PageStore,Vault} from './page-store.mjs';
const DISCLOSURE='Moshenic is Bowen’s managed assistant; messages are end-to-end encrypted and the owner may review DMs.';
const peer=x=>typeof x==='string'&&/^04[0-9a-f]{128}$/.test(x);
const groupId=x=>typeof x==='string'&&/^group:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
const sameSet=(a,b)=>a.length===b.length&&a.every(x=>b.includes(x))&&b.every(x=>a.includes(x));
const groupRevision=group=>'group:'+group.signature;
const ordinary=e=>e.kind==='message'&&!e.route&&Object.keys(e.payload).every(k=>['content','replyTo','mentions'].includes(k));
const hash=async x=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(x)))),b=>b.toString(16).padStart(2,'0')).join('');
class Refused extends Error {}
const refuse=()=>{throw new Refused('Managed operation unavailable');};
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
  async #sendPacket(event,recipient,guard){
    if(!peer(recipient)||recipient===this.address||!event.recipients.includes(recipient))refuse();
    const idOfPeer=await this.#directory(recipient);
    await this.#persist([['pin:'+await hash(recipient),idOfPeer]]);
    const w=this.#wire;
    if(!await w.validateMessagingEvent(event,{id:event.id,senderPubKey:this.address,recipientPubKey:recipient}))refuse();
    const encryptedData=await w.encryptForPeer(JSON.stringify(event),this.#key,recipient);
    const packet=JSON.parse(encryptedData);
    if(packet.version!==4||packet.recipient!==recipient||packet.recipientId!==idOfPeer)refuse();
    const admin=event.group?.admin??event.payload.groupAcceptance?.invitation.admin;
    const data={id:event.id,recipientPubKey:recipient,encryptedData,retention:w.retentionDescriptor(event.conversationId,this.address,event.timestamp,admin)};
    const proof=await this.#proof('event:send',data);
    if(guard)await guard();
    const result=await w.storeEncryptedEvent(data,proof);
    if(!result.success)refuse();
  }
  async #send(conversation,content,id,replyTo,guard,group){
    const recipients=group?group.members.filter(p=>p!==this.address):[conversation];
    if(!recipients.length||recipients.length>7||group&&group.id!==conversation)refuse();
    const event=await this.#wire.signMessagingEvent({version:3,id,author:this.address,conversationId:conversation,recipients,timestamp:Date.now(),kind:'message',payload:{content,...(replyTo?{replyTo}:{})},...(group?{group}:{})},this.#profile.identity);
    // One signed event ID for every ordinary recipient; independent v4 envelopes.
    // No retry on uncertain/partial fan-out. The reservation is already durable.
    for(const recipient of recipients)await this.#sendPacket(event,recipient,guard);
    return event;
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
  async #record(){
    const address=await this.#read('control:'+await hash('approved'));
    if(!peer(address)&&!groupId(address))refuse();
    const record=await this.#read('grant:'+await hash(address));if(!record?.grant||record.grant.conversation!==address)refuse();
    return record;
  }
  async #grant(){return (await this.#record()).grant;}
  async #recordKey(cid){return 'grant:'+await hash(cid);}
  async #saveRecord(record){await this.#persist([[await this.#recordKey(record.grant.conversation),record]]);}
  async #scope(cid){return this.#wire.retentionScopeId(this.#wire.retentionDescriptor(cid,this.address,Date.now(),groupId(cid)?this.#profile.owner:undefined));}
  // Explicit owner/operator consent, only for a group administered by the
  // independently configured owner. No untrusted MCP argument can approve it.
  // This qualification profile is single-conversation, not a general account UI.
  async approveGroupForQualification(cid){
    if(!groupId(cid)||await this.#read('control:'+await hash('approved')))refuse();
    const grant={conversation:cid,revision:'awaiting-admission',approved_at:Date.now(),notice_confirmed_at:null};
    await this.#persist([['control:'+await hash('approved'),cid],[await this.#recordKey(cid),{grant,group:null,invite:null,acceptance:null,revoked:false}]]);
  }
  async #admission(record,action='status',extra={}){
    const cid=record.grant.conversation;
    if(!groupId(cid))refuse();
    const state=await this.#wire.groupAdmissionRequest(this.#profile.identity,action,{groupId:cid,admin:this.#profile.owner,...extra});
    if(!state||typeof state.terminal!=='boolean'||!Array.isArray(state.invitations)||state.invitations.length>40||state.invitations.some(i=>i.invitee!==this.address))refuse();
    return state;
  }
  #accepted(state,record){
    return !state.terminal&&!!record.acceptance&&state.invitations.some(i=>i.status==='accepted'&&i.invitationId===record.acceptance.invitation.id&&i.invitee===this.address&&JSON.stringify(i.acceptance)===JSON.stringify(record.acceptance));
  }
  async #revoke(record){
    record.revoked=true;record.grant.notice_confirmed_at=null;
    await this.#saveRecord(record);
  }
  async #requireGroupCurrent(record,noticeRequired=true){
    const g=record.group,grant=record.grant;
    if(record.revoked||!g||g.protocol!==2||g.deleted||g.admin!==this.#profile.owner||g.id!==grant.conversation||
       !g.members.includes(this.address)||!g.members.includes(this.#profile.owner)||g.members.length>8||grant.revision!==groupRevision(g)||
       !record.acceptance||!g.admissions.some(a=>JSON.stringify(a)===JSON.stringify(record.acceptance))||
       (noticeRequired&&!grant.notice_confirmed_at))refuse();
    const sync=await this.#store.state(),retention=await this.#read('retention')??{closed:[],boundaries:{}};
    if(sync.backlog||!sync.completeSyncAt||Date.now()-sync.completeSyncAt>30_000||retention.closed.includes(await this.#scope(g.id)))refuse();
    if(!this.#accepted(await this.#admission(record),record)){await this.#revoke(record);refuse();}
    return g;
  }
  // Check the real feed immediately before connector release. A new page,
  // even one containing only outgoing copies, must be drained by the poller;
  // do not serve from a cached pre-revocation membership snapshot.
  async #freshGroupGate(record){
    if(record.revoked)refuse();
    const sync=await this.#store.state();if(sync.backlog)refuse();
    await this.step();
    if(await this.#store.next())refuse();
    const finished=await this.step();if(!finished.done)refuse();
    return this.#record();
  }
  async acceptGroupForQualification(){
    const record=await this.#record(),cid=record.grant.conversation,i=record.invite;
    const sync=await this.#store.state();
    if(!groupId(cid)||record.revoked||record.acceptance||!i||sync.backlog||!sync.completeSyncAt||Date.now()-sync.completeSyncAt>30_000||i.expiresAt<=Date.now())refuse();
    const state=await this.#admission(record);
    if(state.terminal||!state.invitations.some(row=>row.status==='pending'&&row.invitationId===i.id&&row.invitee===this.address&&row.expiresAt===i.expiresAt))refuse();
    // Reserve acceptance before submitting. A lost result is not silently retried.
    record.acceptance=await this.#wire.signGroupAcceptance(i,this.#profile.identity);
    await this.#saveRecord(record);
    if(!this.#accepted(await this.#admission(record,'accept',{acceptance:record.acceptance}),record))refuse();
    const event=await this.#wire.signMessagingEvent({version:3,id:crypto.randomUUID(),author:this.address,conversationId:cid,recipients:[this.#profile.owner],timestamp:Date.now(),kind:'group-accept',payload:{groupAcceptance:record.acceptance}},this.#profile.identity);
    await this.#sendPacket(event,this.#profile.owner,async()=>{if(!this.#accepted(await this.#admission(record),record))refuse();});
    return event;
  }
  // Disclosure is sent to EVERY member under this exact signed revision,
  // and only a fully acknowledged fan-out enables the grant. No automatic
  // retry if one send is ambiguous. Qualification-only operator action.
  async discloseGroupForQualification(){
    let record=await this.#record();
    if(!groupId(record.grant.conversation))refuse();
    record=await this.#freshGroupGate(record);
    const group=await this.#requireGroupCurrent(record,false);
    if(record.noticeId||record.grant.notice_confirmed_at)refuse();
    const noticeId=crypto.randomUUID();record.noticeId=noticeId;
    await this.#saveRecord(record);
    const notice=await this.#send(group.id,DISCLOSURE,noticeId,undefined,async()=>{
      const latest=await this.#record();const current=await this.#requireGroupCurrent(latest,false);
      if(current.signature!==group.signature||latest.noticeId!==noticeId)refuse();
    },group);
    await wait();
    record=await this.#record();
    if(record.revoked||record.group?.signature!==group.signature||record.noticeId!==noticeId)refuse();
    record.grant.notice_confirmed_at=Date.now();
    await this.#saveRecord(record);
    return notice;
  }
  // Process only fully authenticated ordinary group control and text. This
  // narrow slice requires an explicit admin state event; a member-supplied
  // snapshot (even one signed by admin) does not establish local membership.
  // Any changed epoch, same-epoch conflict, departure, or dissolution revokes
  // the entire grant. Renewal requires a new reviewed admission workflow.
  async #groupUpdates(record,event,row,outgoing){
    const cid=record.grant.conversation,key=await this.#recordKey(cid),owner=this.#profile.owner;
    if(event.conversationId!==cid||event.route)refuse();
    if(record.revoked)return [];
    if(event.kind==='group-invite'&&!outgoing&&event.author===owner){
      const i=event.payload.groupInvitation?.invitation;
      if(!i||i.groupId!==cid||i.admin!==owner||i.invitee!==this.address||event.payload.groupInvitation.migration||!await this.#wire.validateGroupInvitation(i))refuse();
      if(record.invite&&JSON.stringify(record.invite)!==JSON.stringify(i)){record.revoked=true;record.grant.notice_confirmed_at=null;}
      else record.invite=i;
      return [[key,record]];
    }
    if(event.kind==='group-accept'&&outgoing&&event.recipients.length===1&&event.recipients[0]===owner&&record.acceptance&&JSON.stringify(event.payload.groupAcceptance)===JSON.stringify(record.acceptance))return [];
    if(event.kind==='group-revoke'&&!outgoing&&event.author===owner&&event.payload.invitation?.id===record.invite?.id){
      record.revoked=true;record.grant.notice_confirmed_at=null;return [[key,record]];
    }
    if(event.group?.admin!==owner||event.group.id!==cid||event.group.protocol!==2||event.group.members.length>8||!await this.#wire.validateGroup(event.group))refuse();
    if(event.kind==='group'||event.kind==='group-dissolve'){
      if(outgoing||event.author!==owner)refuse();
      const group=event.group;
      if(record.group&&group.epoch<record.group.epoch)return [];
      if(record.group&&group.signature===record.group.signature)return [];
      if(record.group||event.kind==='group-dissolve'||group.deleted||!group.members.includes(this.address)||
         !record.acceptance||!group.admissions.some(a=>JSON.stringify(a)===JSON.stringify(record.acceptance))){
        record.revoked=true;record.grant.notice_confirmed_at=null;
        return [[key,record]];
      }
      record.group=group;record.grant.revision=groupRevision(group);record.grant.notice_confirmed_at=null;
      return [[key,record]];
    }
    if(!record.group||event.group.signature!==record.group.signature){
      if(record.group&&event.group.epoch<record.group.epoch)return [];
      // An out-of-order higher or conflicting signed state cannot open a gate.
      record.revoked=true;record.grant.notice_confirmed_at=null;return [[key,record]];
    }
    if(event.kind==='leave'){
      record.revoked=true;record.grant.notice_confirmed_at=null;return [[key,record]];
    }
    if(!ordinary(event))refuse();
    if(outgoing)return [];
    // Pre-notice text is never retained as a connector ticket.
    if(!record.grant.notice_confirmed_at||event.timestamp<=record.grant.notice_confirmed_at||row.createdAt<=record.grant.notice_confirmed_at)return [];
    return this.#ticketUpdates(record.grant,event,row);
  }
  async #ticketUpdates(g,event,row){
    const ticket=await hash([this.#profile.salt,event.author,event.id,g.revision]);
    const indexKey='control:'+await hash('ticket-index'),index=await this.#read(indexKey)??[];
    if(!Array.isArray(index)||index.length>20||index.some(t=>typeof t!=='string'||!/^[0-9a-f]{64}$/.test(t)))refuse();
    if(!index.includes(ticket)){if(index.length===20)refuse();index.push(ticket);}
    return [['event:'+ticket,{event,received_at:row.createdAt,sequence:row.sequence,revision:g.revision}],[indexKey,index]];
  }
  // One bounded page acquisition or one packet per work unit. Unknown controls,
  // unsupported traffic or verification failures halt without advancing cursor.
  async step(){
    const w=this.#wire,record=await this.#record(),g=record.grant,p=g.conversation,isGroup=groupId(p),scope=await this.#scope(p);
    const active=await this.#store.s.transaction(async tx=>!!(await this.#store.meta(tx)).page);
    if(!active){
      const after=await this.#store.beginSync(),data={after,retentionScopes:[scope]};
      const page=await w.getEventFeed(data,await this.#proof('event:sync',data));
      await this.#store.stagePage(after,page,[scope]);return {done:false};
    }
    const row=await this.#store.next();
    if(!row){
      if(isGroup&&!record.revoked){
        const state=await this.#admission(record);
        if(state.terminal||record.acceptance&&!this.#accepted(state,record)||record.invite&&!record.acceptance&&!state.invitations.some(i=>i.invitationId===record.invite.id&&i.status==='pending'))await this.#revoke(record);
      }
      const {more}=await this.#store.finishPage(Date.now());return {done:!more};
    }
    const outgoing=row.senderPubKey===this.address,address=outgoing?row.recipientPubKey:row.senderPubKey;
    if(!peer(address)||address===this.address||(!isGroup&&address!==p)||(outgoing?row.senderPubKey!==this.address:row.recipientPubKey!==this.address))refuse();
    const packet=JSON.parse(row.encryptedData);
    const directoryId=await this.#directory(address);
    const expected=outgoing?packet.recipientId:await w.bundleId(packet.sender);
    if(directoryId!==expected)refuse();
    const event=JSON.parse(await w.decryptFromPeer(row.encryptedData,this.#key,address,outgoing?'outgoing':'incoming'));
    if(!await w.validateMessagingEvent(event,row))refuse();
    const updates=[['pin:'+await hash(address),directoryId]];
    if(isGroup)updates.push(...await this.#groupUpdates(record,event,row,outgoing));
    else{
      if(!ordinary(event)||event.group||event.conversationId!==(outgoing?address:this.address))refuse();
      if(!outgoing)updates.push(...await this.#ticketUpdates(g,event,row));
    }
    const ticket=updates.find(([name])=>name.startsWith('event:'))?.[0].slice(6);
    await this.#store.commitOne(row.sequence,updates);
    return {done:false,...(ticket?{ticket}:{})};
  }
  async #route(ticket,role,action,ownReservation=false){
    if(typeof ticket!=='string'||!/^[0-9a-f]{64}$/.test(ticket))refuse();
    const record=await this.#record(),g=record.grant,p=g.conversation,isGroup=groupId(p),source=await this.#read('event:'+ticket);
    if(record.revoked||isGroup&&role==='owner')refuse();
    if(!source)refuse();
    const {event,received_at,sequence,revision}=source;
    const sync=await this.#store.state(),retention=await this.#read('retention')??{closed:[],boundaries:{}};
    const scope=await this.#scope(p),group=isGroup?await this.#requireGroupCurrent(record):null;
    if(isGroup&&event.group?.signature!==group.signature)refuse();
    const members=group?group.members:[this.address,p];
    const check={role,action,owner:this.#profile.owner,bot:this.address,now:Date.now(),complete_sync_at:sync.completeSyncAt,backlog:sync.backlog,grant:g,
      conversation:{id:p,kind:isGroup?'group':'direct',members,owner_admin:isGroup,revision:g.revision,accepted:true,blocked:false,archived:false,muted:false,mentions_only:false,private_or_direct_only:false,closed:retention.closed.includes(scope),boundary_at:retention.boundaries[scope]??0},
      event:{id:event.id,conversation:p,revision,author:event.author,recipients:event.recipients,received_at,timestamp:event.timestamp,sequence,verified:true,ordinary_text:true,mentioned_bot:false,deleted_or_edited:false,local_or_legacy:false},
      handled:!ownReservation&&!!await this.#read('ticket:'+ticket)};
    const route=JSON.parse(this.#authorize(JSON.stringify(check)));
    if(!route||route.conversation!==p||route.reply_to!==event.id||!sameSet(route.recipients,members.filter(x=>x!==this.address)))refuse();
    return {route,event,group};
  }
  async read(ticket,role='agent'){
    const {event}=await this.#route(ticket,role,role==='owner'?'owner_review':'read');
    return {kind:event.group?'group':'direct',text:event.payload.content};
  }
  async reply(ticket,text,recheck){
    if(typeof text!=='string'||!text.trim()||new TextEncoder().encode(text).length>8000||typeof recheck!=='function'||!await recheck())refuse();
    const {route,group}=await this.#route(ticket,'agent','reply');
    const outgoingId=await this.#store.reserveReply(ticket,route,Date.now());
    if(!await recheck())refuse();
    const verified=await this.#route(ticket,'agent','reply',true);
    if(JSON.stringify(route)!==JSON.stringify(verified.route))refuse();
    return this.#send(route.conversation,'Moshenic (Bowen’s managed assistant): '+text,outgoingId,route.reply_to,async()=>{
      if(!await recheck())refuse();
      const current=await this.#route(ticket,'agent','reply',true);
      if(JSON.stringify(route)!==JSON.stringify(current.route))refuse();
    },group);
  }
  async #list(){
    const state=await this.#store.state();
    if(state.backlog||!state.completeSyncAt||Date.now()-state.completeSyncAt>30_000)refuse();
    const index=await this.#read('control:'+await hash('ticket-index'))??[];
    if(!Array.isArray(index)||index.length>20)refuse();
    const tickets=[];
    for(const ticket of index){
      try{const {group}=await this.#route(ticket,'agent','read');tickets.push({ticket,kind:group?'group':'direct'});}
      catch(e){if(!(e instanceof Refused))throw e;}
    }
    return tickets;
  }
  async #dismiss(ticket,recheck){
    await this.#route(ticket,'agent','read');
    if(!await recheck())refuse();
    return this.#store.s.transaction(async tx=>{
      const m=await this.#store.meta(tx),now=Date.now();
      if(m.page||!m.completeSyncAt||now-m.completeSyncAt>30_000||m.journalCount>=5000||await tx.get('ticket:'+ticket)!==undefined)refuse();
      await this.#store.write(tx,'ticket:'+ticket,{status:'dismissed',at:now});
      m.journalCount++;await this.#store.write(tx,'meta',m);return {dismissed:true};
    });
  }
  // Resource handler calls this inside its serialized boundary. No raw relay
  // send, recipient input, profile export or management operation is exposed.
  async invoke(role,name,args,recheck){
    if(typeof recheck!=='function'||!await recheck())refuse();
    if(role==='owner'){
      if(name!=='owner_read_dm')refuse();
      const result=await this.read(args.ticket,'owner');if(!await recheck())refuse();return result;
    }
    if(role!=='agent')refuse();
    let result;
    if(name!=='identity'){
      const record=await this.#record();
      if(groupId(record.grant.conversation)){
        if(record.revoked){if(name==='pending')return {pending:false};if(name==='list')return {tickets:[]};refuse();}
        const refreshed=await this.#freshGroupGate(record);
        if(refreshed.revoked){if(name==='pending')return {pending:false};if(name==='list')return {tickets:[]};refuse();}
        if(!await recheck())refuse();
      }
    }
    if(name==='identity')result={address:this.address,disclosure:DISCLOSURE};
    else if(name==='pending')result={pending:(await this.#list()).length>0};
    else if(name==='list')result={tickets:await this.#list()};
    else if(name==='read')result=await this.read(args.ticket);
    else if(name==='reply'){const event=await this.reply(args.ticket,args.text,recheck);return {id:event.id};}
    else if(name==='dismiss')return this.#dismiss(args.ticket,recheck);
    else refuse();
    if(!await recheck())refuse();return result;
  }
}
