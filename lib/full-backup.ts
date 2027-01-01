import { rustClient } from "./rust-client"
import { recoverV5 } from "./v5/recovery"
import { requireV5OnRestore, v5Required } from "./v5/vault"
import { base64ToArrayBuffer } from "./crypto"
import { type Contact, type Identity, type RestoreIdentityOptions, loadContacts, restoreIdentityBackup, restoreValidatedIdentity, saveContacts, validateAddress, validateIdentity } from "./identity"
import { deleteConversationHistoryFromStorage, deleteMessageHistoryFromStorage, exportAllMessagesFromStorage, importMessagesToStorage, migrateLegacyHistory, type StoredMessage, validateStoredMessages } from "./storage"
import { exportMessagingSnapshot, getMessagingPreferences, importMessagingSnapshot, validateMessagingSnapshot } from "./messaging-store"
import { isDeletedLegacyMessage } from "./messaging-history"
import type { MessagingPreferences, MessagingSnapshot } from "./messaging-types"
import { isWindowsNative } from "../native/shared/bridge"

export const MAX_BACKUP_FILE_BYTES = 100 * 1024 * 1024
/** Windows has no application-imposed backup byte ceiling. */
export function backupFileLimit(): number { return isWindowsNative() ? Infinity : MAX_BACKUP_FILE_BYTES }
const FORMAT = "serotine-full-backup"
const AAD = new TextEncoder().encode("serotine-full-backup:v1:PBKDF2-SHA256-600000:AES-256-GCM")

export interface FullBackupSnapshot {
  format: "serotine-full-snapshot"
  minimumProtocol?: 5
  version: 1
  createdAt: number
  identity: Identity
  contacts: Contact[]
  messages: StoredMessage[]
  messaging: MessagingSnapshot
}

function retainedMessages(messages: StoredMessage[], preferences: MessagingPreferences): StoredMessage[] {
  return messages.filter(row => !isDeletedLegacyMessage(row, preferences))
}

// Chunk the conversion so attachment-heavy backups don't build a huge rope of
// one-character strings or exceed the JavaScript argument stack.
function encodeBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer), parts: string[] = []
  // Each full chunk is divisible by three, so concatenating its base64 does
  // not introduce internal padding or another whole-backup binary string.
  for (let offset = 0; offset < bytes.length; offset += 0x6000) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + 0x6000))))
  }
  return parts.join("")
}

function validCiphertext(value: string): boolean {
  if (value.length < 24 || value.length % 4 !== 0) return false
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0
  // A negated alphabet scan avoids repeated groups or large-match backtracking.
  return !/[^A-Za-z0-9+/]/.test(value.slice(0, value.length - padding))
}

async function deriveBackupKey(password: string, salt: ArrayBuffer) {
  if (password.length > 1024) throw new Error("The backup password is too long.")
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"])
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600_000 }, material,
    { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
}

/** All identity, ownership, event signatures and bounds are checked before writes. */
export async function validateFullBackupSnapshot(value: unknown): Promise<FullBackupSnapshot> {
  if (!value || typeof value !== "object") throw new Error("This is not a full Serotine backup.")
  const snapshot = value as FullBackupSnapshot
  if (snapshot.format !== "serotine-full-snapshot" || snapshot.version !== 1
    || (snapshot.minimumProtocol !== undefined && snapshot.minimumProtocol !== 5)
    || !Number.isSafeInteger(snapshot.createdAt) || snapshot.createdAt <= 0
    || !Array.isArray(snapshot.contacts) || snapshot.contacts.length > 10_000) {
    throw new Error("The full backup has an invalid format.")
  }
  const identity = await validateIdentity(snapshot.identity)
  const seen = new Set<string>()
  const contacts: Contact[] = []
  for (const contact of snapshot.contacts) {
    if (!contact || typeof contact.pub !== "string" || typeof contact.alias !== "string" || contact.alias.length > 60) {
      throw new Error("The backup contains an invalid contact.")
    }
    const pub = await validateAddress(contact.pub)
    if (pub !== contact.pub || pub === identity.publicKey || seen.has(pub)) throw new Error("The backup contains an invalid or duplicate contact.")
    seen.add(pub)
    contacts.push({ pub, alias: contact.alias })
  }
  const messages = validateStoredMessages(snapshot.messages, identity.publicKey)
  const messaging = await validateMessagingSnapshot(snapshot.messaging, identity.publicKey)
  return { format: "serotine-full-snapshot", version: 1, createdAt: snapshot.createdAt, identity, contacts,
    ...(snapshot.minimumProtocol === 5 ? { minimumProtocol: 5 as const } : {}),
    messages: retainedMessages(messages, messaging.preferences), messaging }
}

export async function exportFullBackup(identity: Identity, password: string, linkingV5 = false): Promise<string> {
  if (password.length < 12) throw new Error("Use a backup password with at least 12 characters.")
  const validated = await validateIdentity(identity)
  await migrateLegacyHistory(validated.publicKey)
  const [messages, messaging] = await Promise.all([exportAllMessagesFromStorage(validated.publicKey), exportMessagingSnapshot(validated.publicKey)])
  const preview = linkingV5 || v5Required(validated.publicKey)
  const snapshot = await validateFullBackupSnapshot({ format: "serotine-full-snapshot", version: 1, createdAt: Date.now(),
    ...(preview ? { minimumProtocol: 5 } : {}),
    identity: validated, contacts: loadContacts(validated.publicKey), messages, messaging })
  const plain = new TextEncoder().encode(JSON.stringify(snapshot))
  if (plain.byteLength > Math.floor((backupFileLimit() - 1024) * 3 / 4)) throw new Error("This history is too large for a 100 MiB backup. Your data has not been changed.")
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12))
  if (preview) {
    const ciphertext = await recoverV5(false, password, salt.buffer, iv.buffer, plain.buffer)
    return JSON.stringify({ format: FORMAT, version: 2, salt: encodeBase64(salt.buffer), iv: encodeBase64(iv.buffer), ciphertext: encodeBase64(ciphertext) })
  }
  if (password.length > 1024) throw new Error("The backup password is too long.")
  const ciphertext = rustClient
    ? await rustClient.backupCipher(new TextEncoder().encode(password), salt, iv, plain, true, true)
    : await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, await deriveBackupKey(password, salt.buffer), plain)
  return JSON.stringify({ format: FORMAT, version: 1, salt: encodeBase64(salt.buffer), iv: encodeBase64(iv.buffer), ciphertext: encodeBase64(ciphertext) })
}

/** Authenticate and validate a recovery file without writing any data. */
export async function checkFullBackup(text: string, password: string): Promise<FullBackupSnapshot | null> {
  const limit = backupFileLimit()
  if (Number.isFinite(limit) && (text.length > limit || new TextEncoder().encode(text).byteLength > limit)) {
    throw new Error("Choose a Serotine backup no larger than 100 MiB.")
  }
  let envelope
  try { envelope = JSON.parse(text) } catch { throw new Error("Choose a valid Serotine JSON backup.") }
  if (envelope?.format !== FORMAT) return null
  if ((envelope.version !== 1 && envelope.version !== 2) || typeof envelope.salt !== "string" || envelope.salt.length !== 24
    || typeof envelope.iv !== "string" || envelope.iv.length !== 16 || typeof envelope.ciphertext !== "string"
    || !validCiphertext(envelope.ciphertext)) {
    throw new Error("The backup is damaged or uses an unsupported format.")
  }
  let decrypted: unknown
  try {
    const salt = base64ToArrayBuffer(envelope.salt), iv = base64ToArrayBuffer(envelope.iv)
    if (salt.byteLength !== 16 || iv.byteLength !== 12) throw new Error("Invalid encryption parameters")
    if (password.length > 1024) throw new Error("The backup password is too long.")
    const body = base64ToArrayBuffer(envelope.ciphertext)
    const plain = envelope.version === 2
      ? await recoverV5(true, password, salt, iv, body)
      : rustClient
      ? await rustClient.backupCipher(new TextEncoder().encode(password), new Uint8Array(salt), new Uint8Array(iv), new Uint8Array(body), true, false)
      : await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: AAD }, await deriveBackupKey(password, salt), body)
    if (plain.byteLength > Math.floor((limit - 1024) * 3 / 4)) throw new Error("Backup exceeds limit")
    try { decrypted = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain)) }
    finally { new Uint8Array(plain).fill(0) }
  } catch { throw new Error("The backup password is incorrect, or the file is damaged.") }
  const checked = await validateFullBackupSnapshot(decrypted)
  if (envelope.version === 2 && checked.minimumProtocol !== 5) throw new Error("Incomplete v5 recovery file.")
  return checked
}

/** A restored installation must generate its own ratchet. No session secrets,
 * one-use keys, encrypted vault, or queue cursors travel in the backup. */
export async function restoreBackup(text: string, password: string, options: RestoreIdentityOptions = {}): Promise<Identity> {
  const snapshot = await checkFullBackup(text, password)
  if (!snapshot) return restoreIdentityBackup(text, password, options)

  // Validate everything before any write, and keep imports inside the identity
  // lock. Activating last leaves the current identity usable after import failure.
  return restoreValidatedIdentity(snapshot.identity, options, async identity => {
    try {
      if (snapshot.minimumProtocol === 5) requireV5OnRestore(identity.publicKey)
      await importMessagingSnapshot(identity.publicKey, snapshot.messaging)
      // Both this device and the backup may contain deletion markers. Apply the
      // merged markers to existing rows as well as incoming history and files.
      const preferences = await getMessagingPreferences(identity.publicKey)
      await importMessagesToStorage(identity.publicKey, retainedMessages(snapshot.messages, preferences))
      // Re-read after the separate legacy transaction: another tab may delete
      // while restore is importing rows, and its raw attachment bytes must go.
      const latestPreferences = await getMessagingPreferences(identity.publicKey)
      for (const [conversationId, deletion] of Object.entries(latestPreferences.deleted ?? {})) {
        await deleteConversationHistoryFromStorage(identity.publicKey, conversationId, deletion.deletedAt)
      }
      for (const [conversationId, deletion] of Object.entries(latestPreferences.deletedMessages ?? {})) {
        for (const key of deletion.legacyKeys ?? []) {
          const [senderPubKey, messageId] = JSON.parse(key) as [string, string]
          await deleteMessageHistoryFromStorage(identity.publicKey, conversationId, senderPubKey, messageId)
        }
      }
      let current: Contact[] = []
      try { current = loadContacts(identity.publicKey) } catch { /* A validated backup repairs unreadable contacts. */ }
      const merged = new Map(snapshot.contacts.map(contact => [contact.pub, contact]))
      for (const contact of current) merged.set(contact.pub, contact.alias ? contact : merged.get(contact.pub) ?? contact)
      saveContacts(identity.publicKey, [...merged.values()])
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : "Browser storage is unavailable."
      throw new Error(`Some chat data could not be saved. Your active identity has not changed. Free browser storage and restore this backup again. ${reason}`, { cause })
    }
  })
}
