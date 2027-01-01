// Experimental symmetric session component. NOT a Triple Ratchet or handshake.
import { deriveChainStep } from './chain-kdf.mjs'
const MAGIC = Uint8Array.of(0x53, 0x52, 5, 1)
const HEADER = 53, TAG = 16, MAX = 65536, SKIP = 128, LIMIT = 0xffffffff
const enc = new TextEncoder()
const bytes = (x, n) => x instanceof Uint8Array && x.length === n
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const fail = () => new Error('Invalid experimental session packet')

// root and sessionId MUST originate in an independently authenticated, fresh
// handshake. Never instantiate a second sender from the same root/sessionId.
// No persistence, cross-tab coordination, PQ refresh or device linking yet.
export async function createSessionChain(root, sessionId, role) {
  if (!bytes(root, 32) || !bytes(sessionId, 32) || !['initiator', 'responder'].includes(role)) throw new TypeError('Invalid session input')
  const id = Uint8Array.from(sessionId), seed = Uint8Array.from(root), { subtle } = globalThis.crypto
  let chain
  try {
    const key = await subtle.importKey('raw', seed, 'HKDF', false, ['deriveBits'])
    chain = await Promise.all([0, 1].map(async direction => new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-512', salt: id, info: enc.encode('Serotine experimental v5 chain direction ' + direction) }, key, 256))))
  } finally { seed.fill(0) }
  const dir = role === 'initiator' ? 0 : 1
  let send = chain[dir], recv = chain[1-dir], sn = 0, rn = 0, closed = false, tail = Promise.resolve()
  const skipped = new Map()
  function serial(fn) {
    const result = tail.then(fn)
    tail = result.catch(() => {})
    return result
  }
  function header(direction, count) {
    const h = new Uint8Array(HEADER)
    h.set(MAGIC); h[4] = direction; h.set(id, 5)
    new DataView(h.buffer).setUint32(37, count)
    h.set(globalThis.crypto.getRandomValues(new Uint8Array(12)), 41)
    return h
  }
  async function crypt(op, mk, h, input) {
    const key = await subtle.importKey('raw', mk, 'AES-GCM', false, [op])
    return new Uint8Array(await subtle[op]({ name: 'AES-GCM', iv: h.subarray(41), additionalData: h, tagLength: 128 }, key, input))
  }
  return Object.freeze({
    async seal(plain) {
      if (!(plain instanceof Uint8Array) || plain.length > MAX) throw fail()
      const copy = Uint8Array.from(plain)
      try { return await serial(async () => {
        if (closed || sn >= LIMIT) throw fail()
        const h = header(dir, sn), { messageKey, nextChainKey } = await deriveChainStep(send)
        try {
          const ct = await crypt('encrypt', messageKey, h, copy)
          const out = new Uint8Array(HEADER + ct.length); out.set(h); out.set(ct, HEADER)
          send.fill(0); send = nextChainKey; sn++
          return out
        } catch (err) { nextChainKey.fill(0); throw err }
        finally { messageKey.fill(0) }
      }) } finally { copy.fill(0) }
    },
    async open(packet) {
      if (!(packet instanceof Uint8Array) || packet.length < HEADER + TAG || packet.length > HEADER + TAG + MAX) throw fail()
      const copy = Uint8Array.from(packet)
      return serial(async () => {
        const h = copy.subarray(0, HEADER), ct = copy.subarray(HEADER)
        if (closed || !same(h.subarray(0, 4), MAGIC) || h[4] !== 1-dir || !same(h.subarray(5, 37), id)) throw fail()
        const count = new DataView(h.buffer, h.byteOffset, HEADER).getUint32(37)
        if (count >= LIMIT) throw fail()
        if (count < rn) {
          const key = skipped.get(count)
          if (!key) throw fail()
          const plain = await crypt('decrypt', key, h, ct)
          skipped.delete(count); key.fill(0)
          return plain
        }
        const gap = count - rn
        if (gap > SKIP || skipped.size + gap > SKIP) throw fail()
        let trial = recv.slice(), target, committed = false
        const pending = new Map()
        try {
          for (let n = rn; n <= count; n++) {
            const { messageKey, nextChainKey } = await deriveChainStep(trial)
            trial.fill(0); trial = nextChainKey
            if (n === count) target = messageKey; else pending.set(n, messageKey)
          }
          const plain = await crypt('decrypt', target, h, ct)
          // Advance only after successful authentication. No state changes on forgery.
          recv.fill(0); recv = trial; rn = count + 1
          for (const [n, key] of pending) skipped.set(n, key)
          committed = true
          return plain
        } finally {
          target?.fill(0)
          if (!committed) { trial.fill(0); for (const key of pending.values()) key.fill(0) }
        }
      })
    },
    async destroy() { await serial(() => {
      closed = true; send.fill(0); recv.fill(0)
      for (const key of skipped.values()) key.fill(0)
      skipped.clear()
    }) },
  })
}
