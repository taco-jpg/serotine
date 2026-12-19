"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, KeyRound, Upload, Eye, EyeOff, ArrowRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { createIdentity, loadIdentity, IdentityAccessError, IdentityConflictError } from "@/lib/identity"
import { backupFileLimit, restoreBackup } from "@/lib/full-backup"
import { RestoreConfirmation } from "@/components/auth/restore-confirmation"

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
      setHasIdentity(false); setError(cause.message)
      if (cause instanceof IdentityAccessError) setBlocked(true)
      else { setRestore(true); setRecoveryRequired(true) }
    }).finally(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [attempt])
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
  if (checking) return <p role="status" className="flex items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Checking this browser…</p>
  return <div className="space-y-3">
    <h1 className="display-title text-center text-[clamp(2.35rem,5vw,3rem)]">
      {blocked ? "Check this browser" : restore ? "Restore a backup" : hasIdentity ? "Welcome back" : "Join Serotine"}
    </h1>
    {error && <p role="alert" className="rounded-sm border border-destructive/30 bg-destructive/5 p-3 text-sm leading-relaxed text-destructive">{error}</p>}
    {blocked ? <Button className="h-12 w-full" onClick={() => setAttempt(value => value + 1)}>Check again</Button> : hasIdentity && !restore ? <>
      <p className="text-center text-base leading-relaxed text-muted-foreground">Your identity is saved in this browser.</p>
      <Button className="h-12 w-full text-[15px] font-semibold" onClick={() => router.replace("/chat")}>Open messages <ArrowRight className="size-4" /></Button>
      <Button variant="outline" className="min-h-12 w-full whitespace-normal" onClick={toggleRestore}><Upload className="size-4" /> I have a backup from another device</Button>
    </> : <>
      {!restore ? <>
        <p className="mb-7 text-center text-base leading-relaxed text-balance text-muted-foreground">Create a private messaging address on this device. No phone number or email required.</p>
        <Button className="h-12 w-full text-[15px] font-semibold" disabled={loading} onClick={() => void run(createIdentity)}>
          {loading ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />} Create my identity
        </Button>
      </> : <>
      {conflict && <RestoreConfirmation conflict={conflict} busy={loading} onConfirm={() => void restoreFile(conflict.existingPublicKey)} onCancel={() => setConflict(null)} />}
      <form className="mt-6 space-y-5" onSubmit={event => { event.preventDefault(); if (file && !conflict) void restoreFile() }}>
        <div className="space-y-2"><Label htmlFor="backup-file">Serotine backup</Label><Input id="backup-file" type="file" className="h-11 cursor-pointer bg-card py-2.5 file:mr-3 file:text-primary" accept=".json,application/json" required disabled={loading} onChange={event => { setFile(event.target.files?.[0] ?? null); setConflict(null) }} /><p className="text-[13px] leading-relaxed text-muted-foreground">Choose a full chat backup or an older identity backup to link this device.</p></div>
        <div className="space-y-2"><Label htmlFor="backup-password">Backup password</Label><Input id="backup-password" className="h-11 bg-card" type={showPassword ? "text" : "password"} autoComplete="current-password" maxLength={1024} disabled={loading} value={password} onChange={event => { setPassword(event.target.value); setConflict(null) }} /><Button type="button" variant="ghost" size="sm" disabled={loading} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}{showPassword ? "Hide password" : "Show password"}</Button><p className="text-[13px] text-muted-foreground">Leave blank for an older unencrypted key export.</p></div>
        <Button className="h-12 w-full text-[15px] font-semibold" disabled={!file || loading || !!conflict}>{loading ? <Loader2 className="size-4 animate-spin" /> : <Upload className="size-4" />} Restore backup</Button>
      </form></>}
      {recoveryRequired ? <p className="text-sm leading-relaxed text-muted-foreground">The identity saved on this browser could not be opened. Restore its backup to repair it. Your existing local data has been preserved.</p> : <Button variant={restore ? "ghost" : "outline"} className="min-h-12 w-full" disabled={loading} onClick={toggleRestore}>{!restore && <Upload className="size-4" />}{restore ? hasIdentity ? "Back to my saved identity" : "Create a new identity" : "I have a backup"}</Button>}
      {!restore && <p className="mx-auto mt-6 max-w-[22rem] text-center text-[13px] leading-relaxed text-pretty text-muted-foreground">
        Save a backup after joining. Without one, clearing your browser data permanently removes access to your identity.
      </p>}
    </>}
  </div>
}
