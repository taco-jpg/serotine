const assert = require('node:assert/strict')
const { test } = require('node:test')
const { createHmac } = require('node:crypto')
const load = () => import('../experiments/protocol-v5/chain-kdf.mjs')
const reference = (key, domain) => createHmac('sha256', key).update(Buffer.of(domain)).digest('hex')
const hex = bytes => Buffer.from(bytes).toString('hex')

test('experimental chain step agrees with an independent Node HMAC reference', async () => {
  const { deriveChainStep } = await load()
  let chain = Uint8Array.from({ length: 32 }, (_, i) => i)
  const seen = new Set()
  for (let i = 0; i < 64; i++) {
    const before = chain.slice()
    const { messageKey, nextChainKey } = await deriveChainStep(chain)
    assert.equal(hex(messageKey), reference(chain, 1))
    assert.equal(hex(nextChainKey), reference(chain, 2))
    assert.deepEqual(chain, before)
    assert.notEqual(hex(messageKey), hex(nextChainKey))
    assert.equal(seen.has(hex(messageKey)), false)
    seen.add(hex(messageKey))
    chain = nextChainKey
  }
})

test('reject missing and incorrectly sized chain keys', async () => {
  const { deriveChainStep } = await load()
  for (const invalid of [null, undefined, '', new Uint8Array(0), new Uint8Array(31), new Uint8Array(33)]) {
    await assert.rejects(deriveChainStep(invalid), TypeError)
  }
})

test('matched chains derive identical keys; returned buffers do not alias each other or inputs', async () => {
  const { deriveChainStep } = await load()
  const key = new Uint8Array(32).fill(0x5a)
  const a = await deriveChainStep(key)
  const b = await deriveChainStep(key.slice())
  assert.deepEqual(a, b)
  const next = a.nextChainKey.slice()
  a.messageKey.fill(0)
  assert.deepEqual(a.nextChainKey, next)
  assert.deepEqual(key, new Uint8Array(32).fill(0x5a))
})
