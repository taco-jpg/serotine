"use client"

import { Button } from "@/components/ui/button"
import type { IdentityConflictError } from "@/lib/identity"

export function RestoreConfirmation({ conflict, busy, onConfirm, onCancel }: {
  conflict: IdentityConflictError
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return <div className="identity-switch" role="region" aria-label="Confirm identity switch">
    <p>Use the identity from your other device?</p>
    <p>This browser already has a different identity. Its key and conversations will stay saved separately, and you can return to it from Restore. The backup identity becomes active here.</p>
    <dl>
      <div><dt>Current address</dt><dd>{conflict.existingPublicKey}</dd></div>
      <div><dt>Backup address</dt><dd>{conflict.backupPublicKey}</dd></div>
    </dl>
    <div>
      <Button type="button" className="h-11 w-full rounded-[14px] text-[.9375rem] font-semibold shadow-none" disabled={busy} onClick={onConfirm}>{busy ? "Restoring…" : "Switch identity and restore"}</Button>
      <Button type="button" variant="ghost" className="h-11 w-full rounded-[14px] bg-[var(--hover)] text-[.9375rem] font-semibold hover:bg-[var(--press)] dark:hover:bg-[var(--press)]" disabled={busy} onClick={onCancel}>Cancel</Button>
    </div>
  </div>
}
