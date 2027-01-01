import { rustClient } from "../rust-client"
import { PeerKeyError } from "../pq-peer"
import { protectV5Header, unprotectV5Header } from "../pq-envelope"
import { encoder } from "../pq-public"
import { MAX_PACKET_LENGTH } from "../protocol"
import { claim, directory, requireV5 } from "./directory"
import { withVault, type Vault } from "./vault"

export const sendId = (peer: string, id: string) => "out/" + peer + "/" + id
export const receiveId = (sender: string, recipient: string, id: string) => "in/" + sender + "/" + recipient + "/" + id

// Only capabilities scoped to the current vault lock and peer are exposed.
// Rust handles the packet format, fanout, body, retries and commit decision.
function port(v: Vault, key: CryptoKey, peer: string) {
  return {
    owner: v.owner, source: v.snapshot.device,
    failure: (message: string) => new PeerKeyError(message),
    decode: (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    cached: (id: string) => v.cached(id),
    commit: (id: string, value?: object) => v.commit(value && { id, value }),
    async roster(address: string) {
      const { head, devices } = await directory(key, address, v.snapshot.pins)
      return JSON.stringify({ head, devices: Object.fromEntries(devices) })
    },
    async wrap(target: string, address: string, identity: string, data: string) {
      const offer = v.snapshot.sessions.includes(target) ? undefined : await claim(key, v.snapshot.device, address, target, identity)
      return JSON.stringify(v.transition("seal", { peer: target, data, offer }))
    },
    unwrapFrame: (source: string, initial: boolean, data: string) =>
      v.transition<{ data: string }>("open", { peer: source, initial, data }).data,
    protect: (header: string) => protectV5Header(header, key, peer),
    unprotect: (header: string, direction: "incoming" | "outgoing") => unprotectV5Header(header, key, peer, direction),
  }
}

export function sealV5(message: string, key: CryptoKey, peer: string, eventId?: string) {
  return withVault(key, async v => {
    requireV5(rustClient?.sealV5)
    return rustClient.sealV5(port(v, key, peer), peer, encoder.encode(message), eventId ?? crypto.randomUUID(), eventId !== undefined)
  })
}
export function openV5(packed: string, key: CryptoKey, peer: string, direction: "incoming" | "outgoing", eventId?: string) {
  return withVault(key, async v => {
    requireV5(rustClient?.openV5 && packed.length <= MAX_PACKET_LENGTH)
    return rustClient.openV5(port(v, key, peer), peer, packed, direction, eventId)
  })
}
