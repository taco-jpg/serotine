import { rustClient } from "./rust-client"
import { ml_kem1024_p384 as kem } from "@noble/post-quantum/hybrid.js"
import { ml_dsa87 as dsa } from "@noble/post-quantum/ml-dsa.js"
import { arrayBufferToBase64 as encode, base64ToArrayBuffer, hexToArrayBuffer } from "./encoding"
import { bundleId, decode, ecSignature, encoder, exactFields, SUITE, verifyBundle, type PublicBundle } from "./pq-public"
import { deviceFor, pinKey, recipientKeys } from "./pq-peer"
import { MAX_PACKET_LENGTH, PUBLIC_KEY_PATTERN } from "./protocol"

type Slot = { encapsulation: string; wrapped: string }
interface Header {
  version: 4
  suite: typeof SUITE
  sender: PublicBundle
  recipient: string
  recipientId: string
  iv: string
  to: Slot
  sent: Slot
}
interface Packet extends Header { ciphertext: string; signature: string; pqSignature: string }

const aes = { name: "AES-GCM", length: 256 }
const invalid = () => new Error("Invalid or unauthenticated post-quantum packet.")
const text = (...values: unknown[]) => encoder.encode(JSON.stringify(values))
const context = (sender: string, recipient: string, senderId: string, recipientId: string, iv: string) =>
  [SUITE, 4, sender, recipient, senderId, recipientId, iv] as const
type Context = ReturnType<typeof context>

function associatedData(ctx: Context, header: Header) {
  return text("payload", ...ctx, header.sender.binding, header.to.encapsulation, header.to.wrapped, header.sent.encapsulation, header.sent.wrapped)
}

// One fresh content key, separately wrapped for the recipient and the sender's
// linked devices. Both slots require the full hybrid KEM, including self-chat.
async function wrappingKey(secret: Uint8Array<ArrayBuffer>, ctx: Context, role: string, encapsulation: string) {
  try {
    const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"])
    return await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-512", salt: decode(ctx[6], 12),
      info: await crypto.subtle.digest("SHA-512", text("key wrap", role, ...ctx, encapsulation)) }, material,
      { name: "AES-KW", length: 256 }, false, ["wrapKey", "unwrapKey"])
  } finally { secret.fill(0) }
}

async function wrap(key: CryptoKey, keys: PublicBundle, ctx: Context, role: "to" | "sent"): Promise<Slot> {
  const { cipherText, sharedSecret } = kem.encapsulate(decode(keys.kem, 1665))
  const encapsulation = encode(cipherText.buffer)
  const wrapping = await wrappingKey(sharedSecret, ctx, role, encapsulation)
  return { encapsulation, wrapped: encode(await crypto.subtle.wrapKey("raw", key, wrapping, "AES-KW")) }
}

function signatureText(aad: Uint8Array<ArrayBuffer>, ciphertext: string) {
  return text(SUITE, "signed packet", encode(aad.buffer), ciphertext)
}

const providers = Object.freeze({ kem, dsa, pinKey,
  decode: (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes) })

export async function seal(message: string, key: CryptoKey, peer: string) {
  const device = await deviceFor(key)
  const recipient = await recipientKeys(key, peer)
  if (rustClient) return rustClient.sealV4(providers, device, peer, recipient, encoder.encode(message))
  const recipientId = await bundleId(recipient)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ctx = context(device.bundle.address, peer, device.id, recipientId, encode(iv.buffer))
  const contentKey = await crypto.subtle.generateKey(aes, true, ["encrypt"])
  const header: Header = { version: 4, suite: SUITE, sender: device.bundle, recipient: peer, recipientId, iv: ctx[6],
    to: await wrap(contentKey, recipient, ctx, "to"), sent: await wrap(contentKey, device.bundle, ctx, "sent") }
  const additionalData = associatedData(ctx, header)
  const ciphertext = encode(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, contentKey, encoder.encode(message)))
  const signed = signatureText(additionalData, ciphertext)
  const signature = encode(await crypto.subtle.sign(ecSignature, device.signing, signed))
  const pqSignature = encode(dsa.sign(signed, device.dsaSecret).buffer)
  const packed = JSON.stringify({ ...header, ciphertext, signature, pqSignature } satisfies Packet)
  if (packed.length > MAX_PACKET_LENGTH) throw new Error("This encrypted packet is too large.")
  return packed
}

function parse(packed: string) {
  if (typeof packed !== "string" || packed.length > MAX_PACKET_LENGTH) throw invalid()
  const p = JSON.parse(packed) as Packet
  if (!exactFields(p, ["version", "suite", "sender", "recipient", "recipientId", "iv", "to", "sent", "ciphertext", "signature", "pqSignature"])
    || p.version !== 4 || p.suite !== SUITE || typeof p.recipient !== "string" || !PUBLIC_KEY_PATTERN.test(p.recipient)
    || typeof p.recipientId !== "string" || !/^[0-9a-f]{128}$/.test(p.recipientId)
    || typeof p.ciphertext !== "string" || p.ciphertext.length < 24 || JSON.stringify(p) !== packed) throw invalid()
  for (const slot of [p.to, p.sent]) {
    if (!exactFields(slot, ["encapsulation", "wrapped"])) throw invalid()
    decode(slot.encapsulation, 1665)
    decode(slot.wrapped, 40)
  }
  return p
}

async function inspectLegacy(p: Packet, owner: string, localId: string, peer: string, direction?: "incoming" | "outgoing") {
  const incoming = direction !== "outgoing" && p.recipient === owner && p.sender?.address === peer
  const outgoing = direction !== "incoming" && p.recipient === peer && p.sender?.address === owner
  if ((!incoming && !outgoing) || !await verifyBundle(p.sender, incoming ? peer : owner)) throw invalid()
  const senderId = await bundleId(p.sender)
  if ((incoming && p.recipientId !== localId) || (outgoing && senderId !== localId)) throw invalid()
  const ctx = context(p.sender.address, p.recipient, senderId, p.recipientId, p.iv)
  const additionalData = associatedData(ctx, p)
  const signed = signatureText(additionalData, p.ciphertext)
  const verifier = await crypto.subtle.importKey("raw", hexToArrayBuffer(p.sender.address), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
  if (!await crypto.subtle.verify(ecSignature, verifier, decode(p.signature, 64), signed)) throw invalid()
  return { signed, additionalData, senderId, role: incoming ? "to" as const : "sent" as const, peerId: incoming ? senderId : p.recipientId }
}

export async function openPacket(packed: string, key: CryptoKey, peer: string, direction?: "incoming" | "outgoing") {
  if (typeof packed !== "string" || packed.length > MAX_PACKET_LENGTH) throw invalid()
  const device = await deviceFor(key)
  if (rustClient) return rustClient.openV4(providers, device, peer, packed, direction)
  const owner = device.bundle.address
  const p = parse(packed)
  const { signed, additionalData, senderId, role, peerId } = await inspectLegacy(p, owner, device.id, peer, direction)
  if (!dsa.verify(decode(p.pqSignature, 4627), signed, decode(p.sender.verification, 2592))) throw invalid()

  const ctx = context(p.sender.address, p.recipient, senderId, p.recipientId, p.iv)
  const slot = p[role]
  const secret = kem.decapsulate(decode(slot.encapsulation, 1665), device.kemSecret)
  const wrapping = await wrappingKey(secret, ctx, role, slot.encapsulation)
  const contentKey = await crypto.subtle.unwrapKey("raw", decode(slot.wrapped, 40), wrapping, "AES-KW", aes, false, ["decrypt"])
  const ciphertext = base64ToArrayBuffer(p.ciphertext)
  if (encode(ciphertext) !== p.ciphertext) throw invalid()
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(p.iv, 12), additionalData, tagLength: 128 }, contentKey, ciphertext)
  if (owner !== peer) await pinKey(owner, peer, peerId)
  return new TextDecoder("utf-8", { fatal: true }).decode(plain)
}


// V5 only wraps per-device ratchet frames. A client lacking the selected
// Wasm exports may never route these through the message packet codec.
export async function protectV5Header(message: string, key: CryptoKey, peer: string) {
  if (!rustClient?.sealV5Header) throw invalid()
  return rustClient.sealV5Header(providers, await deviceFor(key), peer, await recipientKeys(key, peer), encoder.encode(message))
}

export async function unprotectV5Header(packed: string, key: CryptoKey, peer: string, direction: "incoming" | "outgoing") {
  if (!rustClient?.openV5Header || typeof packed !== "string" || packed.length > MAX_PACKET_LENGTH) throw invalid()
  return rustClient.openV5Header(providers, await deviceFor(key), peer, packed, direction)
}
