"use client"

import { useState } from "react"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { importKey } from "@/lib/crypto"
import { backupFileLimit, checkFullBackup, exportFullBackup } from "@/lib/full-backup"
import { shortAddress, withCurrentIdentity, type Identity } from "@/lib/identity"
import { MessagingEngine } from "@/lib/messaging"
import { saveDownload } from "@/lib/save-download"
import { hash } from "@/lib/v5/directory"
import { linkV5, needsMigration, prepareUpgrade } from "@/lib/v5/vault"

export function V5Upgrade({ identity }: { identity: Identity }) {
  const [password, setPassword] = useState("")
  const [confirmed, setConfirmed] = useState("")
  const [digest, setDigest] = useState("")
  const [file, setFile] = useState<File | null>(null)
  const [stage, setStage] = useState("")
  const [error, setError] = useState("")
  const owner = identity.publicKey

  async function upgrade() {
    if (stage) return
    setError("")
    setStage("Checking this device…")
    try {
      if (!navigator.locks) throw new Error("Open Serotine in a browser that supports Web Locks.")
      await withCurrentIdentity(identity, () => navigator.locks.request("serotine:sync:" + owner, async () => {
        if (!await needsMigration(owner)) { window.location.reload(); return }
        const key = await importKey(identity.privateKey, "encryption", "private")
        if (!digest) {
          if (password.length < 12 || password.length > 1024 || password !== confirmed) throw new Error("Check both passwords.")
          setStage("Collecting your messages…")
          await prepareUpgrade(key)
          const inbox = new MessagingEngine(identity, { allowMessage: () => false })
          try { await inbox.collectForUpgrade() } finally { inbox.dispose() }
          setStage("Encrypting your backup…")
          const text = await exportFullBackup(identity, password, true)
          const bytes = new TextEncoder().encode(text)
          const fingerprint = await hash(bytes)
          if (!await saveDownload(new Blob([bytes], { type: "application/json" }), "serotine-before-v5.json")) {
            throw new Error("Backup cancelled. This device has not been added.")
          }
          setDigest(fingerprint)
          setConfirmed("")
          return
        }
        if (!file || file.size > backupFileLimit()) throw new Error("Choose the backup file you just saved.")
        setStage("Verifying the saved backup…")
        const bytes = new Uint8Array(await file.arrayBuffer())
        if (await hash(bytes) !== digest) throw new Error("Choose the exact file you just saved. This copy differs.")
        const saved = await checkFullBackup(new TextDecoder().decode(bytes), password)
        if (saved?.minimumProtocol !== 5 || saved.identity.publicKey !== owner
          || saved.identity.privateKey.serotinePQ !== identity.privateKey.serotinePQ) {
          throw new Error("Backup verification failed. Save a new copy.")
        }
        setStage("Checking the device list and linking this device…")
        await linkV5(key)
        setPassword("")
        window.location.reload()
      }))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Upgrade interrupted. Keep this browser data and try again.")
    } finally { setStage("") }
  }

  return <main className="h-dvh overflow-y-auto p-6">
    <section className="mx-auto grid w-full max-w-md gap-5 py-8" aria-labelledby="upgrade-title">
      <h1 className="site-title" id="upgrade-title">Upgrade to Serotine v5</h1>
      <p className="text-sm">Keep your address <strong>{shortAddress(owner)}</strong>, contacts and saved conversations.
        Each device needs its own upgrade. Contacts can exchange messages once both of you upgrade.</p>
      <p className="help">Serotine v5 has no independent security audit yet. Two or more independent services check your
        public device list. Your private keys and backup password stay on this device.</p>
      <form className="grid gap-4" onSubmit={e => { e.preventDefault(); void upgrade() }}>
        {!digest ? <>
          <label className="field">Backup password
            <Input type="password" required minLength={12} maxLength={1024} autoComplete="new-password"
              disabled={!!stage} value={password} onChange={e => setPassword(e.target.value)} />
          </label>
          <label className="field">Confirm backup password
            <Input type="password" required minLength={12} maxLength={1024} autoComplete="new-password"
              disabled={!!stage} value={confirmed} onChange={e => setConfirmed(e.target.value)} />
          </label>
          <p className="help">Use at least 12 characters. You will need this password and the saved file to recover your account.</p>
        </> : <>
          <p className="text-sm">Select the downloaded file to verify that it opens. Verification runs locally.
            Upgrading permanently ends v4 delivery for this address.</p>
          <label className="field">Saved recovery file
            <Input type="file" required accept=".json,application/json" disabled={!!stage}
              onChange={e => setFile(e.target.files?.[0] ?? null)} />
          </label>
        </>}
        {error && <p role="alert" className="site-alert">{error}</p>}
        {stage && <p role="status" className="help">{stage}</p>}
        <Button type="submit" disabled={!!stage || (digest ? !file : password.length < 12 || password !== confirmed)}>
          {digest ? "Verify and upgrade this device" : "Save encrypted backup"}
        </Button>
        {digest && <Button type="button" variant="secondary" disabled={!!stage} onClick={() => {
          setFile(null); setDigest(""); setPassword(""); setError("")
        }}>Start over</Button>}
      </form>
      {!stage && <a className="text-sm underline" href="/login">Restore another backup or switch accounts</a>}
    </section>
  </main>
}
