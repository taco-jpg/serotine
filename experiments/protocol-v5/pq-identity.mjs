// Experimental account/device trust layer. No live relay integration.
import { ml_dsa87 as ml } from '@noble/post-quantum/ml-dsa.js'
import { slh_dsa_sha2_256s as slh } from '@noble/post-quantum/slh-dsa.js'
const enc = new TextEncoder()
const text = (...fields) => enc.encode(JSON.stringify(fields))
const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('')
function unhex(s, len) {
  if (typeof s !== 'string' || s.length !== len * 2 || !/^[0-9a-f]+$/.test(s)) throw new TypeError('Invalid key or signature encoding')
  return Uint8Array.from(s.match(/../g), x => Number.parseInt(x, 16))
}
const digest = async b => hex(new Uint8Array(await crypto.subtle.digest('SHA-512', b)))
const exact = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k))
const validTime = t => Number.isSafeInteger(t) && t > 0
const validId = s => typeof s === 'string' && /^[0-9a-f]{128}$/.test(s)
const DAY = 86400000, WINDOW = 60000
export async function identityUid(root) {
  if (!exact(root, ['ml', 'slh'])) throw new TypeError('Invalid root')
  unhex(root.ml, 2592); unhex(root.slh, 64)
  return 's5:' + await digest(text('Serotine experimental v5 root', root.ml, root.slh))
}
export async function generateRoot() {
  const m = ml.keygen(), s = slh.keygen()
  const publicKeys = Object.freeze({ ml: hex(m.publicKey), slh: hex(s.publicKey) })
  return { uid: await identityUid(publicKeys), publicKeys, mlSecret: m.secretKey, slhSecret: s.secretKey }
}
export async function generateDevice() {
  const keys = ml.keygen(), publicKey = hex(keys.publicKey)
  return { publicKey, secretKey: keys.secretKey, id: await digest(text('Serotine experimental v5 device', publicKey)) }
}
const certFields = ['uid','device','publicKey','epoch','issued','expires']
function certText(c) { return text('Serotine experimental v5 device certificate', ...certFields.map(k => c[k])) }
function checkCert(c, now) {
  if (!exact(c, [...certFields,'mlSignature','slhSignature']) || typeof c.uid !== 'string' || !/^s5:[0-9a-f]{128}$/.test(c.uid) || !validId(c.device) || !validTime(c.epoch) || !validTime(c.issued) || !validTime(c.expires) || c.expires <= c.issued || c.expires-c.issued > 30*DAY || c.issued > now || c.expires <= now) throw new TypeError('Invalid or expired device certificate')
  unhex(c.publicKey, 2592)
}
export async function certifyDevice(root, device, epoch, issued, expires) {
  const c = { uid: root.uid, device: device.id, publicKey: device.publicKey, epoch, issued, expires, mlSignature: '', slhSignature: '' }
  checkCert(c, issued)
  if (await identityUid(root.publicKeys) !== c.uid || await digest(text('Serotine experimental v5 device', c.publicKey)) !== c.device) throw new TypeError('Key commitment mismatch')
  const data = certText(c)
  return Object.freeze({ ...c, mlSignature: hex(ml.sign(data, root.mlSecret)), slhSignature: hex(slh.sign(data, root.slhSecret)) })
}
// The caller must look up account/device revocation and minimum epoch in an
// authoritative store on every operation. A certificate alone is not authorization.
export async function verifyDeviceCertificate(expectedUid, root, certificate, now = Date.now()) {
  // Immutable snapshot before asynchronous operations.
  const c = { ...certificate }, keys = { ...root }
  try {
    checkCert(c, now)
    if (c.uid !== expectedUid || await identityUid(keys) !== expectedUid || await digest(text('Serotine experimental v5 device', c.publicKey)) !== c.device) return false
    const data = certText(c)
    return ml.verify(unhex(c.mlSignature, 4627), data, unhex(keys.ml, 2592)) && slh.verify(unhex(c.slhSignature, 29792), data, unhex(keys.slh, 64))
  } catch { return false }
}
const proofFields = ['uid','device','epoch','action','timestamp','nonce','payloadHash']
function proofText(p) { return text('Serotine experimental v5 request', ...proofFields.map(k => p[k])) }
function checkProof(p, now) {
  if (!exact(p, [...proofFields, 'signature']) || typeof p.uid !== 'string' || !/^s5:[0-9a-f]{128}$/.test(p.uid) || !validId(p.device) || !validTime(p.epoch) || typeof p.action !== 'string' || !/^[a-z][a-z0-9:-]{0,63}$/.test(p.action) || !validTime(p.timestamp) || Math.abs(now-p.timestamp) > WINDOW || typeof p.nonce !== 'string' || !/^[0-9a-f]{64}$/.test(p.nonce) || !validId(p.payloadHash)) throw new TypeError('Invalid request proof')
}
export async function signRequest(device, certificate, action, canonicalPayload, timestamp = Date.now()) {
  if (!(canonicalPayload instanceof Uint8Array) || device.id !== certificate.device || device.publicKey !== certificate.publicKey) throw new TypeError('Invalid request input')
  const p = { uid: certificate.uid, device: device.id, epoch: certificate.epoch, action, timestamp, nonce: hex(crypto.getRandomValues(new Uint8Array(32))), payloadHash: await digest(Uint8Array.from(canonicalPayload)), signature: '' }
  checkProof(p, timestamp)
  return Object.freeze({ ...p, signature: hex(ml.sign(proofText(p), device.secretKey)) })
}
// Bind the action and exact payload bytes. Call ONLY with a previously verified
// certificate from trusted state; separately enforce current epoch/revocation,
// authorization and atomic nonce consumption. No network endpoint uses this.
export async function verifyRequest(certificate, proof, action, canonicalPayload, now = Date.now()) {
  const c = { ...certificate }, p = { ...proof }
  try {
    checkCert(c, now); checkProof(p, now)
    if (!(canonicalPayload instanceof Uint8Array) || p.uid !== c.uid || p.device !== c.device || p.epoch !== c.epoch || p.action !== action || p.payloadHash !== await digest(Uint8Array.from(canonicalPayload))) return false
    return ml.verify(unhex(p.signature, 4627), proofText(p), unhex(c.publicKey, 2592))
  } catch { return false }
}
