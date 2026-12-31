// Experimental, Node-only primitive smoke tests. Never used by live messaging.
import { webcrypto, generateKeyPairSync, diffieHellman, createHash, hkdfSync } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
const { subtle } = webcrypto
const enc = new TextEncoder()
const sample = enc.encode('Serotine v5 synthetic qualification')
async function timed(id, action) {
  const start = performance.now()
  await action()
  return { id, status: 'passed-smoke', elapsedMs: performance.now() - start }
}
export async function nativeProbes() {
  const out = []
  for (const [id, curve] of [['P-384', 'secp384r1'], ['P-521', 'secp521r1'], ['X448', null], ['X25519', null]]) {
    out.push(await timed(id, () => {
      const pair = () => curve ? generateKeyPairSync('ec', { namedCurve: curve }) : generateKeyPairSync(id.toLowerCase())
      const a = pair(), b = pair()
      const ab = diffieHellman({ privateKey: a.privateKey, publicKey: b.publicKey })
      const ba = diffieHellman({ privateKey: b.privateKey, publicKey: a.publicKey })
      try { assert.deepEqual(ab, ba); assert.ok(ab.some(x => x !== 0)) }
      finally { ab.fill(0); ba.fill(0) }
    }))
  }
  out.push(await timed('SHA-512', async () => {
    assert.deepEqual(Buffer.from(await subtle.digest('SHA-512', sample)), createHash('sha512').update(sample).digest())
  }))
  out.push(await timed('HKDF-SHA-512', async () => {
    const ikm = new Uint8Array(32).fill(0x42), salt = enc.encode('test salt'), info = enc.encode('test context')
    const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
    const actual = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-512', salt, info }, key, 256)
    assert.deepEqual(Buffer.from(actual), Buffer.from(hkdfSync('sha512', ikm, salt, info, 32)))
  }))
  out.push(await timed('AES-256-GCM', async () => {
    const key = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    const params = { name: 'AES-GCM', iv: webcrypto.getRandomValues(new Uint8Array(12)), additionalData: enc.encode('test AAD'), tagLength: 128 }
    const ciphertext = await subtle.encrypt(params, key, sample)
    assert.deepEqual(new Uint8Array(await subtle.decrypt(params, key, ciphertext)), sample)
    const corrupt = new Uint8Array(ciphertext); corrupt[0] ^= 1
    await assert.rejects(subtle.decrypt(params, key, corrupt))
    await assert.rejects(subtle.decrypt({ ...params, additionalData: enc.encode('wrong AAD') }, key, ciphertext))
  }))
  return out
}
