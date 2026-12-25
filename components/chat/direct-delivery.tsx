"use client"

import { useEffect, useRef, useState } from "react"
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
  const [consent, setConsent] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("")
  const [progress, setProgress] = useState<number | null>(null)
  const transfer = useRef<AbortController | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => () => { transfer.current?.abort() }, [conversationId])
  const act = async (action: () => Promise<unknown>, done?: () => void) => { setBusy(true); setError(""); try { await action(); done?.() } catch (cause) { setError(cause instanceof Error ? cause.message : "Direct setup failed.") } finally { setBusy(false) } }
  return <>
    {direct && <div className="thread-bar">
      <p role="status">{status.reason}</p>
      <Button size="sm" variant="outline" disabled={busy || status.state === "connecting" || progress !== null} onClick={() => void act(() => messaging.connectDirect(conversationId))}>{status.state === "connected" ? "Reconnect directly" : "Connect directly"}</Button>
      {!privateMode && <><input ref={picker} type="file" aria-label="Direct file, up to 2 MiB" className="hidden" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ""; if (!file) return
        if (file.size > DIRECT_FILE_BYTES) { setError("Choose a file up to 2 MiB. This file has not been uploaded."); return }
        const controller = new AbortController(); transfer.current = controller; setProgress(0)
        void act(() => messaging.sendDirectFile(conversationId, file, controller.signal, setProgress)).finally(() => { setProgress(null); transfer.current = null })
      }} /><Button size="sm" variant="outline" disabled={busy || status.state !== "connected" || progress !== null} onClick={() => picker.current?.click()}>Send direct file · 2 MiB max</Button></>}
      {progress !== null && <><progress aria-label="Direct file transfer" max={100} value={progress} /><span>{progress}%</span><Button size="sm" variant="ghost" onClick={() => transfer.current?.abort()}>Cancel transfer</Button></>}
      <Button size="sm" variant="ghost" onClick={() => onOpenChange(true)}>Delivery settings</Button>
      {error && !open && <p role="alert" className="basis-full text-destructive">{error}</p>}
    </div>}
    <Dialog open={open} onOpenChange={onOpenChange}><DialogContent>
      <DialogHeader><DialogTitle>Delivery settings</DialogTitle><DialogDescription>{direct ? "Force P2P is on. New messages go straight to this person’s device." : "New messages travel through the encrypted relay."}</DialogDescription></DialogHeader>
      <p className="text-sm leading-relaxed">{DIRECT_NOTICE}</p>
      <p className="text-sm leading-relaxed text-muted-foreground">Earlier relay traffic remains earlier traffic. Switching modes does not resend pending direct messages. Force P2P supports text and files up to 2 MiB; polls, edits, pins, voice recording and server file tools are unavailable.</p>
      {!direct ? <><label className="flex items-start gap-2.5 text-sm"><input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={consent} onChange={event => setConsent(event.target.checked)} />I understand online-only delivery and network address sharing.</label><Button className="justify-self-start" disabled={!consent || busy} onClick={() => void act(() => messaging.setDeliveryMode(conversationId, "direct-only"), () => onOpenChange(false))}>Enable Force P2P</Button></>
        : <Button className="justify-self-start" variant="outline" disabled={busy || progress !== null} onClick={() => void act(() => messaging.setDeliveryMode(conversationId, "relay"), () => onOpenChange(false))}>Use encrypted relay for new messages</Button>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </DialogContent></Dialog>
  </>
}
