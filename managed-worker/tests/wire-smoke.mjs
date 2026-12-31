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
    export {signMessagingEvent,validateMessagingEvent} from './lib/messaging';
    export {retentionDescriptor} from './lib/retention-protocol';`},bundle:true,platform:'node',format:'esm',target:'node22',outfile:bundle,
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
  console.table(timing);console.log('Node process timing only; not Cloudflare/WASM qualification.');
} finally {if(child.exitCode===null){child.kill();await once(child,'exit').catch(()=>{});}await rm(dir,{recursive:true,force:true});}
