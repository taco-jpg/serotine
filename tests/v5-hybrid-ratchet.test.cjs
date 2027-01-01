const {test}=require('node:test')
const assert=require('node:assert/strict')
const {randomBytes}=require('node:crypto')
const msg=n=>Uint8Array.of(n)
const head=p=>({epoch:new DataView(p.buffer,p.byteOffset).getUint32(142),n:new DataView(p.buffer,p.byteOffset).getUint32(146),kind:p[150]})
async function fixture(every=2,protectHeaders=false){
 const {createHybridRatchet,generateHybridDhKey}=await import('../experiments/protocol-v5/hybrid-ratchet.mjs')
 const kem=process.env.SEROTINE_TEST_NATIVE==='1'?(await import('./support/v5-openssl-ratchet-kem.mjs')).opensslRatchetKem:(await import('../experiments/protocol-v5/noble-ratchet-kem.mjs')).nobleRatchetKem
 const root=randomBytes(32),id=randomBytes(32),key=await generateHybridDhKey()
 const a=await createHybridRatchet(root,id,'initiator',key.publicKey,kem,{refreshEvery:every,protectHeaders}),b=await createHybridRatchet(root,id,'responder',key,kem,{refreshEvery:every,protectHeaders});root.fill(0);return {a,b}
}
test('real ML-KEM exchange advances independently of the DH chain, repeated for three epochs',async()=>{
 const {a,b}=await fixture();let p=await a.seal(msg(1));assert.equal(p.length,182);assert.deepEqual(head(p),{epoch:0,n:0,kind:0});assert.deepEqual(await b.open(p),msg(1))
 p=await a.seal(msg(2));assert.deepEqual(head(p),{epoch:0,n:1,kind:1});assert.deepEqual(await b.open(p),msg(2))
 let q=await b.seal(msg(3));assert.deepEqual(head(q),{epoch:1,n:0,kind:2});assert.deepEqual(await a.open(q),msg(3))
 p=await a.seal(msg(4));assert.deepEqual(head(p),{epoch:1,n:0,kind:0});assert.deepEqual(await b.open(p),msg(4))
 q=await b.seal(msg(5));assert.deepEqual(head(q),{epoch:1,n:1,kind:1});assert.deepEqual(await a.open(q),msg(5))
 p=await a.seal(msg(6));assert.deepEqual(head(p),{epoch:2,n:0,kind:2});assert.deepEqual(await b.open(p),msg(6))
 q=await b.seal(msg(7));assert.deepEqual(await a.open(q),msg(7));p=await a.seal(msg(8));assert.deepEqual(head(p),{epoch:2,n:1,kind:1});assert.deepEqual(await b.open(p),msg(8))
 q=await b.seal(msg(9));assert.deepEqual(head(q),{epoch:3,n:0,kind:2});assert.deepEqual(await a.open(q),msg(9));await a.destroy();await b.destroy()
})
test('dropped offers and responses recover; delayed prior-epoch traffic and replay are handled',async()=>{
 const {a,b}=await fixture(1);const dropped=await a.seal(msg(1)),offer=await a.seal(msg(2));assert.equal(head(dropped).kind,1);assert.equal(head(offer).kind,1);await b.open(offer)
 const response=await b.seal(msg(3)),repeat=await b.seal(msg(4));assert.equal(head(response).kind,2);assert.equal(head(repeat).kind,2)
 for(const i of [4,5,38,142,146,150,153,165,repeat.length-1]){const bad=repeat.slice();bad[i]^=1;await assert.rejects(a.open(bad))}
 assert.deepEqual(await a.open(repeat),msg(4));assert.deepEqual(await a.open(response),msg(3));await assert.rejects(a.open(response));assert.deepEqual(await b.open(dropped),msg(1))
 const ack=await a.seal(msg(5));assert.deepEqual(await b.open(ack),msg(5));const next=await b.seal(msg(6));assert.equal(head(next).kind,1);assert.deepEqual(await a.open(next),msg(6));await a.destroy();await b.destroy()
})
test('isolated sessions and duplicate concurrent opens reject without advancing either chain',async()=>{
 const {a,b}=await fixture(),other=await fixture();const p=await a.seal(msg(8));await assert.rejects(other.b.open(p));const results=await Promise.allSettled([b.open(p),b.open(p)]);assert.equal(results.filter(x=>x.status==='fulfilled').length,1);assert.equal(results.filter(x=>x.status==='rejected').length,1);assert.deepEqual(await b.open(await a.seal(msg(9))),msg(9))
})

test('rotating encrypted headers hide ratchet public keys and counters; old skipped headers and both AEAD tags verify',async()=>{
 const {a,b}=await fixture(1,true),other=await fixture(1,false)
 const first=await a.seal(msg(1)),old=await a.seal(msg(2));assert.equal(first[3],4);assert.equal(first.length,182+1568+71);await assert.rejects(other.b.open(first));assert.deepEqual(await b.open(first),msg(1))
 const reply=await b.seal(msg(3));assert.deepEqual(await a.open(reply),msg(3));const fresh=await a.seal(msg(4))
 for(const i of [0,4,5,37,53,55,fresh.length-17,fresh.length-1]){const damaged=fresh.slice();damaged[i]^=1;await assert.rejects(b.open(damaged))}
 assert.deepEqual(await b.open(fresh),msg(4));assert.deepEqual(await b.open(old),msg(2));await assert.rejects(b.open(old));assert.deepEqual(await a.open(await b.seal(msg(5))),msg(5));await a.destroy();await b.destroy()
})
