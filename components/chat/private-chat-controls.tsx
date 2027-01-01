"use client"

import { useEffect, useRef, useState } from "react"
import { Check, Copy, Eye, EyeOff, Loader2, Trash2 } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import type { PrivateTtlSeconds } from "@/lib/messaging-types"
import { MAX_MESSAGE_LENGTH } from "@/lib/protocol"

export const privateDurationLabel = (seconds: number) => seconds === 300 ? "5 minutes" : seconds === 3600 ? "1 hour" : "24 hours"
const durationOptions = <><option value="300">5 minutes</option><option value="3600">1 hour</option><option value="86400">24 hours</option></>
const errorText = (cause: unknown) => cause instanceof Error ? cause.message : "That action could not be completed. Try again."

function PrivateModeDetails() {
  return <details className="more"><summary>How private messages work</summary><div><p>Both people must enable a compatible Private Chat plugin before new private messages can be sent. Timers start when a message is sent. Private messages are excluded from backups, search, and pins.</p><p>A recipient can keep a copy or screenshot. Expiration does not revoke an access key; revoke it with the service that issued it when needed.</p><p>Encrypted relay copies age out under the relay’s retention policy; destroying history does not immediately erase them. Existing timers keep running if the plugin is disabled or removed.</p></div></details>
}

export function PrivateChatControls({ open, onOpenChange, ttlSeconds, disabled, pluginEnabled, available, availabilityReason, onCheckPeer, onManagePlugins, onSetMode, onDestroy }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  ttlSeconds: PrivateTtlSeconds
  disabled: boolean
  pluginEnabled: boolean
  available: boolean
  availabilityReason: string
  onCheckPeer: () => Promise<void>
  onManagePlugins: () => void
  onSetMode: (seconds: PrivateTtlSeconds) => Promise<void>
  onDestroy: () => Promise<void>
}) {
  const [selected, setSelected] = useState(ttlSeconds)
  const [busy, setBusy] = useState(false)
  const [confirmDestroy, setConfirmDestroy] = useState(false)
  const [error, setError] = useState("")
  const [checking, setChecking] = useState(false)
  const cancelDestroy = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (open) { setSelected(ttlSeconds); setConfirmDestroy(false); setError("") } }, [open, ttlSeconds])
  useEffect(() => { if (confirmDestroy) cancelDestroy.current?.focus() }, [confirmDestroy])
  const act = async (action: () => Promise<void>) => {
    if (busy || disabled) return
    setBusy(true); setError("")
    try { await action(); onOpenChange(false) } catch (cause) { setError(errorText(cause)) } finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value) }}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>{confirmDestroy ? "Destroy private history?" : "Private chat"}</DialogTitle><DialogDescription>{confirmDestroy ? "Remove all private messages and access keys sent so far in this conversation. This cannot be undone." : "Set a shared timer for new text messages in this direct conversation."}</DialogDescription></DialogHeader>
    {confirmDestroy ? <><p className="help">They disappear here immediately. The other person’s updated Serotine removes them when it receives the request. Ordinary messages remain. Copies or screenshots they saved cannot be removed.</p>{error && <p role="alert">{error}</p>}<DialogFooter><Button ref={cancelDestroy} variant="secondary" disabled={busy} onClick={() => setConfirmDestroy(false)}>Cancel</Button><Button variant="destructive" disabled={busy || disabled} onClick={() => void act(onDestroy)}>{busy && <Loader2 className="size-4 animate-spin" />}Destroy private history</Button></DialogFooter></> : <div className="stack">
      <div className="field"><Label htmlFor="private-chat-duration">New messages disappear after</Label><select id="private-chat-duration" value={selected} disabled={busy || disabled} onChange={event => setSelected(Number(event.target.value) as PrivateTtlSeconds)}><option value="0">Off — keep new messages</option><optgroup label="Private timers" disabled={!available}>{durationOptions}</optgroup></select><p className="help">Applies to both people’s new messages. Existing timers keep running. Private mode supports plain text and access keys.</p></div>
      <div className="set rule"><p role="status">{available ? "Both people have compatible Private Chat enabled." : availabilityReason}</p>{!available && ttlSeconds > 0 && <p className="help">Sending private messages is paused. You can turn the timer off to resume ordinary messaging. Existing timers continue.</p>}<div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={disabled || busy || checking || !pluginEnabled} onClick={async () => { setChecking(true); setError(""); try { await onCheckPeer() } catch (cause) { setError(errorText(cause)) } finally { setChecking(false) } }}>{checking && <Loader2 className="size-4 animate-spin" />}Check peer support</Button><Button variant="ghost" disabled={busy} onClick={onManagePlugins}>Manage plugins</Button></div><PrivateModeDetails /></div>
      <div className="rule -my-1.5 !pt-1.5"><button type="button" className="details-row flush text-destructive" disabled={busy || disabled} onClick={() => setConfirmDestroy(true)}><Trash2 /><span>Destroy private history</span></button></div>
      {error && <p role="alert">{error}</p>}
      <DialogFooter><Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button><Button disabled={busy || disabled || selected === ttlSeconds || (selected > 0 && !available)} onClick={() => void act(() => onSetMode(selected))}>{busy && <Loader2 className="size-4 animate-spin" />}Save timer</Button></DialogFooter>
    </div>}
  </DialogContent></Dialog>
}

// Mounted only while open, so cancelling or switching conversations discards the input.
export function ShareSecretDialog({ recipientName, recipientAddress, disabled, onClose, onSend }: {
  recipientName: string
  recipientAddress: string
  disabled: boolean
  onClose: () => void
  onSend: (content: string, ttlSeconds: number) => Promise<void>
}) {
  const [secret, setSecret] = useState("")
  const [revealed, setRevealed] = useState(false)
  const [ttlSeconds, setTtlSeconds] = useState(3600)
  const [copiedAddress, setCopiedAddress] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    const hide = () => setRevealed(false)
    window.addEventListener("blur", hide)
    document.addEventListener("visibilitychange", hide)
    return () => { window.removeEventListener("blur", hide); document.removeEventListener("visibilitychange", hide) }
  }, [])
  useEffect(() => { if (revealed) { const timer = setTimeout(() => setRevealed(false), 30000); return () => clearTimeout(timer) } }, [revealed])
  return <Dialog open onOpenChange={open => { if (!open && !busy) { setSecret(""); onClose() } }}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Share an access key</DialogTitle><DialogDescription>Send an encrypted, hidden key to {recipientName}. The timer starts when you send it.</DialogDescription></DialogHeader>
    <form autoComplete="off" className="stack" onSubmit={async event => {
      event.preventDefault()
      if (busy || disabled || !secret.trim()) return
      setBusy(true); setError(""); setRevealed(false)
      try { await onSend(secret, ttlSeconds); setSecret(""); onClose() } catch (cause) { setError(errorText(cause)) } finally { setBusy(false) }
    }}>
      <div className="field"><p className="text-xs font-medium">Recipient: {recipientName}</p><div className="well flex items-start gap-2 !pr-2"><p className="code min-w-0 flex-1">{recipientAddress}</p><button type="button" className="round -my-1.5" aria-label={copiedAddress ? "Address copied" : "Copy address"} title={copiedAddress ? "Address copied" : "Copy address"} onClick={async () => { try { await navigator.clipboard.writeText(recipientAddress); setCopiedAddress(true) } catch { setError("Clipboard access was blocked. Select the address to copy it.") } }}>{copiedAddress ? <Check /> : <Copy />}</button></div><p className="help">Verify this address with them first.</p></div>
      <div className="field"><Label htmlFor="shared-access-key">Access key</Label><div className="relative"><Input id="shared-access-key" type={revealed ? "text" : "password"} autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} data-1p-ignore data-lpignore="true" value={secret} onChange={event => setSecret(event.target.value)} maxLength={MAX_MESSAGE_LENGTH} disabled={busy || disabled} required aria-describedby="access-key-draft-note" className="!pr-12 font-mono" /><button type="button" className="round absolute inset-y-0 right-1 my-auto !mx-0" aria-label={revealed ? "Hide access key input" : "Reveal access key input"} disabled={busy || disabled} onClick={() => setRevealed(value => !value)}>{revealed ? <EyeOff /> : <Eye />}</button></div><p id="access-key-draft-note" className="help">This draft stays only in this open dialog. Its value is sent exactly as entered.</p></div>
      <div className="field"><Label htmlFor="access-key-duration">Key message disappears after</Label><select id="access-key-duration" value={ttlSeconds} disabled={busy || disabled} onChange={event => setTtlSeconds(Number(event.target.value))}>{durationOptions}</select></div>
      <div><p className="help">The recipient needs an updated Serotine and can reveal or copy this key. Deleting the message cannot revoke the key or remove copies they keep.</p>
      <PrivateModeDetails /></div>
      {error && <p role="alert">{error}</p>}
      <DialogFooter><Button type="button" variant="secondary" disabled={busy} onClick={() => { setSecret(""); onClose() }}>Cancel</Button><Button type="submit" disabled={busy || disabled || !secret.trim()}>{busy && <Loader2 className="size-4 animate-spin" />}Send access key</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>
}
