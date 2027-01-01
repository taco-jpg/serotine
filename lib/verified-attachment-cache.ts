import { openDB, type DBSchema } from "idb"
import type { AttachmentMeta } from "./messaging-types"
import { nativeStorageLimits } from "./native-persistence"
interface CacheDB extends DBSchema {
  files: { key: string; value: { id: string; digest: string; size: number; blob: Blob; receiptReady?: boolean } }
  unavailable: { key: string; value: number }
}
const key = (metadata: AttachmentMeta) => `${metadata.id}:${metadata.sha256}`
async function database(owner: string) {
  return openDB<CacheDB>(`serotine-verified-attachments:${owner}`, 2, { upgrade(db) {
    if (!db.objectStoreNames.contains("files")) db.createObjectStore("files")
    if (!db.objectStoreNames.contains("unavailable")) db.createObjectStore("unavailable")
  } })
}
/** Only call after all ciphertext hashes, AEAD tags and final sink close have
 * succeeded. A failed or non-strict browser commit must never authorize server
 * deletion. Native bundles instead await their encrypted snapshot via tx.done. */
export async function cacheVerifiedAttachment(owner: string, metadata: AttachmentMeta, blob: Blob): Promise<boolean> {
  if (blob.size !== metadata.size) throw new Error("The local attachment copy is incomplete.")
  const nativeLimit = nativeStorageLimits()?.fileBytes
  if (nativeLimit !== undefined && blob.size > nativeLimit) throw new Error("This attachment exceeds the installed beta's 16 MB local file limit. Its relay copy was not authorized for deletion.")
  const db = await database(owner)
  try {
    // Older browsers can reject or ignore the durability option. They may still
    // keep a useful local copy, but the relay must rely on its finite TTL.
    let tx
    if (nativeLimit !== undefined) tx = db.transaction("files", "readwrite")
    else {
      try { tx = db.transaction("files", "readwrite", { durability: "strict" }) }
      catch (error) {
        if (!(error instanceof TypeError)) throw error
        tx = db.transaction("files", "readwrite")
      }
    }
    const receiptReady = nativeLimit !== undefined || tx.durability === "strict"
    await Promise.all([tx.store.put({ id: metadata.id, digest: metadata.sha256, size: metadata.size, blob, receiptReady }, key(metadata)), tx.done])
    return receiptReady
  } finally { db.close() }
}
export async function getVerifiedAttachment(owner: string, metadata: AttachmentMeta): Promise<{ blob: Blob; receiptReady: boolean } | undefined> {
  const db = await database(owner)
  try {
    const saved = await db.get("files", key(metadata))
    // Old cache records are still viewable. Without an explicit durability
    // marker they cannot authorize a new completion, even after reopening.
    return saved && saved.id === metadata.id && saved.digest === metadata.sha256 && saved.size === metadata.size && saved.blob.size === metadata.size
      ? { blob: saved.blob, receiptReady: saved.receiptReady === true } : undefined
  } finally { db.close() }
}

/** Authenticated 410 responses are permanent for this upload/digest. A valid
 * local copy always takes precedence over this marker. */
export async function markAttachmentUnavailable(owner: string, metadata: AttachmentMeta): Promise<void> {
  const db = await database(owner)
  try { await db.put("unavailable", Date.now(), key(metadata)) } finally { db.close() }
}
export async function isAttachmentUnavailable(owner: string, metadata: AttachmentMeta): Promise<boolean> {
  const db = await database(owner)
  try { return await db.get("unavailable", key(metadata)) !== undefined } finally { db.close() }
}
