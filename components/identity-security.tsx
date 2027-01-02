"use client"

import { PEER_ONLY } from "@/lib/peer-mode"
import { V5Devices } from "./v5-devices"
import { v5Build, v5Required } from "@/lib/v5/vault"
import { v5Migration } from "@/lib/v5/witness"
import { useId, useState } from "react"
import { Loader2 } from "@/components/ui/icons"
import { KeyFingerprints } from "@/components/key-fingerprints"
import { Button } from "@/components/ui/button"
import { replaceRetiredIdentity, type Identity } from "@/lib/identity"
import { createRequestProof } from "@/lib/request-auth"
import { retireIdentity } from "@/lib/relay-client"

export function IdentitySecurity({ identity, onBusyChange }: { identity: Identity; onBusyChange?: (busy: boolean) => void }) {
  const id = useId()
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const retire = async () => {
    if (!confirmed || busy) return
    setBusy(true); onBusyChange?.(true); setError(null)
    try {
      await replaceRetiredIdentity(identity.publicKey, async () => {
        const data = {}
        const proof = await createRequestProof("identity:retire", data, identity.privateKey, identity.publicKey)
        const result = await retireIdentity(data, proof)
        if (!result.success) throw new Error(result.error)
      })
      window.location.assign("/chat")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The identity could not be retired. Reconnect and retry.")
    } finally { setBusy(false); onBusyChange?.(false) }
  }
  if (PEER_ONLY) return <div className="stack"><KeyFingerprints key={identity.publicKey} identity={identity} /><p className="help">There is no central revocation service here. If a backup leaks, stop using that address and verify a new one with each contact.</p></div>
  return <div className="stack">
    {v5Build && (!v5Migration || v5Required(identity.publicKey)) && <V5Devices key={identity.publicKey} identity={identity} onBusyChange={onBusyChange} />}
    <KeyFingerprints key={identity.publicKey} identity={identity} />
    <section className="set" aria-labelledby={`${id}-leak`}>
      <h3 id={`${id}-leak`}>Leaked a backup password?</h3>
      <p className="help">Downloaded backups cannot be erased or have their password changed remotely. Anyone with an old file and its password can still read what is inside.</p>
      <p className="help">Retiring this identity permanently blocks its keys from sending or receiving through this Serotine server, including copies in old backups and on linked devices.</p>
      <p className="help">You get a new address. Your contacts are copied, and your old identity and chats stay saved separately on this browser. Share the new address with your contacts and ask group administrators to add it.</p>
      <p className="help">Afterward, make a fresh backup with a new password and use it to link your phone. Replacing a backup file alone does not retire an identity.</p>
    </section>
    <div className="well">
      <p className="help">Address being retired</p>
      <p className="code mt-0.5">{identity.publicKey}</p>
    </div>
    {error && <p role="alert">{error}</p>}
    <label htmlFor={`${id}-confirm`} className="check">
      <input id={`${id}-confirm`} type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
      <span>I understand this permanently disables my old address on this server and my linked devices must use a new backup.</span>
    </label>
    <Button variant="destructive" className="dialog-main" disabled={!confirmed || busy} onClick={() => void retire()}>
      {busy && <Loader2 className="size-4 animate-spin" />}
      {busy ? "Retiring identity…" : "Retire old identity and create new address"}
    </Button>
  </div>
}
