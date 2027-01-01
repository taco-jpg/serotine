import { Link2 } from "@/components/ui/icons"
import { callRouteLabels, type CallConnectionDiagnostics } from "@/lib/call-ice"

export function ConnectionDetails({ connection, label = "Connection" }: { connection: CallConnectionDiagnostics | null; label?: string }) {
  if (!connection) return null
  return <details className="call-connection">
    <summary data-testid="call-route"><Link2 /><span>{label}<span className="sr-only">: </span></span><span>{callRouteLabels[connection.route]}</span></summary>
    <p>{connection.localType ?? "Unknown"} ↔ {connection.remoteType ?? "Unknown"}{connection.protocol ? ` · ${connection.protocol.toUpperCase()}` : ""}{connection.roundTripMs !== null ? ` · ${connection.roundTripMs} ms round trip` : ""}</p>
    <p>ICE {connection.iceConnectionState ?? "unknown"} · gathering {connection.iceGatheringState ?? "unknown"} · {connection.localCandidateCount} local / {connection.remoteCandidateCount} remote candidates</p>
    <p>{Math.round(connection.bytesSent / 1024)} KiB sent · {Math.round(connection.bytesReceived / 1024)} KiB received</p>
  </details>
}
