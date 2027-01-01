import { rustClient } from "./rust-client"
import { ml_kem1024_p384 as kem } from "@noble/post-quantum/hybrid.js"
import { ml_dsa87 as dsa } from "@noble/post-quantum/ml-dsa.js"
import { arrayBufferToBase64 as encode, base64ToArrayBuffer, hexToArrayBuffer } from "./encoding"
import { bundleId, decode, ecSignature, encoder, exactFields, SUITE, verifyBundle, type PublicBundle } from "./pq-public"
import { deviceFor, pinKey, recipientKeys } from "./pq-peer"
import { MAX_PACKET_LENGTH, PUBLIC_KEY_PATTERN } from "./protocol"

const HEADER_SUITE = "Serotine-v5/protected-ratchet-header/1"
type Slot = { encapsulation: string; wrapped: string }
interface Header {
  version: 4 | 5
  suite: typeof SUITE | typeof HEADER_SUITE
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
const context = (sender: string, recipient: string, senderId: string, recipientId: string, iv: string, v5: boolean) =>
  [v5 ? HEADER_SUITE : SUITE, v5 ? 5 : 4, sender, recipient, senderId, recipientId, iv] as const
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
      info: rustClient && ctx[1] === 4
        ? decode(rustClient.wrapInfo(ctx[2], ctx[3], ctx[4], ctx[5], ctx[6], role, encapsulation), 64)
        : await crypto.subtle.digest("SHA-512", text("key wrap", role, ...ctx, encapsulation)) }, material,
      { name: "AES-KW", length: 256 }, false, ["wrapKey", "unwrapKey"])
  } finally { secret.fill(0) }
}

async function wrap(key: CryptoKey, keys: PublicBundle, ctx: Context, role: "to" | "sent"): Promise<Slot> {
  const { cipherText, sharedSecret } = kem.encapsulate(decode(keys.kem, 1665))
  const encapsulation = encode(cipherText.buffer)
  const wrapping = await wrappingKey(sharedSecret, ctx, role, encapsulation)
  return { encapsulation, wrapped: encode(await crypto.subtle.wrapKey("raw", key, wrapping, "AES-KW")) }
}

function signatureText(aad: Uint8Array<ArrayBuffer>, ciphertext: string, v5: boolean) {
  return text(v5 ? HEADER_SUITE : SUITE, "signed packet", encode(aad.buffer), ciphertext)
}

export const seal = (message: string, key: CryptoKey, peer: string) => encrypt(message, key, peer, false)
// The v5 wrapper carries only per-device ratchet ciphertexts. It cannot recover
// any message body by itself, even with both long-lived account keys.
export const protectV5Header = (message: string, key: CryptoKey, peer: string) => encrypt(message, key, peer, true)
async function encrypt(message: string, key: CryptoKey, peer: string, v5: boolean) {
  const device = await deviceFor(key)
  const recipient = await recipientKeys(key, peer)
  const recipientId = await bundleId(recipient)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ctx = context(device.bundle.address, peer, device.id, recipientId, encode(iv.buffer), v5)
  const contentKey = await crypto.subtle.generateKey(aes, true, ["encrypt"])
  const header: Header = { version: v5 ? 5 : 4, suite: v5 ? HEADER_SUITE : SUITE, sender: device.bundle, recipient: peer, recipientId, iv: ctx[6],
    to: await wrap(contentKey, recipient, ctx, "to"), sent: await wrap(contentKey, device.bundle, ctx, "sent") }
  const additionalData = rustClient && !v5
    ? new Uint8Array(base64ToArrayBuffer(rustClient.headerAad(JSON.stringify(header))))
    : associatedData(ctx, header)
  const ciphertext = encode(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, contentKey, encoder.encode(message)))
  const signed = rustClient && !v5
    ? encoder.encode(rustClient.packetSigningText(JSON.stringify(header), ciphertext))
    : signatureText(additionalData, ciphertext, v5)
  const signature = encode(await crypto.subtle.sign(ecSignature, device.signing, signed))
  const pqSignature = encode(dsa.sign(signed, device.dsaSecret).buffer)
  const packed = JSON.stringify({ ...header, ciphertext, signature, pqSignature } satisfies Packet)
  if (packed.length > MAX_PACKET_LENGTH) throw new Error("This encrypted packet is too large.")
  return packed
}

function parse(packed: string, v5: boolean) {
  if (typeof packed !== "string" || packed.length > MAX_PACKET_LENGTH) throw invalid()
  const p = JSON.parse(packed) as Packet
  if (!exactFields(p, ["version", "suite", "sender", "recipient", "recipientId", "iv", "to", "sent", "ciphertext", "signature", "pqSignature"])
    || p.version !== (v5 ? 5 : 4) || p.suite !== (v5 ? HEADER_SUITE : SUITE) || typeof p.recipient !== "string" || !PUBLIC_KEY_PATTERN.test(p.recipient)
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
  const ctx = context(p.sender.address, p.recipient, senderId, p.recipientId, p.iv, p.version === 5)
  const additionalData = associatedData(ctx, p)
  const signed = signatureText(additionalData, p.ciphertext, p.version === 5)
  const verifier = await crypto.subtle.importKey("raw", hexToArrayBuffer(p.sender.address), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
  if (!await crypto.subtle.verify(ecSignature, verifier, decode(p.signature, 64), signed)) throw invalid()
  return { signed, additionalData, senderId, role: incoming ? "to" as const : "sent" as const, peerId: incoming ? senderId : p.recipientId }
}

function inspectRust(core: NonNullable<typeof rustClient>, packed: string, owner: string, localId: string, peer: string, direction?: "incoming" | "outgoing") {
  try {
    const meta: { signedText: string; aadBase64: string; senderId: string; role: "to" | "sent"; peerId: string } =
      JSON.parse(core.inspectClassicalPacket(packed, owner, localId, peer, direction))
    return { ...meta, signed: encoder.encode(meta.signedText), additionalData: new Uint8Array(base64ToArrayBuffer(meta.aadBase64)) }
  } catch { throw invalid() }
}

type Direction = "incoming" | "outgoing"
export const openPacket = (packed: string, key: CryptoKey, peer: string, direction?: Direction) => decrypt(packed, key, peer, false, direction)
export const unprotectV5Header = (packed: string, key: CryptoKey, peer: string, direction: Direction) => decrypt(packed, key, peer, true, direction)
async function decrypt(packed: string, key: CryptoKey, peer: string, v5: boolean, direction?: Direction) {
  if (typeof packed !== "string" || packed.length > MAX_PACKET_LENGTH) throw invalid()
  const device = await deviceFor(key)
  const owner = device.bundle.address
  const checked = !v5 && rustClient ? inspectRust(rustClient, packed, owner, device.id, peer, direction) : undefined
  const p: Packet = checked ? JSON.parse(packed) : parse(packed, v5)
  const { signed, additionalData, senderId, role, peerId } = checked ?? await inspectLegacy(p, owner, device.id, peer, direction)
  // Neither verifier authenticates a packet alone. Never retry an invalid
  // Rust result through the legacy path or decapsulate before both pass.
  if (!dsa.verify(decode(p.pqSignature, 4627), signed, decode(p.sender.verification, 2592))) throw invalid()

  const ctx = context(p.sender.address, p.recipient, senderId, p.recipientId, p.iv, p.version === 5)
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
