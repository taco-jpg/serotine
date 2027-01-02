import { verifyRequestProofResult } from "../request-auth"
import type { RequestProof } from "../protocol"
import { arrayBufferToHex } from "../encoding"

declare const __SEROTINE_V5_WITNESS_KEYS__: string[]
declare const __SEROTINE_V5_MIGRATION__: boolean
declare const __SEROTINE_V5_CANARY_HASHES__: string[]
export const v5Migration = typeof __SEROTINE_V5_MIGRATION__ !== "undefined" && __SEROTINE_V5_MIGRATION__
const canary = typeof __SEROTINE_V5_CANARY_HASHES__ === "undefined" ? [] : __SEROTINE_V5_CANARY_HASHES__
export async function migrating(address: string) {
  if (!v5Migration || !canary.length) return v5Migration
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(address))
  return canary.includes(arrayBufferToHex(digest))
}
export const keys = typeof __SEROTINE_V5_WITNESS_KEYS__ === "undefined" ? [] : __SEROTINE_V5_WITNESS_KEYS__
export const witnessed = keys.length > 0
export const localPreview = () => ["127.0.0.1", "[::1]", "localhost"].includes(location.hostname)

export async function verifyWitnesses(data: { address: string; revision: number; head: string; binding: string },
  proofs: unknown, trusted: readonly string[] = keys): Promise<boolean> {
  if (trusted.length < 2 || trusted.length > 8 || !Array.isArray(proofs) || proofs.length > 8) return false
  const verified = new Set<string>()
  for (const raw of proofs) {
    if (typeof raw !== "string" || raw.length > 1024) continue
    try {
      const proof: RequestProof = JSON.parse(raw)
      if (trusted.includes(proof.publicKey) && (await verifyRequestProofResult("v5:attest", data, proof)).valid) {
        verified.add(proof.publicKey)
      }
    } catch { /* Unusable receipts do not count. */ }
  }
  return verified.size > trusted.length / 2
}
