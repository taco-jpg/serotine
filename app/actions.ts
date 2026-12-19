"use server"

import { storeRelayPayload, hydrateRelayPayloads, RELAY_PAYLOAD_BYTES_SQL } from "@/lib/relay-payloads"
import { getDB, RelayConfigurationError, type D1DatabaseBinding } from "@/lib/db"
import { requestProofFailureMessage, verifyRequestProofResult } from "@/lib/request-auth"
import { relayFailureKind } from "@/lib/relay-diagnostics"
import { ensureEventRelaySchema } from "@/lib/event-relay-schema"
import { ensurePeerKeys } from "@/lib/pq-schema"
import { verifyBundle, exactFields, SUITE, type PublicBundle } from "@/lib/pq-public"
import { ensureIdentityRetirementSchema } from "@/lib/identity-retirement-schema"
import { ensureRetentionSchema } from "@/lib/retention-schema"
import { registerRetention, assertRetentionOpen, RetentionError } from "@/lib/retention-server"
import { retentionDescriptor, retentionScopeId, type RetentionDescriptor } from "@/lib/retention-protocol"
import { AUTH_WINDOW_MS, EVENT_FEED_PAGE_SIZE, ID_PATTERN, MAX_EVENT_PACKET_LENGTH, MAX_EVENT_SENDS_PER_MINUTE, MAX_RETAINED_EVENT_BYTES, MAX_RETAINED_EVENT_COUNT, MAX_PACKET_LENGTH, MAX_SIGNAL_PACKET_LENGTH, MESSAGE_PAGE_SIZE, PUBLIC_KEY_PATTERN, type RequestProof, type InboxRequest, type InboxCursor, type EventFeedRequest, type LegacyInboxCursor, type LegacyInboxRequest, type RetentionSyncState, validRetentionScopes } from "@/lib/protocol"

class RequestError extends Error {}
class RateLimitError extends RequestError {}
const RETIRED_IDENTITY = "This identity has been permanently retired. Use your new address; old backups and linked devices cannot access this relay."
const RETIRED_RECIPIENT = "This contact's address has been permanently retired. Ask them for their new address."
const MAX_PENDING_BYTES = 20 * 1024 * 1024
type Failure = { success: false; error: string; retryAfterMs?: number }
export interface RelayMessage {
  id: string
  senderPubKey: string
  recipientPubKey: string
  encryptedData: string
  createdAt: number
}
export interface RelayEvent extends RelayMessage { sequence: number }

function failure(error: unknown): Failure {
  if (error instanceof RateLimitError) return { success: false, error: error.message, retryAfterMs: AUTH_WINDOW_MS + 1000 }
  if (error instanceof RequestError) return { success: false, error: error.message }
  if (error instanceof RetentionError) return { success: false, error: error.message }
  if (error instanceof RelayConfigurationError) {
    console.error("Relay configuration: missing serotine_db binding")
    return { success: false, error: "Messaging is not configured on this server. The site owner needs to connect its relay database. Your saved messages are still on this browser." }
  }
  const kind = relayFailureKind(error)
  if (kind === "quota") {
    console.error("Relay operation failed: daily database allowance exhausted")
    return { success: false, error: "The relay has reached its daily database allowance. Messaging can resume when it resets. Your saved messages are still on this browser; retry unconfirmed messages later." }
  }
  if (kind === "overloaded") {
    console.error("Relay operation failed: database busy")
    return { success: false, error: "The relay is busy. Connection checks will slow down and retry automatically. Retry unconfirmed messages once the connection returns." }
  }
  if (kind === "schema") {
    console.error("Relay configuration: database schema remains incompatible after automatic setup")
    return { success: false, error: "The messaging database could not finish automatic setup. Your saved messages are still on this browser. Try reconnecting shortly." }
  }
  console.error("Relay operation failed: unavailable")
  return { success: false, error: "The relay is temporarily unavailable. Sends are not confirmed. Keep saved messages and retry when the connection returns." }
}
function checkPeer(peer: string) {
  if (typeof peer !== "string" || !PUBLIC_KEY_PATTERN.test(peer)) throw new RequestError("Invalid contact address.")
}
function checkPacket(packet: string, limit = MAX_PACKET_LENGTH) {
  if (typeof packet !== "string" || packet.length < 32 || packet.length > limit) throw new RequestError("Invalid encrypted packet.")
  const bytes = new TextEncoder().encode(packet).byteLength
  if (bytes > limit) throw new RequestError("Invalid encrypted packet.")
  return bytes
}
async function authorize(action: string, payload: unknown, proof: RequestProof): Promise<D1DatabaseBinding> {
  const verification = await verifyRequestProofResult(action, payload, proof)
  if (!verification.valid) throw new RequestError(requestProofFailureMessage(verification))
  const db = await getDB()
  await ensureIdentityRetirementSchema(db)
  // This also covers direct Server Action calls, not just the HTTP route.
  // A fresh signed retirement retry stays available after a lost response.
  if (action !== "identity:retire") await requireActiveIdentity(db, proof.publicKey)
  const now = Date.now()
  await db.prepare("DELETE FROM RequestNonce WHERE expiresAt < ?").bind(now).run()
  // Retain future-dated proofs until their entire acceptance window has elapsed.
  const result = await db.prepare("INSERT OR IGNORE INTO RequestNonce (publicKey, nonce, action, expiresAt) VALUES (?, ?, ?, ?)")
    .bind(proof.publicKey, proof.nonce, action, Math.max(now, proof.timestamp) + AUTH_WINDOW_MS).run()
  if (result.meta.changes !== 1) throw new RequestError("This request was already used. Please retry.")
  return db
}
async function requireActiveIdentity(db: D1DatabaseBinding, publicKey: string, recipient = false) {
  const retired = await db.prepare("SELECT publicKey FROM RetiredIdentity WHERE publicKey = ?").bind(publicKey).first()
  if (retired) throw new RequestError(recipient ? RETIRED_RECIPIENT : RETIRED_IDENTITY)
}
async function requireActiveParticipants(db: D1DatabaseBinding, sender: string, recipient: string) {
  await requireActiveIdentity(db, sender)
  await requireActiveIdentity(db, recipient, true)
}

/** The signed identity can retire only itself. No key or history is deleted. */
export async function retireIdentity(data: Record<string, never>, proof: RequestProof): Promise<{ success: true } | Failure> {
  try {
    if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length !== 0) {
      throw new RequestError("Invalid identity retirement request.")
    }
    const db = await authorize("identity:retire", data, proof)
    await db.prepare("INSERT OR IGNORE INTO RetiredIdentity(publicKey, retiredAt) VALUES (?, ?)")
      .bind(proof.publicKey, Date.now()).run()
    return { success: true }
  } catch (error) { return failure(error) }
}
async function limitWrites(db: D1DatabaseBinding, proof: RequestProof, action: string, limit: number) {
  const row = await db.prepare("SELECT COUNT(*) AS count FROM RequestNonce WHERE publicKey = ? AND action = ? AND expiresAt > ?")
    .bind(proof.publicKey, action, Date.now()).first<{ count: number }>()
  if ((row?.count ?? 0) > limit) throw new RateLimitError("Too many requests. Wait a minute and try again.")
}

// First enrollment wins, including two old linked devices upgrading concurrently.
// A retry can carry a fresh binding signature but must name the same two keys.
export async function publishPeerKey(data: PublicBundle, proof: RequestProof): Promise<{ success: true } | Failure> {
  try {
    if (!await verifyBundle(data, proof.publicKey)) throw new RequestError("Invalid post-quantum key binding.")
    const db = await authorize("keys:publish", data, proof)
    await limitWrites(db, proof, "keys:publish", 30)
    await ensurePeerKeys(db)
    await db.prepare(`INSERT OR IGNORE INTO PeerEncryptionKey(address, kem, verification, binding)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)`)
      .bind(proof.publicKey, data.kem, data.verification, data.binding, proof.publicKey).run()
    await requireActiveIdentity(db, proof.publicKey)
    const row = await db.prepare("SELECT kem, verification FROM PeerEncryptionKey WHERE address = ?")
      .bind(proof.publicKey).first<PublicBundle>()
    if (!row || row.kem !== data.kem || row.verification !== data.verification) {
      throw new RequestError("This address already has different post-quantum keys. Restore a fresh backup from the device that upgraded first.")
    }
    return { success: true }
  } catch (error) { return failure(error) }
}

export async function readPeerKey(data: { address: string }, proof: RequestProof): Promise<{ success: true; bundle: PublicBundle | null } | Failure> {
  try {
    if (!exactFields(data, ["address"])) throw new RequestError("Invalid key request.")
    checkPeer(data.address)
    const db = await authorize("keys:read", data, proof)
    await requireActiveIdentity(db, data.address, true)
    await limitWrites(db, proof, "keys:read", 500)
    await ensurePeerKeys(db)
    const bundle = await db.prepare("SELECT address, kem, verification, binding FROM PeerEncryptionKey WHERE address = ?")
      .bind(data.address).first<PublicBundle>()
    return { success: true, bundle }
  } catch (error) { return failure(error) }
}

// Give pre-upgrade senders a visible error instead of confirming messages that
// the recipient cannot open. Clients independently authenticate the full packet.
async function checkPacketVersion(db: D1DatabaseBinding, sender: string, data: { recipientPubKey: string; encryptedData: string }) {
  try {
    const packet = JSON.parse(data.encryptedData)
    if (packet?.version === 4 && packet.suite === SUITE && packet.sender?.address === sender && packet.recipient === data.recipientPubKey) return
  } catch { /* Older relay formats are opaque. */ }
  await ensurePeerKeys(db)
  const upgraded = await db.prepare("SELECT 1 FROM PeerEncryptionKey WHERE address IN (?, ?) LIMIT 1")
    .bind(sender, data.recipientPubKey).first()
  if (upgraded) throw new RequestError("This address requires post-quantum encryption. Update Serotine on both devices and retry.")
}

export async function storeEncryptedMessage(data: { id: string; recipientPubKey: string; encryptedData: string }, proof: RequestProof): Promise<{ success: true } | Failure> {
  try {
    checkPeer(data.recipientPubKey)
    const packetBytes = checkPacket(data.encryptedData)
    if (!ID_PATTERN.test(data.id) || data.recipientPubKey === proof.publicKey) throw new RequestError("Invalid message.")
    const db = await authorize("message:send", data, proof)
    await requireActiveIdentity(db, data.recipientPubKey, true)
    await limitWrites(db, proof, "message:send", 60)
    const now = Date.now()
    await db.prepare("DELETE FROM RelayMessage WHERE expiresAt <= ?").bind(now).run()
    const existing = await db.prepare("SELECT id FROM RelayMessage WHERE recipientPubKey = ? AND senderPubKey = ? AND id = ?")
      .bind(data.recipientPubKey, proof.publicKey, data.id).first()
    if (existing) return { success: true }
    await checkPacketVersion(db, proof.publicKey, data)
    const storedPayload = await storeRelayPayload(data.encryptedData)
    // Keep both quotas in the insert: concurrent sends cannot overfill a sender's inboxes.
    const inserted = await db.prepare(`INSERT INTO RelayMessage (id, senderPubKey, recipientPubKey, encryptedData, createdAt, expiresAt)
      SELECT ?, ?, ?, ?, ?, ? FROM (
        SELECT COUNT(*) AS count, COALESCE(SUM(${RELAY_PAYLOAD_BYTES_SQL}), 0) AS bytes
        FROM RelayMessage WHERE senderPubKey = ?
      ) AS pending WHERE pending.count < 500 AND pending.bytes + ? <= ?
        AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?, ?))
      ON CONFLICT(recipientPubKey, senderPubKey, id) DO NOTHING`)
      .bind(data.id, proof.publicKey, data.recipientPubKey, storedPayload, now, now + 7 * 86400_000, proof.publicKey, packetBytes, MAX_PENDING_BYTES, proof.publicKey, data.recipientPubKey).run()
    if (inserted.meta.changes !== 1) {
      await requireActiveParticipants(db, proof.publicKey, data.recipientPubKey)
      // Another request may have saved this same stable message ID while we waited.
      const duplicate = await db.prepare("SELECT id FROM RelayMessage WHERE recipientPubKey = ? AND senderPubKey = ? AND id = ?")
        .bind(data.recipientPubKey, proof.publicKey, data.id).first()
      if (!duplicate) throw new RequestError("Your pending message or file storage limit is reached. Wait for your contacts to collect messages, then retry.")
    }
    return { success: true }
  } catch (error) { return failure(error) }
}

export async function getMyMessages(data: InboxRequest, proof: RequestProof): Promise<{ success: true; messages: RelayMessage[]; nextCursor: InboxCursor | null } | Failure> {
  try {
    checkPeer(data.senderPubKey)
    if (data.after !== undefined && (!data.after || !Number.isSafeInteger(data.after.createdAt) || data.after.createdAt < 0 || !ID_PATTERN.test(data.after.id))) {
      throw new RequestError("Invalid inbox position. Reopen this conversation.")
    }
    const db = await authorize("message:list", data, proof)
    const after = data.after
    const { results } = await db.prepare(`SELECT id, senderPubKey, recipientPubKey, encryptedData, createdAt FROM RelayMessage
      WHERE recipientPubKey = ? AND senderPubKey = ? AND expiresAt > ?
        AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)
      ${after ? "AND (createdAt > ? OR (createdAt = ? AND id > ?))" : ""}
      ORDER BY createdAt ASC, id ASC LIMIT ?`)
      .bind(proof.publicKey, data.senderPubKey, Date.now(), proof.publicKey, ...(after ? [after.createdAt, after.createdAt, after.id] : []), MESSAGE_PAGE_SIZE).all<RelayMessage>()
    if (results.length === 0) await requireActiveIdentity(db, proof.publicKey)
    const last = results.at(-1)
    return { success: true, messages: await hydrateRelayPayloads(results), nextCursor: results.length === MESSAGE_PAGE_SIZE && last ? { createdAt: last.createdAt, id: last.id } : null }
  } catch (error) { return failure(error) }
}

/** Identity-wide compatibility inbox, including previously unknown contacts. */
export async function getLegacyInbox(data: LegacyInboxRequest, proof: RequestProof): Promise<{ success: true; messages: RelayMessage[]; nextCursor: LegacyInboxCursor | null } | Failure> {
  try {
    const after = data.after
    if (after !== undefined && (!after || !Number.isSafeInteger(after.createdAt) || after.createdAt < 0
      || typeof after.id !== "string" || !ID_PATTERN.test(after.id)
      || typeof after.senderPubKey !== "string" || !PUBLIC_KEY_PATTERN.test(after.senderPubKey))) {
      throw new RequestError("Invalid inbox position. Reopen the app.")
    }
    const db = await authorize("message:inbox", data, proof)
    const { results } = await db.prepare(`SELECT id, senderPubKey, recipientPubKey, encryptedData, createdAt FROM RelayMessage
      WHERE recipientPubKey = ? AND expiresAt > ?
        AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)
      ${after ? "AND (createdAt > ? OR (createdAt = ? AND id > ?) OR (createdAt = ? AND id = ? AND senderPubKey > ?))" : ""}
      ORDER BY createdAt ASC, id ASC, senderPubKey ASC LIMIT ?`)
      .bind(proof.publicKey, Date.now(), proof.publicKey, ...(after ? [after.createdAt, after.createdAt, after.id, after.createdAt, after.id, after.senderPubKey] : []), MESSAGE_PAGE_SIZE).all<RelayMessage>()
    if (results.length === 0) await requireActiveIdentity(db, proof.publicKey)
    const last = results.at(-1)
    return { success: true, messages: await hydrateRelayPayloads(results), nextCursor: results.length === MESSAGE_PAGE_SIZE && last ? { createdAt: last.createdAt, id: last.id, senderPubKey: last.senderPubKey } : null }
  } catch (error) { return failure(error) }
}

/** Append-only encrypted history, retained seven days for every linked device. */
export async function storeEncryptedEvent(data: { id: string; recipientPubKey: string; encryptedData: string; retention?: RetentionDescriptor }, proof: RequestProof): Promise<{ success: true } | Failure> {
  try {
    checkPeer(data.recipientPubKey)
    if (typeof data.id !== "string" || !ID_PATTERN.test(data.id)) throw new RequestError("Invalid message.")
    if (typeof data.encryptedData !== "string" || data.encryptedData.length < 32 || data.encryptedData.length > MAX_EVENT_PACKET_LENGTH) {
      throw new RequestError("Invalid encrypted event.")
    }
    const payloadBytes = new TextEncoder().encode(data.encryptedData).byteLength
    if (payloadBytes > MAX_EVENT_PACKET_LENGTH) throw new RequestError("Invalid encrypted event.")
    const db = await authorize("event:send", data, proof)
    await requireActiveIdentity(db, data.recipientPubKey, true)
    // Larger group transfers pause and resume when this rolling window resets.
    await limitWrites(db, proof, "event:send", MAX_EVENT_SENDS_PER_MINUTE)
    await ensureEventRelaySchema(db)
    await ensureRetentionSchema(db)
    const now = Date.now()
    let retentionScope: string | null = null
    if (data.retention) {
      retentionScope = await registerRetention(db, data.retention, proof.publicKey, data.recipientPubKey)
      await assertRetentionOpen(db, retentionScope, data.retention.timestamp)
    } else {
      // An old client cannot reopen a severed direct pair by dropping metadata.
      const pair = await retentionScopeId(retentionDescriptor(data.recipientPubKey, proof.publicKey, now))
      if (await db.prepare("SELECT 1 FROM RetentionScope WHERE scopeId = ? AND (closedAt > 0 OR boundaryAt > 0)").bind(pair).first())
        throw new RetentionError("This relationship changed. Update Serotine and accept the contact again.", 409)
    }
    await db.prepare("DELETE FROM RelayEvent WHERE expiresAt <= ?").bind(now).run()
    const existing = await db.prepare("SELECT id FROM RelayEvent WHERE recipientPubKey = ? AND senderPubKey = ? AND id = ?")
      .bind(data.recipientPubKey, proof.publicKey, data.id).first()
    if (existing) return { success: true }
    await checkPacketVersion(db, proof.publicKey, data)
    const storedPayload = await storeRelayPayload(data.encryptedData, retentionScope ? { id: retentionScope, timestamp: data.retention!.timestamp, db } : undefined)
    // Admission and insertion are one statement, preventing concurrent requests
    // from overshooting the per-identity row/byte budget. Triggers maintain usage.
    const result = await db.prepare(`INSERT INTO RelayEvent (id, senderPubKey, recipientPubKey, encryptedData, payloadBytes, createdAt, expiresAt, retentionScope, retentionTimestamp)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
      WHERE COALESCE((SELECT eventCount FROM RelayEventUsage WHERE senderPubKey = ?), 0) < ?
        AND COALESCE((SELECT payloadBytes FROM RelayEventUsage WHERE senderPubKey = ?), 0) + ? <= ?
        AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?, ?))
      ON CONFLICT(recipientPubKey, senderPubKey, id) DO NOTHING`)
      .bind(data.id, proof.publicKey, data.recipientPubKey, storedPayload, payloadBytes, now, now + 7 * 86400_000, retentionScope, data.retention?.timestamp ?? null,
        proof.publicKey, MAX_RETAINED_EVENT_COUNT, proof.publicKey, payloadBytes, MAX_RETAINED_EVENT_BYTES, proof.publicKey, data.recipientPubKey).run()
    if (result.meta.changes === 0) {
      await requireActiveParticipants(db, proof.publicKey, data.recipientPubKey)
      const duplicate = await db.prepare("SELECT id FROM RelayEvent WHERE recipientPubKey = ? AND senderPubKey = ? AND id = ?")
        .bind(data.recipientPubKey, proof.publicKey, data.id).first()
      if (!duplicate) throw new RequestError("Your seven-day relay storage is full. Wait for older messages to expire before sending more files.")
    }
    return { success: true }
  } catch (error) { return failure(error) }
}

export async function getEventFeed(data: EventFeedRequest, proof: RequestProof): Promise<({ success: true; messages: RelayEvent[]; nextCursor: number; hasMore: boolean } & RetentionSyncState) | Failure> {
  try {
    if (data.after !== undefined && (!Number.isSafeInteger(data.after) || data.after < 0)) throw new RequestError("Invalid sync position. Reopen the app.")
    if (data.retentionScopes !== undefined && !validRetentionScopes(data.retentionScopes)) throw new RequestError("Invalid conversation status request.")
    const db = await authorize("event:sync", data, proof)
    await ensureEventRelaySchema(db)
    await ensureRetentionSchema(db)
    const after = data.after ?? 0
    const { results } = await db.prepare(`SELECT sequence, id, senderPubKey, recipientPubKey, encryptedData, createdAt FROM RelayEvent
      WHERE (recipientPubKey = ? OR senderPubKey = ?) AND sequence > ? AND expiresAt > ?
        AND (retentionScope IS NULL OR NOT EXISTS(SELECT 1 FROM RetentionScope s WHERE s.scopeId = RelayEvent.retentionScope AND (s.closedAt > 0 OR RelayEvent.retentionTimestamp <= s.boundaryAt
          OR (s.kind = 'group' AND EXISTS(SELECT 1 FROM GroupAuthority g WHERE g.groupId = 'group:' || s.namespaceKey AND g.admin = s.owner AND g.terminalAt > 0)))))
        AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)
      ORDER BY sequence ASC LIMIT ${EVENT_FEED_PAGE_SIZE + 1}`)
      .bind(proof.publicKey, proof.publicKey, after, Date.now(), proof.publicKey).all<RelayEvent>()
    if (results.length === 0) await requireActiveIdentity(db, proof.publicKey)
    const messages = results.slice(0, EVENT_FEED_PAGE_SIZE)
    const retention: RetentionSyncState = {}
    if (data.retentionScopes?.length) {
      const placeholders = data.retentionScopes.map(() => "?").join(",")
      const closed = await db.prepare(`SELECT scopeId FROM RetentionScope s WHERE scopeId IN (${placeholders}) AND kind IN ('group','community')
        AND (closedAt > 0 OR (kind = 'group' AND EXISTS(SELECT 1 FROM GroupAuthority g WHERE g.groupId = 'group:' || s.namespaceKey AND g.admin = s.owner AND g.terminalAt > 0)))`)
        .bind(...data.retentionScopes).all<{ scopeId: string }>()
      const relationships = await db.prepare(`SELECT scopeId, owner, peer, MAX(closedAt,boundaryAt) AS boundaryAt FROM RetentionScope
        WHERE scopeId IN (${placeholders}) AND kind = 'direct' AND (closedAt > 0 OR boundaryAt > 0)`)
        .bind(...data.retentionScopes).all<{ scopeId: string; owner: string; peer: string; boundaryAt: number }>()
      retention.closedScopes = closed.results.map(row => row.scopeId)
      retention.relationshipBoundaries = relationships.results.filter(row => row.owner === proof.publicKey || row.peer === proof.publicKey).map(({ scopeId, boundaryAt }) => ({ scopeId, boundaryAt }))
    }
    return { success: true, messages: await hydrateRelayPayloads(messages), nextCursor: messages.at(-1)?.sequence ?? after, hasMore: results.length > EVENT_FEED_PAGE_SIZE, ...retention }
  } catch (error) { return failure(error) }
}

export async function deleteMessage(data: { id: string; senderPubKey: string }, proof: RequestProof): Promise<{ success: true } | Failure> {
  try {
    checkPeer(data.senderPubKey)
    if (!ID_PATTERN.test(data.id)) throw new RequestError("Invalid message.")
    const db = await authorize("message:ack", data, proof)
    const deleted = await db.prepare(`DELETE FROM RelayMessage WHERE id = ? AND senderPubKey = ? AND recipientPubKey = ?
      AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)`)
      .bind(data.id, data.senderPubKey, proof.publicKey, proof.publicKey).run()
    if (deleted.meta.changes === 0) await requireActiveIdentity(db, proof.publicKey)
    return { success: true }
  } catch (error) { return failure(error) }
}

export async function storeSignal(data: { recipientPubKey: string; encryptedData: string }, proof: RequestProof): Promise<{ success: true } | Failure> {
  try {
    checkPeer(data.recipientPubKey); checkPacket(data.encryptedData, MAX_SIGNAL_PACKET_LENGTH)
    const db = await authorize("signal:send", data, proof)
    await requireActiveIdentity(db, data.recipientPubKey, true)
    await limitWrites(db, proof, "signal:send", 20)
    await checkPacketVersion(db, proof.publicKey, data)
    await db.prepare("DELETE FROM RelaySignal WHERE expiresAt <= ?").bind(Date.now()).run()
    const inserted = await db.prepare(`INSERT INTO RelaySignal (senderPubKey, recipientPubKey, encryptedData, expiresAt)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?, ?))
      ON CONFLICT(senderPubKey, recipientPubKey) DO UPDATE SET encryptedData = excluded.encryptedData, expiresAt = excluded.expiresAt`)
      .bind(proof.publicKey, data.recipientPubKey, data.encryptedData, Date.now() + 60_000, proof.publicKey, data.recipientPubKey).run()
    if (inserted.meta.changes !== 1) await requireActiveParticipants(db, proof.publicKey, data.recipientPubKey)
    return { success: true }
  } catch (error) { return failure(error) }
}

export async function getSignal(data: { senderPubKey: string }, proof: RequestProof): Promise<{ success: true; signal: { encryptedData: string } | null } | Failure> {
  try {
    checkPeer(data.senderPubKey)
    const db = await authorize("signal:read", data, proof)
    const signal = await db.prepare(`SELECT encryptedData FROM RelaySignal WHERE senderPubKey = ? AND recipientPubKey = ? AND expiresAt > ?
      AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)`)
      .bind(data.senderPubKey, proof.publicKey, Date.now(), proof.publicKey).first<{ encryptedData: string }>()
    if (signal === null) await requireActiveIdentity(db, proof.publicKey)
    return { success: true, signal }
  } catch (error) { return failure(error) }
}
