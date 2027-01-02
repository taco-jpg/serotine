"use client"

import { PEER_ONLY } from "@/lib/peer-mode"
import { useEffect, useId, useRef, useState } from "react"
import { Loader2 } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { IdentityConflictError, loadArchivedIdentities, shortAddress, type ArchivedIdentity, type Identity } from "@/lib/identity"
import { backupFileLimit, exportFullBackup, restoreBackup } from "@/lib/full-backup"
import { RestoreConfirmation } from "@/components/auth/restore-confirmation"
import { IdentitySecurity } from "@/components/identity-security"
import { saveDownload } from "@/lib/save-download"
import { isRepeatedPointerPress, rememberPointerPress, type PointerPress } from "@/lib/focus"

export function AccountTools({ identity, open, onOpenChange }: { identity: Identity; open: boolean; onOpenChange: (open: boolean) => void }) {
  const id = useId()
  const modePress = useRef<PointerPress | null>(null)
  const [mode, setMode] = useState<"backup" | "link" | "restore" | "security">("backup")
  const [password, setPassword] = useState("")
  const [confirmation, setConfirmation] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [conflict, setConflict] = useState<IdentityConflictError | null>(null)
  const [archives, setArchives] = useState<ArchivedIdentity[]>([])
  const [archiveError, setArchiveError] = useState<string | null>(null)
  const [source, setSource] = useState<ArchivedIdentity | null>(null)
  useEffect(() => {
    if (!open) return
    let active = true
    void loadArchivedIdentities().then(values => {
      if (active) { setArchives(values.filter(value => value.publicKey !== identity.publicKey)); setArchiveError(null) }
    }).catch(cause => { if (active) setArchiveError(cause instanceof Error ? cause.message : "Previous identities could not be read.") })
    return () => { active = false }
  }, [open, identity.publicKey])

  const download = async () => {
    if (password !== confirmation) throw new Error("The backup passwords do not match.")
    const backupIdentity = source ?? identity
    const text = await exportFullBackup(backupIdentity, password)
    const saved = await saveDownload(new Blob([text], { type: "application/json" }), `serotine-backup-${backupIdentity.publicKey.slice(0, 10)}-${new Date().toISOString().slice(0, 10)}.json`)
    if (!saved) { setStatus("Backup save cancelled."); return }
    setStatus(mode === "link" ? "Download started. Transfer this file to your other device and restore it there using this password." : "Backup download started. Keep the file and its password somewhere you can recover them.")
    setPassword(""); setConfirmation(""); setShowPassword(false)
  }
  const run = async (replaceIdentity?: string, archivedIdentity = source) => {
    setBusy(true); setError(null); setStatus(null)
    try {
      if (mode === "restore") {
        if (!file && !archivedIdentity) throw new Error("Choose a Serotine backup first.")
        if (file && file.size > backupFileLimit()) throw new Error("Choose a backup no larger than 100 MiB.")
        const text = archivedIdentity ? JSON.stringify(archivedIdentity) : await file!.text()
        await restoreBackup(text, archivedIdentity ? "" : password, { replaceIdentity })
        window.location.assign("/chat")
      } else await download()
    } catch (cause) {
      if (cause instanceof IdentityConflictError) { setConflict(cause); setShowPassword(false) }
      else { setConflict(null); setError(cause instanceof Error ? cause.message : "The backup could not be completed.") }
    }
    finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={value => {
    if (busy) return
    onOpenChange(value); setError(null); setStatus(null)
    if (!value) { modePress.current = null; setPassword(""); setConfirmation(""); setFile(null); setShowPassword(false); setConflict(null); setSource(null) }
  }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto" onPointerDownOutside={event => {
      // Switching modes can recenter the dialog under a repeated press. Only
      // suppress that same-position repeat; deliberate outside presses still close it.
      if (isRepeatedPointerPress(modePress.current, event.detail.originalEvent)) event.preventDefault()
    }}>
      <DialogHeader><DialogTitle>{mode === "security" ? "Identity security" : mode === "link" ? "Link another device" : mode === "restore" ? "Restore a backup" : source ? "Back up a previous identity" : "Back up your conversations"}</DialogTitle>
        <DialogDescription>{mode === "security" ? PEER_ONLY ? "Compare saved fingerprints with your contacts." : "Compare encryption keys or retire an exposed address." : mode === "link" ? "Use the same Serotine identity on your computer and phone." : mode === "restore" ? "Recover a backup, or switch to the identity from your other device." : "Your identity, contacts, messages, files and settings, encrypted."}</DialogDescription>
      </DialogHeader>
      <div className="segmented" role="group" aria-label="Backup actions">
        {(["backup", "link", "restore", "security"] as const).map(value => <button key={value} type="button" data-state={mode === value ? "checked" : "unchecked"} aria-pressed={mode === value} disabled={busy} onClick={event => {
          modePress.current = rememberPointerPress(event)
          setMode(value); setError(null); setStatus(null); setPassword(""); setConfirmation(""); setShowPassword(false); setConflict(null); setSource(null); setFile(null)
        }}>{value === "backup" ? "Backup" : value === "link" ? <span>Link<span className="sr-only"> another device</span></span> : value === "security" ? "Security" : "Restore"}</button>)}
      </div>
      {mode === "link" && <ol className="steps">
        <li><span>Choose a password and download your encrypted backup.</span></li>
        <li><span>Move that file to your other device.</span></li>
        <li><span>Open Serotine there, choose <strong>I have a backup</strong> and restore the file with your password. If that device already has another identity, use <strong>Backups and linked devices → Restore</strong> and confirm the switch.</span></li>
        <li><span>The backup carries your existing history. Keep Serotine open on either device to receive new messages.</span></li>
      </ol>}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status" className="well text-sm">{status}</p>}
      {mode === "security" ? <IdentitySecurity identity={identity} onBusyChange={setBusy} /> : <>
      {source && mode === "backup" && <p className="help">Previous address: <span className="font-mono">{shortAddress(source.publicKey)}</span>. {source.retired && "This address is retired. This backup preserves its history but cannot restore relay access."} Choose a fresh password for this file.</p>}
      {conflict && <RestoreConfirmation conflict={conflict} busy={busy} onConfirm={() => void run(conflict.existingPublicKey)} onCancel={() => { setConflict(null); setSource(null) }} />}
      <form className="stack" onSubmit={event => { event.preventDefault(); if (!conflict) void run() }}>
        {mode === "restore" && <div className="field"><Label htmlFor={`${id}-file`}>Serotine backup</Label><Input id={`${id}-file`} type="file" accept=".json,application/json" required disabled={busy} onChange={event => { setFile(event.target.files?.[0] ?? null); setSource(null); setConflict(null) }} /><p className="help">A backup of your current identity merges its history. Another identity keeps its own conversations. To link a device, use a backup made after the upgrade; older ones still recover saved history.{Number.isFinite(backupFileLimit()) ? " Maximum file size is 100 MiB." : ""}</p></div>}
        <div className="field"><Label htmlFor={`${id}-password`}>Backup password</Label><Input id={`${id}-password`} type={showPassword ? "text" : "password"} autoComplete={mode === "restore" ? "current-password" : "new-password"} minLength={mode === "restore" ? undefined : 12} maxLength={1024} required={mode !== "restore"} disabled={busy} value={password} aria-describedby={`${id}-password-help`} onChange={event => { setPassword(event.target.value); setConflict(null) }} />
          <p id={`${id}-password-help`} className="help">{mode === "restore" ? "Leave blank only for an older unencrypted identity export." : "At least 12 characters. You need this password to restore the file."}</p>
        </div>
        {mode !== "restore" && <div className="field">
          <Label htmlFor={`${id}-confirmation`}>Confirm password</Label>
          <Input id={`${id}-confirmation`} type={showPassword ? "text" : "password"} autoComplete="new-password" aria-describedby={`${id}-confirmation-help`} required maxLength={1024} disabled={busy} value={confirmation} onChange={event => setConfirmation(event.target.value)} onPaste={event => event.preventDefault()} onDrop={event => event.preventDefault()} />
          <p id={`${id}-confirmation-help`} className="help">Type it again. Pasting is off here, copying still works.</p>
        </div>}
        <label className="check"><input type="checkbox" checked={showPassword} onChange={event => setShowPassword(event.target.checked)} />Show password</label>
        <Button type="submit" className="dialog-main" disabled={busy || !!conflict || (mode === "restore" ? !file : password.length < 12 || !confirmation)}>
          {busy && <Loader2 className="size-4 animate-spin" />}
          {busy ? (mode === "restore" ? "Restoring…" : "Encrypting backup…") : mode === "restore" ? "Restore backup" : mode === "link" ? "Download device transfer" : "Download encrypted backup"}
        </Button>
      </form>
      {(mode === "backup" || mode === "link") && !source && <p className="help">After the first device upgrades and connects, save a fresh backup there. Restore it on other devices to keep the same post-quantum keys.</p>}
      {mode === "restore" && (archives.length > 0 || archiveError) && <div className="set rule"><h3>Previous identities on this browser</h3>{archiveError && <p role="alert">{archiveError}</p>}<div className="rows">{archives.map(archived => <div key={archived.publicKey} className="set"><p className="code">{archived.publicKey}</p>{archived.retired && <p className="help">Retired address. Saved history remains available to back up; relay access is disabled.</p>}<div className="flex flex-wrap gap-2">{!archived.retired && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { setSource(archived); setFile(null); setPassword(""); setShowPassword(false); setConflict(null); void run(undefined, archived) }}>Use saved identity</Button>}<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setSource(archived); setMode("backup"); setPassword(""); setConfirmation(""); setShowPassword(false); setConflict(null); setError(null); setStatus(null) }}>Back up saved history</Button></div></div>)}</div></div>}
      </>}
    </DialogContent>
  </Dialog>
}
