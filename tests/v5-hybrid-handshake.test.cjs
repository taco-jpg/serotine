const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const corrupt=s=>(s[0]==='0'?'1':'0')+s.slice(1)
async function fixture(t){
  const {createHandshake}=await import('../experiments/protocol-v5/hybrid-handshake.mjs')
  const {provider,generateDeviceKey}=process.env.SEROTINE_TEST_NATIVE==='1'
    ? await import('./support/v5-openssl-provider.mjs').then(m=>({provider:m.opensslProvider,generateDeviceKey:m.generateDeviceKey}))
    : {provider:(await import('../experiments/protocol-v5/noble-handshake-provider.mjs')).nobleHandshakeProvider,generateDeviceKey:()=>dsa.keygen()}
  const dsa=process.env.SEROTINE_TEST_NATIVE==='1'?null:(await import('@noble/post-quantum/ml-dsa.js')).ml_dsa87
  let now=Date.now();const trust=new Map()
  function device(n){const k=generateDeviceKey(),id=createHash('sha512').update(k.publicKey).digest('hex'),d={uid:'s5:'+n.repeat(128),device:id,epoch:1,secretKey:k.secretKey};trust.set(id,{uid:d.uid,epoch:1,pk:k.publicKey});t.after(()=>k.secretKey.fill(0));return d}
  const a=device('a'),b=device('b'),c=device('c')
  const handshake=createHandshake(provider,async(uid,device,epoch)=>{const d=trust.get(device);return d?.uid===uid&&d.epoch===epoch?d.pk:null},()=>now)
  const {generateRatchetKey,createDhRatchet}=await import('../experiments/protocol-v5/dh-ratchet.mjs')
  const initial=await generateRatchetKey()
  const pub=await handshake.publish(b,initial.publicKey,now+60000);t.after(()=>pub.destroy())
  return {a,b,c,pub,initial,createDhRatchet,handshake,trust,advance(ms){now+=ms}}
}
test('real ML-KEM-1024, P-384 and ML-DSA-87: confirmed matching root and one-use recipient key',async t=>{
  const {a,b,pub,handshake}=await fixture(t),p=await handshake.initiate(a,b,pub.prekey);t.after(()=>p.destroy())
  const r=await pub.accept(p.offer);await assert.rejects(p.finish(corrupt(r.confirmation)))
  const i=await p.finish(r.confirmation)
  assert.deepEqual(i.root,r.root);assert.deepEqual(i.sessionId,r.sessionId);assert.equal(i.ratchetPublic.length,97)
  await assert.rejects(pub.accept(p.offer));await assert.rejects(p.finish(r.confirmation));i.root.fill(0);r.root.fill(0)
})
test('signature, peer, expiry and confirmation tampering fail without consuming valid prekey',async t=>{
  const {a,b,c,pub,handshake,trust}=await fixture(t)
  await assert.rejects(handshake.initiate(a,c,pub.prekey))
  await assert.rejects(handshake.initiate(a,b,{...pub.prekey,kem:corrupt(pub.prekey.kem)}))
  const p=await handshake.initiate(a,b,pub.prekey);t.after(()=>p.destroy())
  for(const k of ['signature','ciphertext','prekey','confirmation'])await assert.rejects(pub.accept({...p.offer,[k]:corrupt(p.offer[k])}))
  trust.get(a.device).epoch=2;await assert.rejects(pub.accept(p.offer));trust.get(a.device).epoch=1
  const r=await pub.accept(p.offer);const i=await p.finish(r.confirmation);assert.deepEqual(i.root,r.root);i.root.fill(0);r.root.fill(0)
})
test('concurrent acceptance consumes only once; expired prekeys fail closed',async t=>{
  const {a,b,pub,handshake,advance}=await fixture(t),p=await handshake.initiate(a,b,pub.prekey);t.after(()=>p.destroy())
  const results=await Promise.allSettled([pub.accept(p.offer),pub.accept(p.offer)])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);results.find(r=>r.status==='fulfilled').value.root.fill(0)
  advance(60001);await assert.rejects(handshake.initiate(a,b,pub.prekey))
})
test('confirmed hybrid session feeds the classical DH ratchet, with bidirectional key refresh',async t=>{
  const {a,b,pub,initial,createDhRatchet,handshake}=await fixture(t),p=await handshake.initiate(a,b,pub.prekey);t.after(()=>p.destroy())
  const r=await pub.accept(p.offer),i=await p.finish(r.confirmation)
  const alice=await createDhRatchet(i.root,i.sessionId,'initiator',i.ratchetPublic),bob=await createDhRatchet(r.root,r.sessionId,'responder',initial);i.root.fill(0);r.root.fill(0)
  t.after(async()=>{await alice.destroy();await bob.destroy()})
  const first=await alice.seal(Uint8Array.of(1));assert.equal(first.length,171);assert.deepEqual(await bob.open(first),Uint8Array.of(1))
  assert.deepEqual(await alice.open(await bob.seal(Uint8Array.of(2))),Uint8Array.of(2))
  const next=await alice.seal(Uint8Array.of(3));assert.notDeepEqual(first.subarray(37,134),next.subarray(37,134));assert.deepEqual(await bob.open(next),Uint8Array.of(3));await assert.rejects(bob.open(first))
})
