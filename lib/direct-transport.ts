import { rustClient } from "./rust-client"
import { bindDirectPeer, deviceFor } from "./pq-peer"
import { discoveryServer, pairingCode, parsePairingCode } from "./peer-pairing"
import { PEER_ONLY } from "./peer-mode"
import { decryptFromPeer, encryptForPeer, importKey } from "./crypto"
import { directIceConfiguration, DIRECT_SIGNAL_TTL, signDirectSignal, validDirectSignal, validDirectSdp, verifiedDirectPair, type DirectSignal, type DirectStatus } from "./direct-protocol"
import { PQ_PACKET_OVERHEAD } from "./protocol"
import type { Identity } from "./identity"
import type { MessagingEvent } from "./messaging-types"

const MAX_DIRECT_PACKET = 90_000 + PQ_PACKET_OVERHEAD

interface Dependencies {
  signal: (signal: DirectSignal) => Promise<void>
  event: (event: MessagingEvent) => Promise<void>
  allowed: (peer: string, manual: boolean) => boolean
  changed: () => void
  createPeerConnection?: (configuration: RTCConfiguration) => RTCPeerConnection
  iceServers?: RTCIceServer[]
}
interface Connection {
  peer: string; session: string; pc: RTCPeerConnection; channel?: RTCDataChannel; status: DirectStatus; stopped: boolean
  timer?: ReturnType<typeof setTimeout>; monitor?: ReturnType<typeof setInterval>; receiving: Promise<void>; wire: Promise<void>; queuedBytes: number; sending: boolean
  manual?: boolean; keySent?: boolean; keyReceived?: boolean
  receiver?: { append(wire: string): string | undefined; free(): void }
  assembly?: { id: string; count: number; pieces: string[]; bytes: number }
  pending?: { id: string; resolve: () => void; reject: (error: Error) => void }
}
const fail = (reason = "The direct connection is unavailable. Reconnect while both people have Force P2P enabled.") => new Error(reason)

/** No message relay or file-storage dependency exists in this transport. */
export class DirectTransport {
  private key?: Promise<CryptoKey>
  private deviceKey() { return this.key ??= importKey(this.identity.privateKey, "encryption", "private") }
  private connections = new Map<string, Connection>()
  private disposed = false
  private seen = new Set<string>()
  constructor(private identity: Identity, private dependencies: Dependencies) {}
  status(peer: string): DirectStatus { return this.connections.get(peer)?.status ?? { state: "idle", reason: "Peer unavailable. Both people must enable Force P2P and connect." } }
  private current(c: Connection) { return !this.disposed && this.connections.get(c.peer) === c }
  private active(c: Connection) { return !c.stopped && this.current(c) && this.dependencies.allowed(c.peer, !!c.manual) }
  private state(c: Connection, state: DirectStatus["state"], reason: string) { c.status = { state, reason }; this.dependencies.changed() }
  private stop(c: Connection, reason: string, state: DirectStatus["state"] = "failed") {
    if (c.stopped) return
    // Mark terminal before closing: close/error callbacks and outstanding
    // getStats/encryption promises must never reactivate this session.
    c.stopped = true
    clearTimeout(c.timer); clearInterval(c.monitor)
    c.pending?.reject(fail(reason)); c.pending = undefined; c.assembly = undefined
    c.receiver?.free(); c.receiver = undefined
    c.channel?.close(); c.pc.close(); this.state(c, state, reason)
  }
  private async route(c: Connection) {
    if (!this.active(c) || c.channel?.readyState !== "open" || c.pc.connectionState !== "connected") throw fail()
    const stats = await c.pc.getStats()
    if (!this.active(c) || c.channel?.readyState !== "open" || c.pc.connectionState !== "connected" || !verifiedDirectPair(stats)) throw fail("A direct candidate pair could not be verified. Sending is blocked; TURN and relay fallback are disabled.")
  }
  private make(peer: string, session: string, discovery?: string) {
    const manual = discovery !== undefined
    if (PEER_ONLY && !manual) throw fail("Exchange a setup code to connect directly.")
    const configuration = directIceConfiguration(manual ? discoveryServer(discovery) : this.dependencies.iceServers)
    if (!this.dependencies.allowed(peer, manual) || this.disposed) throw fail("Force P2P is available only for accepted contacts who enabled it.")
    const old = this.connections.get(peer); if (old) this.stop(old, "Starting a new direct connection.")
    const pc = this.dependencies.createPeerConnection?.(configuration) ?? new RTCPeerConnection(configuration)
    const c: Connection = { peer, session, pc, manual, status: { state: "connecting", reason: "Connecting directly…" }, stopped: false, receiving: Promise.resolve(), wire: Promise.resolve(), queuedBytes: 0, sending: false }
    this.connections.set(peer, c)
    c.timer = setTimeout(() => this.stop(c, "Peer unavailable or direct path blocked. Both people must enable Force P2P and stay online.", "unavailable"), manual ? 135_000 : 25_000)
    pc.ondatachannel = event => { if (!this.active(c) || c.channel || event.channel.label !== "serotine-direct-v1") { event.channel.close(); return }; this.attach(c, event.channel) }
    pc.onconnectionstatechange = () => {
      if (!this.active(c)) return
      if (["failed", "closed", "disconnected"].includes(pc.connectionState)) this.stop(c, "Direct connection lost. Delivery is unconfirmed until a direct retry succeeds.")
    }
    pc.onicecandidate = event => { if (event.candidate && event.candidate.type === "relay") this.stop(c, "A relay candidate was rejected. Force P2P never uses TURN.") }
    this.dependencies.changed(); return c
  }
  private connected(c: Connection) {
    if (!this.active(c) || c.monitor || (c.manual && !(c.keySent && c.keyReceived))) return
    clearTimeout(c.timer)
    this.state(c, "connected", "Connected directly")
    c.monitor = setInterval(() => { void this.route(c).catch(error => this.stop(c, error.message)) }, 1000)
  }
  private attach(c: Connection, channel: RTCDataChannel) {
    c.channel = channel; channel.bufferedAmountLowThreshold = 32 * 1024
    channel.onopen = () => { void this.route(c).then(async () => {
      if (c.manual) {
        // The SDP signature binds the DTLS fingerprint. Exchange only the four
        // public fields before enabling encrypted outbound application frames.
        const { bundle } = await deviceFor(await this.deviceKey())
        await this.route(c)
        channel.send(JSON.stringify({ session: c.session, bundle }))
        c.keySent = true
      }
      this.connected(c)
    }).catch(error => this.stop(c, error.message)) }
    channel.onclose = () => { if (this.active(c)) this.stop(c, "Direct channel closed. Retry directly after reconnecting.") }
    channel.onerror = () => this.stop(c, "The direct data channel failed. No relay fallback was attempted.")
    channel.onmessage = message => {
      if (typeof message.data !== "string" || message.data.length > 16384 || c.queuedBytes + message.data.length > 128000) { this.stop(c, "Oversized direct frame rejected."); return }
      c.queuedBytes += message.data.length
      // Browser message processing is serialized, with bounded assembly below.
      c.receiving = c.receiving.then(() => this.receive(c, message.data)).catch(error => this.stop(c, error instanceof Error ? error.message : "Invalid direct packet.")).finally(() => { c.queuedBytes -= message.data.length })
    }
  }
  private async gathered(c: Connection) {
    if (c.pc.iceGatheringState === "complete") return
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { c.pc.removeEventListener("icegatheringstatechange", listener); reject(fail("Direct setup timed out while gathering network candidates.")) }, 8000)
      const listener = () => { if (c.pc.iceGatheringState === "complete") { clearTimeout(timer); c.pc.removeEventListener("icegatheringstatechange", listener); resolve() } }
      c.pc.addEventListener("icegatheringstatechange", listener); listener()
    })
  }
  private async signal(c: Connection, kind: DirectSignal["kind"]) {
    // An explicit close can be signed after local teardown, but never after a
    // replacement session or identity has superseded it.
    const canSignal = () => kind === "close" ? this.current(c) && this.dependencies.allowed(c.peer, !!c.manual) : this.active(c)
    if (!canSignal()) throw fail()
    const sdp = c.pc.localDescription?.sdp
    if (kind !== "close" && !validDirectSdp(sdp)) throw fail("Unsupported or relay-containing direct session description.")
    if (c.manual && kind !== "close" && !sdp?.includes("a=candidate:")) {
      throw fail("No direct network candidate. Try STUN on both devices or change networks.")
    }
    const now = Date.now()
    const signal = await signDirectSignal({ version: 1, policy: "direct-only", sender: this.identity.publicKey, recipient: c.peer, session: c.session, kind, timestamp: now, expiresAt: now + DIRECT_SIGNAL_TTL, ...(kind === "close" ? {} : { sdp }) }, this.identity)
    if (!canSignal()) throw fail()
    if (c.manual) return kind === "close" ? undefined : pairingCode(signal)
    await this.dependencies.signal(signal)
  }
  private async offer(c: Connection) {
    this.attach(c, c.pc.createDataChannel("serotine-direct-v1", { ordered: true }))
    await c.pc.setLocalDescription(await c.pc.createOffer())
    await this.gathered(c)
    return this.signal(c, "offer")
  }
  private async answer(c: Connection, signal: DirectSignal) {
    await c.pc.setRemoteDescription({ type: "offer", sdp: signal.sdp })
    await c.pc.setLocalDescription(await c.pc.createAnswer())
    await this.gathered(c)
    return this.signal(c, "answer")
  }
  connect = async (peer: string) => {
    const c = this.make(peer, crypto.randomUUID())
    try { await this.offer(c) }
    catch (error) { this.stop(c, error instanceof Error ? error.message : "Direct setup failed."); throw error }
  }
  private consumed = new Map<string, number>()
  pair = async (peer: string, code: string, discovery: string): Promise<string | undefined> => {
    if (this.disposed || !this.dependencies.allowed(peer, true)) throw fail("Add and verify this contact first.")
    const signal = code ? await parsePairingCode(code, peer, this.identity.publicKey) : undefined
    for (const [id, expiry] of this.consumed) if (expiry <= Date.now()) this.consumed.delete(id)
    const id = signal && [peer, signal.session, signal.kind].join(":")
    if (id && this.consumed.has(id)) throw fail("This setup code was already used.")
    if (this.consumed.size >= 128) throw fail("Too many setup attempts. Wait one minute.")
    const current = this.connections.get(peer)
    if (signal?.kind === "answer") {
      if (!current?.manual || !this.active(current) || current.session !== signal.session
        || current.pc.signalingState !== "have-local-offer") throw fail("This answer belongs to another connection.")
      this.consumed.set(id!, signal.expiresAt)
      try { await current.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp }) }
      catch { this.stop(current, "Invalid answer."); throw fail("Could not use this answer. Start again.") }
      return
    }
    if (current && this.active(current)) throw fail("Disconnect the current session before starting another.")
    const c = this.make(peer, signal?.session ?? crypto.randomUUID(), discovery)
    if (signal) this.consumed.set(id!, signal.expiresAt)
    try { return await (signal ? this.answer(c, signal) : this.offer(c)) }
    catch (error) { this.stop(c, "Direct setup failed."); throw error }
  }
  receiveSignal = async (signal: DirectSignal) => {
    if (PEER_ONLY || !signal || this.disposed || signal.recipient !== this.identity.publicKey || !this.dependencies.allowed(signal.sender, false) || !await validDirectSignal(signal)) return
    if (this.disposed || !this.dependencies.allowed(signal.sender, false)) return
    const existing = this.connections.get(signal.sender)
    if (existing?.manual && !existing.stopped) return
    const key = `${signal.sender}:${signal.session}:${signal.kind}`
    if (this.seen.has(key)) return
    if (this.seen.size > 2000) this.seen.clear()
    this.seen.add(key)
    let c = this.connections.get(signal.sender)
    if (signal.kind === "close") { if (c?.session === signal.session) this.stop(c, "The other person closed the direct connection.", "unavailable"); return }
    if (signal.kind === "answer") {
      if (!c || !this.active(c) || c.session !== signal.session || c.pc.signalingState !== "have-local-offer") return
      try { await c.pc.setRemoteDescription({ type: "answer", sdp: signal.sdp }) }
      catch { this.stop(c, "The authenticated direct answer could not be applied. Reconnect and retry directly.") }
      return
    }
    // Crossed offers use one deterministic initiator; never combine sessions.
    if (c?.status.state === "connecting" && this.identity.publicKey < signal.sender) return
    c = this.make(signal.sender, signal.session)
    try {
      await this.answer(c, signal)
    } catch (error) { this.stop(c, error instanceof Error ? error.message : "Invalid direct setup.") }
  }
  private async frame(c: Connection, wire: string) {
    const limit = Math.min(16384, c.pc.sctp?.maxMessageSize || 16384)
    if (new TextEncoder().encode(wire).byteLength > limit) throw fail("The peer's data-channel message limit is too small.")
    const deadline = Date.now() + 10_000
    while (c.channel && c.channel.bufferedAmount > 64 * 1024) {
      if (!this.active(c) || Date.now() > deadline) throw fail("Direct transfer stalled. Reconnect and retry directly.")
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    await this.route(c)
    c.channel!.send(wire)
  }
  private async encrypted(c: Connection, id: string, value: object) {
    const key = await this.deviceKey()
    const encrypted = await encryptForPeer(JSON.stringify({ session: c.session, ...value }), key, c.peer)
    const limit = Math.min(16384, c.pc.sctp?.maxMessageSize || 16384)
    const frames = rustClient ? rustClient.directFrames(id, encrypted, limit) : this.legacyFrames(id, encrypted, limit)
    const send = c.wire.then(async () => { for (const wire of frames) await this.frame(c, wire) })
    c.wire = send.catch(() => {}); await send
  }
  private legacyFrames(id: string, encrypted: string, limit: number) {
    const size = Math.min(8000, Math.floor(limit / 2))
    if (size < 512 || encrypted.length > MAX_DIRECT_PACKET) throw fail("This direct event exceeds the supported bound.")
    const count = Math.ceil(encrypted.length / size)
    return Array.from({ length: count }, (_, index) => JSON.stringify({ id, index, count, data: encrypted.slice(index * size, (index + 1) * size) }))
  }
  private legacyAppend(c: Connection, raw: string) {
    const frame = JSON.parse(raw) as { id: string; index: number; count: number; data: string }
    if (typeof frame.id !== "string" || frame.id.length > 100 || !Number.isInteger(frame.count) || frame.count < 1 || frame.count > Math.ceil(MAX_DIRECT_PACKET / 512)
      || !Number.isInteger(frame.index) || frame.index < 0 || frame.index >= frame.count || typeof frame.data !== "string" || frame.data.length > 8000 || Object.keys(frame).length !== 4) throw fail("Invalid direct frame.")
    if (!c.assembly) c.assembly = { id: frame.id, count: frame.count, pieces: [], bytes: 0 }
    const a = c.assembly
    if (a.id !== frame.id || a.count !== frame.count || frame.index !== a.pieces.length || a.bytes + frame.data.length > MAX_DIRECT_PACKET) throw fail("Interleaved or oversized direct event rejected.")
    a.pieces.push(frame.data); a.bytes += frame.data.length
    if (a.pieces.length !== a.count) return
    c.assembly = undefined
    return a.pieces.join("")
  }
  private async receive(c: Connection, raw: string) {
    await this.route(c)
    if (c.manual && !c.keyReceived) {
      const hello = JSON.parse(raw)
      if (!hello || hello.session !== c.session || !hello.bundle || Object.keys(hello).length !== 2) throw fail("Invalid key exchange.")
      await bindDirectPeer(await this.deviceKey(), c.peer, hello.bundle)
      await this.route(c)
      c.keyReceived = true
      this.connected(c)
      return
    }
    const packet = rustClient
      ? (c.receiver ??= new rustClient.DirectAssembly()).append(raw)
      : this.legacyAppend(c, raw)
    if (packet === undefined) return
    const key = await this.deviceKey()
    const value = JSON.parse(await decryptFromPeer(packet, key, c.peer, "incoming")) as { session: string; event?: MessagingEvent; ack?: string }
    if (value.session !== c.session || !this.active(c)) throw fail("The direct event belongs to another session.")
    // Recheck after asynchronous decryption before trusting an ACK or event.
    await this.route(c)
    if (value.ack) { if (c.pending?.id === value.ack) { c.pending.resolve(); c.pending = undefined }; return }
    const event = value.event
    if (!event || event.author !== c.peer || event.conversationId !== this.identity.publicKey || event.route !== "direct-only") throw fail("The direct event's identity or route is invalid.")
    await this.dependencies.event(event)
    await this.encrypted(c, crypto.randomUUID(), { ack: event.id })
  }
  send = async (peer: string, event: MessagingEvent) => {
    const c = this.connections.get(peer)
    if (!c || c.sending) throw fail(c?.sending ? "Wait for the current direct transfer to finish." : undefined)
    if (c.status.state !== "connected" || !this.active(c)) throw fail()
    if (event.route !== "direct-only" || event.author !== this.identity.publicKey || event.conversationId !== peer || event.group || event.recipients.length !== 1 || event.recipients[0] !== peer) throw fail("The direct event's identity or route is invalid.")
    // Reserve synchronously: two callers must not both pass before getStats resolves.
    c.sending = true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await this.route(c)
      const ack = new Promise<void>((resolve, reject) => {
        c.pending = { id: event.id, resolve, reject }
        timer = setTimeout(() => {
          if (c.pending?.id === event.id) this.stop(c, "Delivery is unconfirmed. Reconnect and retry directly with the same message ID.")
        }, 15_000)
      })
      // Attach a rejection handler before encryption can fail.
      void ack.catch(() => {})
      await this.encrypted(c, event.id, { event }); await ack
    } catch (error) {
      // An interrupted packet may have left partial assembly at the peer.
      // Do not reuse this channel; a retry must negotiate a fresh session.
      this.stop(c, error instanceof Error ? error.message : "Direct delivery unconfirmed. Reconnect and retry directly.")
      throw error
    } finally { clearTimeout(timer); c.pending = undefined; c.sending = false }
  }
  disconnect(peer: string) { const c = this.connections.get(peer); if (c && !c.stopped) { void this.signal(c, "close").catch(() => {}); this.stop(c, "Direct connection closed.", "idle") } }
  dispose() { this.disposed = true; for (const c of this.connections.values()) this.stop(c, "This identity is no longer active.", "idle"); this.connections.clear() }
}
