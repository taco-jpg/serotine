const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomBytes } = require('node:crypto')
const load = () => import('../experiments/protocol-v5/session-chain.mjs')
const msg = n => Uint8Array.of(n)
async function pair() {
  const { createSessionChain } = await load()
  const root = randomBytes(32), id = randomBytes(32)
  const a = await createSessionChain(root, id, 'initiator'), b = await createSessionChain(root, id, 'responder')
  root.fill(0)
  return { a, b }
}

test('duplex, compact authenticated packets and no self-receipt', async () => {
  const { a, b } = await pair()
  const packet = await a.seal(msg(7))
  assert.equal(packet.length, 70)
  await assert.rejects(a.open(packet))
  assert.deepEqual(await b.open(packet), msg(7))
  assert.deepEqual(await a.open(await b.seal(msg(8))), msg(8))
  await assert.rejects(b.open(packet))
  await a.destroy(); await b.destroy()
  await assert.rejects(a.seal(msg(0))); await assert.rejects(b.open(packet))
})

test('out-of-order packets, replay rejection and forged future header do not advance state', async () => {
  const { a, b } = await pair()
  const [p0, p1, p2] = await Promise.all([0, 1, 2].map(n => a.seal(msg(n))))
  for (const index of [0, 4, 5, 37, 41, 53, p2.length - 1]) {
    const altered = p2.slice(); altered[index] ^= 1
    await assert.rejects(b.open(altered))
  }
  assert.deepEqual(await b.open(p2), msg(2))
  const bad = p0.slice(); bad[bad.length-1] ^= 1
  await assert.rejects(b.open(bad))
  assert.deepEqual(await b.open(p0), msg(0)); assert.deepEqual(await b.open(p1), msg(1))
  await assert.rejects(b.open(p0)); await assert.rejects(b.open(p2))
})

test('skip window is bounded; cross-session and oversized packets fail', async () => {
  const { a, b } = await pair(), other = await pair()
  const packets = []
  for (let n = 0; n < 130; n++) packets.push(await a.seal(msg(n)))
  await assert.rejects(other.b.open(packets[0]))
  await assert.rejects(b.open(packets[129]))
  assert.deepEqual(await b.open(packets[0]), msg(0))
  assert.deepEqual(await b.open(packets[129]), msg(129))
  await assert.rejects(a.seal(new Uint8Array(65537)))
  await assert.rejects(b.open(new Uint8Array(65536+70)))
  await assert.rejects(b.open(new Uint8Array(1)))
})

test('concurrent receives serialize and reject duplicate delivery', async () => {
  const { a, b } = await pair()
  const packet = await a.seal(msg(42))
  const results = await Promise.allSettled([b.open(packet), b.open(packet)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.filter(r => r.status === 'rejected').length, 1)
})
