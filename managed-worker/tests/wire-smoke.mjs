// Qualification probe; run only from a local checkout of regular Serotine.
// The original v4 crypto implementation and normal native Rust relay are used.
// The only substituted module is transport (fixed loopback instead of browser
// origin). No production URLs, credentials, real identities or connector.
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {performance} from 'node:perf_hooks';
import {QualificationDirect} from '../direct-qualification.mjs';
import {importVaultKey} from '../page-store.mjs';
import {makeResourceHandler} from '../mcp.mjs';
import {ManagedPoller} from '../poller.mjs';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const require=createRequire(resolve(root,'package.json'));
const esbuild=require('esbuild');
const executable=resolve(root,'target/debug/serotine-server'+(process.platform==='win32'?'.exe':''));
await access(executable);await access(resolve(root,'dist/client/index.html'));
const dir=await mkdtemp(resolve(tmpdir(),'serotine-managed-wire-'));
const listener=createServer();listener.listen(0,'127.0.0.1');await once(listener,'listening');
const port=listener.address().port;await new Promise((ok,fail)=>listener.close(e=>e?fail(e):ok()));
const origin=`http://127.0.0.1:${port}`;
const child=spawn(executable,['--listen',`127.0.0.1:${port}`,'--public-origin',origin,'--database',resolve(dir,'relay.sqlite3'),'--objects',resolve(dir,'objects'),'--assets',resolve(root,'dist/client')],{cwd:root,env:{...process.env,SUMMARY_AI_ENABLED:'false'},stdio:'ignore'});
const timing=[]; const measured=async(label,fn)=>{const c=process.cpuUsage(),t=performance.now();const value=await fn();const cpu=process.cpuUsage(c);timing.push({label,wall_ms:+(performance.now()-t).toFixed(2),node_cpu_ms:+((cpu.user+cpu.system)/1000).toFixed(2),rss_mib:+(process.memoryUsage().rss/1048576).toFixed(2)});return value;};
try {
  const deadline=Date.now()+20_000;
  for(;;){if(child.exitCode!==null||Date.now()>deadline)throw Error('Local relay did not start');try{if((await fetch(origin+'/healthz',{signal:AbortSignal.timeout(1000)})).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
  const bundle=resolve(dir,'client.mjs');
  await esbuild.build({stdin:{resolveDir:root,sourcefile:'managed-wire-probe.ts',contents:`
    export * from './lib/crypto';
    export {confirmDeviceEnrollment,deviceFor,newPrivateSeed} from './lib/pq-peer';
    export {createRequestProof} from './lib/request-auth';
    export {publishPeerKey,readPeerKey,getEventFeed,storeEncryptedEvent} from './lib/relay-client';
    export {signMessagingEvent,validateMessagingEvent,signGroup,validateGroup} from './lib/messaging';
    export {signGroupInvitation,validateGroupInvitation,signGroupAcceptance,validateGroupAcceptance} from './lib/group-admission';
    export {groupAdmissionRequest} from './lib/group-admission-client';
    export {retentionDescriptor,retentionScopeId} from './lib/retention-protocol';
    export {bundleId,verifyBundle} from './lib/pq-public';
    export {validateIdentity} from './lib/identity';`},bundle:true,platform:'node',format:'esm',target:'node22',outfile:bundle,
    plugins:[{name:'loopback-only-transport',setup(build){build.onResolve({filter:/native\/shared\/transport$/},()=>({path:'local-only',namespace:'local-only'}));build.onLoad({filter:/.*/,namespace:'local-only'},()=>({contents:`
      export async function apiFetch(path,init,before){
        if(!['/api/relay','/api/groups','/api/retention'].includes(path))throw Error('Forbidden test route');
        const headers=new Headers(init?.headers);headers.set('Origin',${JSON.stringify(origin)});
        before?.();return fetch(${JSON.stringify(origin)}+path,{...init,headers,credentials:'omit',redirect:'error'});
      }`,loader:'js'}));}}]});
  // Distinct module instances: no shared localKeys shortcut between peers.
  const mod=async q=>import(pathToFileURL(bundle).href+'?'+q);
  const A=await mod('a'),B=await mod('b'),C=await mod('conflict');
  async function identity(m,label){const pair=await measured(label+' keygen',()=>m.generateEncryptionKeyPair());const publicKey=await m.exportPublicKeyToHex(pair.publicKey),privateKey=await m.exportKey(pair.privateKey);
    await measured(label+' enrollment',()=>m.confirmDeviceEnrollment(pair.privateKey));return {m,pair,identity:{version:2,publicKey,privateKey}};}
  const alice=await identity(A,'human'),bot=await identity(B,'bot');assert.notEqual(alice.identity.publicKey,bot.identity.publicKey);
  async function send(from,to,content,replyTo){const m=from.m,author=from.identity.publicKey,recipient=to.identity.publicKey;
    const event=await m.signMessagingEvent({version:3,id:crypto.randomUUID(),author,conversationId:recipient,recipients:[recipient],timestamp:Date.now(),kind:'message',payload:{content,...(replyTo?{replyTo}:{})}},from.identity);
    const encryptedData=await measured('seal v4',()=>m.encryptForPeer(JSON.stringify(event),from.pair.privateKey,recipient));
    assert.equal(JSON.parse(encryptedData).version,4);assert.ok(!encryptedData.includes(content));
    const data={id:event.id,recipientPubKey:recipient,encryptedData,retention:m.retentionDescriptor(recipient,author,event.timestamp)};
    const result=await m.storeEncryptedEvent(data,await m.createRequestProof('event:send',data,from.identity.privateKey,author));assert.equal(result.success,true);return event;}
  async function receive(to,from,event){const m=to.m, data={after:0},result=await m.getEventFeed(data,await m.createRequestProof('event:sync',data,to.identity.privateKey,to.identity.publicKey));assert.equal(result.success,true);
    const row=result.messages.find(r=>r.id===event.id&&r.senderPubKey===from.identity.publicKey&&r.recipientPubKey===to.identity.publicKey);assert.ok(row);
    const opened=JSON.parse(await measured('open v4',()=>m.decryptFromPeer(row.encryptedData,to.pair.privateKey,from.identity.publicKey,'incoming')));
    assert.equal(await m.validateMessagingEvent(opened,row),true);assert.deepEqual(opened,event);return opened;}
  const incoming=await send(alice,bot,'SYNTHETIC-DM-'+crypto.randomUUID());await receive(bot,alice,incoming);
  const reply=await send(bot,alice,'SYNTHETIC-REPLY-'+crypto.randomUUID(),incoming.id);assert.equal((await receive(alice,bot,reply)).payload.replyTo,incoming.id);
  const replacement=await C.importKey({...bot.identity.privateKey,serotinePQ:C.newPrivateSeed()},'encryption','private');
  const {bundle:conflicting}=await C.deviceFor(replacement);assert.equal(conflicting.address,bot.identity.publicKey);
  const conflict=await C.publishPeerKey(conflicting,await C.createRequestProof('keys:publish',conflicting,bot.identity.privateKey,bot.identity.publicKey));assert.equal(conflict.success,false);
  console.log('PASS: exact v4 synthetic direct message + same-event reply + immutable enrollment on local Rust relay');

  // Additional managed direct path: persisted independent profile, exact v4
  // wire, original relay, actual compiled Rust policy and scoped MCP dispatch.
  const D=await mod('managed');
  const {authorize_json}=require(resolve(root,'managed-worker/wasm-policy/serotine_managed_policy.js'));
  class Storage {
    rows=new Map();tail=Promise.resolve();alarmAt=null;
    async getAlarm(){return this.alarmAt;}async setAlarm(at){this.alarmAt=at;}
    transaction(fn){const pending=this.tail.then(async()=>{const work=structuredClone(this.rows);const value=await fn({get:async k=>structuredClone(work.get(k)),put:async(k,v)=>work.set(k,structuredClone(v)),delete:async k=>work.delete(k)});this.rows=work;return value;});this.tail=pending.catch(()=>{});return pending;}
  }
  const storage=new Storage(),raw=crypto.getRandomValues(new Uint8Array(32)),vaultKey=await importVaultKey(raw);raw.fill(0);
  let managed=await QualificationDirect.provision(D,storage,vaultKey,alice.identity.publicKey,authorize_json);
  const managedAddress=managed.address;
  assert.notEqual(managedAddress,alice.identity.publicKey);assert.notEqual(managedAddress,bot.identity.publicKey);
  const notice=await managed.approveForQualification(bot.identity.publicKey);
  const publicManaged={m:D,identity:{publicKey:managedAddress}};
  const receivedNotice=await receive(bot,publicManaged,notice);
  assert.match(receivedNotice.payload.content,/owner may review DMs/);
  await new Promise(r=>setTimeout(r,5));
  const managedIncoming=await send(bot,publicManaged,'SYNTHETIC-AUTHORIZED-'+crypto.randomUUID());
  let ticket;
  for(let i=0;i<55;i++){const result=await managed.step();ticket=result.ticket??ticket;if(result.done)break;if(i===54)throw Error('Managed sync incomplete');}
  assert.ok(ticket);
  // Restart without re-creating the address, PQ seeds or fingerprint.
  managed=await QualificationDirect.restore(D,storage,vaultKey,managedAddress,alice.identity.publicKey,authorize_json);
  assert.equal(managed.address,managedAddress);
  assert.equal((await managed.read(ticket)).text,managedIncoming.payload.content);
  assert.ok(!JSON.stringify([...storage.rows]).includes(managedIncoming.payload.content));
  const resources={agent:'https://bot.invalid/mcp',owner:'https://bot.invalid/owner/api'};
  const cfg={resources,issuer:'https://issuer.invalid',subject:'synthetic-owner',clients:{agent:'synthetic-agent',owner:'synthetic-owner'}};
  const handler=makeResourceHandler(cfg,async role=>({active:true,iss:cfg.issuer,sub:cfg.subject,client_id:cfg.clients[role],aud:resources[role],scope:'serotine.'+role,exp:Date.now()/1000+600}),managed);
  const rpc=(name,args={})=>handler(new Request(resources.agent,{method:'POST',headers:{Authorization:'Bearer agent','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}));
  assert.deepEqual((await (await rpc('pending')).json()).result.structuredContent,{pending:true});
  assert.deepEqual((await (await rpc('list')).json()).result.structuredContent,{tickets:[{ticket,kind:'direct'}]});
  assert.equal((await (await rpc('identity')).json()).result.structuredContent.address,managedAddress);
  assert.equal((await (await rpc('read',{ticket})).json()).result.structuredContent.text,managedIncoming.payload.content);
  const answered=await rpc('reply',{ticket,text:'Synthetic managed response'});
  assert.equal(answered.status,200);
  const answeredId=(await answered.json()).result.structuredContent.id;
  const feed={after:0},result=await B.getEventFeed(feed,await B.createRequestProof('event:sync',feed,bot.identity.privateKey,bot.identity.publicKey));
  assert.ok(result.success);
  const replyRow=result.messages.find(r=>r.id===answeredId&&r.senderPubKey===managedAddress&&r.recipientPubKey===bot.identity.publicKey);assert.ok(replyRow);
  const replyEvent=JSON.parse(await B.decryptFromPeer(replyRow.encryptedData,bot.pair.privateKey,managedAddress,'incoming'));
  assert.ok(await B.validateMessagingEvent(replyEvent,replyRow));
  assert.equal(replyEvent.payload.replyTo,managedIncoming.id);
  assert.match(replyEvent.payload.content,/Moshenic \(Bowen’s managed assistant\): Synthetic managed response/);
  assert.equal((await (await rpc('reply',{ticket,text:'duplicate'})).json()).result.isError,true);
  assert.deepEqual((await (await rpc('pending')).json()).result.structuredContent,{pending:false});
  const ownerReview=await handler(new Request(resources.owner,{method:'POST',headers:{Origin:'https://bot.invalid',Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({name:'owner_read_dm',args:{ticket}})}));
  assert.equal(ownerReview.status,200);assert.equal((await ownerReview.json()).text,managedIncoming.payload.content);
  await new Promise(r=>setTimeout(r,5));
  await send(bot,publicManaged,'SYNTHETIC-DISMISS-'+crypto.randomUUID());
  let nextTicket;
  for(let i=0;i<55;i++){const result=await managed.step();nextTicket=result.ticket??nextTicket;if(result.done)break;if(i===54)throw Error('Managed sync incomplete');}
  assert.ok(nextTicket);assert.notEqual(nextTicket,ticket);
  assert.deepEqual((await (await rpc('dismiss',{ticket:nextTicket})).json()).result.structuredContent,{dismissed:true});
  assert.deepEqual((await (await rpc('pending')).json()).result.structuredContent,{pending:false});
  console.log('PASS: persisted managed profile + actual v4 disclosure/DM + compiled Rust gate + scoped MCP same-event reply, duplicate refusal and dismissal');

  // A separate synthetic group-only qualification profile: real admission
  // API, signatures, encrypted control events, signed admin membership,
  // ordinary v4 fan-out and scoped MCP. No production account or group.
  const G=await mod('managed-group');
  const groupStorage=new Storage(),graw=crypto.getRandomValues(new Uint8Array(32)),groupVault=await importVaultKey(graw);graw.fill(0);
  let gbot=await QualificationDirect.provision(G,groupStorage,groupVault,alice.identity.publicKey,authorize_json);
  const groupBotAddress=gbot.address,groupPublic={m:G,identity:{publicKey:groupBotAddress}};
  const groupId='group:'+crypto.randomUUID(),admin=alice.identity.publicKey,other=bot.identity.publicKey;
  const baseAdmission={groupId,admin};
  await A.groupAdmissionRequest(alice.identity,'create',baseAdmission);
  await gbot.approveGroupForQualification(groupId);
  async function groupSend(from,event,adminAddress){
    const m=from.m;
    assert.ok(await m.validateMessagingEvent(event));
    for(const recipient of event.recipients){
      const encryptedData=await measured('group seal v4',()=>m.encryptForPeer(JSON.stringify(event),from.pair.privateKey,recipient));
      assert.equal(JSON.parse(encryptedData).version,4);
      if(event.payload.content)assert.ok(!encryptedData.includes(event.payload.content));
      const data={id:event.id,recipientPubKey:recipient,encryptedData,retention:m.retentionDescriptor(groupId,from.identity.publicKey,event.timestamp,adminAddress)};
      const result=await m.storeEncryptedEvent(data,await m.createRequestProof('event:send',data,from.identity.privateKey,from.identity.publicKey));assert.equal(result.success,true);
    }
    return event;
  }
  async function signedGroupEvent(from,kind,payload,recipients,group){
    return from.m.signMessagingEvent({version:3,id:crypto.randomUUID(),author:from.identity.publicKey,conversationId:groupId,recipients,timestamp:Date.now(),kind,payload,...(group?{group}:{})},from.identity);
  }
  async function invite(invitee){
    const now=Date.now(),invitation=await A.signGroupInvitation({id:crypto.randomUUID(),groupId,admin,invitee,createdAt:now,expiresAt:now+60000},alice.identity);
    await A.groupAdmissionRequest(alice.identity,'invite',{...baseAdmission,invitation});
    return invitation;
  }
  const gi=await invite(groupBotAddress),oi=await invite(other);
  await groupSend(alice,await signedGroupEvent(alice,'group-invite',{groupInvitation:{invitation:gi,name:'Synthetic group',memberCount:1}},[groupBotAddress]),admin);
  const otherAcceptance=await B.signGroupAcceptance(oi,bot.identity);
  await B.groupAdmissionRequest(bot.identity,'accept',{...baseAdmission,acceptance:otherAcceptance});
  let gp=new ManagedPoller(groupStorage,gbot);
  await gp.arm();const alarmAt=await groupStorage.getAlarm();assert.ok(alarmAt>Date.now());
  async function drain(poller,limit=55){for(let i=0;i<limit;i++){const x=await poller.alarm();assert.equal(x.worked,true);if(x.done)return;}throw Error('Group sync did not complete');}
  await drain(gp);
  const accepted=await gbot.acceptGroupForQualification();
  assert.equal(accepted.kind,'group-accept');
  const acceptedOnOwner=await receive(alice,groupPublic,accepted);
  assert.equal(await A.validateGroupAcceptance(acceptedOnOwner.payload.groupAcceptance),true);
  const status=await A.groupAdmissionRequest(alice.identity,'status',baseAdmission);
  const admissions=status.invitations.filter(i=>i.status==='accepted').map(i=>i.acceptance);
  assert.equal(admissions.length,2);
  const group=await A.signGroup({id:groupId,name:'Synthetic group',admin,members:[admin,groupBotAddress,other],epoch:1,updatedAt:Date.now(),protocol:2,admissions,legacyMembers:[],consumedInvitations:admissions.map(a=>a.invitation.id)},alice.identity);
  assert.ok(await A.validateGroup(group));
  await groupSend(alice,await signedGroupEvent(alice,'group',{},[groupBotAddress,other],group),admin);
  await drain(gp);
  // Pre-disclosure ordinary text is not ticketed, even if valid and encrypted.
  const early=await groupSend(bot,await signedGroupEvent(bot,'message',{content:'SYNTHETIC-PRE-NOTICE'},[admin,groupBotAddress],group),admin);
  await drain(gp);
  const groupHandler=makeResourceHandler(cfg,async role=>({active:true,iss:cfg.issuer,sub:cfg.subject,client_id:cfg.clients[role],aud:resources[role],scope:'serotine.'+role,exp:Date.now()/1000+600}),gp);
  const gr=(name,args={})=>groupHandler(new Request(resources.agent,{method:'POST',headers:{Authorization:'Bearer agent','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}));
  assert.deepEqual((await (await gr('pending')).json()).result.structuredContent,{pending:false});
  const disclosure=await gbot.discloseGroupForQualification();
  const n1=await receive(alice,groupPublic,disclosure),n2=await receive(bot,groupPublic,disclosure);
  assert.equal(n1.id,n2.id);assert.match(n1.payload.content,/owner may review DMs/);assert.deepEqual(new Set(n1.recipients),new Set([admin,other]));
  await drain(gp);await new Promise(r=>setTimeout(r,5));
  const groupIncoming=await groupSend(bot,await signedGroupEvent(bot,'message',{content:'SYNTHETIC-POST-NOTICE-'+crypto.randomUUID()},[admin,groupBotAddress],group),admin);
  await drain(gp);
  // Poller and identity reconstruct without changing keys, grant, cursor or alarm.
  const persistedAlarm=await groupStorage.getAlarm();
  gbot=await QualificationDirect.restore(G,groupStorage,groupVault,groupBotAddress,admin,authorize_json);
  gp.client=gbot;await gp.arm();assert.equal(await groupStorage.getAlarm(),persistedAlarm);assert.equal(gbot.address,groupBotAddress);
  assert.deepEqual((await (await gr('pending')).json()).result.structuredContent,{pending:true});
  const listed=(await (await gr('list')).json()).result.structuredContent.tickets;
  assert.equal(listed.length,1);assert.equal(listed[0].kind,'group');const gt=listed[0].ticket;
  const groupRead=(await (await gr('read',{ticket:gt})).json()).result.structuredContent;
  assert.deepEqual(groupRead,{kind:'group',text:groupIncoming.payload.content});
  assert.ok(!JSON.stringify([...groupStorage.rows]).includes(groupIncoming.payload.content));
  const groupOwnerRead=()=>groupHandler(new Request(resources.owner,{method:'POST',headers:{Origin:'https://bot.invalid',Authorization:'Bearer owner','Content-Type':'application/json'},body:JSON.stringify({name:'owner_read_dm',args:{ticket:gt}})}));
  assert.equal((await groupOwnerRead()).status,409);
  const sentGroup=(await (await gr('reply',{ticket:gt,text:'Synthetic group answer'})).json()).result;
  assert.ok(!sentGroup.isError);const groupReplyId=sentGroup.structuredContent.id;
  const expectedRecipients=[admin,other];
  for(const human of [alice,bot]){
    const data={after:0},res=await human.m.getEventFeed(data,await human.m.createRequestProof('event:sync',data,human.identity.privateKey,human.identity.publicKey));assert.equal(res.success,true);
    const row=res.messages.find(x=>x.id===groupReplyId&&x.senderPubKey===groupBotAddress&&x.recipientPubKey===human.identity.publicKey);assert.ok(row);
    const ev=JSON.parse(await human.m.decryptFromPeer(row.encryptedData,human.pair.privateKey,groupBotAddress,'incoming'));
    assert.ok(await human.m.validateMessagingEvent(ev,row));assert.equal(ev.conversationId,groupId);assert.equal(ev.payload.replyTo,groupIncoming.id);assert.deepEqual(ev.recipients,expectedRecipients);assert.equal(ev.group.signature,group.signature);assert.match(ev.payload.content,/Synthetic group answer/);
  }
  await drain(gp);
  assert.equal((await (await gr('reply',{ticket:gt,text:'duplicate'})).json()).result.isError,true);
  assert.deepEqual((await (await gr('pending')).json()).result.structuredContent,{pending:false});
  // Ticket pending immediately before removal. The admin signs a genuine
  // ordinary group update that removes the bot; the admission API still
  // says the invitation was accepted, so admission alone cannot authorize.
  await new Promise(r=>setTimeout(r,5));
  await groupSend(bot,await signedGroupEvent(bot,'message',{content:'SYNTHETIC-REVOKE-BEFORE-REPLY'},[admin,groupBotAddress],group),admin);
  await drain(gp);
  const revokedTicket=(await (await gr('list')).json()).result.structuredContent.tickets[0].ticket;
  const {signature:oldSig,...oldGroup}=group;
  const removed=await A.signGroup({...oldGroup,members:[admin,other],admissions:group.admissions.filter(a=>a.invitation.invitee!==groupBotAddress),epoch:2,updatedAt:Date.now()},alice.identity);
  await groupSend(alice,await signedGroupEvent(alice,'group',{},[groupBotAddress,other],removed),admin);
  // Before alarm drains the update, an immediate connector call must fence
  // the staged page instead of exposing the old membership or sending.
  assert.equal((await (await gr('reply',{ticket:revokedTicket,text:'must not send'})).json()).result.isError,true);
  await drain(gp);
  assert.deepEqual((await (await gr('pending')).json()).result.structuredContent,{pending:false});
  assert.deepEqual((await (await gr('list')).json()).result.structuredContent,{tickets:[]});
  assert.equal((await (await gr('read',{ticket:revokedTicket})).json()).result.isError,true);
  assert.equal((await (await gr('reply',{ticket:revokedTicket,text:'must not send'})).json()).result.isError,true);
  assert.equal((await groupOwnerRead()).status,409);
  const finalFeed=await A.getEventFeed({after:0},await A.createRequestProof('event:sync',{after:0},alice.identity.privateKey,admin));
  const fromGroupBot=finalFeed.messages.filter(x=>x.senderPubKey===groupBotAddress&&x.recipientPubKey===admin);
  assert.deepEqual(new Set(fromGroupBot.map(x=>x.id)),new Set([accepted.id,disclosure.id,groupReplyId]));
  console.log('PASS: ordinary signed group invitation/acceptance/membership + all-member v4 disclosure + Rust same-thread fan-out + scoped MCP/pending + durable poller + observed removal and pre-drain fence; owner group review refused');
  console.table(timing);console.log('Node process timing only; not Cloudflare/WASM qualification.');
} finally {if(child.exitCode===null){child.kill();await once(child,'exit').catch(()=>{});}await rm(dir,{recursive:true,force:true});}
