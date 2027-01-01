import {test} from 'node:test';import assert from 'node:assert/strict';
import {ManagedPoller} from '../poller.mjs';
class AlarmStorage{alarm=null;writes=[];async setAlarm(at){this.alarm=at;this.writes.push(at);}async getAlarm(){return this.alarm;}}
test('explicit arm survives reconstruction and one alarm processes one unit',async()=>{
 const storage=new AlarmStorage();let steps=0;const client={async step(){steps++;assert.ok(await storage.getAlarm()>=Date.now()+29000);return {done:false,ticket:'never expose'};},async invoke(){return {pending:false};}};
 let p=new ManagedPoller(storage,client);await p.arm();const first=storage.alarm;assert.ok(first>Date.now());p=new ManagedPoller(storage,client);await p.arm();assert.equal(storage.alarm,first);
 assert.deepEqual(await p.alarm(),{worked:true,done:false});assert.equal(steps,1);assert.ok(storage.alarm>Date.now());assert.ok(storage.alarm<=Date.now()+2000);
});
test('failure leaves recovery alarm and no content or exception',async()=>{const storage=new AlarmStorage(),p=new ManagedPoller(storage,{async step(){throw Error('secret content');},async invoke(){throw Error('unused');}});assert.deepEqual(await p.alarm(),{worked:false});assert.ok(storage.alarm>=Date.now()+29000);});
test('alarm and connector cannot interleave in the same durable instance',async()=>{const storage=new AlarmStorage();let release;const gate=new Promise(r=>release=r);let entered;const start=new Promise(r=>entered=r);
 const p=new ManagedPoller(storage,{async step(){entered();await gate;return {done:true};},async invoke(){return {pending:true};}});
 const work=p.alarm();await start;await assert.rejects(()=>p.invoke('agent','pending',{},async()=>true),/busy/);assert.deepEqual(await p.alarm(),{worked:false});release();assert.deepEqual(await work,{worked:true,done:true});assert.deepEqual(await p.invoke('agent','pending',{},async()=>true),{pending:true});});
