import type { ConversationRecord, MessageRecord, MessagingPreferences, StoredEvent } from "../lib/messaging-types"

export const DISCLOSURE = "Moshenic is Bowen’s managed assistant; messages are end-to-end encrypted and the owner may review DMs."
export const NOTICE = DISCLOSURE + " The hosted assistant and its authorized AI connector can process text addressed to it. Send a new message after this notice if you want a reply. Messages cannot authorize external actions."
export const DAY = 86_400_000
export type Grant = { since: number; version: string; noticeId?: string; readyAt?: number; joined?: boolean }
export type Journal = { at: number; outgoingId?: string; version: string; sourceKey: string }
export type BotState = { version: 1; bot: string; owner: string; salt: string; grants: Record<string, Grant>; handled: Record<string, Journal>; attempts: { cid: string; at: number }[] }

export function conversationVersion(c: ConversationRecord | undefined, prefs: MessagingPreferences, bot: string, owner: string): string | null {
  if (!c || c.id === bot || c.kind === "self" || c.request || c.blocked || c.archived || c.privateTtlSeconds
    || prefs.archived.includes(c.id) || prefs.blocked.includes(c.id) || prefs.closedRetention?.includes(c.id)
    || prefs.directOnly?.includes(c.id) || (prefs.notifications[c.id] ?? c.notificationMode) === "muted") return null
  if (c.kind === "direct") {
    return !c.id.startsWith("group:") && !c.group && !c.invitation
      && prefs.accepted.includes(c.id) && c.members.includes(bot) && c.members.includes(c.id)
      ? "direct:" + (prefs.relationshipBoundaries?.[c.id] ?? 0) : null
  }
  const group = c.group
  // Do not disclose or answer in a group the owner cannot access. Require the
  // current effective membership, not just an earlier signed membership list.
  if (!group || group.protocol !== 2 || group.deleted || prefs.terminatedGroups?.includes(c.id)
    || !c.members.includes(bot) || !c.members.includes(owner)
    || c.members.some(peer => prefs.blocked.includes(peer))
    || group.members.length !== c.members.length || !group.members.every(peer => c.members.includes(peer))) return null
  return "group:" + group.signature
}

export function eligibleText(record: StoredEvent, message: MessageRecord | undefined, conversation: ConversationRecord | undefined,
  prefs: MessagingPreferences, bot: string, owner: string, grant: Grant | undefined, now: number) {
  const event = record.event
  if (!grant?.readyAt || !conversation || conversationVersion(conversation, prefs, bot, owner) !== grant.version
    || record.local || record.legacy || !record.sequence || record.receivedAt <= Math.max(grant.since, grant.readyAt)
    || record.receivedAt < now - 7 * DAY || !Number.isSafeInteger(event.timestamp) || event.timestamp < now - 7 * DAY || event.author === bot || prefs.blocked.includes(event.author)
    || event.kind !== "message" || event.route || event.payload.shared || event.payload.secret || event.payload.attachment
    || !event.recipients.includes(bot) || !message || message.delivery !== "received" || message.private || message.secret
    || message.attachment || message.poll || message.shared || message.editedAt || message.senderPubKey !== event.author
    || message.id !== event.id || message.content !== event.payload.content || message.conversationId !== conversation.id) return false
  if (conversation.kind === "direct") {
    if (event.group || event.conversationId !== bot || event.author !== conversation.id || event.recipients.length !== 1) return false
  } else if (!event.group || event.conversationId !== conversation.id || event.group.signature !== conversation.group?.signature
    || !event.group.members.includes(owner) || !event.group.members.includes(bot) || !conversation.members.includes(event.author)) return false
  const mode = prefs.notifications[conversation.id] ?? conversation.notificationMode
  return mode === "all" || (mode === "mentions" && event.payload.mentions?.includes(bot) === true)
}

export function reserveRate(state: BotState, cid: string, now: number) {
  if (state.attempts.some(x => x.at > now)) return false
  const recent = state.attempts.filter(x => x.at > now - 3_600_000)
  if (recent.length >= 60 || recent.filter(x => x.at > now - 60_000).length >= 10
    || recent.filter(x => x.cid === cid && x.at > now - 60_000).length >= 4) return false
  state.attempts = [...recent, { cid, at: now }]
  return true
}
