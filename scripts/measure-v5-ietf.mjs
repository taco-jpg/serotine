// Opt-in local research harness; no production network or identity access.
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { randomBytes } from 'node:crypto'
import { nativeProbes } from '../experiments/protocol-v5/native-probes.mjs'
const results = await nativeProbes()
const msg = new TextEncoder().encode('synthetic Serotine v5')
async function probe(id, load, check) {
  let primitive
  try { primitive = await load() }
  catch (err) {
    if (err.code !== 'ERR_MODULE_NOT_FOUND' && err.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw err
    results.push({ id, status: 'blocked-provider', reason: err.code }); return
  }
  if (!primitive) { results.push({ id, status: 'blocked-provider', reason: 'missing export' }); return }
  const start = performance.now()
  const sizes = await check(primitive)
  results.push({ id, status: 'passed-smoke', elapsedMs: performance.now() - start, ...sizes })
}
function kemCheck(kem) {
  const { publicKey, secretKey } = kem.keygen()
  const { cipherText, sharedSecret } = kem.encapsulate(publicKey)
  const opened = kem.decapsulate(cipherText, secretKey)
  try {
    assert.deepEqual(opened, sharedSecret)
    const damaged = cipherText.slice(); damaged[0] ^= 1
    try {
      const other = kem.decapsulate(damaged, secretKey)
      assert.notDeepEqual(other, sharedSecret); other.fill(0)
    } catch (err) { if (err.code === 'ERR_ASSERTION') throw err }
    return { publicKeyBytes: publicKey.length, ciphertextBytes: cipherText.length }
  } finally { secretKey.fill(0); sharedSecret.fill(0); opened.fill(0) }
}
function signCheck(dsa) {
  const { publicKey, secretKey } = dsa.keygen()
  try {
    const sig = dsa.sign(msg, secretKey)
    assert.equal(dsa.verify(sig, msg, publicKey), true)
    const damaged = msg.slice(); damaged[0] ^= 1
    assert.equal(dsa.verify(sig, damaged, publicKey), false)
    return { publicKeyBytes: publicKey.length, signatureBytes: sig.length }
  } finally { secretKey.fill(0) }
}
await probe('ML-KEM-1024', async () => (await import('@noble/post-quantum/ml-kem.js')).ml_kem1024, kemCheck)
await probe('ML-KEM-1024 + P-384', async () => (await import('@noble/post-quantum/hybrid.js')).ml_kem1024_p384, kemCheck)
await probe('ML-DSA-87', async () => (await import('@noble/post-quantum/ml-dsa.js')).ml_dsa87, signCheck)
await probe('SLH-DSA-SHA2-256s', async () => (await import('@noble/post-quantum/slh-dsa.js')).slh_dsa_sha2_256s, signCheck)
await probe('AES-256-GCM-SIV', async () => (await import('@noble/ciphers/aes.js')).gcmsiv, gcmsiv => {
  // RFC 8452 C.2, empty plaintext/AAD known-answer vector.
  const key = new Uint8Array(32); key[0] = 1
  const nonce = new Uint8Array(12); nonce[0] = 3
  const ct = gcmsiv(key, nonce).encrypt(new Uint8Array(0))
  assert.equal(Buffer.from(ct).toString('hex'), '07f5f4169bbf55a8400cd47ea6fd400f')
  assert.equal(gcmsiv(key, nonce).decrypt(ct).length, 0)
  const damaged = ct.slice(); damaged[0] ^= 1
  assert.throws(() => gcmsiv(key, nonce).decrypt(damaged))
  return { vector: 'RFC 8452 C.2' }
})
await probe('Argon2id', async () => (await import('@noble/hashes/argon2.js')).argon2id, argon2id => {
  // Research fixture only, not password policy; use device-calibrated production costs.
  const salt = randomBytes(16), params = { t: 3, m: 65536, p: 1, dkLen: 32 }
  const a = argon2id('synthetic test password', salt, params)
  const b = argon2id('synthetic test password', salt, params)
  const c = argon2id('different test password', salt, params)
  try { assert.deepEqual(a, b); assert.notDeepEqual(a, c); return { params } }
  finally { a.fill(0); b.fill(0); c.fill(0) }
})
results.push({ id: 'ML-KEM-1024 + P-521', status: 'blocked-provider', reason: 'draft construction requires reviewed implementation and vectors; raw ECDH is not a substitute' })
results.push({ id: 'HQC-5 (HQC-256)', status: 'blocked-provider', reason: 'draft profile requires version-matched reviewed HQC provider and vectors' })
console.log(JSON.stringify({ node: process.version, scope: 'primitive smoke and single-sample timing; not a protocol or benchmark certification', results }, null, 2))
if (results.some(r => r.status !== 'passed-smoke')) process.exitCode = 2
