"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { importKey } from "@/lib/crypto"
import type { Identity } from "@/lib/identity"
import { checkFullBackup, exportFullBackup } from "@/lib/full-backup"
import { saveDownload } from "@/lib/save-download"
import { v5Migration, witnessed } from "@/lib/v5/witness"
import { linkV5, manageV5 } from "@/lib/v5/vault"

export function V5Devices({ identity, onBusyChange }: { identity: Identity; onBusyChange?: (busy: boolean) => void }) {
  const [consent, setConsent] = useState(false)
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [busy, setBusy] = useState(false)
  const [devices, setDevices] = useState<{ me: string; devices: string[] }>()
  const [remove, setRemove] = useState("")
  const [error, setError] = useState("")
  const run = async (action: "link" | "list" | "revoke") => {
    if (busy) return
    setBusy(true); onBusyChange?.(true); setError("")
    try {
      const key = await importKey(identity.privateKey, "encryption", "private")
      if (action === "link") {
        if (!consent || password.length < 12 || password !== confirm) throw new Error("Check the backup passwords and consent.")
        const text = await exportFullBackup(identity, password, true)
        const check = await checkFullBackup(text, password)
        if (!check || check.identity.publicKey !== identity.publicKey || check.identity.privateKey.serotinePQ !== identity.privateKey.serotinePQ) {
          throw new Error("The recovery file could not be verified.")
        }
        if (!await saveDownload(new Blob([text], { type: "application/json" }), "serotine-before-v5.json")) throw new Error("Backup cancelled.")
        await linkV5(key)
        setPassword(""); setConfirm("")
      }
      setDevices(await manageV5(key, action === "revoke" ? remove : undefined))
      setRemove("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to update v5 devices.")
    } finally {
      setBusy(false); onBusyChange?.(false)
    }
  }
  return <section className="set" aria-label={v5Migration ? "V5 devices" : "V5 preview"}>
    <h3>{v5Migration ? "V5 devices" : "V5 preview"}</h3>
    {!v5Migration && <p className="help">Use test accounts only. This experimental protocol has no independent audit. Sync pending chats on all devices first. After enrollment this account requires v5. Contacts must also enroll.</p>}
    <p className="help">{witnessed ? "Messages require fresh signatures from independent directory witnesses." : "No witnesses configured. This build allows v5 only on localhost."}</p>
    {devices ? <>
      <p role="status">V5 linked on this device</p>
      {devices.devices.map(device => <div key={device} className="well">
        <p className="code">{device}</p>
        {device === devices.me ? <p className="help">This installation</p> :
          remove === device ? <><p className="help">This permanently removes the installation from future messages. A copy of the account backup can still enroll a new device.</p>
          <Button type="button" variant="destructive" disabled={busy} onClick={() => void run("revoke")}>Confirm removal</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setRemove("")}>Cancel</Button></>
          : <Button type="button" variant="secondary" disabled={busy} onClick={() => setRemove(device)}>Remove device</Button>}
      </div>)}
    </> : !v5Migration && <>
      <p className="help">Keep your address and local history. A verified encrypted backup downloads before enrollment. Restore it on another installation and link that installation separately.</p>
      <Input type="password" autoComplete="new-password" aria-label="V5 backup password" placeholder="Backup password (12+ characters)" value={password} disabled={busy} onChange={e => setPassword(e.target.value)} />
      <Input type="password" autoComplete="new-password" aria-label="Confirm v5 backup password" placeholder="Repeat password" value={confirm} disabled={busy} onChange={e => setConfirm(e.target.value)} />
      <label className="check"><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)} />
        <span>This is a test identity. I understand that enrollment blocks v4 delivery.</span></label>
      <Button type="button" disabled={busy || !consent || password.length < 12 || password !== confirm} onClick={() => void run("link")}>Back up and link v5</Button>
    </>}
    <Button type="button" variant="secondary" disabled={busy} onClick={() => void run("list")}>Check linked v5 devices</Button>
    {error && <p role="alert">{error}</p>}
  </section>
}
