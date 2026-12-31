const {test}=require('node:test'),assert=require('node:assert/strict')
const {randomBytes}=require('node:crypto'),{mkdtempSync,rmSync}=require('node:fs'),{tmpdir}=require('node:os'),{join}=require('node:path')
const token=()=>randomBytes(32).toString('hex'),id=()=>randomBytes(64).toString('hex')
const corrupt=s=>(s[0]==='0'?'1':'0')+s.slice(1)
async function fixture(t){
 const {createPqIdentity}=await import('../experiments/protocol-v5/pq-identity-core.mjs')
 const {openPqRelay,relayPayload}=await import('../experiments/protocol-v5/pq-relay-reference.mjs')
 const providers=process.env.SEROTINE_TEST_NATIVE==='1'?await import('./support/v5-openssl-signatures.mjs'):{ml:(await import('@noble/post-quantum/ml-dsa.js')).ml_dsa87,slh:(await import('@noble/post-quantum/slh-dsa.js')).slh_dsa_sha2_256s}
 const auth=createPqIdentity(providers),dir=mkdtempSync(join(tmpdir(),'serotine-pq-relay-')),file=join(dir,'test.sqlite'),now=Date.now();let relay=openPqRelay(file,auth,{clock:()=>now,allowContact:()=>true})
 t.after(()=>{relay.close();rmSync(dir,{recursive:true,force:true})})
 async function device(root){const d=await auth.generateDevice(),cert=await auth.certifyDevice(root,d,1,now,now+60000);return {root,d,cert,uid:cert.uid,device:cert.device}}
 async function signed(who,action,data){return auth.signRequest(who.d,who.cert,action,relayPayload(action,data),now)}
 async function request(who,action,data){return relay.execute(action,data,await signed(who,action,data))}
 async function register(who){return request(who,'device:enroll',{root:who.root.publicKeys,certificate:who.cert})}
 async function revoke(who,target){const d={device:target.device},p=await auth.signRootRequest(who.root,'device:revoke',relayPayload('device:revoke',d),now);return relay.execute('device:revoke',d,p)}
 return {auth,now,device,signed,request,register,revoke,get relay(){return relay},restart(){relay.close();relay=openPqRelay(file,auth,{clock:()=>now,allowContact:()=>true})}}
}
test('real dual-root certificates, device proof-of-possession, nonces, prekey claims and root revocation',async t=>{
 const f=await fixture(t),a=await f.device(await f.auth.generateRoot()),b=await f.device(await f.auth.generateRoot());await f.register(a);await f.register(b)
 const list={uid:b.uid},proof=await f.signed(a,'device:list',list);assert.equal((await f.relay.execute('device:list',list,proof)).certificates[0].device,b.device);await assert.rejects(f.relay.execute('device:list',list,proof));await assert.rejects(f.relay.execute('device:list',{uid:a.uid},await f.signed(a,'device:list',list)))
 const fake={...b.cert,slhSignature:corrupt(b.cert.slhSignature)};assert.equal(await f.auth.verifyDeviceCertificate(b.uid,b.root.publicKeys,fake,f.now),false)
 const pk={id:id(),bundle:'ab'.repeat(40),expires:f.now+30000};await f.request(b,'prekey:publish',pk);assert.equal((await f.request(a,'prekey:claim',{uid:b.uid,device:b.device})).id,pk.id);f.restart();await assert.rejects(f.request(a,'prekey:claim',{uid:b.uid,device:b.device}));await f.revoke(b,b);await assert.rejects(f.request(b,'device:list',{uid:a.uid}));await assert.rejects(f.register(b));assert.equal((await f.request(a,'device:list',list)).certificates.length,0)
})
test('linked-device group fanout is epoch-bound, complete, independently addressed, and rejects revoked devices',async t=>{
 const f=await fixture(t),a=await f.device(await f.auth.generateRoot()),linked=await f.device(a.root),b=await f.device(await f.auth.generateRoot());for(const d of [a,linked,b])await f.register(d)
 const group=token(),members=[a.uid,b.uid].sort(),state={group,epoch:1,members};await f.request(a,'group:create',state);const signed=await f.request(b,'group:read',{group});assert.equal(signed.proof.uid,a.uid)
 const {verifyGroupManifest,planGroupCopies,sealGroupCopy,openGroupCopy}=await import('../experiments/protocol-v5/group-device-copies.mjs')
 const trusted=async(u,d,e)=>{const x=[a,b,linked].find(x=>x.uid===u&&x.device===d&&x.cert.epoch===e);return x?{root:x.root.publicKeys,certificate:x.cert}:null}
 const verified=await verifyGroupManifest(f.auth,signed,{group,owner:a.uid,minimumEpoch:1},trusted);assert.ok(verified);assert.equal(await verifyGroupManifest(f.auth,signed,{group,owner:a.uid,minimumEpoch:2},trusted),null)
 const roster=[a,linked,b].map(x=>({uid:x.uid,device:x.device})),plan=planGroupCopies(verified,a,roster),message=token(),plain=Uint8Array.of(1,2,3)
 const {createHybridRatchet,generateHybridDhKey}=await import('../experiments/protocol-v5/hybrid-ratchet.mjs');const kem=process.env.SEROTINE_TEST_NATIVE==='1'?(await import('./support/v5-openssl-ratchet-kem.mjs')).opensslRatchetKem:(await import('../experiments/protocol-v5/noble-ratchet-kem.mjs')).nobleRatchetKem
 const peers=new Map(),to=[]
 for(const target of plan){const root=randomBytes(32),sid=randomBytes(32),key=await generateHybridDhKey();const send=await createHybridRatchet(root,sid,'initiator',key.publicKey,kem,{protectHeaders:true}),recv=await createHybridRatchet(root,sid,'responder',key,kem,{protectHeaders:true});root.fill(0);peers.set(target.device,recv);const packet=await sealGroupCopy(send,verified,a,target,message,plain);to.push({...target,packet:Buffer.from(packet).toString('hex')});await send.destroy()}
 const data={id:message,group,epoch:1,to}
 await assert.rejects(f.request(a,'group:send',{...data,to:to.slice(0,1)}));await assert.rejects(f.request(a,'group:send',{...data,to:to.map(x=>({...x,packet:'ff'}))}));await f.request(a,'group:send',data)
 for(const target of [b,linked]){const delivery=(await f.request(target,'event:poll',{}))[0];assert.deepEqual(await openGroupCopy(peers.get(target.device),verified,a,target,message,Buffer.from(delivery.packet,'hex')),plain);await peers.get(target.device).destroy()}assert.equal((await f.request(a,'event:poll',{})).length,0)
 await f.request(b,'event:ack',{id:data.id,sender:a.uid,device:a.device});assert.equal((await f.request(b,'event:poll',{})).length,0);await assert.rejects(f.request(b,'group:update',{group,epoch:2,members}));await f.request(a,'group:update',{group,epoch:2,members:[a.uid]});await assert.rejects(f.request(b,'group:read',{group}));await assert.rejects(f.request(a,'group:send',{...data,id:token()}));await f.revoke(a,linked);await assert.rejects(f.request(linked,'event:poll',{}));await f.request(a,'group:send',{id:token(),group,epoch:2,to:[]})
})
