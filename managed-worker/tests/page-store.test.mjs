import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PageStore,Vault,importVaultKey,boundedJson,genericNotification,LIMIT} from '../page-store.mjs';
// Atomic serialized DO mock; all values copied across storage boundary. No
// outbound connection, no actual users, no fake v4 cryptographic success.
class MockStorage {
  rows=new Map(); tail=Promise.resolve(); failCommit=false;
  async transaction(fn){const next=this.tail.then(async()=>{const work=structuredClone(this.rows);
    const result=await fn({get:async k=>structuredClone(work.get(k)),put:async(k,v)=>{work.set(k,structuredClone(v));},delete:async k=>work.delete(k)});
    if(this.failCommit){this.failCommit=false;throw Error('simulated atomic rollback');}this.rows=work;return result;});
    this.tail=next.catch(()=>{});return next;}
}
const address=c=>'04'+c.repeat(128), bot=address('a'), sender=address('b');
const row=(n,patch={})=>({sequence:n,id:crypto.randomUUID(),senderPubKey:sender,recipientPubKey:bot,createdAt:1000,encryptedData:'synthetic-opaque-not-v4',...patch});
const page=(messages,patch={})=>({success:true,messages,nextCursor:messages.at(-1)?.sequence??0,hasMore:false,...patch});
async function setup(){const storage=new MockStorage();const raw=crypto.getRandomValues(new Uint8Array(32));const key=await importVaultKey(raw);raw.fill(0);const vault=new Vault(key,bot), store=new PageStore(storage,vault);await store.initialize();return {storage,vault,store};}
const route={conversation:sender,reply_to:'7eadb399-d7bc-4877-9cd9-c684e8463d8b',recipients:[sender]};
const ready=async s=>{await s.beginSync();await s.stagePage(0,page([]));await s.finishPage(1000);};
test('page persists across restart; cursor and control commit atomically',async()=>{
  const {storage,vault,store}=await setup();await store.beginSync();await store.stagePage(0,page([row(1),row(7)]));
  assert.deepEqual(await store.state(),{cursor:0,backlog:true,completeSyncAt:0});
  let restarted=new PageStore(storage,vault);assert.equal((await restarted.next()).sequence,1);
  storage.failCommit=true;await assert.rejects(restarted.commitOne(1,[['control:'+'c'.repeat(64),{text:'private synthetic text'}]]));
  assert.equal((await restarted.next()).sequence,1);assert.equal((await restarted.state()).cursor,0);
  await restarted.commitOne(1,[['control:'+'c'.repeat(64),{text:'private synthetic text'}]]);
  assert.equal((await restarted.next()).sequence,7);assert.ok(!JSON.stringify([...storage.rows]).includes('private synthetic text'));
  await restarted.commitOne(7);assert.deepEqual(await restarted.retentionFences(),{closed:[],boundaries:[]});
  await restarted.finishPage(1000);assert.deepEqual(await restarted.state(),{cursor:7,backlog:false,completeSyncAt:1000});
  await restarted.beginSync();assert.equal((await restarted.state()).backlog,true);
});
test('immutable encrypted pin; bad update or cursor leaves row queued',async()=>{
  const {store}=await setup();const pin='pin:'+'c'.repeat(64);await store.beginSync();await store.stagePage(0,page([row(1),row(2)]));
  await store.commitOne(1,[[pin,'d'.repeat(128)]]);await assert.rejects(store.commitOne(2,[[pin,'e'.repeat(128)]]));
  await assert.rejects(store.commitOne(2,[['meta',{}]]));assert.equal((await store.next()).sequence,2);
  await store.commitOne(2,[[pin,'d'.repeat(128)]]);await store.finishPage(1000);
});
test('bounded feed and destination shape; no overlapping pages or stale completion',async()=>{
  const {store}=await setup();await store.beginSync();
  for(const p of [page([row(1,{recipientPubKey:address('c')})]),page([row(2),row(1)]),page([row(1,{encryptedData:'a'.repeat(LIMIT.packet+1)})]),page([row(1)],{hasMore:true}),page([row(1)],{nextCursor:7})])await assert.rejects(store.stagePage(0,p));
  await store.stagePage(0,page([row(1)]));await assert.rejects(store.stagePage(0,page([])));await assert.rejects(store.finishPage(1000));await assert.rejects(store.commitOne(7));
});
test('full 50-row feed stages bounded packets, with no multi-page exposure',async()=>{
  const {store}=await setup();await store.beginSync();await store.stagePage(0,page(Array.from({length:50},(_,i)=>row(i+1,{encryptedData:'a'.repeat(LIMIT.packet)})),{hasMore:true}));
  for(let i=1;i<=50;i++)await store.commitOne(i);assert.deepEqual(await store.finishPage(1000),{more:true});
  assert.equal((await store.state()).backlog,true);await assert.rejects(store.reserveReply('0'.repeat(64),route,1001));
});
test('reservation durable, no replay, rate caps and no arbitrary destination',async()=>{
  const {storage,vault,store}=await setup();await ready(store);
  const r=await Promise.allSettled([store.reserveReply('1'.repeat(64),route,1001),store.reserveReply('1'.repeat(64),route,1001)]);
  assert.equal(r.filter(x=>x.status==='fulfilled').length,1);
  const restart=new PageStore(storage,vault);await assert.rejects(restart.reserveReply('1'.repeat(64),route,1002));
  await assert.rejects(restart.reserveReply('2'.repeat(64),{...route,recipients:[address('c')]},1002));
  for(const c of ['2','3','4'])await restart.reserveReply(c.repeat(64),route,1002);
  await assert.rejects(restart.reserveReply('5'.repeat(64),route,1002));
  await assert.rejects(restart.reserveReply('6'.repeat(64),route,31_001));
  assert.deepEqual(genericNotification(true),{pending:true});assert.deepEqual(genericNotification('secret'),{pending:false});
});
test('vault rejects cross-profile, row substitution and ciphertext tampering',async()=>{
  const {vault}=await setup();const r=await vault.seal('event:a',{secret:'test'});
  assert.deepEqual(await vault.open('event:a',r),{secret:'test'});
  await assert.rejects(vault.open('event:b',r));await assert.rejects(new Vault(vault.key,address('c')).open('event:a',r));
  r.ciphertext[0]^=1;await assert.rejects(vault.open('event:a',r));
});
test('stream cap checks both header and actual body',async()=>{
  const hdr={'content-type':'application/json'};
  assert.deepEqual(await boundedJson(new Response('{"a":1}',{headers:hdr}),16),{a:1});
  await assert.rejects(boundedJson(new Response('"'+ 'a'.repeat(20)+'"',{headers:hdr}),16));
  await assert.rejects(boundedJson(new Response('{}',{headers:{...hdr,'content-length':'999'}}),16));
});
test('retention fences are persisted before the fresh gate opens',async()=>{
  const {store,storage,vault}=await setup();const scope='c'.repeat(64);await store.beginSync();
  await store.stagePage(0,page([],{closedScopes:[scope],relationshipBoundaries:[{scopeId:scope,boundaryAt:500}]}),[scope]);
  storage.failCommit=true;await assert.rejects(store.finishPage(1000));assert.equal((await store.state()).backlog,true);
  await store.finishPage(1000);const persisted=await vault.open('retention',storage.rows.get('retention'));
  assert.deepEqual(persisted,{closed:[scope],boundaries:{[scope]:500}});
  await store.beginSync();await store.stagePage(0,page([],{relationshipBoundaries:[{scopeId:scope,boundaryAt:100}]}),[scope]);await store.finishPage(1001);
  assert.deepEqual(await vault.open('retention',storage.rows.get('retention')),persisted);
});
