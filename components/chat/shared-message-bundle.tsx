"use client"

import type { SharedMessages } from "@/lib/shared-messages"

/** Plain text only: quoted links and file metadata never initiate a fetch. */
export function SharedMessageBundle({ bundle }: { bundle: SharedMessages }) {
  return <details className="shared">
    <summary>Shared {bundle.items.length} message{bundle.items.length === 1 ? "" : "s"}</summary>
    <p className="text-xs opacity-80">A shared copy. Quoted authorship is not verified. The original conversation is not accessible.</p>
    <ol>{bundle.items.map((item, index) => <li key={index}>
      <p className="break-all text-xs opacity-80">{item.sender} · <time dateTime={new Date(item.timestamp).toISOString()}>{new Date(item.timestamp).toLocaleString()}</time></p>
      <p className="mt-0.5 whitespace-pre-wrap break-words" dir="auto">{item.text}</p>
      {item.attachment && <p className="mt-1 break-words text-xs opacity-80">File: {item.attachment.name} · {item.attachment.size.toLocaleString()} bytes. Metadata only; file not included.</p>}
    </li>)}</ol>
  </details>
}
