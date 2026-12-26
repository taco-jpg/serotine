"use client"

import Link from "next/link"
import { useMemo } from "react"
import { CommunityAvatar, GroupAvatar, NoteAvatar } from "@/components/ui/avatars"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { shortAddress } from "@/lib/identity"
import type { CommunityMessage, CommunityRecord } from "@/lib/community-types"
import type { ConversationRecord, MessageRecord } from "@/lib/messaging-types"
import { communityHref, conversationHref } from "@/lib/conversation-route"
import { clockTime, dayLabel, listTime } from "@/lib/message-dates"
import { formatMentionText } from "@/lib/mention-display"

const LIMIT = 100
const searchable = (message: MessageRecord) => [message.content, message.attachment?.name, message.poll?.question, ...(message.poll?.options || [])].filter((text): text is string => !!text)

/** Everything the reader could open and find: hidden, private, blocked and requested stay out. */
export function useMessageSearch(query: string, { conversations, messages, communities, communityMessages }: {
  conversations: ConversationRecord[]; messages: MessageRecord[]; communities: CommunityRecord[]; communityMessages: CommunityMessage[]
}) {
  return useMemo(() => {
    const wanted = query.trim().toLocaleLowerCase()
    if (!wanted) return []
    const allowed = new Set(conversations.filter(item => !item.blocked && !item.request).map(item => item.id))
    const channels = new Map(communities.map(item => [item.id, new Set(item.channels.map(channel => channel.id))]))
    return [
      ...messages.filter(message => allowed.has(message.conversationId)),
      ...communityMessages.filter(message => !message.hidden && channels.get(message.conversationId)?.has(message.channelId)),
    ].filter(message => !message.private && searchable(message).join(" ").toLocaleLowerCase().includes(wanted)).sort((a, b) => b.timestamp - a.timestamp)
  }, [query, conversations, messages, communities, communityMessages])
}

/** The matching words with a little of what surrounds them, so a hit makes sense by itself. */
function Snippet({ text, query }: { text: string; query: string }) {
  const lower = text.toLocaleLowerCase(), wanted = query.trim().toLocaleLowerCase(), at = lower.indexOf(wanted)
  // A few scripts change length with case; show those without a highlight.
  if (at < 0 || lower.length !== text.length) return <>{text.slice(0, 160)}</>
  const start = at > 34 ? text.indexOf(" ", at - 26) + 1 || at - 26 : 0
  return <>{start > 0 && "…"}{text.slice(Math.min(start, at), at)}<mark>{text.slice(at, at + wanted.length)}</mark>{text.slice(at + wanted.length, at + 160)}</>
}

export function MessageResults({ query, results, owner, conversations, communities, displayName, onOpen }: {
  query: string; results: (MessageRecord | CommunityMessage)[]; owner: string; conversations: ConversationRecord[]; communities: CommunityRecord[]
  displayName: (pub: string) => string; onOpen: () => void
}) {
  if (!query) return null
  if (!results.length) return <p role="status" className="inbox-note">No matching messages.</p>
  return <>
    {results.slice(0, LIMIT).map(message => {
      const conversation = conversations.find(item => item.id === message.conversationId)
      const community = communities.find(item => item.id === message.conversationId)
      const channelId = "channelId" in message ? message.channelId : undefined
      const channel = community?.channels.find(item => item.id === channelId)
      const wanted = query.trim().toLocaleLowerCase()
      const texts = searchable(message)
      const found = texts.find(text => text.toLocaleLowerCase().includes(wanted)) || texts.join(" ")
      const text = (found === message.content ? formatMentionText(found, message.mentions || [], displayName) : found).replace(/\s+/g, " ").trim()
      const author = message.senderPubKey === owner ? "You" : community || conversation?.kind === "group" ? displayName(message.senderPubKey).split(" ")[0] : ""
      return <Link key={`${message.conversationId}:${message.id}`} href={community ? communityHref(community.id, channelId, message.id) : `${conversationHref(message.conversationId)}#message-${message.id}`} onClick={onOpen} className="chat-row chat-row-link message-result">
        {community ? <CommunityAvatar id={community.id} name={community.name} size={36} />
          : conversation?.kind === "group" ? <GroupAvatar members={conversation.members.filter(pub => pub !== owner)} displayName={displayName} size={36} />
            : conversation?.kind === "self" ? <NoteAvatar size={36} /> : <IdentityIcon pubKey={message.conversationId} name={conversation?.name} size={36} />}
        <span className="chat-row-text">
          <span className="chat-row-line">
            <span className="chat-row-name">{community ? `${community.name}${channel ? ` #${channel.name}` : ""}` : conversation?.kind === "self" ? "Message yourself" : conversation?.name || shortAddress(message.conversationId)}</span>
            <time className="chat-row-time" dateTime={new Date(message.timestamp).toISOString()} title={`${dayLabel(message.timestamp)}, ${clockTime(message.timestamp)}`}>{listTime(message.timestamp)}</time>
          </span>
          <span className="chat-row-preview">{author && conversation?.kind !== "self" && `${author}: `}<Snippet text={text} query={query} /></span>
        </span>
      </Link>
    })}
    {results.length > LIMIT && <p className="inbox-note">Showing the latest {LIMIT} of {results.length} matches.</p>}
  </>
}
