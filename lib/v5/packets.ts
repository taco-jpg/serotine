import { arrayBufferToBase64 as encode, base64ToArrayBuffer, arrayBufferToHex } from "../encoding"
import { protectV5Header, unprotectV5Header } from "../pq-envelope"
import { decode, encoder, exactFields } from "../pq-public"
import { ID_PATTERN, MAX_EVENT_PACKET_LENGTH, MAX_PACKET_LENGTH } from "../protocol"
import { bytes, claim, directory, hash, requireV5 } from "./directory"
import { withVault } from "./vault"

const SUITE = "Serotine-v5/PQXDH-SPQR-1"
type Frame = { initial: boolean; data: string }
type Routing = {
  version: 5; suite: typeof SUITE; sender: string; recipient: string; source: string
  id: string; localHead: string; peerHead: string; targets: string[]; iv: string
}
type Packet = Routing & { header: string; body: string }
type Retry = { digest: string; packed: string }
const aad = (p: Routing) => bytes([p.version, p.suite, p.sender, p.recipient, p.source, p.id, p.localHead, p.peerHead, p.targets, p.iv])
export const sendId = (peer: string, id: string) => "out/" + peer + "/" + id
export const receiveId = (sender: string, recipient: string, id: string) => "in/" + sender + "/" + recipient + "/" + id

// One random body key, independently ratcheted for every active destination.
// The sender's other installations receive their own frames. The originating
// device already has the local event and never retains a decryption slot.
export async function sealV5(message: string, key: CryptoKey, peer: string, eventId?: string) {
  return withVault(key, async v => {
    const id = eventId ?? crypto.randomUUID(), owner = v.owner, device = v.snapshot.device
    requireV5(ID_PATTERN.test(id))
    const tag = sendId(peer, id), digest = await hash(encoder.encode(message))
    const saved = eventId && await v.cached<Retry>(tag)
    if (saved) {
      requireV5(saved.digest === digest, "This event ID already belongs to different content.")
      return saved.packed
    }
    const local = await directory(key, owner, v.snapshot.pins)
    const remote = peer === owner ? local : await directory(key, peer, v.snapshot.pins)
    requireV5(local.devices.has(device) && remote.devices.size > 0, "Both accounts must link a v5 device.")
    const destinations = new Map<string, { address: string; identity: string }>()
    for (const [address, roster] of (owner === peer ? [[owner, local]] : [[owner, local], [peer, remote]]) as [string, typeof local][]) {
      for (const [target, identity] of roster.devices) {
        if (address === owner && target === device) continue
        requireV5(target !== device && !destinations.has(target))
        destinations.set(target, { address, identity })
      }
    }
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const meta: Routing = { version: 5, suite: SUITE, sender: owner, recipient: peer, source: device, id,
      localHead: local.head, peerHead: remote.head, targets: [...destinations.keys()].sort(), iv: encode(iv.buffer) }
    const additionalData = aad(meta), secret = new Uint8Array(64)
    crypto.getRandomValues(secret.subarray(0, 32))
    secret.set(new Uint8Array(await crypto.subtle.digest("SHA-256", additionalData)), 32)
    try {
      const bodyKey = await crypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["encrypt"])
      const body = encode(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, bodyKey, encoder.encode(message)))
      const frames: Frame[] = []
      for (const target of meta.targets) {
        const { address, identity } = destinations.get(target)!
        const offer = v.snapshot.sessions.includes(target) ? undefined : await claim(key, device, address, target, identity)
        frames.push(v.transition<Frame>("seal", { peer: target, data: encode(secret.buffer), offer }))
      }
      const header = await protectV5Header(JSON.stringify({ binding: await hash(additionalData), body: await hash(encoder.encode(body)), frames }), key, peer)
      const packed = JSON.stringify({ ...meta, header, body } satisfies Packet)
      requireV5(packed.length <= (eventId ? MAX_EVENT_PACKET_LENGTH : MAX_PACKET_LENGTH), "Encrypted event is too large for this device roster.")
      await v.commit(eventId ? { id: tag, value: { digest, packed } } : undefined)
      return packed
    } finally { secret.fill(0) }
  })
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid v5 encrypted message.")
}
export async function openV5(packed: string, key: CryptoKey, peer: string, direction: "incoming" | "outgoing", eventId?: string) {
  check(packed.length <= MAX_PACKET_LENGTH)
  const p = JSON.parse(packed) as Packet
  check(exactFields(p, ["version", "suite", "sender", "recipient", "source", "id", "localHead", "peerHead", "targets", "iv", "header", "body"])
    && p.version === 5 && p.suite === SUITE && ID_PATTERN.test(p.id) && (!eventId || eventId === p.id)
    && Array.isArray(p.targets) && p.targets.length <= 7 && p.targets.every((t, i) => /^[0-9a-f]{64}$/.test(t) && (!i || t > p.targets[i-1]))
    && typeof p.body === "string" && typeof p.header === "string" && JSON.stringify(p) === packed)
  return withVault(key, async v => {
    const { device, pins } = v.snapshot, outgoing = direction === "outgoing"
    check(p.sender === (outgoing ? v.owner : peer) && p.recipient === (outgoing ? peer : v.owner))
    const index = p.targets.indexOf(device)
    // Ignore echoes and history from before this installation was linked.
    check(index >= 0 && p.source !== device)
    const tag = receiveId(p.sender, p.recipient, p.id)
    const saved = eventId && await v.cached<{ digest: string; message: string }>(tag)
    if (saved) { check(saved.digest === await hash(encoder.encode(packed))); return saved.message }
    const header = JSON.parse(await unprotectV5Header(p.header, key, peer, direction))
    const additionalData = aad(p), binding = await hash(additionalData)
    check(header.binding === binding && header.body === await hash(encoder.encode(p.body))
      && Array.isArray(header.frames) && header.frames.length === p.targets.length)
    const roster = await directory(key, p.sender, pins)
    check(roster.devices.has(p.source))
    const frame: Frame = header.frames[index]
    check(exactFields(frame, ["initial", "data"]) && typeof frame.initial === "boolean" && typeof frame.data === "string")
    const opened = v.transition<{ data: string }>("open", { peer: p.source, initial: frame.initial, data: frame.data })
    const secret = decode(opened.data, 64)
    try {
      check(arrayBufferToHex(secret.slice(32).buffer) === binding)
      const bodyKey = await crypto.subtle.importKey("raw", secret.subarray(0, 32), "AES-GCM", false, ["decrypt"])
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(p.iv, 12), additionalData }, bodyKey, base64ToArrayBuffer(p.body))
      const message = new TextDecoder("utf-8", { fatal: true }).decode(plain)
      await v.commit(eventId ? { id: tag, value: { digest: await hash(encoder.encode(packed)), message } } : undefined)
      return message
    } finally { secret.fill(0) }
  })
}
