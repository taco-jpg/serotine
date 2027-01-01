/** Only the static bundle injects this module. Legacy clients use the v4
 * WebCrypto path. Failure of any operation after initialization is final. */
interface RustClient {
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
  wrapInfo(sender: string, recipient: string, senderId: string, recipientId: string, iv: string, role: string, encapsulation: string): string
  headerAad(header: string): string
  packetSigningText(header: string, ciphertext: string): string
  inspectClassicalPacket(packed: string, owner: string, localId: string, peer: string, direction?: string): string
}

declare const __SEROTINE_CLIENT__: RustClient | undefined
export const rustClient = typeof __SEROTINE_CLIENT__ === "undefined" ? undefined : __SEROTINE_CLIENT__
