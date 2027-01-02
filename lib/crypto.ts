import { arrayBufferToHex, hexToArrayBuffer } from "./encoding"
import { attachKeys, exportPrivateSeed, newPrivateSeed, type DeviceJwk } from "./pq-peer"
export { arrayBufferToHex, hexToArrayBuffer, arrayBufferToBase64, base64ToArrayBuffer } from "./encoding"
import { seal, openPacket } from "./pq-envelope"
import { deviceFor, KeyStorageError } from "./pq-peer"
import { v5Required } from "./v5/vault"
import { migrating, v5Migration } from "./v5/witness"
import { sealV5, openV5 } from "./v5/packets"

export async function encryptForPeer(message: string, key: CryptoKey, peer: string, eventId?: string) {
  const owner = (await deviceFor(key)).bundle.address
  if (v5Required(owner)) return sealV5(message, key, peer, eventId)
  if (v5Migration && (await migrating(owner) || await migrating(peer))) {
    throw new KeyStorageError("Complete the v5 upgrade before sending.")
  }
  return seal(message, key, peer)
}
export async function decryptFromPeer(packed: string, key: CryptoKey, peer: string, direction?: "incoming" | "outgoing", eventId?: string) {
  if (v5Required((await deviceFor(key)).bundle.address)) return openV5(packed, key, peer, direction ?? "incoming", eventId)
  if (packed.startsWith('{"version":5,')) throw new KeyStorageError("Link this installation to your v5 account before synchronizing.")
  return openPacket(packed, key, peer, direction)
}

// Retain the original EC address. The two new seeds are independent of it.
export async function generateEncryptionKeyPair() {
  const pair = await globalThis.crypto.subtle.generateKey(
    {
      name: "ECDH",
      namedCurve: "P-256",
    },
    true,
    ["deriveKey", "deriveBits"],
  )
  await attachKeys(pair.privateKey, newPrivateSeed(), true)
  return pair
}

// Generate a new ECDSA key pair for signing
export async function generateSigningKeyPair() {
  return await globalThis.crypto.subtle.generateKey(
    {
      name: "ECDSA",
      namedCurve: "P-256",
    },
    true,
    ["sign", "verify"],
  )
}

// Export a key to JWK format (for storage)
export async function exportKey(key: CryptoKey) {
  const jwk: DeviceJwk = await globalThis.crypto.subtle.exportKey("jwk", key)
  const seed = exportPrivateSeed(key)
  if (seed) jwk.serotinePQ = seed
  return jwk
}

// Import a key from JWK format
export async function importKey(jwk: JsonWebKey, type: "encryption" | "signing", usage: "public" | "private") {
  const algorithm =
    type === "encryption" ? { name: "ECDH", namedCurve: "P-256" } : { name: "ECDSA", namedCurve: "P-256" }

  const usages: KeyUsage[] =
    type === "encryption"
      ? usage === "public"
        ? []
        : ["deriveKey", "deriveBits"]
      : usage === "public"
        ? ["verify"]
        : ["sign"]

  const { serotinePQ, ...ec } = jwk as DeviceJwk
  const key = await globalThis.crypto.subtle.importKey("jwk", ec, algorithm, true, usages)
  if (type === "encryption" && usage === "private" && serotinePQ !== undefined) await attachKeys(key, serotinePQ)
  return key
}

// Export public key to raw hex format (used as UID)
export async function exportPublicKeyToHex(key: CryptoKey) {
  const raw = await globalThis.crypto.subtle.exportKey("raw", key)
  return arrayBufferToHex(raw)
}

// Import public key from raw hex format
export async function importPublicKeyFromHex(hex: string, type: "encryption" | "signing") {
  const format = "raw"
  const algorithm = type === "encryption" ? { name: "ECDH", namedCurve: "P-256" } : { name: "ECDSA", namedCurve: "P-256" }
  const buffer = hexToArrayBuffer(hex)
  const usages: KeyUsage[] = type === "encryption" ? [] : ["verify"]
  return await globalThis.crypto.subtle.importKey(format, buffer, algorithm, true, usages)
}

// Sign a challenge string
export async function signChallenge(challenge: string, privateKey: CryptoKey): Promise<string> {
  const encoded = new TextEncoder().encode(challenge)
  const signature = await globalThis.crypto.subtle.sign(
    {
      name: "ECDSA",
      hash: { name: "SHA-256" },
    },
    privateKey,
    encoded
  )
  return arrayBufferToHex(signature)
}

// Verify a challenge signature
export async function verifySignature(challenge: string, signatureHex: string, publicKey: CryptoKey | string): Promise<boolean> {
  const key = typeof publicKey === "string" ? await importPublicKeyFromHex(publicKey, "signing") : publicKey
  const encoded = new TextEncoder().encode(challenge)
  const signature = hexToArrayBuffer(signatureHex)
  
  return await globalThis.crypto.subtle.verify(
    {
      name: "ECDSA",
      hash: { name: "SHA-256" },
    },
    key,
    signature,
    encoded
  )
}
