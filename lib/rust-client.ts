/** The static and installed renderers inject this module. Legacy clients use the v4
 * WebCrypto path. Failure of any operation after initialization is final. */
interface RustClient {
  assistantPolicy(operation: "version" | "eligible" | "reserve", data: string, cid: string, now: number): string | undefined
  communityText(mode: "state" | "invite" | "handoff" | "token", data: string): string
  communityInvite(token: string, now: number): string | undefined
  validCommunity(mode: "state" | "invite" | "transfers", data: string, address: string, now: number): boolean
  sealVaultRecord?(key: CryptoKey, tag: string, bytes: Uint8Array): Promise<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }>
  openVaultRecord?(key: CryptoKey, tag: string, row: object): Promise<Uint8Array<ArrayBuffer>>
  vaultToken?(row: object): string
  reconcileVault?(port: object): Promise<number>
  commitVault?(port: object, journal?: object): Promise<void>
  replenishVault?(port: object, available: number): Promise<void>
  directoryV5?(address: string, verification: string, input: string): string
  offerV5?(address: string, verification: string, target: string, raw: string, now: number): string
  witnessesV5?(input: string, now: number): boolean
  sealV5?(host: object, peer: string, message: Uint8Array, id: string, event: boolean): Promise<string>
  openV5?(host: object, peer: string, packed: string, direction: string, id?: string): Promise<string>
  legacyFileLimit(members: number, group: string): number
  profileImage(bytes: Uint8Array): import("./profile-media").ProfileImageInspection
  attachmentName(input: string): string
  attachmentMime(input: string): string
  attachmentPreview(mime: string): "image" | "audio" | "video" | undefined
  validAttachment(meta: string): boolean
  uploadReceipt(result: string, id: string, status: string): number | undefined
  fileCipher(key: CryptoKey, body: Uint8Array, descriptor: string, encrypt: boolean): Promise<ArrayBuffer>
  validSignal(kind: string, value: string, now: number): boolean
  directSignalText(data: string): string
  heldForKeys(record: string, owner: string): boolean
  pairingCode(signal: string): string
  readPairingCode(code: string, peer: string, owner: string, now: number): string
  discoveryServer(value: string): string
  directFrames(id: string, ciphertext: string, limit: number): string[]
  DirectAssembly: new () => { append(wire: string): string | undefined; free(): void }
  renderWelcome(components: object, actions: object | null, href: string): React.ReactElement
  renderRow(components: object, props: object): React.ReactElement
  nativeRequest(path: string, method: string, headers: string, body?: Uint8Array): string | undefined
  nativeResponse(status: number, body: string): Uint8Array<ArrayBuffer>
  signText(jwk: JsonWebKey, text: string): Promise<string>
  expandV4(key: CryptoKey, seed: Uint8Array, kem: object, dsa: object): Promise<{
    bundle: import("./pq-public").PublicBundle; id: string; signing: CryptoKey
    kemSecret: Uint8Array<ArrayBuffer>; dsaSecret: Uint8Array<ArrayBuffer>
  }>
  backupCipher(password: Uint8Array, salt: Uint8Array, iv: Uint8Array, input: Uint8Array, full: boolean, encrypt: boolean): Promise<ArrayBuffer>
  backupPreferenceError(value: string, owner: string, now: number): string | undefined
  validSignedEvent(event: string, transport: string, now: number): boolean
  validSignedGroup(group: string, now: number): boolean
  validRelayResult(action: string, result: string, request: string, owner: string): boolean
  validRetentionDescriptor(data: string, now: number): boolean
  messagingModel(input: string, now: number, includeDeleted: boolean): string
  sealV5Header?: RustClient["sealV4"]
  openV5Header?(providers: object, device: object, peer: string, packed: string, direction: "incoming" | "outgoing"): Promise<string>
  v5Backup?(open: boolean, password: Uint8Array, salt: Uint8Array, nonce: Uint8Array, input: Uint8Array): Uint8Array
  v5Transition?(input: string): string
  eventText(json: string): string
  groupText(json: string): string
  retentionScope(json: string): string
  privateDestroyCutoffs(owner: string, records: string): string
  validGroupInvitation(json: string, now: number): boolean
  validGroupAcceptance(json: string, now: number): boolean
  parseFormatting(text: string): string
  mergeDeletions(remote: string, local: string, messages: boolean): string
  mentionQuery(text: string, start: number, end: number): string
  updateMentions(before: string, after: string, spans: string, edit?: string): string
  insertMention(text: string, range: string, key: string, label: string): string
  serializeMentions(text: string, spans: string): string
  signingText(action: string, payload: string, address: string, time: number, nonce: string): string
  authenticatedBundleId(bundle: string, address: string): string
  sealV4(providers: object, device: object, peer: string, recipient: object, message: Uint8Array): Promise<string>
  openV4(providers: object, device: object, peer: string, packed: string, direction?: "incoming" | "outgoing"): Promise<string>
}

declare const __SEROTINE_CLIENT__: RustClient | undefined
export const rustClient = typeof __SEROTINE_CLIENT__ === "undefined" ? undefined : __SEROTINE_CLIENT__

import type { Contact } from "./identity"
import type { ConversationRecord, GroupState, MessageRecord, MessagingModel, MessagingPreferences, StoredEvent } from "./messaging-types"

type Projection = {
  authorized: string[]
  groups: GroupState[]
  messages: Array<Omit<MessageRecord, "content"> & { source: number; edit?: number; votes?: Record<string, number> }>
  conversations: Array<ConversationRecord & { latest?: number; preview?: string }>
}

// Transfer only projection metadata. Large chunks, private text, content keys,
// profile images and shared bundles stay on the original immutable records.
export function projectInbox(core: RustClient, records: StoredEvent[], owner: string, contacts: Contact[],
  preferences: MessagingPreferences, output: Set<string> | undefined, deleted: boolean, now: number): MessagingModel {
  // Keep one copy of each exact signed group, including field order. A pin
  // or epoch alone cannot establish that two signed objects are identical.
  const snapshots: GroupState[] = []
  const indices = new Map<string, number>()
  const reference = (group?: GroupState | null) => {
    if (!group) return undefined
    const value = JSON.stringify(group)
    const index = indices.get(value)
    if (index !== undefined) return index
    indices.set(value, snapshots.length)
    return snapshots.push(group) - 1
  }
  const rows = records.map(({ key, local, legacy, receivedAt, sequence, delivered, error, missingPeerKey, event }) => {
    const { id, kind, author, conversationId, group, timestamp, route, recipients, payload: p } = event
    const payload = {
      expiresAt: p.expiresAt, destroyBefore: p.destroyBefore, secret: p.secret, ttlSeconds: p.ttlSeconds,
      targetId: p.targetId, replyTo: p.replyTo, receipt: p.receipt, pinned: p.pinned, shared: !!p.shared,
      option: p.option, optionCount: p.options?.length, attachmentId: p.attachmentId, index: p.index,
      groupInvitation: p.groupInvitation, groupAcceptance: p.groupAcceptance, invitation: p.invitation,
      attachment: p.attachment && { id: p.attachment.id, chunks: p.attachment.chunks, remote: !!p.attachment.remote },
    }
    return { key, local, legacy, receivedAt, sequence, delivered, error, missingPeerKey,
      event: { id, kind, author, conversationId, group: reference(group), timestamp, route, recipients, payload } }
  })
  const model: Projection = JSON.parse(core.messagingModel(JSON.stringify({ owner, contacts, preferences, snapshots, records: rows }), now, deleted))
  const messages: MessageRecord[] = model.messages.map(({ source, edit, votes, ...fields }) => {
    const p = records[source].event.payload
    const content = edit !== undefined ? records[edit].event.payload.content! : p.content ?? (votes ? p.question! : "")
    return { ...fields, content, attachment: p.attachment, shared: p.shared, mentions: p.mentions,
      poll: votes && { question: p.question!, options: [...p.options!], votes } }
  })
  const conversations = model.conversations.map(({ latest, preview, ...fields }) => {
    if (latest === undefined) return fields
    const m = messages[latest]
    return { ...fields, lastMessage: preview ? { ...m, content: preview } : m }
  })
  if (output) {
    output.clear()
    for (const key of model.authorized) output.add(key)
  }
  return { groups: model.groups, messages, conversations, requests: conversations.filter(c => c.request && !c.archived) }
}


// The call and room codecs accept network JSON. Unknown, cyclic and otherwise
// unrepresentable input never falls through to a second parser.
export function signalMatches(kind: string, value: unknown, now = 0): boolean {
  try {
    const json = JSON.stringify(value, (_name, field) => {
      if (typeof field === "number" && !Number.isFinite(field)) throw new TypeError("Invalid signal number")
      return field
    })
    return typeof json === "string" && !!rustClient?.validSignal(kind, json, now)
  } catch { return false }
}
