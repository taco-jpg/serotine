"use client"

import { useState } from "react"
import { Loader2, ShieldCheck } from "@/components/ui/icons"
import { useMessaging } from "@/components/messaging-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

function PluginSettingsContent({ onClose }: { onClose: () => void }) {
  const { plugins, ready, setPluginEnabled, removePlugin } = useMessaging()
  const [consentId, setConsentId] = useState<string | null>(null)
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const selected = plugins.find(plugin => plugin.manifest.id === consentId)
  const act = async (action: () => Promise<void>) => {
    if (busy || !ready) return
    setBusy(true); setError("")
    try { await action(); setConsentId(null); setAccepted(false) }
    catch (cause) { setError(cause instanceof Error ? cause.message : "The plugin could not be updated. Try again.") }
    finally { setBusy(false) }
  }
  return <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
    <DialogHeader><DialogTitle>{selected ? `Enable ${selected.manifest.name}?` : "Plugins"}</DialogTitle><DialogDescription>{selected ? selected.manifest.description : "Optional features for this identity on this browser. Nothing is installed for anyone else."}</DialogDescription></DialogHeader>
    {selected ? <div className="stack">
      <ul className="rows">{selected.manifest.permissions.map(permission => <li key={permission.id} className="flex gap-3"><ShieldCheck className="size-5 shrink-0 text-muted-foreground" /><div className="min-w-0"><p className="font-semibold">{permission.label}</p><p className="help mt-0.5">{permission.description}</p></div></li>)}</ul>
      <div className="rule"><label className="check"><input type="checkbox" checked={accepted} disabled={busy || !ready} onChange={event => setAccepted(event.target.checked)} /><span>Allow these permissions for this identity on this browser</span></label>
      <p className="help mt-1">You can disable or remove this plugin at any time. Ordinary messages stay intact.</p></div>
    </div> : <div className="stack"><div className="rows">{plugins.map(plugin => <section key={plugin.manifest.id} role="group" aria-label={plugin.manifest.name}>
      <div className="setting wrap"><div><h3>{plugin.manifest.name}</h3><p className="help">{plugin.manifest.description}</p><p className="help">{plugin.enabled ? "On" : plugin.installed ? "Off" : "Not installed"} · {plugin.manifest.shared ? "Requires compatible peer support" : "Local feature"} · Version {plugin.manifest.version}</p></div>
      <div className="flex flex-wrap gap-1">{plugin.installed && <Button variant="ghost" disabled={busy || !ready} onClick={() => void act(() => removePlugin(plugin.manifest.id))}>Remove</Button>}{plugin.enabled ? <Button variant="secondary" disabled={busy || !ready} onClick={() => void act(() => setPluginEnabled(plugin.manifest.id, false))}>Disable</Button> : <Button variant="secondary" disabled={busy || !ready} onClick={() => { setConsentId(plugin.manifest.id); setAccepted(false); setError("") }}>{plugin.installed ? "Enable" : "Install and enable"}</Button>}</div></div>
    </section>)}</div><p className="help">Existing private-message timers keep running when Private Chat is disabled or removed. AI summaries are discarded when closed and are never saved unless you choose to send one.</p></div>}
    {error && <p role="alert">{error}</p>}
    <DialogFooter>{selected ? <><Button variant="secondary" disabled={busy} onClick={() => { setConsentId(null); setAccepted(false); setError("") }}>Back</Button><Button disabled={!accepted || busy || !ready} onClick={() => void act(() => setPluginEnabled(selected.manifest.id, true, true))}>{busy && <Loader2 className="size-4 animate-spin" />}Allow and enable</Button></> : <Button onClick={onClose}>Done</Button>}</DialogFooter>
  </DialogContent>
}

export function PluginSettings({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { identity } = useMessaging()
  return <Dialog open={open} onOpenChange={onOpenChange}>{open && <PluginSettingsContent key={identity?.publicKey || "loading"} onClose={() => onOpenChange(false)} />}</Dialog>
}
