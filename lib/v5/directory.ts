import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js"
import { apiFetch } from "../../native/shared/transport"
import { getNativeBridge } from "../../native/shared/bridge"
import { arrayBufferToBase64 as b64, arrayBufferToHex as hex, hexToArrayBuffer } from "../encoding"
import { deviceFor, recipientKeys, PeerKeyError } from "../pq-peer"
import { localPreview, witnessed, verifyWitnesses, v5Migration } from "./witness"
import { bundleId, decode, encoder, ecSignature, exactFields } from "../pq-public"
import { createRequestProof } from "../request-auth"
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
  return sendRequest(key, action, data, 0)
}

async function sendRequest<T>(key: CryptoKey, action: string, data: object, attempt: number): Promise<T> {
  const owner = (await deviceFor(key)).bundle.address
  const proof = await createRequestProof("v5:" + action, data, await crypto.subtle.exportKey("jwk", key), owner)
  const response = await apiFetch("/api/relay", {
    method: "POST", credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error",
    referrerPolicy: "strict-origin", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ version: 2, action: "v5:" + action, data, proof }), signal: AbortSignal.timeout(15_000),
  })
  // A gateway can lose the reply after a commit. Only retry identical
  // idempotent operations, with a new signed proof for every HTTP attempt.
  // A prekey claim consumes a slot and must never be repeated here.
  if ([502, 503, 504].includes(response.status) && !response.headers.get("content-type")?.startsWith("application/json")) {
    await response.body?.cancel()
    if (v5Migration && !getNativeBridge() && attempt < 2 &&
      ["prepare", "directory", "status", "anchor", "publish", "change"].includes(action)) {
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1) ** 2))
      return sendRequest(key, action, data, attempt + 1)
    }
    throw new PeerKeyError("The relay is temporarily unavailable. Keep this browser data and retry.")
  }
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
async function verify(key: CryptoKey, address: string, fields: unknown[], sig: Signature) {
  const keys = await recipientKeys(key, address), data = bytes(fields)
  const ec = await crypto.subtle.importKey("raw", hexToArrayBuffer(address), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
  requireV5(/^[0-9a-f]{128}$/.test(sig.signature) && await crypto.subtle.verify(ecSignature, ec, hexToArrayBuffer(sig.signature), data)
    && ml_dsa87.verify(decode(sig.pqSignature, 4627), data, decode(keys.verification, 2592)))
}
const changeText = (owner: string, d: Omit<Change, keyof Signature>) =>
  ["Serotine-V5-Directory", owner, d.revision, d.previous, d.op, d.device, d.identity]
const keyText = (owner: string, device: string, k: Omit<Offer, keyof Signature>) =>
  ["Serotine-V5-Prekey", owner, device, k.id, k.expires, k.bundle]

export async function directory(key: CryptoKey, address: string, pins: Pins, management = false, joining = false): Promise<Roster> {
  requireV5(PUBLIC_KEY_PATTERN.test(address))
  requireV5(witnessed || localPreview(), "This preview needs pinned directory witnesses outside localhost.")
  const { changes, witnesses } = await request<{ changes: string[]; witnesses: string[] }>(key, "directory", { address })
  const pin = pins[address]
  requireV5(Array.isArray(changes) && changes.length <= 64 && changes.length >= (pin?.revision ?? 0), "Device directory rolled back.")
  const devices = new Map<string, string>(), seen = new Set<string>(), history: Change[] = []
  let head = EMPTY, revision = 0
  for (const raw of changes) {
    requireV5(typeof raw === "string" && raw.length < 8192)
    const d: Change = JSON.parse(raw)
    requireV5(exactFields(d, ["revision", "previous", "op", "device", "identity", "signature", "pqSignature"])
      && d.revision === ++revision && d.previous === head && d.device === await hash(decode(d.identity, 33)))
    const fields = changeText(address, d)
    await verify(key, address, fields, d)
    head = await hash(bytes(fields))
    if (pin?.revision === revision) requireV5(head === pin.head, "Conflicting signed device history.")
    if (d.op === "add") {
      requireV5(!seen.has(d.device) && devices.size < 4)
      seen.add(d.device)
      devices.set(d.device, d.identity)
    } else {
      requireV5(d.op === "revoke" && devices.get(d.device) === d.identity)
      devices.delete(d.device)
    }
    history.push(d)
  }
  // A new head is allowed to be registered before observers see it. Message
  // traffic requires fresh receipts for the head and the complete key binding.
  if (!management && witnessed && (revision || joining)) {
    const binding = await bundleId(await recipientKeys(key, address))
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
  return { devices, changes: history, head, revision }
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
  requireV5(typeof result.key === "string" && result.key.length < 10_000)
  const offer: Offer = JSON.parse(result.key)
  requireV5(exactFields(offer, ["id", "expires", "bundle", "signature", "pqSignature"])
    && Number.isSafeInteger(offer.id) && offer.id > 0 && Number.isSafeInteger(offer.expires)
    && offer.expires > Date.now() && offer.expires <= Date.now() + 7 * 86_400_000 + 60_000)
  decode(offer.bundle, 1763)
  await verify(key, address, keyText(address, target, offer), offer)
  return { ...offer, identity }
}
