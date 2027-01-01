import type { Contact } from "./identity"
import type { ConversationRecord, MessageRecord, MessagingPreferences, StoredEvent } from "./messaging-types"

export type WakeStatus = { generation: string; active: boolean }
type WakeBinding = (action: "status" | "wake", generation?: string) => Promise<unknown>
type Grant = { peer: string; since: number; seen: string[] }
type Consent = { generation: string; grants: Grant[] }
const generationPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

function binding(): WakeBinding | undefined {
  if (typeof window === "undefined") return
  const value = (window as Window & { serotineLocalWake?: WakeBinding }).serotineLocalWake
  return typeof value === "function" ? value : undefined
}
export const hasWakeBridge = () => !!binding()
export async function wakeStatus(): Promise<WakeStatus | null> {
  try {
    const value = await binding()?.("status") as WakeStatus | undefined
    return value && generationPattern.test(value.generation) && typeof value.active === "boolean" ? value : null
  } catch { return null }
}
const key = (owner: string) => "serotine.wake.v1:" + owner
const preferenceLock = (owner: string) => "serotine:preferences:" + owner

function read(owner: string, generation: string): Consent {
  const empty = { generation, grants: [] }
  const raw = localStorage.getItem(key(owner))
  if (!raw) return empty
  const value = JSON.parse(raw) as Consent
  if (!value || value.generation !== generation) return empty
  if (!Array.isArray(value.grants) || value.grants.length > 100 || value.grants.some(g =>
    !g || typeof g.peer !== "string" || !Number.isSafeInteger(g.since) || g.since <= 0
    || !Array.isArray(g.seen) || g.seen.length > 256 || !g.seen.every(id => typeof id === "string"))) {
    throw new Error("Wake bridge preferences could not be read. Revoke them before enabling again.")
  }
  return value
}
export function wakeEnabled(owner: string, peer: string, generation: string) {
  try { return read(owner, generation).grants.some(g => g.peer === peer) } catch { return false }
}
export async function setWakeConsent(owner: string, peer: string, generation: string, enabled: boolean) {
  if (!navigator.locks) throw new Error("This browser cannot safely coordinate wake preferences.")
  await navigator.locks.request(preferenceLock(owner), async () => {
    const status = await wakeStatus()
    if (!status || status.generation !== generation) throw new Error("The verified destination changed. Reopen settings.")
    const value = read(owner, generation)
    if (enabled && !value.grants.some(g => g.peer === peer)) {
      if (value.grants.length >= 100) throw new Error("Choose at most 100 direct conversations.")
      value.grants.push({ peer, since: Date.now(), seen: [] })
    } else if (!enabled) value.grants = value.grants.filter(g => g.peer !== peer)
    localStorage.setItem(key(owner), JSON.stringify(value))
  })
}
export async function revokeWakeConsent(owner: string) {
  if (!navigator.locks) throw new Error("Stop the companion before removing its preferences.")
  await navigator.locks.request(preferenceLock(owner), () => localStorage.removeItem(key(owner)))
}

/** Only explicitly trusted direct conversations; the companion's own device-local policy is authoritative. */
export function eligibleWakeConversation(conversation: ConversationRecord | undefined, owner: string, preferences: MessagingPreferences, contacts: Contact[]) {
  if (!conversation || conversation.kind !== "direct" || conversation.id === owner
    || conversation.blocked || conversation.request || conversation.archived || conversation.privateTtlSeconds
    || preferences.blocked.includes(conversation.id) || preferences.archived.includes(conversation.id)
    || preferences.directOnly?.includes(conversation.id)
    || (preferences.notifications[conversation.id] ?? conversation.notificationMode) === "muted") return false
  return contacts.some(contact => contact.pub === conversation.id) || preferences.accepted.includes(conversation.id)
}

/** Called only after the original relay packet has authenticated, persisted and entered the visible model. */
export function eligibleIncomingWake(record: StoredEvent, message: MessageRecord | undefined, conversation: ConversationRecord | undefined,
  owner: string, preferences: MessagingPreferences, contacts: Contact[]) {
  const event = record.event
  if (record.local || record.legacy || event.kind !== "message" || event.route || event.group || event.author === owner
    || event.conversationId !== owner || event.recipients.length !== 1 || event.recipients[0] !== owner
    || event.payload.shared || event.payload.secret || event.payload.attachment
    || !message || message.id !== event.id || message.senderPubKey !== event.author || message.conversationId !== event.author
    || message.delivery !== "received" || message.private || message.secret || message.attachment || message.poll
    || conversation?.id !== event.author || !eligibleWakeConversation(conversation, owner, preferences, contacts)) return false
  const mode = preferences.notifications[event.author] ?? conversation.notificationMode
  return mode === "all" || (mode === "mentions" && event.payload.mentions?.includes(owner) === true)
}

/** Caller holds the same identity preference lock used by mute/block changes. No identifiers leave this device. */
export async function emitWake(status: WakeStatus, owner: string, peer: string, eventId: string, receivedAt: number) {
  if (!status.active || !binding() || !Number.isSafeInteger(receivedAt)) return false
  const state = read(owner, status.generation)
  const grant = state.grants.find(g => g.peer === peer)
  if (!grant || receivedAt <= grant.since || grant.seen.includes(eventId)) return false
  // Reserve before delivery: a crash or uncertain result must never cause an automatic retry.
  grant.seen = [...grant.seen, eventId].slice(-256)
  localStorage.setItem(key(owner), JSON.stringify(state))
  return await binding()?.("wake", status.generation) === true
}
