const {test} = require('node:test')
const assert = require('node:assert/strict')
const {randomBytes} = require('node:crypto')
const msg = n => Uint8Array.of(n)
const pub = packet => packet.subarray(37,134)
async function pair() {
  const {generateRatchetKey,createDhRatchet} = await import('../experiments/protocol-v5/dh-ratchet.mjs')
  const root=randomBytes(32), id=randomBytes(32), bob=await generateRatchetKey()
  const a=await createDhRatchet(root,id,'initiator',bob.publicKey), b=await createDhRatchet(root,id,'responder',bob)
  root.fill(0); return {a,b}
}
test('duplex DH refresh changes public keys, steady bursts reuse current DH key',async()=>{
  const {a,b}=await pair(); await assert.rejects(b.seal(msg(0)))
  const p=await a.seal(msg(1)), q=await a.seal(msg(2))
  assert.equal(p.length,171); assert.deepEqual(pub(p),pub(q))
  assert.deepEqual(await b.open(p),msg(1)); assert.deepEqual(await b.open(q),msg(2))
  const reply=await b.seal(msg(3)); assert.deepEqual(await a.open(reply),msg(3))
  const fresh=await a.seal(msg(4)); assert.notDeepEqual(pub(fresh),pub(p)); assert.deepEqual(await b.open(fresh),msg(4))
  const next=await b.seal(msg(5)); assert.notDeepEqual(pub(next),pub(reply)); assert.deepEqual(await a.open(next),msg(5))
  await a.destroy(); await b.destroy(); await assert.rejects(a.seal(msg(9)))
})
test('reordering across DH epochs, corrupted new-chain packet rollback and replay rejection',async()=>{
  const {a,b}=await pair(); const p=await a.seal(msg(1)), old=await a.seal(msg(2)); await b.open(p)
  const r=await b.seal(msg(3)); await a.open(r); const fresh=await a.seal(msg(4))
  for(const index of [0,4,5,38,134,138,142,fresh.length-1]){
    const corrupt=fresh.slice(); corrupt[index]^=1; await assert.rejects(b.open(corrupt))
  }
  assert.deepEqual(await b.open(fresh),msg(4)); assert.deepEqual(await b.open(old),msg(2))
  await assert.rejects(b.open(old)); await assert.rejects(b.open(p)); await assert.rejects(b.open(fresh))
})
test('bounded skip window, independent sessions and concurrent duplicate rejection',async()=>{
  const {a,b}=await pair(), other=await pair(); const packets=[]
  for(let i=0;i<130;i++) packets.push(await a.seal(msg(i)))
  await assert.rejects(other.b.open(packets[0])); await assert.rejects(b.open(packets[129]))
  assert.deepEqual(await b.open(packets[0]),msg(0))
  const results=await Promise.allSettled([b.open(packets[129]),b.open(packets[129])])
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(results.filter(r=>r.status==='rejected').length,1)
  assert.deepEqual(await b.open(packets[1]),msg(1))
})
