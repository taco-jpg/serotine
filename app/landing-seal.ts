/** The encryption behind the public page's examples. It is real, with two throwaway keys that are
 * made in this tab and never leave it. Nothing here is used by the messenger itself. */
export const MAX_SEAL_INPUT = 90
export const DEFAULT_SEAL_TEXT = "Surprise party, Saturday. Not a word to Dad."
const NONCE = 12, TAG = 16

export type Channel = {
  /** The two public keys, written as the messenger writes an address. */
  addresses: [string, string]
  /** What would travel: a nonce, the encrypted text and its seal. */
  seal(text: string): Promise<Uint8Array>
  /** What the other side reads, or null when anything was changed on the way. */
  open(packet: Uint8Array): Promise<string | null>
}

export async function createChannel(source: Crypto = globalThis.crypto): Promise<Channel> {
  const { subtle } = source, curve = { name: "ECDH", namedCurve: "P-256" }, aes = { name: "AES-GCM", length: 256 }
  const [you, mara] = await Promise.all([1, 2].map(() => subtle.generateKey(curve, false, ["deriveKey"]) as Promise<CryptoKeyPair>))
  const agree = (mine: CryptoKeyPair, theirs: CryptoKeyPair, use: KeyUsage) => subtle.deriveKey({ name: "ECDH", public: theirs.publicKey }, mine.privateKey, aes, false, [use])
  const [lock, unlock] = await Promise.all([agree(you, mara, "encrypt"), agree(mara, you, "decrypt")])
  const addresses = await Promise.all([you, mara].map(pair => address(pair, subtle))) as [string, string]
  return {
    addresses,
    async seal(text) {
      const iv = source.getRandomValues(new Uint8Array(NONCE))
      const body = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, lock, new TextEncoder().encode(text)))
      const packet = new Uint8Array(NONCE + body.length)
      packet.set(iv); packet.set(body, NONCE)
      return packet
    },
    async open(packet) {
      try { return new TextDecoder().decode(await subtle.decrypt({ name: "AES-GCM", iv: packet.slice(0, NONCE) }, unlock, packet.slice(NONCE))) } catch { return null }
    },
  }
}

const address = async (pair: CryptoKeyPair, subtle: SubtleCrypto) => toHex(new Uint8Array(await subtle.exportKey("raw", pair.publicKey))).replaceAll(" ", "")

/** A new address, made exactly as the messenger writes one: an uncompressed P-256 public key in hex. */
export async function createAddress(source: Crypto = globalThis.crypto): Promise<string> {
  return address(await source.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveKey"]) as CryptoKeyPair, source.subtle)
}

/** Stands in until the keys are ready, and for readers without JavaScript. As long as the real thing, and as unreadable. */
export function placeholderPacket(text: string): Uint8Array {
  const length = new TextEncoder().encode(text.slice(0, MAX_SEAL_INPUT)).length + NONCE + TAG
  let state = 0x811c9dc5
  for (const character of text) state = Math.imul(state ^ character.codePointAt(0)!, 0x01000193) >>> 0
  return Uint8Array.from({ length }, (_, index) => {
    state = Math.imul(state ^ (index + 0x9e37), 0x01000193) >>> 0
    state ^= state >>> 13
    return (state >>> 8) & 0xff
  })
}

export function toHex(packet: Uint8Array): string {
  return Array.from(packet, byte => byte.toString(16).padStart(2, "0")).join(" ")
}
