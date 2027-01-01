"use client"

import { PEER_ONLY } from "@/lib/peer-mode"
import { useEffect, useRef, useState } from "react"
import { PeerPairing } from "./peer-pairing"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DIRECT_FILE_BYTES, DIRECT_NOTICE } from "@/lib/direct-protocol"
import type { MessagingContextValue } from "@/lib/messaging-types"

/** How new messages reach one person. The usual relay needs no attention, so only Force P2P,
 * which works while both people are online, keeps its connection in view. */
export function DirectDelivery({ messaging, conversationId, privateMode, open, onOpenChange }: {
  messaging: MessagingContextValue; conversationId: string; privateMode: boolean; open: boolean; onOpenChange: (open: boolean) => void
}) {
  const direct = messaging.getDeliveryMode(conversationId) === "direct-only", status = messaging.getDirectStatus(conversationId)
  const codes = messaging.usesPairingCodes(conversationId)
  const [pairOpen, setPairOpen] = useState(false)
  const [consent, setConsent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("")
  const [progress, setProgress] = useState<number | null>(null)
  const transfer = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => () => { transfer.current?.abort() }, [conversationId])
  const act = async (action: () => Promise<unknown>, done?: () => void) => { setBusy(true); setError(""); try { await action(); done?.() } catch (cause) { setError(cause instanceof Error ? cause.message : "Direct setup failed.") } finally { setBusy(false) } }
  const showPairing = () => {
    if (PEER_ONLY) onOpenChange(true)
    else { onOpenChange(false); setPairOpen(true) }
  }
  return <>
    {direct && <div className="thread-bar">
      <p role="status">{codes && status.state === "idle" ? "Pair to send directly" : status.reason}</p>
      {codes ? <Button size="sm" variant="outline" disabled={busy || progress !== null || !messaging.canPairByCode} onClick={showPairing}>{status.state === "connected" ? "Connection details" : "Pair devices"}</Button> :
      <Button size="sm" variant="outline" disabled={busy || status.state === "connecting" || progress !== null} onClick={() => void act(() => messaging.connectDirect(conversationId))}>{status.state === "connected" ? "Reconnect directly" : "Connect directly"}</Button>}
      {!privateMode && (!codes || status.state === "connected") && <><input ref={picker} type="file" aria-label="Direct file, up to 2 MiB" className="hidden" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ""; if (!file) return
        if (file.size > DIRECT_FILE_BYTES) { setError("Choose a file up to 2 MiB. This file has not been uploaded."); return }
        const controller = new AbortController(); transfer.current = controller; setProgress(0)
        void act(() => messaging.sendDirectFile(conversationId, file, controller.signal, setProgress)).finally(() => { setProgress(null); transfer.current = null })
      }} /><Button size="sm" variant="outline" disabled={busy || status.state !== "connected" || progress !== null} onClick={() => picker.current?.click()}>Send direct file · 2 MiB max</Button></>}
      {progress !== null && <><progress aria-label="Direct file transfer" max={100} value={progress} /><span>{progress}%</span><Button size="sm" variant="ghost" onClick={() => transfer.current?.abort()}>Cancel transfer</Button></>}
      {!PEER_ONLY && <Button size="sm" variant="ghost" onClick={() => onOpenChange(true)}>Delivery settings</Button>}
      {error && !open && <p role="alert" className="basis-full text-destructive">{error}</p>}
    </div>}
    {codes && <PeerPairing peer={conversationId} messaging={messaging} open={PEER_ONLY ? open : pairOpen}
      onOpenChange={PEER_ONLY ? onOpenChange : setPairOpen} />}
    {!PEER_ONLY && <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Delivery settings</DialogTitle>
        <DialogDescription>{codes ? "This chat uses pairing codes. Messages are never retried through the relay." : direct ? "This chat connects directly with server-assisted setup." : "This chat currently uses the encrypted relay."}</DialogDescription>
      </DialogHeader>
      <p>{DIRECT_NOTICE}</p>
      <p className="help">Direct delivery supports text and files up to 2 MiB. Other chats, account sync and calls still use the server. Changing delivery keeps your history.</p>
      {error && <p role="alert">{error}</p>}
      {messaging.canPairByCode ? <>
        <Button className="dialog-main" disabled={busy || progress !== null} onClick={() => {
          if (codes) showPairing()
          else void act(() => messaging.setDeliveryMode(conversationId, "direct-only", "code"), showPairing)
        }}>{codes && status.state === "connected" ? "Connection details" : "Pair devices"}</Button>
        <p className="help">Exchange codes privately to set up this chat without a server. This choice stays on until you change it here.</p>
      </> : <p className="help">Pairing codes are unavailable for identities that require v5.</p>}
      {!direct && <details>
        <summary className="cursor-pointer">Connect directly with server assistance</summary>
        <label className="check"><input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />I agree to online-only delivery, network address sharing and setup through the server.</label>
        <Button variant="outline" disabled={!consent || busy} onClick={() => void act(() => messaging.setDeliveryMode(conversationId, "direct-only", "assisted"), () => onOpenChange(false))}>Enable Force P2P</Button>
      </details>}
      {direct && <Button variant="outline" disabled={busy || progress !== null} onClick={() => void act(() => messaging.setDeliveryMode(conversationId, "relay"), () => { setPairOpen(false); onOpenChange(false) })}>Use encrypted relay for new messages</Button>}
    </DialogContent></Dialog>}
  </>
}
