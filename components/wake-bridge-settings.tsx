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
    } catch {
      // A companion that restarted counts as a new one; read it again so the next try can work.
      const current = await wakeStatus().catch(() => null)
      const restarted = !!current && current.generation !== status.generation
      if (current) setStatus(current)
      setError(restarted ? "The local companion restarted, so nothing was changed. Try again." : "Wake preferences could not be updated. Stop the local companion if you need to revoke delivery.")
    }
    finally { setBusy(false) }
  }
  return <section className="set" aria-label="Local wake bridge" data-revision={revision}>
    <h3>Local wake bridge</h3>
    <p className="help">{status.active ? "The companion is running." : "Setup only — no wake notifications are sent."} It sends a generic activity notice to the verified email chosen in the local companion terminal, not message text, files, contact names, or identities.</p>
    {candidates.length === 0 && <p className="help">No eligible direct conversations.</p>}
    {candidates.map(c => <label key={c.id} className="setting">
      <span className="break-words">{c.name}{!eligibleWakeConversation(c, owner, preferences, contacts) && <small>Paused by conversation policy</small>}</span>
      <input type="checkbox" className="switch" aria-label={"Wake for " + c.name}
        checked={enabled(c.id)} disabled={busy || (!enabled(c.id) && !eligibleWakeConversation(c, owner, preferences, contacts))}
        onChange={event => void change(c.id, event.target.checked)} />
    </label>)}
    <details className="more"><summary>How the wake bridge works</summary><div>
      <p>It is not permission to execute instructions or read or forward encrypted messages.</p>
      <p>Keep this trusted companion running when your regular browser is closed. Only this companion&apos;s mute, block and acceptance settings apply; linked browsers do not synchronize these preferences.</p>
    </div></details>
    <Button type="button" variant="secondary" className="h-auto min-h-9 justify-self-start whitespace-normal py-2 text-left" disabled={busy} onClick={() => void change()}>Revoke all wake permissions for this identity</Button>
    {error && <p role="alert">{error}</p>}
  </section>
}
