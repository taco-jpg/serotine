import { rustClient } from "./rust-client"
import { PEER_ONLY } from "./peer-mode"
import { ml_kem1024_p384 as kem } from "@noble/post-quantum/hybrid.js"
import { ml_dsa87 as dsa } from "@noble/post-quantum/ml-dsa.js"
import { arrayBufferToBase64, arrayBufferToHex } from "./encoding"
import { flushNativeStorage } from "./native-persistence"
import { bundleId, bundleText, decode, ecSignature, verifyBundle, type PublicBundle } from "./pq-public"
import { PUBLIC_KEY_PATTERN } from "./protocol"
import { createRequestProof } from "./request-auth"
import { publishPeerKey, readPeerKey } from "./relay-client"

export type DeviceJwk = JsonWebKey & { serotinePQ?: string }
export class PeerKeyError extends Error {}
export class KeyStorageError extends Error {}

// Independent 32-byte keygen seeds. Never reconstruct either from the EC scalar.
// Only the private JWK extension is persisted, including in encrypted backups.
export function newPrivateSeed() {
  return arrayBufferToBase64(crypto.getRandomValues(new Uint8Array(64)).buffer)
}

async function expand(key: CryptoKey, seed: string) {
  if (rustClient) return rustClient.expandV4(key, decode(seed, 64), kem, dsa)
  const jwk = await crypto.subtle.exportKey("jwk", key)
  const signing = await crypto.subtle.importKey("jwk", { ...jwk, key_ops: ["sign"] },
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
  const publicKey = await crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"])
  const address = arrayBufferToHex(await crypto.subtle.exportKey("raw", publicKey))
  const bytes = decode(seed, 64)
  try {
    const encryption = kem.keygen(bytes.slice(0, 32))
    const authentication = dsa.keygen(bytes.subarray(32))
    const keys = { address, kem: arrayBufferToBase64(encryption.publicKey.buffer),
      verification: arrayBufferToBase64(authentication.publicKey.buffer) }
    const binding = arrayBufferToBase64(await crypto.subtle.sign(ecSignature, signing, bundleText(keys)))
    const bundle = Object.freeze({ ...keys, binding })
    return { bundle, id: await bundleId(bundle), signing, kemSecret: encryption.secretKey, dsaSecret: authentication.secretKey }
  } finally { bytes.fill(0) }
}

type Device = Awaited<ReturnType<typeof expand>>
const privateKeys = new WeakMap<CryptoKey, { seed: string; device?: Promise<Device>; enrollment?: Promise<void>; enrolled?: boolean }>()
// Locally generated public keys are already authenticated. Do not populate this
// cache from imported backups, unverified directory responses or inbound data.
const localKeys = new Map<string, PublicBundle>()

export async function attachKeys(key: CryptoKey, seed: string, generated = false) {
  decode(seed, 64).fill(0)
  privateKeys.set(key, { seed })
  if (generated) {
    const { bundle } = await deviceFor(key)
    localKeys.set(bundle.address, bundle)
  }
}

export function exportPrivateSeed(key: CryptoKey) { return privateKeys.get(key)?.seed }

function material(key: CryptoKey) {
  const entry = privateKeys.get(key)
  if (!entry) throw new PeerKeyError("Missing post-quantum keys. Restore a fresh backup from your upgraded device.")
  return entry
}

export function deviceFor(key: CryptoKey) {
  const entry = material(key)
  return entry.device ??= expand(key, entry.seed)
}

function pinName(owner: string, peer: string) { return `serotine_pq_pin:${owner}:${peer}` }

const processPins = new Map<string, string>()

export async function pinKey(owner: string, peer: string, id: string) {
  const name = pinName(owner, peer)
  const persist = async () => {
    // Headless clients have process-lifetime pins. Browser clients fail closed
    // if their durable store is unavailable, including in private browsing.
    const headless = typeof window === "undefined"
    const prior = headless ? (processPins.get(name) ?? null) : localStorage.getItem(name)
    if (prior !== null && prior !== id) throw new PeerKeyError("Post-quantum key changed. Verify this address and fingerprint independently before continuing.")
    if (prior === null) {
      if (headless) { processPins.set(name, id); return }
      localStorage.setItem(name, id)
      if (localStorage.getItem(name) !== id) throw new Error("Could not persist fingerprint.")
      await flushNativeStorage()
    }
  }
  try {
    if (typeof navigator !== "undefined" && navigator.locks) await navigator.locks.request(name, persist)
    else await persist()
  } catch (error) {
    if (error instanceof PeerKeyError) throw error
    throw new KeyStorageError("The key fingerprint could not be saved. Allow browser storage and retry.")
  }
}

export async function checkLocalIdentity(address: string, key: CryptoKey) {
  const prior = localStorage.getItem(pinName(address, address))
  if (prior && (await deviceFor(key)).id !== prior) {
    throw new PeerKeyError("This backup has different post-quantum keys. Use a backup from the device that upgraded first.")
  }
}

// Deduplicate in-flight attempts; a user-requested check can repeat a completed
// enrollment with exactly the same keys and a fresh signed request.
export async function enrollDevice(key: CryptoKey, refresh = false) {
  if (PEER_ONLY) throw new PeerKeyError("This edition exchanges public keys directly with the contact.")
  const entry = material(key)
  if (entry.enrollment) return entry.enrollment
  if (entry.enrolled && !refresh) return
  entry.enrolled = false
  const attempt = (async () => {
    const { bundle, id } = await deviceFor(key)
    // Never publish keys known locally to disagree with an earlier enrollment,
    // even if the directory is missing its row. Do not create a new pin until
    // the server has accepted the immutable binding.
    const name = pinName(bundle.address, bundle.address)
    const prior = typeof window === "undefined" ? processPins.get(name) : localStorage.getItem(name)
    if (prior && prior !== id) throw new PeerKeyError("This address already has different post-quantum keys. Restore a fresh backup from the device that upgraded first.")
    const proof = await createRequestProof("keys:publish", bundle, await crypto.subtle.exportKey("jwk", key), bundle.address)
    const result = await publishPeerKey(bundle, proof)
    if (!result.success) throw new PeerKeyError(result.error)
    await pinKey(bundle.address, bundle.address, id)
    entry.enrolled = true
  })()
  entry.enrollment = attempt
  try { await attempt } finally { entry.enrollment = undefined }
}

/** Confirm the relay can return this device's authenticated binding, not just
 * that a local fingerprint exists. No new seed or address is generated; the
 * existing binding must agree with any previously saved fingerprint. */
export async function confirmDeviceEnrollment(key: CryptoKey) {
  await enrollDevice(key, true)
  const { bundle, id } = await deviceFor(key)
  const data = { address: bundle.address }
  const proof = await createRequestProof("keys:read", data, await crypto.subtle.exportKey("jwk", key), bundle.address)
  const result = await readPeerKey(data, proof)
  if (!result.success) throw new PeerKeyError(result.error)
  if (!result.bundle) throw new PeerKeyError("The relay did not return your registered keys. Check the relay connection and deployment before retrying.")
  if (!await verifyBundle(result.bundle, bundle.address) || await bundleId(result.bundle) !== id) {
    throw new PeerKeyError("The relay's post-quantum keys do not match this device. Stop and check your upgraded backup and relay.")
  }
}

const pending = new WeakMap<CryptoKey, Map<string, Promise<PublicBundle>>>()
async function resolveKeys(key: CryptoKey, address: string) {
  if (!PUBLIC_KEY_PATTERN.test(address)) throw new PeerKeyError("Invalid contact address.")
  const device = await deviceFor(key)
  if (address === device.bundle.address) return device.bundle
  const local = localKeys.get(address)
  if (local) return local
  let cache = pending.get(key)
  if (!cache) { cache = new Map(); pending.set(key, cache) }
  const existing = cache.get(address)
  if (existing) return existing
  if (PEER_ONLY) throw new PeerKeyError("Connect directly to verify this contact’s public keys.")
  const load = async () => {
    await enrollDevice(key)
    const data = { address }
    const proof = await createRequestProof("keys:read", data, await crypto.subtle.exportKey("jwk", key), device.bundle.address)
    const result = await readPeerKey(data, proof)
    if (!result.success) throw new PeerKeyError(result.error)
    if (!result.bundle) throw new PeerKeyError("This contact has no post-quantum keys yet. Ask them to open the updated app, then retry.")
    if (!await verifyBundle(result.bundle, address)) throw new PeerKeyError("The contact's encryption keys could not be verified.")
    return Object.freeze(result.bundle)
  }
  const request = load()
  cache.set(address, request)
  try { return await request } catch (error) { cache.delete(address); throw error }
}

export async function recipientKeys(key: CryptoKey, address: string) {
  const bundle = await resolveKeys(key, address)
  const owner = (await deviceFor(key)).bundle.address
  // Rendering an offline self fingerprint must not pin a losing enrollment.
  if (owner !== address) {
    try { await pinKey(owner, address, await bundleId(bundle)) }
    catch (error) { pending.get(key)?.delete(address); throw error }
  }
  return bundle
}

/** Learn a contact's signed public bundle from an authenticated data channel.
 * Scope it to this device handle. Never teach the directory or localKeys about
 * remote input, and never replace an existing fingerprint on a conflict. */
export async function bindDirectPeer(key: CryptoKey, peer: string, bundle: PublicBundle) {
  const local = await deviceFor(key)
  if (local.bundle.address === peer || !await verifyBundle(bundle, peer)) {
    throw new PeerKeyError("The direct contact's key binding is invalid.")
  }
  const id = await bundleId(bundle)
  await pinKey(local.bundle.address, local.bundle.address, local.id)
  await pinKey(local.bundle.address, peer, id)
  let cache = pending.get(key)
  if (!cache) { cache = new Map(); pending.set(key, cache) }
  cache.set(peer, Promise.resolve(Object.freeze(bundle)))
}
