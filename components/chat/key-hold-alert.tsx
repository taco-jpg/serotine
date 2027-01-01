"use client"

import { useEffect, useState } from "react"
import { useMessaging } from "@/components/messaging-provider"
import { RegistrationDetails } from "@/components/registration-details"
import { Button } from "@/components/ui/button"
import { MISSING_PEER_KEYS, MissingPeerKeyError } from "@/lib/pq-peer"

// Mounted only for an open, eligible one-to-one conversation. Recheck the
// binding on return and back off while it is absent. Only a click retries.
export function KeyHoldAlert({ peer, ids, disabled }: {
  peer: string; ids: readonly string[]; disabled: boolean
}) {
  const { checkHeldKeys, retryKeyHolds } = useMessaging()
  const [attempt, setAttempt] = useState(0)
  const [retrying, setRetrying] = useState(false)
  const [status, setStatus] = useState<"checking" | "missing" | "ready" | "error">("checking")
  const [error, setError] = useState("")
  useEffect(() => {
    let active = true, busy = false, delay = 5000
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = async () => {
      clearTimeout(timer)
      if (!active || busy || document.hidden) return
      busy = true
      try {
        const found = await checkHeldKeys(peer)
        if (!active) return
        setStatus(found ? "ready" : "missing")
        if (found) { active = false; return }
        timer = setTimeout(check, delay)
        delay = Math.min(60_000, delay * 2)
      } catch (cause) {
        if (!active) return
        setError(cause instanceof Error ? cause.message : "Could not verify the contact’s keys.")
        setStatus("error")
      } finally { busy = false }
    }
    void check()
    document.addEventListener("visibilitychange", check)
    window.addEventListener("online", check)
    return () => {
      active = false
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("online", check)
    }
  }, [peer, checkHeldKeys, attempt])

  const recheck = () => { setStatus("checking"); setAttempt(value => value + 1) }
  const retry = async () => {
    setRetrying(true)
    try {
      await retryKeyHolds(peer, ids)
    } catch (cause) {
      if (cause instanceof MissingPeerKeyError) recheck()
      else {
        setError(cause instanceof Error ? cause.message : "Could not retry the held sends.")
        setStatus("error")
      }
    } finally { setRetrying(false) }
  }
  if (status === "ready") return <div role="status" className="thread-bar">
    <p>Contact keys verified. Earlier sends are still on hold.</p>
    <Button type="button" size="sm" disabled={disabled || retrying} onClick={() => void retry()}>
      {retrying ? "Retrying…" : "Retry held sends"}
    </Button>
  </div>
  return <div role="alert" className="thread-alert">
    <div className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">
      <strong>Delivery on hold</strong>
      <p>{status === "checking" ? "Checking this contact’s encryption keys…" : status === "missing" ? MISSING_PEER_KEYS : error}</p>
      {status === "missing" && <RegistrationDetails address={peer} />}
    </div>
    <Button type="button" size="sm" variant="outline" disabled={disabled || status === "checking"} onClick={recheck}>Check again</Button>
  </div>
}
