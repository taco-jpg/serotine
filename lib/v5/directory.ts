import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js"
import { apiFetch } from "../../native/shared/transport"
import { arrayBufferToBase64 as b64, arrayBufferToHex as hex } from "../encoding"
import { deviceFor, recipientKeys, PeerKeyError } from "../pq-peer"
import { localPreview, witnessed, verifyWitnesses, v5Migration } from "./witness"
import { bundleId, encoder, ecSignature } from "../pq-public"
import { createRequestProof } from "../request-auth"
import { rustClient } from "../rust-client"
import { PUBLIC_KEY_PATTERN } from "../protocol"

export const EMPTY = "0".repeat(64)
export const bytes = (value: unknown) => encoder.encode(JSON.stringify(value))
export const hash = async (value: Uint8Array<ArrayBuffer>) => hex(await crypto.subtle.digest("SHA-256", value))
export function requireV5(condition: unknown, message = "Invalid v5 proof."): asserts condition {
  if (!condition) throw new PeerKeyError(message)
}
export type Signature = { signature: string; pqSignature: string }
type Change = Signature & { revision: number; previous: string; device: string; identity: string; op: "add" | "revoke" }
export type Offer = Signature & { id: number; bundle: string; expires: number }
export type Checkpoint = { revision: number; head: string }
export type Roster = Checkpoint & { devices: Map<string, string>; changes: Change[] }
export type Pins = Record<string, Checkpoint>

export async function request<T>(key: CryptoKey, action: string, data: object): Promise<T> {
  const owner = (await deviceFor(key)).bundle.address
  const proof = await createRequestProof("v5:" + action, data, await crypto.subtle.exportKey("jwk", key), owner)
  const response = await apiFetch("/api/relay", {
    method: "POST", credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error",
    referrerPolicy: "strict-origin", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ version: 2, action: "v5:" + action, data, proof }), signal: AbortSignal.timeout(15_000),
  })
  requireV5(response.headers.get("content-type")?.startsWith("application/json"), "The relay lacks v5 support.")
  const result = await response.json()
  requireV5(response.ok && result?.success === true, typeof result?.error === "string" ? result.error.slice(0, 300) : "V5 relay unavailable.")
  return result as T
}

async function sign(key: CryptoKey, fields: unknown[]): Promise<Signature> {
  const local = await deviceFor(key), data = bytes(fields)
  return { signature: hex(await crypto.subtle.sign(ecSignature, local.signing, data)),
    pqSignature: b64(ml_dsa87.sign(data, local.dsaSecret).buffer) }
}
const changeText = (owner: string, d: Omit<Change, keyof Signature>) =>
  ["Serotine-V5-Directory", owner, d.revision, d.previous, d.op, d.device, d.identity]
const keyText = (owner: string, device: string, k: Omit<Offer, keyof Signature>) =>
  ["Serotine-V5-Prekey", owner, device, k.id, k.expires, k.bundle]

export async function directory(key: CryptoKey, address: string, pins: Pins, management = false, joining = false): Promise<Roster> {
  requireV5(PUBLIC_KEY_PATTERN.test(address))
  requireV5(witnessed || localPreview(), "This preview needs pinned directory witnesses outside localhost.")
  const { changes, witnesses } = await request<{ changes: string[]; witnesses: string[] }>(key, "directory", { address })
  requireV5(rustClient?.directoryV5)
  requireV5(Array.isArray(changes) && changes.length <= 64, "Device directory rolled back.")
  const keys = changes.length ? await recipientKeys(key, address) : undefined
  let verified: Omit<Roster, "devices"> & { devices: Record<string, string> }
  try {
    verified = JSON.parse(rustClient.directoryV5(address, keys?.verification ?? "",
      JSON.stringify({ changes, pin: pins[address] })))
  } catch (error) {
    throw new PeerKeyError(typeof error === "string" ? error : "Invalid v5 proof.")
  }
  const { head, revision } = verified
  // A new head is allowed to be registered before observers see it. Message
  // traffic requires fresh receipts for the head and the complete key binding.
  if (!management && witnessed && (revision || joining)) {
    const binding = await bundleId(keys ?? await recipientKeys(key, address))
    const checkpoint = { address, revision, head, binding }
    let proofs = witnesses
    // A quiet address might have no fresh observations. Wait for the pinned
    // operators, never accepting receipts for a different history.
    for (let attempt = 0; !await verifyWitnesses(checkpoint, proofs); attempt++) {
      requireV5(v5Migration && attempt < 12,
        "Waiting for independent witnesses to confirm the current device list. Please retry.")
      await new Promise(resolve => setTimeout(resolve, 1500))
      const updated = await request<{ changes: string[]; witnesses: string[] }>(key, "directory", { address })
      requireV5(JSON.stringify(updated.changes) === JSON.stringify(changes), "Device list changed. Please retry.")
      proofs = updated.witnesses
    }
  }
  if (revision) pins[address] = { head, revision }
  return { devices: new Map(Object.entries(verified.devices)), changes: verified.changes, head, revision }
}

export async function changeDevice(key: CryptoKey, roster: Roster, op: Change["op"], device: string, identity: string) {
  const owner = (await deviceFor(key)).bundle.address
  const entry = { op, device, identity, previous: roster.head, revision: roster.revision + 1 }
  const fields = changeText(owner, entry)
  const result = await request<{ head: string }>(key, "change", { ...entry, ...await sign(key, fields) })
  requireV5(result.head === await hash(bytes(fields)))
  return { head: result.head, revision: entry.revision }
}
export async function certify(key: CryptoKey, device: string, id: number, bundle: string): Promise<Offer> {
  const owner = (await deviceFor(key)).bundle.address
  const entry = { id, bundle, expires: Date.now() + 7 * 86_400_000 }
  return { ...entry, ...await sign(key, keyText(owner, device, entry)) }
}
export async function claim(key: CryptoKey, device: string, address: string, target: string, identity: string) {
  const result = await request<{ key: string }>(key, "claim", { device, address, target })
  requireV5(rustClient?.offerV5 && typeof result.key === "string" && result.key.length < 10_000)
  const keys = await recipientKeys(key, address)
  try {
    const offer: Offer = JSON.parse(rustClient.offerV5(address, keys.verification, target, result.key, Date.now()))
    return { ...offer, identity }
  } catch { throw new PeerKeyError("Invalid v5 proof.") }
}
