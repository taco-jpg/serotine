"use client"

import { useEffect, useState } from "react"
import { useMessaging } from "@/components/messaging-provider"
import { Button } from "@/components/ui/button"
import { eligibleWakeConversation, revokeWakeConsent, setWakeConsent, wakeEnabled, wakeStatus, type WakeStatus } from "@/lib/wake-bridge"

export function WakeBridgeSettings() {
  const { identity, conversations, preferences, contacts } = useMessaging()
  const [status, setStatus] = useState<WakeStatus | null>(null)
  const [revision, setRevision] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => { let alive = true; void wakeStatus().then(value => { if (alive) setStatus(value) }); return () => { alive = false } }, [])
  if (!identity || !status) return null
  const owner = identity.publicKey
  const enabled = (peer: string) => wakeEnabled(owner, peer, status.generation)
  const candidates = conversations.filter(c => c.kind === "direct" && (enabled(c.id) || eligibleWakeConversation(c, owner, preferences, contacts)))
  async function change(peer?: string, value?: boolean) {
    if (!status || busy) return
    setBusy(true); setError("")
    try {
      if (peer === undefined) await revokeWakeConsent(owner)
      else await setWakeConsent(owner, peer, status.generation, value === true)
      setRevision(n => n + 1)
    } catch { setError("Wake preferences could not be updated. Stop the local companion if you need to revoke delivery.") }
    finally { setBusy(false) }
  }
  return <section className="space-y-3 border-t border-border pt-4" aria-label="Local wake bridge" data-revision={revision}>
    <h3 className="text-sm font-medium">Local wake bridge</h3>
    <p className="text-sm text-muted-foreground">A verified email destination was selected in the local companion terminal. This optional bridge sends a generic activity notice only, not message text, files, contact names, or identities. It is not permission to execute instructions or read or forward encrypted messages.</p>
    <p className="text-sm text-muted-foreground">{status.active ? "The companion is running." : "Setup only — no wake notifications are sent."} Keep this trusted companion running when your regular browser is closed. Only this companion's mute, block and acceptance settings apply; linked browsers do not synchronize these preferences.</p>
    {candidates.length === 0 && <p className="text-sm text-muted-foreground">No eligible direct conversations.</p>}
    {candidates.map(c => <label key={c.id} className="flex items-start gap-3 text-sm">
      <input type="checkbox" className="mt-0.5 size-4 accent-primary" aria-label={"Wake for " + c.name}
        checked={enabled(c.id)} disabled={busy || (!enabled(c.id) && !eligibleWakeConversation(c, owner, preferences, contacts))}
        onChange={event => void change(c.id, event.target.checked)} />
      <span className="min-w-0 break-words">{c.name}{!eligibleWakeConversation(c, owner, preferences, contacts) && " (paused by conversation policy)"}</span>
    </label>)}
    <Button type="button" variant="outline" disabled={busy} onClick={() => void change()}>Revoke all wake permissions for this identity</Button>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>
}
