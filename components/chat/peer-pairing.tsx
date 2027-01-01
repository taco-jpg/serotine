"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Textarea } from "@/components/ui/textarea"
import { Input } from "@/components/ui/input"
import { shortAddress } from "@/lib/identity"
import { MAX_CODE } from "@/lib/peer-pairing"
import type { MessagingContextValue } from "@/lib/messaging-types"

type Props = {
  messaging: MessagingContextValue
  peer: string
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function PeerPairing({ messaging, peer, open, onOpenChange }: Props) {
  const [incoming, setIncoming] = useState("")
  const [outgoing, setOutgoing] = useState("")
  const [reply, setReply] = useState(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")
  const [copied, setCopied] = useState(false)
  const [consent, setConsent] = useState(false)
  const [internet, setInternet] = useState(false)
  const [server, setServer] = useState("stun.l.google.com:19302")
  const status = messaging.getDirectStatus(peer)
  const waiting = status.state === "connecting", connected = status.state === "connected"
  useEffect(() => {
    if (!waiting) { setOutgoing(""); setIncoming(""); setReply(false); setCopied(false); setConsent(false) }
  }, [waiting, connected])
  useEffect(() => {
    if (!outgoing) return
    const timer = setTimeout(() => { setOutgoing(""); setCopied(false) }, 60_000)
    return () => clearTimeout(timer)
  }, [outgoing])

  async function pair(code: string) {
    if (!consent || working) return
    setWorking(true); setError("")
    try {
      const result = await messaging.pairDirect(peer, code, internet ? server.trim() : "")
      setIncoming(""); setCopied(false)
      setOutgoing(result ?? ""); setReply(!!code)
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Pairing failed. Try a new code.") }
    finally { setWorking(false) }
  }

  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[90dvh] overflow-y-auto">
    <DialogHeader>
      <DialogTitle>{connected ? "Connected directly" : "Pair devices"}</DialogTitle>
      <DialogDescription>{shortAddress(peer)} · Keep both chats open. Your contact may see your network address.</DialogDescription>
    </DialogHeader>
    {connected ? <p>Messages and files travel between your devices. Compare fingerprints in Security before sharing sensitive information.</p> : <>
      {!waiting && <>
        <p>One person creates a code. The other pastes it here and sends back the reply code. Use a trusted channel and keep both codes private.</p>
        <label className="check"><input type="checkbox" checked={internet} onChange={event => setInternet(event.target.checked)} />Use STUN to connect across networks</label>
        {internet && <div className="space-y-1">
          <Input aria-label="STUN host and port" value={server} disabled={working} autoComplete="off" spellCheck={false} onChange={event => setServer(event.target.value)} />
          <p className="help">This optional server sees your IP address and helps find a direct route. You can enter your own server.</p>
        </div>}
        <label className="check"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />I verified this contact and agree to share network information.</label>
        <Button disabled={!consent || working || !!incoming.trim()} onClick={() => void pair("")}>Create connection code</Button>
      </>}
      {outgoing && <div className="space-y-2">
        <p>{reply ? "Send this reply to the person who started the connection." : "Send this to your contact, then paste their reply below."} Codes expire in one minute.</p>
        <Textarea aria-label="Your connection code" readOnly rows={2} className="max-h-24 break-all font-mono text-xs" value={outgoing} onFocus={e => e.target.select()} />
        <Button variant="outline" size="sm" onClick={async () => {
          try { await navigator.clipboard.writeText(outgoing); setCopied(true) }
          catch { setError("Select and copy the code above.") }
        }}>{copied ? "Copied" : "Copy code"}</Button>
      </div>}
      {!reply && <div className="space-y-2">
        <Textarea aria-label="Contact’s connection code" rows={2} className="max-h-24 break-all font-mono text-xs" placeholder={waiting ? "Paste the reply code" : "Already have a code? Paste it here."} value={incoming} onChange={event => setIncoming(event.target.value)} maxLength={MAX_CODE} autoComplete="off" spellCheck={false} />
        <Button disabled={working || !consent || !incoming.trim()} onClick={() => void pair(incoming.trim())}>Use code</Button>
      </div>}
      {waiting && !outgoing && <p role="status">Waiting for the other device. If the code expired, cancel and try again.</p>}
    </>}
    {error && <p role="alert">{error}</p>}
    {(waiting || connected) && <Button variant="outline" onClick={() => { messaging.disconnectDirect(peer); setError("") }}>{connected ? "Disconnect" : "Cancel pairing"}</Button>}
    {connected && <Button onClick={() => onOpenChange(false)}>Back to chat</Button>}
  </DialogContent></Dialog>
}
