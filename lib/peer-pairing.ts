import { rustClient } from "./rust-client"
import { validDirectSignal, type DirectSignal } from "./direct-protocol"

// Never put an SDP in a URL. The signed, short-lived offer and answer are
// exchanged outside the site. The public key bundles travel inside WebRTC.
const PREFIX = "serotine-link-1."
export const MAX_CODE = 32_768

export function pairingCode(signal: DirectSignal) {
  if (rustClient) return rustClient.pairingCode(JSON.stringify(signal))
  if (signal.kind === "close") throw new Error("Closing a link needs no setup code.")
  // The validated SDP and protocol fields are ASCII.
  const text = PREFIX + btoa(JSON.stringify(signal)).replaceAll("+", "-").replaceAll("/", "_")
  if (text.length > MAX_CODE) throw new Error("The setup code is too large.")
  return text
}

export async function parsePairingCode(text: string, peer: string, owner: string) {
  if (rustClient) return JSON.parse(rustClient.readPairingCode(text, peer, owner, Date.now())) as DirectSignal
  const invalid = new Error("Invalid or expired code. Check the contact and ask for a fresh code.")
  if (text.length > MAX_CODE) throw invalid
  const code = text.trim()
  if (!code.startsWith(PREFIX)) throw invalid
  let signal: DirectSignal
  try {
    signal = JSON.parse(atob(code.slice(PREFIX.length).replaceAll("-", "+").replaceAll("_", "/")))
  } catch { throw invalid }
  if (!signal || !["offer", "answer"].includes(signal.kind)
    || signal.sender !== peer || signal.recipient !== owner
    || !await validDirectSignal(signal)
    || pairingCode(signal) !== code) throw invalid
  return signal
}

// Optional IP discovery only. A code can never select a STUN or TURN host.
export function discoveryServer(value: string): RTCIceServer[] {
  if (rustClient) {
    const urls = rustClient.discoveryServer(value)
    return urls ? [{ urls }] : []
  }
  if (!value) return []
  const [host, port, extra] = value.split(":")
  if (extra !== undefined || !host.includes(".") || host.length > 253
    || !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
    || !/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535) {
    throw new Error("Enter a STUN hostname and port, or leave the field empty.")
  }
  return [{ urls: "stun:" + host + ":" + port }]
}
