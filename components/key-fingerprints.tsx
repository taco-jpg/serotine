"use client"

import { useEffect, useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { importKey } from "@/lib/crypto"
import { validateAddress, type Identity } from "@/lib/identity"
import { recipientKeys } from "@/lib/pq-peer"
import { bundleId } from "@/lib/pq-public"

async function fingerprint(identity: Identity, peer: string) {
  const key = await importKey(identity.privateKey, "encryption", "private")
  const digest = await bundleId(await recipientKeys(key, peer))
  return digest.match(/.{8}/g)!.join(" ")
}

export function KeyFingerprints({ identity }: { identity: Identity }) {
  const id = useId()
  const [own, setOwn] = useState("")
  const [address, setAddress] = useState("")
  const [result, setResult] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let active = true
    void fingerprint(identity, identity.publicKey).then(value => {
      if (active) setOwn(value)
    }).catch(() => { if (active) setOwn("Your device keys could not be loaded.") })
    return () => { active = false }
  }, [identity])

  const lookup = async () => {
    setBusy(true)
    setError("")
    setResult("")
    try {
      const peer = await validateAddress(address)
      if (peer === identity.publicKey) throw new Error("Enter the other person's address.")
      setResult(await fingerprint(identity, peer))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not verify these keys.")
    } finally { setBusy(false) }
  }

  return <section className="min-w-0 space-y-2.5 text-sm" aria-labelledby={id}>
    <h3 id={id} className="text-base font-semibold">Post-quantum key fingerprints</h3>
    <p className="text-[13px] leading-relaxed text-muted-foreground">Compare all groups with your contact in person or over another trusted channel before sharing sensitive information. Stop if they differ.</p>
    <p className="text-xs font-medium">Your fingerprint</p>
    <div className="rounded-lg bg-muted px-3 py-2.5">
      <p className="fingerprint">{own || "Loading…"}</p>
    </div>
    <label htmlFor={id + "-address"} className="block pt-1 text-xs font-medium">Contact address</label>
    <Input id={id + "-address"} className="font-mono text-xs" autoComplete="off" spellCheck={false}
      placeholder="Paste the full address" value={address} disabled={busy}
      onChange={event => { setAddress(event.target.value); setResult(""); setError("") }} />
    <Button type="button" variant="outline" size="sm" disabled={busy || !address.trim()} onClick={() => void lookup()}>
      {busy ? "Checking…" : "Show contact fingerprint"}
    </Button>
    {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    {result && <div role="status" className="space-y-2">
      <p className="text-xs font-medium">Contact fingerprint</p>
      <div className="rounded-lg bg-muted px-3 py-2.5"><p className="fingerprint">{result}</p></div>
    </div>}
  </section>
}
