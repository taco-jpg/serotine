// Research only. Not imported by the application or an entire ratchet.
// Signal Double Ratchet rev. 4, sections 3.1 and 7.2 (KDF_CK).
// HMAC-SHA-256 with separate one-byte domains for message and next chain keys.
export async function deriveChainStep(chainKey) {
  if (!(chainKey instanceof Uint8Array) || chainKey.byteLength !== 32) {
    throw new TypeError('Expected a 32-byte chain key')
  }
  const copy = new Uint8Array(chainKey)
  try {
    const key = await globalThis.crypto.subtle.importKey(
      'raw', copy, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
    )
    const [message, next] = await Promise.all([
      globalThis.crypto.subtle.sign('HMAC', key, Uint8Array.of(1)),
      globalThis.crypto.subtle.sign('HMAC', key, Uint8Array.of(2)),
    ])
    return { messageKey: new Uint8Array(message), nextChainKey: new Uint8Array(next) }
  } finally {
    // Best-effort cleanup of our copy; JS does not guarantee secure erasure.
    copy.fill(0)
  }
}
