"use client"

import { useEffect, useRef, useState } from "react"
import { Loader2 } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { requestAiSummary } from "@/lib/ai-summary-client"
import { selectSummaryRange } from "@/lib/ai-summary"
import type { Identity } from "@/lib/identity"
import type { MessageRecord } from "@/lib/messaging-types"

// Mount only while open. The preview and generated result never enter draft or history storage.
export function AiSummaryDialog({ identity, conversationId, messages, isAllowed, canSend = true, onClose, onSend }: {
  identity: Identity
  conversationId: string
  messages: readonly MessageRecord[]
  isAllowed: () => boolean
  canSend?: boolean
  onClose: () => void
  onSend: (summary: string) => Promise<void>
}) {
  const [range] = useState(() => selectSummaryRange(messages, conversationId, identity.publicKey))
  const [summary, setSummary] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(false)
  const request = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    mounted.current = true
    const cancel = () => { request.current?.abort(); closeRef.current() }
    window.addEventListener("serotine:identity-changing", cancel)
    return () => { mounted.current = false; request.current?.abort(); window.removeEventListener("serotine:identity-changing", cancel) }
  }, [])
  const close = () => { request.current?.abort(); setSummary(""); onClose() }
  const generate = async () => {
    if (busy || !range.messages.length || !isAllowed()) return
    const controller = new AbortController()
    request.current = controller; setBusy(true); setError("")
    try {
      const result = await requestAiSummary(identity, range.messages, controller.signal, isAllowed)
      if (mounted.current && !controller.signal.aborted && request.current === controller && isAllowed()) setSummary(result)
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted) setError(cause instanceof Error ? cause.message : "The summary could not be generated. Try again.")
    } finally { if (mounted.current && request.current === controller) { request.current = null; setBusy(false) } }
  }
  const send = async () => {
    if (sending || !summary || !isAllowed() || !canSend) return
    setSending(true); setError("")
    try { await onSend(summary); if (mounted.current) close() }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "The summary could not be sent. Your draft is unchanged.") }
    finally { if (mounted.current) setSending(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open) close() }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
    <DialogHeader><DialogTitle>{summary ? "Your local summary" : "Summarize conversation"}</DialogTitle><DialogDescription>{summary ? "This result is not sent to other participants. The app keeps it only in this dialog until you close it or leave the conversation." : "Review the exact message text that will be shared before continuing."}</DialogDescription></DialogHeader>
    {summary ? <div className="stack"><div role="region" aria-label="Generated summary" tabIndex={0} className="well max-h-[45dvh] overflow-y-auto whitespace-pre-wrap break-words">{summary}</div><p className="help">AI can make mistakes. Check the original messages. “Send summary” shares this result with the conversation as an ordinary message.</p></div> : <div className="stack">
      <div className="set"><p className="font-semibold">The text below will be sent as readable text to the Serotine server and Cloudflare AI.</p><p className="help">This is an exception to end-to-end encryption: the server and AI provider can read the submitted text. Ordinary text may contain sensitive information; review it before sharing. Private messages, access-key messages, files, and polls are excluded. Contact names and addresses are not added to the text.</p></div>
      <div className="field"><div role="region" aria-label="Messages to summarize" tabIndex={0} className="well max-h-[30dvh] space-y-3 overflow-y-auto">{range.messages.length ? range.messages.map((message, index) => <div key={index}><p className="text-xs font-semibold">{message.speaker}</p><p className="whitespace-pre-wrap break-words">{message.text}</p></div>) : <p className="help">There are no eligible ordinary messages in this range.</p>}</div>
      <p className="help">{range.mode === "since-reply" ? "Ordinary messages since your last sent text reply." : "No earlier text reply was found. Using ordinary messages from the last 24 hours."} {range.messages.length} message{range.messages.length === 1 ? "" : "s"}.{range.truncated && " Limited to the most recent text that fits; some text is shortened."}{range.fromTimestamp !== undefined && range.toTimestamp !== undefined && <> {new Date(range.fromTimestamp).toLocaleString()} – {new Date(range.toTimestamp).toLocaleString()}</>}</p></div>
      <p className="help">The summary is shown only here in the app. This action does not send a chat message. Cancelling cannot recall text already submitted to the server or provider.</p>
    </div>}
    {error && <p role="alert">{error}</p>}
    <DialogFooter><Button variant="secondary" onClick={close}>{busy ? "Cancel request" : summary ? "Close summary" : "Cancel"}</Button>{summary ? <Button disabled={sending || !isAllowed() || !canSend} onClick={() => void send()}>{sending && <Loader2 className="size-4 animate-spin" />}Send summary</Button> : <Button disabled={busy || !range.messages.length || !isAllowed()} onClick={() => void generate()}>{busy && <Loader2 className="size-4 animate-spin" />}{busy ? "Summarizing…" : "Send to AI and summarize"}</Button>}</DialogFooter>
  </DialogContent></Dialog>
}
