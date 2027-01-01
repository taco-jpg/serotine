import { rustClient } from "./rust-client"
import { arrayBufferToBase64, arrayBufferToHex, base64ToArrayBuffer, hexToArrayBuffer } from "./encoding"
import { PUBLIC_KEY_PATTERN } from "./protocol"

export const SUITE = "Serotine-v4/ML-KEM-1024-P384/HKDF-SHA512/A256KW/A256GCM/ML-DSA-87/ECDSA-P256"
export const encoder = new TextEncoder()
export const ecSignature = { name: "ECDSA", hash: "SHA-256" }

// Only these four fields ever leave the device during enrollment.
export interface PublicBundle {
  address: string
  kem: string
  verification: string
  binding: string
}

export function decode(value: unknown, length: number) {
  if (typeof value !== "string" || value.length !== 4 * Math.ceil(length / 3)) throw new Error("Invalid key or packet length.")
  const bytes = base64ToArrayBuffer(value)
  if (bytes.byteLength !== length || arrayBufferToBase64(bytes) !== value) throw new Error("Invalid key or packet encoding.")
  return new Uint8Array(bytes)
}

export function exactFields(value: unknown, fields: string[]): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
}

export function bundleText(bundle: Omit<PublicBundle, "binding">) {
  return encoder.encode(JSON.stringify([SUITE, "address binding", bundle.address, bundle.kem, bundle.verification]))
}

export async function bundleId(bundle: PublicBundle) {
  if (rustClient) return rustClient.authenticatedBundleId(JSON.stringify(bundle), bundle.address)
  // ECDSA signatures are randomized. Only key material belongs in the fingerprint.
  return arrayBufferToHex(await crypto.subtle.digest("SHA-512", bundleText(bundle)))
}

export async function verifyBundle(bundle: PublicBundle, address: string) {
  try {
    if (!exactFields(bundle, ["address", "kem", "verification", "binding"]) || typeof address !== "string"
      || !PUBLIC_KEY_PATTERN.test(address) || bundle.address !== address) return false
    if (rustClient) {
      rustClient.authenticatedBundleId(JSON.stringify(bundle), address)
      return true
    }
    decode(bundle.kem, 1665)
    decode(bundle.verification, 2592)
    const signature = decode(bundle.binding, 64)
    const key = await crypto.subtle.importKey("raw", hexToArrayBuffer(address), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
    return await crypto.subtle.verify(ecSignature, key, signature, bundleText(bundle))
  } catch { return false }
}
