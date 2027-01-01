"use client"

import { PEER_ONLY, PEER_DOWNLOAD } from "@/lib/peer-mode"
import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Eye, EyeOff, Loader2, Upload } from "@/components/ui/icons"
import { createIdentity, loadIdentity, IdentityAccessError, IdentityConflictError } from "@/lib/identity"
import { backupFileLimit, restoreBackup } from "@/lib/full-backup"
import { RestoreConfirmation } from "@/components/auth/restore-confirmation"

const main = "h-11 w-full rounded-[14px] text-[.9375rem] font-semibold shadow-none"
const second = `${main} h-auto min-h-11 whitespace-normal bg-[var(--hover)] hover:bg-[var(--press)] dark:hover:bg-[var(--press)]`

export function LoginForm() {
  const router = useRouter()
  const [recoveryRequired, setRecoveryRequired] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [checking, setChecking] = useState(true)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [hasIdentity, setHasIdentity] = useState(false)
  const [restore, setRestore] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [password, setPassword] = useState("")
  const [blocked, setBlocked] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [conflict, setConflict] = useState<IdentityConflictError | null>(null)
  useEffect(() => {
    let active = true
    setChecking(true); setBlocked(false); setRecoveryRequired(false); setError(null)
    void loadIdentity().then(identity => { if (active) setHasIdentity(!!identity) }).catch(cause => {
      if (!active) return
      setHasIdentity(false); setError(cause instanceof SyntaxError ? null : cause.message)
      if (cause instanceof IdentityAccessError) setBlocked(true)
      else { setRestore(true); setRecoveryRequired(true) }
    }).finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [attempt])
  useEffect(() => {
    // Another tab may create or restore an identity while this page waits; show what is true now.
    const refresh = (event: StorageEvent) => {
      if (event.key !== null && !event.key.startsWith("serotine_identity")) return
      void loadIdentity().then(identity => { setHasIdentity(!!identity); setError(null); if (identity) setRecoveryRequired(false) }).catch(() => undefined)
    }
    window.addEventListener("storage", refresh)
    return () => window.removeEventListener("storage", refresh)
  }, [])
  const run = async (action: () => Promise<unknown>) => {
    setLoading(true); setError(null)
    try { await action(); router.replace("/chat") }
    catch (cause) {
      if (cause instanceof IdentityConflictError) { setConflict(cause); setShowPassword(false) }
      else { setConflict(null); setError(cause instanceof Error ? cause.message : "Could not open your identity.") }
    }
    finally { setLoading(false) }
  }
  const restoreFile = (replaceIdentity?: string) => run(async () => {
    if (!file) throw new Error("Choose a Serotine backup first.")
    if (file.size > backupFileLimit()) throw new Error("Choose a Serotine backup no larger than 100 MiB.")
    return restoreBackup(await file.text(), password, { replaceIdentity })
  })
  const toggleRestore = () => { setRestore(!restore); setError(null); setConflict(null); setPassword(""); setShowPassword(false); setFile(null) }
  if (checking) return <div className="site-panel"><p role="status" className="site-wait"><Loader2 className="size-5 animate-spin" />Checking this browser…</p></div>
  const title = blocked ? "Check this browser" : restore ? "Restore a backup" : hasIdentity ? "Welcome back" : "Join Serotine"
  const alert = error && <p role="alert" className="site-alert">{error}</p>
  if (blocked) return <div className="site-panel">
    <h1 className="site-title">{title}</h1>
    {alert}
    <div className="site-stack"><Button className={main} onClick={() => setAttempt(value => value + 1)}>Check again</Button></div>
  </div>
  if (!restore) return <div className="site-panel">
    <h1 className="site-title">{title}</h1>
    <p className="site-lead">{PEER_ONLY ? "Direct messages and files with one contact at a time. Both people must be online. Your identity stays in this browser." : hasIdentity ? "Your identity is saved in this browser." : "Create a private messaging address on this device. No phone number or email required."}</p>
    {alert}
    {hasIdentity ? <div className="site-stack">
      <Button className={main} onClick={() => router.replace("/chat")}>Open messages</Button>
      <Button variant="ghost" className={second} onClick={toggleRestore}>I have a backup from another device</Button>
    </div> : <>
      <div className="site-stack">
        <Button className={main} disabled={loading} onClick={() => void run(createIdentity)}>{loading && <Loader2 className="size-5 animate-spin" />}Create my identity</Button>
        <Button variant="ghost" className={second} disabled={loading} onClick={toggleRestore}>I have a backup</Button>
      </div>
      <p className="site-note">Save a backup after joining. Without one, clearing your browser data permanently removes access to your identity.</p>
    </>}
    {PEER_DOWNLOAD && <p className="site-note">
      <a className="underline underline-offset-2" download="Serotine.html" href={PEER_DOWNLOAD}>Download the peer edition</a>
      {" "}for direct messages and files without a server. Each person opens their own copy. Both must be online.
    </p>}
  </div>
  return <div className="site-panel">
    <h1 className="site-title">{title}</h1>
    {recoveryRequired && <p role={error ? undefined : "alert"} className="site-lead">The identity saved on this browser could not be opened. Restore its backup to repair it. Your existing local data has been preserved.</p>}
    {alert}
    {conflict && <RestoreConfirmation conflict={conflict} busy={loading} onConfirm={() => void restoreFile(conflict.existingPublicKey)} onCancel={() => setConflict(null)} />}
    {/* Hidden rather than removed, so the chosen file survives a cancelled switch. */}
    <form className="site-form" hidden={!!conflict} onSubmit={event => { event.preventDefault(); if (file && !conflict) void restoreFile() }}>
      <div>
        <label htmlFor="backup-file">Serotine backup</label>
        <div className="site-field-box">
          <span className="site-file" data-chosen={file ? "" : undefined} aria-hidden="true">{file ? file.name : "Choose a file"}</span>
          <Upload />
          <input id="backup-file" type="file" accept=".json,application/json" required disabled={loading} aria-describedby="backup-file-hint" onChange={event => { setFile(event.target.files?.[0] ?? null); setConflict(null) }} />
        </div>
        <p id="backup-file-hint" className="site-hint">A full chat backup, or an older identity backup to link this device.</p>
      </div>
      <div>
        <label htmlFor="backup-password">Backup password</label>
        <div className="site-field-box">
          <input id="backup-password" type={showPassword ? "text" : "password"} autoComplete="current-password" maxLength={1024} disabled={loading} value={password} aria-describedby="backup-password-hint" onChange={event => { setPassword(event.target.value); setConflict(null) }} />
          <button type="button" className="site-reveal" disabled={loading} aria-pressed={showPassword} aria-label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff /> : <Eye />}</button>
        </div>
        <p id="backup-password-hint" className="site-hint">Leave blank for an older unencrypted key export.</p>
      </div>
      <div className="grid gap-2">
        <Button className={main} disabled={!file || loading || !!conflict}>{loading && <Loader2 className="size-5 animate-spin" />}Restore backup</Button>
        {!recoveryRequired && <Button type="button" variant="ghost" className={second} disabled={loading} onClick={toggleRestore}>{hasIdentity ? "Back to my saved identity" : "Create a new identity"}</Button>}
      </div>
    </form>
  </div>
}
