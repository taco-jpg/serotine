import { appLinkOrigin } from "@/native/shared/bridge"

/** Both sides can compare the same public identifiers without opening a
 * backup or sharing private device data. Native apps use the configured host. */
export function RegistrationDetails({ address }: { address: string }) {
  let origin: string
  try { origin = appLinkOrigin() } catch { origin = "Relay configuration unavailable" }
  return <details className="min-w-0 text-sm">
    <summary className="cursor-pointer">Compare address and relay</summary>
    <p className="mt-1 break-all select-all font-mono text-xs">{address}</p>
    <p className="break-all select-all font-mono text-xs">{origin}</p>
  </details>
}
