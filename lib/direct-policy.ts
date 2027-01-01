// Keep the older direct-only marker intact for clients that predate code pairing.
export function codePairingKey(owner: string, peer: string) {
  return `serotine.pair-by-code.v1:${owner}:${peer}`
}
export function hasCodePairing(owner: string, peer: string) {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(codePairingKey(owner, peer)) === "1" }
  catch { return true } // If the policy cannot be read, do not contact a server for this peer.
}

/** Shared last-moment guard for server-backed attachment operations. */
export function assertRelayFileRoute(owner: string, conversationId: string) {
  let direct: boolean
  try { direct = typeof localStorage !== "undefined" && localStorage.getItem(`serotine.direct.v1:${owner}:${conversationId}`) === "1" }
  catch { throw new Error("The conversation delivery policy could not be verified. Upload is blocked.") }
  if (direct || hasCodePairing(owner, conversationId)) throw new Error("Force P2P does not upload files to server storage. Use Send direct file, up to 2 MiB.")
}
