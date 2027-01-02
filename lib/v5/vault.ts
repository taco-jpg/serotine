import { openDB, type DBSchema, type IDBPDatabase } from "idb"
import { getNativeBridge } from "../../native/shared/bridge"
import { rustClient } from "../rust-client"
import { flushNativeStorage } from "../native-persistence"
import { migrating, v5Migration, keys as witnesses } from "./witness"
import { deviceFor, confirmDeviceEnrollment, KeyStorageError, PeerKeyError } from "../pq-peer"
import { encoder } from "../pq-public"
import { arrayBufferToBase64 as b64 } from "../encoding"
import { bytes, hash, requireV5, changeDevice, directory, certify, request, EMPTY, type Pins, type Offer } from "./directory"

declare const __SEROTINE_V5_PREVIEW__: boolean
declare const __SEROTINE_V5_INSTALLED__: boolean
const installed = typeof __SEROTINE_V5_INSTALLED__ !== "undefined" && __SEROTINE_V5_INSTALLED__
export const v5Build = typeof __SEROTINE_V5_PREVIEW__ !== "undefined" && __SEROTINE_V5_PREVIEW__
const marker = (owner: string) => "serotine_v5_required:" + owner
export function requireV5OnRestore(owner: string) { localStorage.setItem(marker(owner), "5") }
export function v5Required(owner: string) {
  if (typeof window === "undefined") return false
  return localStorage.getItem(marker(owner)) !== null
}
export async function needsMigration(owner: string) {
  if (!v5Migration || (!v5Required(owner) && !await migrating(owner))) return false
  // Restoring the minimum protocol alone cannot enroll an installation.
  if (localStorage.getItem(marker(owner)) !== "5:linked") return true
  const db = await database(owner)
  try { return !await db.get("secrets", "key") || !await db.get("state", "head") }
  finally { db.close() }
}
interface Snapshot {
  state: string
  sessions: string[]
  device: string
  identity: string
  pins: Pins
  publishing?: Offer[]
}
interface Sealed { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }
interface Head extends Sealed { previous: string }
interface VaultDB extends DBSchema {
  secrets: { key: string; value: CryptoKey | Uint8Array<ArrayBuffer> }
  state: { key: string; value: Head }
  journal: { key: string; value: Sealed }
}
interface Status { available: number; token: string }
type Database = IDBPDatabase<VaultDB>
const decoder = new TextDecoder("utf-8", { fatal: true })
async function encrypt(key: CryptoKey, tag: string, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12)), plain = bytes(value)
  try {
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(tag) }, key, plain)
    return { iv, data }
  } finally { plain.fill(0) }
}
async function decrypt<T>(key: CryptoKey, tag: string, row: Sealed): Promise<T> {
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv, additionalData: encoder.encode(tag) }, key, row.data))
  try { return JSON.parse(decoder.decode(plain)) } finally { plain.fill(0) }
}
type Transition<T> = { state: string; sessions: string[]; result: T }
function step<T>(op: string, data: object): Transition<T> {
  requireV5(v5Build && rustClient?.v5Transition, "V5 requires the preview build with WebAssembly enabled.")
  return JSON.parse(rustClient.v5Transition(JSON.stringify({ op, now: Date.now(), ...data })))
}
async function token(row: Head) { return hash(bytes([row.previous, b64(row.iv.buffer), b64(row.data)])) }
const stateTag = (owner: string, previous: string) => "v5/state/" + owner + "/" + previous
const journalTag = (owner: string, id: string) => "v5/journal/" + owner + "/" + id

export class Vault {
  constructor(readonly db: Database, readonly owner: string, readonly key: CryptoKey, private readonly storage: CryptoKey,
    readonly snapshot: Snapshot, private head: Head, private current: string) {}
  transition<T>(op: string, args: object): T {
    const next = step<T>(op, { state: this.snapshot.state, ...args })
    this.snapshot.state = next.state
    this.snapshot.sessions = next.sessions
    return next.result
  }
  async cached<T>(id: string) {
    const row = await this.db.get("journal", id)
    return row && decrypt<T>(this.storage, journalTag(this.owner, id), row)
  }
  async reconcile() {
    const device = this.snapshot.device
    const remote = await request<Status>(this.key, "status", { device })
    requireV5(Number.isSafeInteger(remote.available) && remote.available >= 0)
    if (remote.token !== this.current) {
      requireV5(remote.token === this.head.previous, "The local v5 state is behind the relay. Link a fresh device.")
      await request(this.key, "anchor", { device, previous: remote.token, token: this.current })
    }
    return remote.available
  }
  // Commit before publication. An interrupted anchor update is replayed using
  // the exact saved digest. A different successor is never overwritten.
  async commit(journal?: { id: string; value: object }) {
    const next = { previous: this.current, ...await encrypt(this.storage, stateTag(this.owner, this.current), this.snapshot) }
    const digest = await token(next)
    const entry = journal && await encrypt(this.storage, journalTag(this.owner, journal.id), journal.value)
    const tx = this.db.transaction(["state", "journal"], "readwrite", { durability: "strict" })
    const state = tx.objectStore("state")
    const prior = await state.get("head")
    if (!prior || b64(prior.iv.buffer) !== b64(this.head.iv.buffer) || prior.previous !== this.head.previous) {
      tx.abort()
      await tx.done.catch(() => {})
      throw new KeyStorageError("V5 changed in another tab.")
    }
    await state.put(next, "head")
    if (journal && entry) await tx.objectStore("journal").add(entry, journal.id)
    await tx.done
    this.current = digest
    this.head = next
    await request(this.key, "anchor", { device: this.snapshot.device, previous: next.previous, token: digest })
  }
  async replenish(available: number) {
    const { device } = this.snapshot
    if (!this.snapshot.publishing && available >= 3) return
    if (!this.snapshot.publishing) {
      const keys = []
      for (let i = available; i < 6; i++) {
        const slot = this.transition<{ id: number; bundle: string }>("issue", {})
        keys.push(await certify(this.key, device, slot.id, slot.bundle))
      }
      this.snapshot.publishing = keys
      await this.commit()
    }
    const keys = this.snapshot.publishing.filter(k => k.expires > Date.now())
    if (keys.length) await request(this.key, "publish", { device, keys })
    delete this.snapshot.publishing
    await this.commit()
  }
}
async function database(owner: string) {
  return openDB<VaultDB>("serotine-v5:" + owner, 1, {
    upgrade(db) { db.createObjectStore("secrets"); db.createObjectStore("state"); db.createObjectStore("journal") },
  })
}
async function load(db: Database, owner: string, key: CryptoKey, create: boolean) {
  if (installed && !getNativeBridge()) throw new KeyStorageError("The native storage host is unavailable.")
  // Installed renderers have ephemeral WebViews. Their OS-protected host
  // envelope is the durable secret store. Its transaction barrier runs before
  // any message or checkpoint can leave the device. Web builds never export a key.
  let material = await db.get("secrets", "key")
  let head = await db.get("state", "head")
  const fresh = installed && !material && !head && create
  if (fresh) material = crypto.getRandomValues(new Uint8Array(32))
  if (material && (material instanceof Uint8Array) !== installed) throw new KeyStorageError("Unexpected device key storage.")
  let storage = material instanceof Uint8Array
    ? await crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]) : material
  if (fresh || (!storage && !head && create)) {
    storage ??= await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
    const { state, sessions, result } = step<{ device: string; identity: string }>("create", {})
    const snapshot: Snapshot = { state, sessions, ...result, pins: {} }
    head = { previous: EMPTY, ...await encrypt(storage, stateTag(owner, EMPTY), snapshot) }
    const tx = db.transaction(["secrets", "state"], "readwrite", { durability: "strict" })
    await tx.objectStore("secrets").add(material ?? storage, "key")
    await tx.objectStore("state").add(head, "head")
    await tx.done
  }
  if (material instanceof Uint8Array) material.fill(0)
  if (!storage || !head) throw new KeyStorageError("V5 device storage is missing. Link a fresh device using a verified backup.")
  const snapshot = await decrypt<Snapshot>(storage, stateTag(owner, head.previous), head)
  return new Vault(db, owner, key, storage, snapshot, head, await token(head))
}
export async function withVault<T>(key: CryptoKey, run: (v: Vault) => Promise<T>, create = false): Promise<T> {
  const owner = (await deviceFor(key)).bundle.address
  requireV5(v5Build && rustClient?.v5Transition && navigator.locks && (create || v5Required(owner)),
    "Open the v5 preview and link this device. V4 fallback is disabled.")
  return navigator.locks.request("serotine:v5:" + owner, async () => {
    const db = await database(owner)
    try {
      const v = await load(db, owner, key, create)
      if (!create) await v.reconcile()
      return await run(v)
    } catch (e) {
      if (e instanceof PeerKeyError || e instanceof KeyStorageError) throw e
      if (e instanceof DOMException || e instanceof TypeError) throw new KeyStorageError("V5 state could not be synchronized. Retry with storage and the relay available.")
      throw e
    } finally { db.close() }
  })
}
export async function prepareUpgrade(key: CryptoKey) {
  await confirmDeviceEnrollment(key)
  if (v5Migration) {
    requireV5(witnesses.length >= 2, "Missing migration witnesses.")
    await request(key, "prepare", { witnesses })
  }
}
export async function linkV5(key: CryptoKey) {
  await prepareUpgrade(key)
  return withVault(key, async v => {
    const { device, identity, pins } = v.snapshot
    const roster = await directory(key, v.owner, pins, !v5Migration, v5Migration)
    requireV5(!roster.changes.some(c => c.device === device && c.op === "revoke"), "This installation was revoked.")
    if (!roster.devices.has(device)) {
      pins[v.owner] = await changeDevice(key, roster, "add", device, identity)
    }
    localStorage.setItem(marker(v.owner), "5")
    const available = await v.reconcile()
    await v.commit()
    await v.replenish(available)
    if (v5Migration) {
      const signed = await directory(key, v.owner, pins)
      requireV5(signed.devices.get(device) === identity, "The new device was not confirmed.")
      localStorage.setItem(marker(v.owner), "5:linked")
      await flushNativeStorage()
    }
    return device
  }, true)
}
export async function manageV5(key: CryptoKey, revoke?: string) {
  return withVault(key, async v => {
    const me = v.snapshot.device, roster = await directory(key, v.owner, v.snapshot.pins, true)
    if (revoke) {
      const identity = roster.devices.get(revoke)
      requireV5(identity && revoke !== me)
      v.snapshot.pins[v.owner] = await changeDevice(key, roster, "revoke", revoke, identity)
      roster.devices.delete(revoke)
    }
    await v.commit()
    return { me, devices: [...roster.devices.keys()] }
  })
}
const maintained = new WeakMap<CryptoKey, number>()
export async function maintainV5(key: CryptoKey, owner: string) {
  if (!v5Required(owner) || Date.now() - (maintained.get(key) ?? 0) < 30_000) return
  await withVault(key, async v => { await v.replenish(await v.reconcile()) })
  maintained.set(key, Date.now())
}
export async function releaseV5(owner: string, id: string) {
  if (!v5Required(owner)) return
  const db = await database(owner)
  try { await db.delete("journal", id) } finally { db.close() }
}
