"use client"

import { useEffect, useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { importKey } from "@/lib/crypto"
import { loadIdentity, validateAddress, type Identity } from "@/lib/identity"
import { confirmDeviceEnrollment, recipientKeys } from "@/lib/pq-peer"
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
  const [registrationBusy, setRegistrationBusy] = useState(false)
  const [registration, setRegistration] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => {
    setRegistration(null)
    let active = true
    void fingerprint(identity, identity.publicKey).then(value => {
      if (active) setOwn(value)
    }).catch(() => { if (active) setOwn("Your device keys could not be loaded.") })
    return () => { active = false }
  }, [identity])

  const checkRegistration = async () => {
    setRegistrationBusy(true)
    setRegistration(null)
    try {
      const saved = await loadIdentity()
      if (!saved || saved.publicKey !== identity.publicKey || saved.privateKey.serotinePQ !== identity.privateKey.serotinePQ) {
        throw new Error("Your saved identity changed. Reopen Security before checking registration.")
      }
      await confirmDeviceEnrollment(await importKey(saved.privateKey, "encryption", "private"))
      setRegistration({ ok: true, text: "Your post-quantum keys are registered and verified on this relay. Contacts can retry sending." })
    } catch (cause) {
      setRegistration({ ok: false, text: cause instanceof Error ? cause.message : "Could not confirm key registration. Reconnect and retry." })
    } finally { setRegistrationBusy(false) }
  }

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
    <p className="text-xs font-medium">Your local fingerprint</p>
    <div className="rounded-lg bg-muted px-3 py-2.5">
      <p className="fingerprint">{own || "Loading…"}</p>
    </div>
    <p className="text-xs text-muted-foreground">A local fingerprint does not confirm that contacts can find your keys on the relay.</p>
    <Button type="button" variant="outline" size="sm" disabled={registrationBusy} onClick={() => void checkRegistration()}>
      {registrationBusy ? "Checking registration…" : "Check key registration"}
    </Button>
    {registration && <p role={registration.ok ? "status" : "alert"} className={registration.ok ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>{registration.text}</p>}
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
