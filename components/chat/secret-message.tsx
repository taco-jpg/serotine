"use client"

import { useEffect, useRef, useState } from "react"
import { Check, Copy, Eye, EyeOff, KeyRound, TimerSmall } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"

function timeRemaining(expiresAt: number, now: number) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${seconds}s`
}

export function SecretMessage({ content, expiresAt, secret = false }: { content: string; expiresAt: number; secret?: boolean }) {
  const [now, setNow] = useState(Date.now)
  const [revealed, setRevealed] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState("")
  const revealTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const expired = now >= expiresAt
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const hide = () => { setRevealed(false); refresh() }
    const interval = setInterval(refresh, 1000)
    const expiryTimer = setTimeout(hide, Math.max(0, expiresAt - Date.now()))
    window.addEventListener("blur", hide)
    document.addEventListener("visibilitychange", hide)
    return () => { clearInterval(interval); clearTimeout(expiryTimer); clearTimeout(revealTimer.current); clearTimeout(copyTimer.current); window.removeEventListener("blur", hide); document.removeEventListener("visibilitychange", hide) }
  }, [expiresAt])
  if (expired) return <p className="text-sm opacity-70">{secret ? "Access key expired" : "Private message expired"}</p>
  return <div className="secret" data-private-message={secret ? "secret" : "text"}>
    {secret ? <><p className="flex items-center gap-2 font-semibold"><KeyRound className="size-4.5" />Access key</p>{revealed ? <p className="max-h-52 overflow-y-auto whitespace-pre-wrap break-all rounded-lg bg-current/10 px-2.5 py-2 font-mono text-[13px]" data-secret-value data-own-menu="">{content}</p> : <p className="font-mono tracking-widest opacity-70" aria-label="Access key hidden">••••••••••••</p>}<div className="-mx-2 flex flex-wrap items-center"><Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-inherit hover:bg-current/10 hover:text-inherit" onClick={() => {
      if (Date.now() >= expiresAt) { setNow(Date.now()); return }
      clearTimeout(revealTimer.current); setRevealed(value => !value)
      revealTimer.current = setTimeout(() => setRevealed(false), 30000)
    }}>{revealed ? <EyeOff /> : <Eye />}{revealed ? "Hide key" : "Reveal key"}</Button><Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-inherit hover:bg-current/10 hover:text-inherit" onClick={async () => {
      if (Date.now() >= expiresAt) { setNow(Date.now()); return }
      try { await navigator.clipboard.writeText(content); setCopied(true); setError(""); clearTimeout(copyTimer.current); copyTimer.current = setTimeout(() => setCopied(false), 2500) } catch { setError("Clipboard access was blocked. Reveal the key to select and copy it.") }
    }}>{copied ? <Check /> : <Copy />}{copied ? "Key copied" : "Copy key"}</Button></div></> : <p className="whitespace-pre-wrap" dir="auto">{content}</p>}
    <p className="secret-timer" title={`Expires ${new Date(expiresAt).toLocaleString()}`}><TimerSmall />Disappears in {timeRemaining(expiresAt, now)}</p>
    {error && <p role="alert" className="text-xs">{error}</p>}
  </div>
}
