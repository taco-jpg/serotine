"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { rustClient } from "@/lib/rust-client"
import { createElement, useRef, useState } from "react"
import { Archive, ArchiveRestore, ArchiveSmall, Bell, BellOffSmall, CircleAlertSmall, ClockSmall, FileSmall, ImageSmall, Loader2, MicSmall, MoreHorizontal, PollSmall, Ticks, TimerSmall } from "@/components/ui/icons"
import { CommunityAvatar, GroupAvatar, NoteAvatar } from "@/components/ui/avatars"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { useCommunities } from "@/components/messaging-provider"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { usePressMenu } from "@/hooks/use-press-menu"
import { useToday } from "@/hooks/use-today"
import type { ConversationRecord, MessageRecord, NotificationMode } from "@/lib/messaging-types"
import type { CommunityRecord } from "@/lib/community-types"
import { formatMentionText } from "@/lib/mention-display"
import { communityHref, conversationHref } from "@/lib/conversation-route"
import { clockTime, dayLabel, listTime } from "@/lib/message-dates"

/** A preview for places without the small icon that tells a photo, file or poll from plain words. */
export function spokenPreview(message?: MessageRecord, displayName?: (pub: string) => string): string {
  const text = messagePreview(message, displayName)
  if (!message || message.private) return text
  if (message.poll) return `Poll: ${text}`
  return message.attachment && message.content ? `${message.attachment.kind === "voice" ? "Voice message" : message.attachment.name}: ${text}` : text
}

export function messagePreview(message?: MessageRecord, displayName?: (pub: string) => string): string {
  if (!message) return "Start a conversation"
  if (message.private) return message.expiresAt && message.expiresAt <= Date.now() ? "Private message expired" : message.secret ? "Private access key" : "Private message"
  if (message.attachment?.kind === "voice") return message.content || "Voice message"
  if (message.attachment) return message.content || message.attachment.name
  if (message.poll) return message.poll.question
  const content = displayName ? formatMentionText(message.content, message.mentions || [], displayName) : message.content
  return content.replace(/\s+/g, " ").trim() || "Message"
}

/** What kind of thing the last message was, when words alone would not say. */
export function PreviewIcon({ message }: { message: MessageRecord }) {
  if (message.private) return <TimerSmall />
  if (message.poll) return <PollSmall aria-label="Poll" />
  if (message.attachment?.kind === "voice") return <MicSmall />
  if (message.attachment?.mime.startsWith("image/")) return <ImageSmall aria-label="Photo" />
  if (message.attachment) return <FileSmall aria-label="File" />
  return null
}

/** A time today, otherwise the day. It follows midnight by itself. */
function ListTime({ timestamp }: { timestamp: number }) {
  useToday()
  return <time dateTime={new Date(timestamp).toISOString()} title={`${dayLabel(timestamp)}, ${clockTime(timestamp)}`}>{listTime(timestamp)}</time>
}

const rowComponents = { createElement, Link, ListTime, ArchiveSmall, BellOffSmall, CircleAlertSmall, ClockSmall, Ticks }

const countLabel = (count: number) => count > 99 ? "99+" : String(count)

export function ConversationRow({ conversation, selected, owner, actions, displayName, collapsed = false, href, avatar: customAvatar, place, notice }: {
  conversation: ConversationRecord; selected: boolean; owner: string; actions?: React.ReactNode; displayName?: (pub: string) => string; collapsed?: boolean
  href?: string; avatar?: React.ReactNode; place?: string; notice?: string
}) {
  const last = conversation.lastMessage
  const outgoing = last?.senderPubKey === owner
  const groupStatus = conversation.kind === "group" && conversation.group && !conversation.members.includes(owner)
    ? conversation.members.length === 0 ? "Closed" : "Left group"
    : null
  const name = conversation.kind === "self" ? "Message yourself" : conversation.name
  const size = collapsed ? 40 : 48
  const avatar = customAvatar || (conversation.kind === "group" ? <GroupAvatar members={conversation.members.filter(pub => pub !== owner)} displayName={displayName} size={size} />
    : conversation.kind === "self" ? <NoteAvatar size={size} />
      : <IdentityIcon pubKey={conversation.id} name={name} size={size} />)
  const muted = conversation.notificationMode === "muted"
  const failed = !!conversation.sendError || !!conversation.heldForKeys?.length || (outgoing && last?.delivery === "failed")
  const author = collapsed || !last || notice || conversation.kind === "self" ? "" : outgoing ? "You" : conversation.kind === "group" && !last.private ? (displayName?.(last.senderPubKey) || "").split(" ")[0] : ""
  const empty = conversation.kind === "self" ? "Notes, links and files for yourself" : conversation.kind === "group" ? `${conversation.members.length} members` : "No messages yet"
  if (rustClient) return rustClient.renderRow(rowComponents, {
    href: href || conversationHref(conversation.id), name, groupStatus, muted, archived: conversation.archived,
    kind: conversation.kind, avatar, selected, collapsed, unread: conversation.unreadCount, failed, outgoing,
    author, place, delivery: last?.delivery, timestamp: last?.timestamp, actions,
    icon: !collapsed && last && !notice ? <PreviewIcon message={last} /> : undefined,
    preview: collapsed ? undefined : notice || (last ? messagePreview(last, displayName) : empty),
  })
  if (collapsed) return <Link
    href={href || conversationHref(conversation.id)}
    aria-current={selected ? "page" : undefined}
    aria-label={`${name}${conversation.archived ? ", archived" : ""}${conversation.unreadCount > 0 ? `, ${conversation.unreadCount} unread messages` : ""}`}
    title={name}
    className="rail-chat"
  >
    {avatar}
    {conversation.unreadCount > 0 && <span aria-hidden="true" className="count-badge" data-muted={muted || undefined}>{countLabel(conversation.unreadCount)}</span>}
  </Link>
  const prefix = place ? `${author ? `${author} in ` : ""}${place}: ` : author ? `${author}: ` : ""
  return <div className="chat-row" data-selected={selected || undefined} data-unread={conversation.unreadCount > 0 || undefined}>
    <Link href={href || conversationHref(conversation.id)} aria-current={selected ? "page" : undefined} className="chat-row-link">
      {avatar}
      <span className="chat-row-text">
        <span className="chat-row-line">
          <span className="chat-row-name">{name}</span>
          {conversation.archived && <ArchiveSmall aria-label="Archived" className="chat-row-flag" />}
          {muted && <BellOffSmall aria-label="Muted" className="chat-row-flag" />}
          {last && <span className="chat-row-time">
            {failed ? <CircleAlertSmall className="text-destructive" aria-label="Delivery issue in this conversation" />
              : outgoing && conversation.kind !== "self" && last.delivery !== "received" && (last.delivery === "pending" ? <ClockSmall aria-label="Queued" /> : <Ticks double={last.delivery !== "sent"} aria-label={last.delivery} data-read={last.delivery === "read" || undefined} />)}
            <ListTime timestamp={last.timestamp} />
          </span>}
        </span>
        <span className="chat-row-line">
          <span className="chat-row-preview">
            {groupStatus && <span className="text-destructive">{groupStatus} · </span>}
            {prefix && <span>{prefix}</span>}
            {last && !notice && <PreviewIcon message={last} />}
            {notice || (last ? messagePreview(last, displayName) : empty)}
          </span>
          {conversation.unreadCount > 0 && <span aria-label={`${conversation.unreadCount} unread messages`} className="count-badge" data-muted={muted || undefined}>{countLabel(conversation.unreadCount)}</span>}
        </span>
      </span>
    </Link>
    {actions}
  </div>
}

/** Communities use the same full-size, unread-aware inbox row as other conversations. */
export function CommunityRow({ community, selected, owner, displayName, collapsed = false, archived = false, actions }: {
  community: CommunityRecord; selected: boolean; owner: string; displayName?: (pub: string) => string; collapsed?: boolean; archived?: boolean; actions?: React.ReactNode
}) {
  const last = community.lastMessage
  const channel = community.channels.find(item => item.id === last?.channelId)
  const conversation: ConversationRecord = {
    id: community.id, name: community.name, kind: "group", members: community.effectiveMembers,
    unreadCount: community.unreadCount, lastMessage: last,
    updatedAt: community.updatedAt, notificationMode: community.notificationMode, blocked: false, request: false, archived,
  }
  return <ConversationRow conversation={conversation} selected={selected} owner={owner} displayName={displayName} collapsed={collapsed}
    href={communityHref(community.id)} place={last && channel ? `#${channel.name}` : undefined} notice={last?.hidden ? "Message hidden by a moderator." : undefined} actions={actions}
    avatar={<CommunityAvatar id={community.id} name={community.name} size={collapsed ? 40 : 48} />} />
}

export function CommunityInboxActions({ community, archived, selected, onError, onNotice }: {
  community: CommunityRecord; archived: boolean; selected: boolean; onError: (message: string) => void; onNotice: (message: string) => void
}) {
  const api = useCommunities()
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const locked = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  usePressMenu(trigger, ".chat-row", () => setOpen(true))
  async function run(action: () => Promise<unknown>, notice: string) {
    if (locked.current) return
    locked.current = true; setBusy(true); onError("")
    try { await action(); onNotice(notice) }
    catch (cause) { onError(cause instanceof Error ? cause.message : "This community could not be updated. Try again.") }
    finally { locked.current = false; setBusy(false) }
  }
  return <DropdownMenu open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger asChild><button ref={trigger} type="button" className="chat-row-menu" aria-label={`Options for ${community.name}`} title="Community options" aria-busy={busy} disabled={busy || !api.ready}>{busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}</button></DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <DropdownMenuItem onSelect={() => void run(async () => { await api.archiveCommunity(community.id, !archived); if (!archived && selected) router.replace("/chat") }, archived ? "Community restored to your inbox." : "Community archived. Your membership and messages are saved.")}>{archived ? <ArchiveRestore /> : <Archive />}{archived ? "Restore to inbox" : "Archive community"}</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuSub><DropdownMenuSubTrigger><Bell />Notifications</DropdownMenuSubTrigger><DropdownMenuSubContent><DropdownMenuRadioGroup value={community.notificationMode} onValueChange={mode => void run(() => api.setNotificationMode(community.id, mode as NotificationMode), "Community notifications updated.")}>
        <DropdownMenuRadioItem value="all">All messages</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="mentions">Mentions only</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="muted">Muted</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup></DropdownMenuSubContent></DropdownMenuSub>
    </DropdownMenuContent>
  </DropdownMenu>
}
