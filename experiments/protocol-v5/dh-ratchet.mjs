// Experimental P-384 Double Ratchet variant, based on Signal specification §3.
// Not Signal wire compatible, not the PQ ratchet, and not production-ready.
import { deriveChainStep } from './chain-kdf.mjs'
const enc = new TextEncoder(), H = 154, TAG = 16, MAX = 65536, SKIP = 128, LIMIT = 0xffffffff
const MAGIC = Uint8Array.of(83, 82, 5, 2)
const bytes = (x, n) => x instanceof Uint8Array && x.length === n
const hex = x => Array.from(x, b => b.toString(16).padStart(2, '0')).join('')
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const bad = () => new Error('Invalid experimental DH ratchet packet or state')
const cp = x => x && Uint8Array.from(x)
const subtle = globalThis.crypto.subtle
const ec = { name: 'ECDH', namedCurve: 'P-384' }
export async function generateRatchetKey() {
  const pair = await subtle.generateKey(ec, false, ['deriveBits'])
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(await subtle.exportKey('raw', pair.publicKey)) }
}
async function rootStep(root, own, remote) {
  if (!bytes(remote, 97) || remote[0] !== 4) throw bad()
  const pub = await subtle.importKey('raw', remote, ec, false, [])
  const dh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: pub }, own.privateKey, 384))
  try {
    const key = await subtle.importKey('raw', dh, 'HKDF', false, ['deriveBits'])
    const result = new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-512', salt: root, info: enc.encode('Serotine experimental v5 P384 root step') }, key, 512))
    try { return [result.slice(0, 32), result.slice(32)] } finally { result.fill(0) }
  } finally { dh.fill(0) }
}
function clone(s) {
  return { ...s, rk: cp(s.rk), ckS: cp(s.ckS), ckR: cp(s.ckR), skipped: new Map([...s.skipped].map(([k,v]) => [k,cp(v)])), retired: new Set(s.retired) }
}
function wipe(s) {
  s.rk?.fill(0); s.ckS?.fill(0); s.ckR?.fill(0)
  for (const v of s.skipped.values()) v.fill(0)
  s.skipped.clear()
}
async function skip(s, until) {
  if (until < s.nr || until-s.nr > SKIP || s.skipped.size+until-s.nr > SKIP || (!s.ckR && until !== s.nr)) throw bad()
  while (s.nr < until) {
    const { messageKey, nextChainKey } = await deriveChainStep(s.ckR)
    s.ckR.fill(0); s.ckR = nextChainKey
    s.skipped.set(hex(s.remote)+':'+s.nr++, messageKey)
  }
}
async function advanceRoot(s, remote) {
  if (s.remote) {
    if (s.retired.size >= 4096) throw bad() // re-establish rather than silently forget retired keys
    s.retired.add(hex(s.remote))
  }
  s.pn = s.ns; s.ns = 0; s.nr = 0; s.remote = cp(remote)
  const [r1,c1] = await rootStep(s.rk, s.own, remote)
  s.rk.fill(0); s.ckR?.fill(0); s.rk = r1; s.ckR = c1
  s.own = await generateRatchetKey()
  const [r2,c2] = await rootStep(s.rk, s.own, remote)
  s.rk.fill(0); s.ckS?.fill(0); s.rk = r2; s.ckS = c2
}
async function crypt(op, mk, h, payload) {
  const k = await subtle.importKey('raw', mk, 'AES-GCM', false, [op])
  return new Uint8Array(await subtle[op]({ name: 'AES-GCM', iv: h.subarray(142), additionalData: h, tagLength: 128 }, k, payload))
}
// Root and session ID MUST come from a reviewed authenticated handshake.
// Bob's initial key MUST be fresh and reserved for this session only.
// No export, persistence, cloning or reinitialization from an old root.
export async function createDhRatchet(root, sessionId, role, initial) {
  if (!bytes(root, 32) || !bytes(sessionId, 32) || !['initiator','responder'].includes(role)) throw bad()
  const id = cp(sessionId), dir = role === 'initiator' ? 0 : 1
  let state = { rk: cp(root), own: null, remote: null, ckS: null, ckR: null, ns: 0, nr: 0, pn: 0, skipped: new Map(), retired: new Set() }
  try {
    if (!dir) {
      state.own = await generateRatchetKey(); state.remote = cp(initial)
      const [rk, ck] = await rootStep(state.rk, state.own, state.remote)
      state.rk.fill(0); state.rk = rk; state.ckS = ck
    } else {
      if (!initial || !bytes(initial.publicKey,97) || initial.privateKey?.algorithm?.namedCurve !== 'P-384' || initial.privateKey.type !== 'private') throw bad()
      state.own = { privateKey: initial.privateKey, publicKey: cp(initial.publicKey) }
    }
  } catch (e) { wipe(state); throw e }
  let closed = false, tail = Promise.resolve()
  const serial = fn => { const r = tail.then(fn); tail = r.catch(() => {}); return r }
  const commit = s => { wipe(state); state = s }
  return Object.freeze({
    async seal(plaintext) {
      if (!(plaintext instanceof Uint8Array) || plaintext.length > MAX) throw bad()
      const plain = cp(plaintext)
      try { return await serial(async () => {
        if (closed || !state.ckS || state.ns >= LIMIT) throw bad()
        const s = clone(state), h = new Uint8Array(H)
        h.set(MAGIC); h[4] = dir; h.set(id,5); h.set(s.own.publicKey,37)
        const view = new DataView(h.buffer); view.setUint32(134,s.pn); view.setUint32(138,s.ns)
        h.set(globalThis.crypto.getRandomValues(new Uint8Array(12)),142)
        let mk, ok = false
        try {
          const step = await deriveChainStep(s.ckS); mk = step.messageKey; s.ckS.fill(0); s.ckS = step.nextChainKey; s.ns++
          const ct = await crypt('encrypt', mk, h, plain), out = new Uint8Array(H+ct.length)
          out.set(h); out.set(ct,H); commit(s); ok = true; return out
        } finally { mk?.fill(0); if (!ok) wipe(s) }
      }) } finally { plain.fill(0) }
    },
    async open(packet) {
      if (!(packet instanceof Uint8Array) || packet.length < H+TAG || packet.length > H+TAG+MAX) throw bad()
      const copy = cp(packet)
      return serial(async () => {
        const h = copy.subarray(0,H), remote = h.subarray(37,134), view = new DataView(h.buffer,h.byteOffset,H)
        if (closed || !same(h.subarray(0,4),MAGIC) || h[4] !== 1-dir || !same(h.subarray(5,37),id) || remote[0] !== 4) throw bad()
        const pn = view.getUint32(134), n = view.getUint32(138), rid = hex(remote), keyId = rid+':'+n
        if (n >= LIMIT) throw bad()
        const s = clone(state); let mk, ok = false
        try {
          if (s.skipped.has(keyId)) { mk = s.skipped.get(keyId); s.skipped.delete(keyId) }
          else {
            if (!s.remote || !same(s.remote,remote)) {
              if (s.retired.has(rid)) throw bad()
              await skip(s,pn); await advanceRoot(s,remote)
            }
            await skip(s,n)
            const step = await deriveChainStep(s.ckR); mk = step.messageKey; s.ckR.fill(0); s.ckR = step.nextChainKey; s.nr++
          }
          const plain = await crypt('decrypt',mk,h,copy.subarray(H)); commit(s); ok = true; return plain
        } finally { mk?.fill(0); if (!ok) wipe(s) }
      })
    },
    async destroy() { await serial(() => { closed = true; wipe(state); state.own = null; state.remote = null }) },
  })
}
