"use client"

import type { CSSProperties } from "react"
import { tileColor } from "@/components/profile/profile-card"
import { ClockSmall, PinSmall, Ticks } from "@/components/ui/icons"
import { attachmentPreviewKind } from "@/lib/attachments"
import type { MessageRecord } from "@/lib/messaging-types"

/** What a bubble holds decides its padding, its shape and where the time goes. */
export function bubbleKind(message: MessageRecord, directOnly = false): "private" | "shared" | "poll" | "voice" | "media" | "file" | "text" {
  if (message.private) return "private"
  if (message.shared) return "shared"
  if (message.poll) return "poll"
  if (!message.attachment || (directOnly && message.attachment.remote)) return "text"
  if (message.attachment.kind === "voice") return "voice"
  const preview = attachmentPreviewKind(message.attachment.mime)
  return preview === "image" || preview === "video" ? "media" : "file"
}

const STATUS = { pending: "Queued", sent: "Sent", delivered: "Delivered", read: "Read", received: "Received", failed: "Failed" }

function statusDetail(message: MessageRecord, group: boolean) {
  if (group) return "Sender submission state. Group reads are not shared."
  if (message.delivery === "sent") return "Accepted by the encrypted relay; no recipient receipt yet."
  if (message.delivery === "delivered") return `Received by ${message.deliveredTo.length || 1} recipient(s).`
  if (message.delivery === "read") return `Read by ${message.readBy.length || 1} recipient(s).`
  return "Waiting to reach the relay."
}

/** The time and, on your own messages, how far they got. It sits in the bubble's last line;
 * inside a run only the final message shows it, and the others keep it for screen readers. */
export function MessageMeta({ message, mine, self, group, shown, time }: {
  message: MessageRecord; mine: boolean; self: boolean; group: boolean; shown: boolean
  time: { time: string; full: string; iso: string }
}) {
  return <span className={shown ? "bubble-meta" : "sr-only"}>
    {!message.private && message.pinned && <PinSmall aria-label="Pinned message" />}
    {!message.private && message.editedAt && <span title={`Edited ${new Date(message.editedAt).toLocaleString()}`}>edited</span>}
    <time title={time.full} dateTime={time.iso}>{time.time}</time>
    {mine && !self && message.delivery !== "failed" && <span className="bubble-status" title={statusDetail(message, group)} data-delivery={message.delivery}>
      {message.delivery === "pending" ? <ClockSmall /> : <Ticks double={message.delivery !== "sent"} />}
      <span className="sr-only">{STATUS[message.delivery]}</span>
    </span>}
    {mine && self && <span className="sr-only">Saved</span>}
  </span>
}

/** Who wrote a run of group messages, in the colour their avatar has without a photo. */
export function SenderName({ pub, name }: { pub: string; name: string }) {
  return <p className="bubble-sender" style={{ "--tile": tileColor(pub) } as CSSProperties}>{name}<span className="sr-only">:</span></p>
}

export function ReplyQuote({ name, text, available, onJump }: { name: string; text: string; available: boolean; onJump: () => void }) {
  return <button type="button" className="bubble-quote" disabled={!available} aria-label={available ? "Jump to replied message" : "Original message is unavailable"} onClick={onJump}>
    <span>{available ? name : "Reply"}</span>
    <span dir="auto">{available ? text : "Original message is not saved on this device."}</span>
  </button>
}
