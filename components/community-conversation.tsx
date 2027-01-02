"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { ArrowDown, ArrowUp, AtSign, BarChart3, Bell, ChevronDown, ChevronUp, Copy, Flag, Hash, Info, ListChecks, Loader2, Megaphone, Mic, MoreHorizontal, Pencil, Pin, PinOff, PinSmall, Plus, Reply, RotateCw, Search, Shield, Sparkles, TextFormat, Trash2, Volume2, X } from "@/components/ui/icons"
import { useMessaging, type CommunityContextValue } from "@/components/messaging-provider"
import { AiSummaryDialog } from "@/components/chat/ai-summary-dialog"
import { canShareMessage, MAX_SHARED_MESSAGES } from "@/lib/shared-messages"
import { SharedMessageBundle } from "@/components/chat/shared-message-bundle"
import { MessageSelectionToolbar, toggleSharedSelection } from "@/components/chat/share-messages-dialog"
import { AI_SUMMARY_PLUGIN_ID, resolvePluginCommand } from "@/lib/plugins"
import { AttachmentComposer, type AttachmentComposerHandle, type AttachmentComposerState } from "@/components/chat/attachment-composer"
import { AttachmentView } from "@/components/chat/attachment-view"
import { VoiceChannelPanel } from "@/components/calling/voice-channel-panel"
import { BackLink } from "@/components/chat/back-link"
import { MessageActions, selectMessageText } from "@/components/chat/message-actions"
import { bubbleKind, BubbleText, MessageMeta, refitText, ReplyQuote } from "@/components/chat/message-parts"
import { tileColor } from "@/components/profile/profile-card"
import { CommunityAvatar } from "@/components/ui/avatars"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { EditMessageDialog, PollCard, PollCreator } from "@/components/chat/conversation-controls"
import { MessageRow } from "@/components/chat/message-row"
import { RichMessage } from "@/components/chat/rich-message"
import { growField } from "@/lib/field-height"
import { MessageFormattingPreview, MessageFormattingTools } from "@/components/chat/message-formatting"
import type { FormattedInsertion } from "@/lib/composer-formatting"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { dayLabel, messageTime } from "@/lib/message-dates"
import { useToday } from "@/hooks/use-today"
import { useChatDraft } from "@/hooks/use-chat-draft"
import { useMentionDraft } from "@/hooks/use-mention-draft"
import { useLocalNickname } from "@/hooks/use-local-nickname"
import { attachmentFileLimit, sendAttachment, stageAttachment, publishAttachment } from "@/lib/attachments"
import { canJoinCommunityVoiceChannel, canPostToCommunityChannel, communityChannelKey, isCommunityModerator } from "@/lib/community-protocol"
import { findMentionQuery, insertMention, serializeMentionDraft, updateMentionSpans, validMentionSpans, type MentionQuery } from "@/lib/composer-mentions"
import { formatMentionText } from "@/lib/mention-display"
import { shortAddress } from "@/lib/identity"
import { MAX_MESSAGE_LENGTH } from "@/lib/protocol"
import type { CommunityChannel, CommunityMessage, CommunityRecord } from "@/lib/community-types"
import type { GroupState, NotificationMode } from "@/lib/messaging-types"

const failure = (cause: unknown) => cause instanceof Error ? cause.message : "This action could not be completed. Try again."
const summary = (message: CommunityMessage) => message.hidden ? "Message hidden by a moderator." : message.content || message.poll?.question || message.attachment?.name || "Message"
const detailTabs = [["settings", "Settings"], ["files", "Files"], ["links", "Links"], ["pins", "Pinned"]] as const

/** What the hub adds to every channel: its own notices and, where there is no room beside the
 * conversation, the channel list behind the header. */
type ChannelFrame = { notices: ReactNode; listOpen: boolean; onToggleList: () => void }
type CommunityConversationProps = ChannelFrame & {
  api: CommunityContextValue; community: CommunityRecord; channel: CommunityChannel
  onReport: (message: CommunityMessage) => void; onHide: (message: CommunityMessage) => void
}

export function ChannelIcon({ channel }: { channel: CommunityChannel }) {
  return channel.kind === "voice" ? <Volume2 aria-label="Voice channel" /> : channel.posting === "moderators" ? <Megaphone aria-hidden="true" /> : <Hash aria-hidden="true" />
}

/** A place has a square mark, as its community does. */
export function ChannelMark({ channel, size = 36 }: { channel: CommunityChannel; size?: number }) {
  return <span aria-hidden="true" className="channel-mark" style={{ width: size, height: size, borderRadius: size * .28 }}><ChannelIcon channel={channel} /></span>
}

export function memberCount(community: CommunityRecord) {
  return `${community.effectiveMembers.length} member${community.effectiveMembers.length === 1 ? "" : "s"}`
}

function ChannelHeader({ community, channel, listOpen, onToggleList, onDetails, children }: Omit<ChannelFrame, "notices"> & { community: CommunityRecord; channel: CommunityChannel; onDetails?: () => void; children?: ReactNode }) {
  return <header className="thread-header">
    <BackLink />
    <div className="thread-about">
      <span className="community-wide"><ChannelMark channel={channel} /></span>
      <span aria-hidden="true" className="community-narrow"><CommunityAvatar id={community.id} name={community.name} size={36} /></span>
      <div>
        <h2><span className="community-narrow"><ChannelIcon channel={channel} /></span><span>{channel.name}</span></h2>
        <p><span className="community-wide">{memberCount(community)}</span><span className="community-narrow">{community.name}</span></p>
      </div>
      <ChevronDown className="thread-about-more community-narrow" aria-hidden="true" />
      {onDetails && <button type="button" className="community-wide" aria-label="Channel details, files and settings" title="Channel details" onClick={onDetails} />}
      <button type="button" className="community-narrow" aria-label="Show channels" title="Channels" aria-expanded={listOpen} aria-controls="community-panel" onClick={onToggleList} />
    </div>
    {children}
  </header>
}

export function RelayPill({ status }: { status: CommunityContextValue["status"] }) {
  return status === "online" ? null : <div role="status" className="thread-pill" data-status={status}><span>{status === "connecting" ? <Loader2 className="animate-spin" /> : <i aria-hidden="true" />}{status === "connecting" ? "Connecting…" : "Offline. Updates may be delayed."}</span></div>
}

/** Who wrote a run of messages, and what they look after here. */
function MemberName({ pub, name, role }: { pub: string; name: string; role: string }) {
  return <p className="bubble-sender" style={{ "--tile": tileColor(pub) } as CSSProperties}>{name}{role && <small>{role}</small>}<span className="sr-only">:</span></p>
}

/** Text drafts and read receipts never mount for live voice channels. */
export function CommunityConversation(props: CommunityConversationProps) {
  const { api, community, channel, notices, listOpen, onToggleList } = props
  if (channel.kind === "voice") {
    const address = api.identity?.publicKey || ""
    const membershipPending = community.members.length !== community.effectiveMembers.length
    const eligible = canJoinCommunityVoiceChannel(community, address, channel.id)
    const restriction = !community.joined || community.deleted || !community.effectiveMembers.includes(address)
      ? "You must be a current community member to join this voice channel."
      : membershipPending ? "Membership is updating. You can join when the owner confirms the change."
      : !eligible ? "Only community owners and moderators can join this voice channel."
      : !api.ready ? "Loading community membership…" : undefined
    return <VoiceChannelPanel community={community} channel={channel} disabled={!api.ready || membershipPending || !community.joined || !eligible} restriction={restriction} me={address}
      mark={<ChannelMark channel={channel} size={72} />} header={<><ChannelHeader community={community} channel={channel} listOpen={listOpen} onToggleList={onToggleList} />{notices}</>} pill={<RelayPill status={api.status} />} />
  }
  return <CommunityTextConversation {...props} />
}

/** The hub keys this component by identity and channel so pending UI never leaks across channels. */
function CommunityTextConversation({ api, community, channel, notices, listOpen, onToggleList, onReport, onHide }: CommunityConversationProps) {
  const plugins = useMessaging()
  const myPub = api.identity?.publicKey || ""
  const key = communityChannelKey(community.id, channel.id)
  const nickname = useLocalNickname(myPub)
  const names = useMemo(() => new Map(api.contacts.map(contact => [contact.pub, contact.alias])), [api.contacts])
  const displayName = useCallback((pub: string) => pub === myPub ? nickname || "You" : names.get(pub) || plugins.getProfile(pub).displayName || shortAddress(pub), [myPub, nickname, names, plugins])
  const displaySummary = (message: CommunityMessage) => formatMentionText(summary(message), message.mentions || [], displayName)
  const membershipPending = community.members.length !== community.effectiveMembers.length
  const usable = api.ready && !membershipPending && community.joined && !community.deleted
  const canPost = usable && canPostToCommunityChannel(community, myPub, channel.id)
  const moderator = isCommunityModerator(community, myPub)
  const messages = useMemo(() => api.model.messages.filter(message => message.conversationId === community.id && message.channelId === channel.id), [api.model.messages, community.id, channel.id])
  const byId = useMemo(() => new Map(messages.map(message => [message.id, message])), [messages])
  const today = useToday() // Renders again at midnight, so Today and Yesterday stay true.
  const [openedWith] = useState(() => new Set(messages.map(message => message.id)))
  const pinned = useMemo(() => messages.filter(message => message.pinned && !message.hidden), [messages])
  const files = useMemo(() => messages.filter(message => message.attachment && !message.hidden), [messages])
  const links = useMemo(() => messages.filter(message => !message.hidden).flatMap(message => [...new Set((message.content.match(/https?:\/\/[^\s<>"`]+/g) || []).map(url => url.replace(/[.,;!?)\]}]+$/, "")))].filter(url => {
    try { const parsed = new URL(url); return parsed.protocol === "https:" || parsed.protocol === "http:" } catch { return false }
  }).map(url => ({ message, url }))).reverse(), [messages])
  // The regular attachment budget accounts for recipient fan-out. These fields
  // are used only to calculate that budget; the community service signs events.
  const attachmentGroup = useMemo<GroupState>(() => ({ id: community.id, name: community.name, admin: community.owner, members: community.effectiveMembers, epoch: community.epoch, updatedAt: community.updatedAt, signature: community.signature }), [community])
  const { content, setContent, clearSubmittedDraft, retryDraftSave, draftReady, draftSaved, draftIssue } = useChatDraft(myPub, key)
  const { mentionSpans, saveMentionDraft } = useMentionDraft(myPub, key, content, draftReady)
  const [busy, setBusy] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [error, setError] = useState("")
  const [announcement, setAnnouncement] = useState("")
  const [replyTo, setReplyTo] = useState<string>()
  const [editing, setEditing] = useState<CommunityMessage | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CommunityMessage | null>(null)
  const [deleteError, setDeleteError] = useState("")
  const [deleting, setDeleting] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [pollOpen, setPollOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [selectedMessages, setSelectedMessages] = useState<string[] | null>(null)
  const [infoTab, setInfoTab] = useState<typeof detailTabs[number][0]>("settings")
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [matchIndex, setMatchIndex] = useState(0)
  const [highlightedId, setHighlightedId] = useState("")
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  const [unseen, setUnseen] = useState(0)
  const [mentionOpen, setMentionOpen] = useState(false)
  const [mentionQuery, setMentionQuery] = useState<MentionQuery | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const [retrying, setRetrying] = useState<string | null>(null)
  const [batchProgress, setBatchProgress] = useState("")
  const [attachmentState, setAttachmentState] = useState<AttachmentComposerState>({ count: 0, unavailable: false })
  const chatRoot = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const viewportContent = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const attachmentComposer = useRef<AttachmentComposerHandle>(null)
  const messageNodes = useRef(new Map<string, HTMLDivElement>())
  const nearBottom = useRef(true)
  const measured = useRef("")
  const seenIds = useRef<Set<string> | null>(null)
  const attachmentAccess = useRef("")
  attachmentAccess.current = canPost && api.identity ? `${myPub}:${community.id}:${channel.id}` : ""
  const mounted = useRef(true)
  const sendLock = useRef(false)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const afterMenuClose = useRef<(() => void) | null>(null)
  const cancelDelete = useRef<HTMLButtonElement>(null)
  const deleteMenu = useRef<HTMLButtonElement | null>(null)
  const pendingMentionEdit = useRef<{ before: string; start: number; end: number } | null>(null)
  const sending = busy || retrying !== null
  const summaryAllowed = usable && !!api.identity && community.effectiveMembers.includes(myPub)
    && plugins.getPluginAvailability(AI_SUMMARY_PLUGIN_ID, community.id).available
  const summaryAccess = useRef(false)
  summaryAccess.current = summaryAllowed
  const summaryMessages = useMemo(() => messages.filter(message => !message.hidden), [messages])
  const mentionMembers = community.effectiveMembers.filter(pub => pub !== myPub)
  const mentions = [...new Set(validMentionSpans(content, mentionSpans).map(span => span.publicKey))].filter(pub => mentionMembers.includes(pub))
  const mentionCandidates = mentionMembers.filter(pub => !mentions.includes(pub) && (!mentionQuery?.query || displayName(pub).toLocaleLowerCase().includes(mentionQuery.query.toLocaleLowerCase()) || pub.includes(mentionQuery.query.toLowerCase())))
  const selectedMentionIndex = Math.min(mentionIndex, Math.max(0, mentionCandidates.length - 1))
  const searchTerm = query.trim().toLocaleLowerCase()
  const matches = useMemo(() => searchTerm ? messages.filter(message => !message.hidden && [message.content, message.attachment?.name, message.poll?.question, ...(message.poll?.options || [])].filter(Boolean).join(" ").toLocaleLowerCase().includes(searchTerm)).map(message => message.id) : [], [messages, searchTerm])
  const selectedMatch = matches.length ? Math.min(matchIndex, matches.length - 1) : 0
  const activeMatch = matches[selectedMatch]
  const failed = messages.filter(message => message.senderPubKey === myPub && message.delivery === "failed")

  function updateMentionQuery(value: string, start: number, end = start) {
    const next = findMentionQuery(value, start, end)
    const inside = validMentionSpans(value, mentionSpans).some(span => start > span.start && start <= span.end)
    setMentionQuery(next); setMentionIndex(0); setMentionOpen(!!next && !inside)
  }
  function changeMessage(value: string, start: number, end = start) {
    const edit = pendingMentionEdit.current
    pendingMentionEdit.current = null
    const nextSpans = updateMentionSpans(content, value, mentionSpans, edit?.before === content ? edit : undefined)
    setContent(value); saveMentionDraft(value, nextSpans); updateMentionQuery(value, start, end)
  }
  function insertFormatting(result: FormattedInsertion) {
    if (!canPost || sending || !draftReady) return
    pendingMentionEdit.current = null
    setContent(result.content)
    saveMentionDraft(result.content, updateMentionSpans(content, result.content, mentionSpans, result))
    setMentionOpen(false); setMentionQuery(null)
  }
  function chooseMention(pub: string) {
    const node = input.current
    if (!node || !canPost || sending) return
    const range = mentionQuery || { start: node.selectionStart, end: node.selectionEnd }
    const result = insertMention(content, range, pub, displayName(pub))
    if (result.content.length > MAX_MESSAGE_LENGTH) { setError("Shorten the message before adding this mention."); return }
    setContent(result.content); saveMentionDraft(result.content, [...updateMentionSpans(content, result.content, mentionSpans, range), result.span])
    setMentionOpen(false); setMentionQuery(null)
    requestAnimationFrame(() => { node.focus(); node.setSelectionRange(result.caret, result.caret) })
  }
  function removeMention(pub: string) {
    let next = content, spans = mentionSpans
    for (const span of validMentionSpans(content, mentionSpans).filter(item => item.publicKey === pub).sort((a, b) => b.start - a.start)) {
      const changed = next.slice(0, span.start) + next.slice(span.end)
      spans = updateMentionSpans(next, changed, spans, { start: span.start, end: span.end }); next = changed
    }
    setContent(next); saveMentionDraft(next, spans); setMentionOpen(false); input.current?.focus()
  }
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; clearTimeout(highlightTimer.current) }
  }, [])
  useEffect(() => {
    const node = input.current
    if (!node) return
    const beforeInput = (event: Event) => {
      const kind = (event as InputEvent).inputType
      if (!["insertText", "insertFromPaste", "insertFromDrop", "deleteByCut", "deleteContentBackward", "deleteContentForward"].includes(kind)) { pendingMentionEdit.current = null; return }
      let start = node.selectionStart, end = node.selectionEnd
      if (start === end && kind.startsWith("delete")) {
        if (kind === "deleteContentBackward") start -= Array.from(node.value.slice(0, start)).at(-1)?.length || 0
        else if (kind === "deleteContentForward") end += Array.from(node.value.slice(end))[0]?.length || 0
        else { pendingMentionEdit.current = null; return }
      }
      pendingMentionEdit.current = { before: node.value, start, end }
    }
    node.addEventListener("beforeinput", beforeInput)
    return () => node.removeEventListener("beforeinput", beforeInput)
  }, [canPost])
  useEffect(() => growField(input.current), [content])
  useEffect(() => {
    if (replyTo && (!byId.has(replyTo) || byId.get(replyTo)?.hidden)) setReplyTo(undefined)
    if (editing && (!byId.has(editing.id) || byId.get(editing.id)?.hidden)) setEditing(null)
    if (deleteTarget && !byId.has(deleteTarget.id)) setDeleteTarget(null)
  }, [byId, replyTo, editing, deleteTarget])
  useEffect(() => { if (!canPost) { setEditing(null); setPollOpen(false); setMentionOpen(false) } }, [canPost])
  const acknowledgeVisible = useCallback(() => {
    if (api.ready && document.visibilityState === "visible" && document.hasFocus() && nearBottom.current && !new URLSearchParams(window.location.hash.slice(1)).has("message")) {
      void api.markRead(community.id, channel.id).catch(cause => { if (mounted.current) setError(failure(cause)) })
    }
  }, [api.ready, api.markRead, community.id, channel.id])
  // Metadata may arrive before its file chunks. Revisit visible messages when
  // accepted events change so a completed file can finally receive a read receipt.
  useEffect(() => { acknowledgeVisible() }, [messages, api.model.acceptedKeys, acknowledgeVisible])
  useEffect(() => {
    window.addEventListener("focus", acknowledgeVisible); document.addEventListener("visibilitychange", acknowledgeVisible)
    return () => { window.removeEventListener("focus", acknowledgeVisible); document.removeEventListener("visibilitychange", acknowledgeVisible) }
  }, [acknowledgeVisible])
  useEffect(() => {
    if (seenIds.current) {
      const added = messages.filter(message => message.senderPubKey !== myPub && !seenIds.current!.has(message.id)).length
      if (added) { if (!nearBottom.current) setUnseen(count => count + added); setAnnouncement(`${added} new message${added === 1 ? "" : "s"} received.`) }
    }
    seenIds.current = new Set(messages.map(message => message.id))
    if (nearBottom.current && !searchTerm && !new URLSearchParams(window.location.hash.slice(1)).has("message") && viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight
  }, [messages, myPub, searchTerm])
  const jumpToMessage = useCallback((id: string) => {
    const container = viewport.current, node = messageNodes.current.get(id)
    if (!container || !node) return
    nearBottom.current = false; setAwayFromBottom(true)
    container.scrollTop += node.getBoundingClientRect().top - container.getBoundingClientRect().top - (container.clientHeight - node.clientHeight) / 2
    clearTimeout(highlightTimer.current); setHighlightedId(id)
    highlightTimer.current = setTimeout(() => setHighlightedId(""), 4000)
  }, [])
  useEffect(() => { if (activeMatch) jumpToMessage(activeMatch) }, [activeMatch, searchTerm, jumpToMessage])
  useEffect(() => {
    const consumeMessageLink = () => {
      const params = new URLSearchParams(window.location.hash.slice(1)), id = params.get("message")
      if (!id || !byId.has(id) || (params.has("id") && params.get("id") !== community.id) || (params.has("channel") && params.get("channel") !== channel.id)) return
      jumpToMessage(id); params.delete("message")
      const remaining = params.toString()
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${remaining ? `#${remaining}` : ""}`)
    }
    consumeMessageLink(); window.addEventListener("hashchange", consumeMessageLink)
    return () => window.removeEventListener("hashchange", consumeMessageLink)
  }, [byId, community.id, channel.id, jumpToMessage])
  useEffect(() => { if (searchOpen) searchInput.current?.focus() }, [searchOpen])
  // Keep the newest message in view while images load, the composer grows or the keyboard opens.
  useEffect(() => {
    const container = viewport.current, content = viewportContent.current
    if (!container || !content || typeof ResizeObserver === "undefined") return
    let width = container.clientWidth
    const observer = new ResizeObserver(() => {
      if (container.clientWidth !== width) { width = container.clientWidth; refitText() }
      if (nearBottom.current) container.scrollTop = container.scrollHeight
    })
    observer.observe(container); observer.observe(content)
    return () => observer.disconnect()
  }, [])
  function jumpToLatest() {
    setQuery(""); nearBottom.current = true; setAwayFromBottom(false); setUnseen(0)
    const container = viewport.current
    if (container) container.scrollTo({ top: container.scrollHeight, behavior: container.scrollHeight - container.scrollTop - container.clientHeight < container.clientHeight * 2 ? "smooth" : "auto" })
    acknowledgeVisible()
  }
  const act = async (action: () => Promise<unknown>, success?: string) => {
    if (actionBusy) return
    setActionBusy(true); setError("")
    try { await action(); if (mounted.current && success) setAnnouncement(success) }
    catch (cause) { if (mounted.current) setError(failure(cause)) }
    finally { if (mounted.current) setActionBusy(false) }
  }
  const submit = async () => {
    // Local commands never become a channel message or attachment caption.
    if (resolvePluginCommand(content) === AI_SUMMARY_PLUGIN_ID) {
      if (summaryAllowed && !sendLock.current) { setError(""); setSummaryOpen(true) }
      else setError("Enable AI Summary in Inbox settings → Plugins to summarize this channel.")
      return
    }
    const attachments = attachmentComposer.current, pending = attachments?.getState()
    if ((!content.trim() && !pending?.count) || pending?.unavailable || sendLock.current || !canPost || !draftReady) return
    sendLock.current = true; setBusy(true); setError(""); jumpToLatest()
    try {
      const outgoing = serializeMentionDraft(content, mentionSpans)
      if (outgoing.content.trim().length > MAX_MESSAGE_LENGTH) throw new Error("This message is too long after including mention addresses. Shorten it and try again.")
      const caption = { content: outgoing.content.trim(), mentions: outgoing.mentions.filter(pub => mentionMembers.includes(pub)) }
      const clearSentText = () => { clearSubmittedDraft(); if (mounted.current) { setReplyTo(undefined); setMentionOpen(false) } }
      if (attachments && pending?.count) await attachments.sendAll(caption, clearSentText)
      else { await api.sendMessage(community.id, channel.id, outgoing.content, replyTo, caption.mentions); clearSentText() }
    } catch (cause) { if (mounted.current) setError(failure(cause)) }
    finally { sendLock.current = false; if (mounted.current) { setBusy(false); input.current?.focus() } }
  }
  const retryMessages = async (snapshot: CommunityMessage[]) => {
    if (sendLock.current || !api.ready) return
    sendLock.current = true; setError("")
    try {
      for (let i = 0; i < snapshot.length && mounted.current; i++) { setRetrying(snapshot[i].id); if (snapshot.length > 1) setBatchProgress(`Retrying ${i + 1} of ${snapshot.length}`); await api.retry(snapshot[i].id) }
    } catch (cause) { if (mounted.current) setError(failure(cause)) }
    finally { sendLock.current = false; if (mounted.current) { setRetrying(null); setBatchProgress("") } }
  }
  const attachmentView = (message: CommunityMessage) => !message.hidden && message.attachment && <AttachmentView identity={api.identity} metadata={message.attachment} chunks={api.getAttachmentChunks(community.id, channel.id, message.id)} />
  const openMessageFromInfo = (id: string) => { setInfoOpen(false); requestAnimationFrame(() => jumpToMessage(id)) }
  const moveMatch = (direction: number) => { if (matches.length) setMatchIndex((selectedMatch + direction + matches.length) % matches.length) }
  // Nothing typed yet: the field offers a voice message where Send will be.
  const canRecord = !content.trim() && !attachmentState.count
  const messageInput = <div className="composer-row">
    <button type="button" className="composer-plus" aria-label="More message tools" title="Files, GIFs and more" aria-expanded={toolsOpen} aria-controls="community-message-tools" onClick={() => setToolsOpen(value => !value)}><Plus /></button>
    <Textarea ref={input} aria-label={`Message ${channel.name}`} aria-busy={busy} placeholder={`Message #${channel.name}`} value={content} maxLength={MAX_MESSAGE_LENGTH} disabled={!canPost || !draftReady} readOnly={busy} rows={1} className="composer-input max-h-[min(11rem,calc(var(--app-height,100dvh)*.36))] min-h-9 min-w-0 flex-1 resize-none rounded-none border-0 bg-transparent px-1.5 py-2 text-[.9375rem] leading-5 shadow-none focus-visible:border-0 focus-visible:ring-0 max-md:min-h-11 max-md:py-3 max-md:text-base md:text-[.9375rem] pointer-coarse:min-h-11 pointer-coarse:py-3 pointer-coarse:text-base" onChange={event => changeMessage(event.target.value, event.target.selectionStart, event.target.selectionEnd)} onSelect={event => { const node = event.currentTarget; if (document.activeElement === node) updateMentionQuery(node.value, node.selectionStart, node.selectionEnd) }} onBlur={() => setMentionOpen(false)} aria-autocomplete="list" aria-controls={mentionOpen ? "community-mention-options" : undefined} aria-activedescendant={mentionOpen && mentionCandidates.length ? `community-mention-${selectedMentionIndex}` : undefined} onKeyDown={event => {
    if (event.nativeEvent.isComposing) return
    if (mentionOpen) {
      if (event.key === "Escape") { event.preventDefault(); setMentionOpen(false); return }
      if (mentionCandidates.length && ["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); setMentionIndex((selectedMentionIndex + (event.key === "ArrowDown" ? 1 : mentionCandidates.length - 1)) % mentionCandidates.length); return }
      if (mentionCandidates.length && ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab")) { event.preventDefault(); chooseMention(mentionCandidates[selectedMentionIndex]); return }
    }
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void submit() }
  }} />
    <div className="composer-send" data-mode={canRecord ? "voice" : "send"}>
      {canRecord && <button type="button" className="composer-mic" aria-label="Record voice message" title="Record a voice message" disabled={!canPost || !draftReady || sending || attachmentState.unavailable} onClick={event => attachmentComposer.current?.record(event)}><Mic /></button>}
      <Button type="submit" size="icon" aria-label="Send message" title="Send" className="composer-submit size-full min-h-0 min-w-0 rounded-full shadow-none" disabled={!canPost || !draftReady || (!content.trim() && !attachmentState.count) || sending || attachmentState.unavailable}>{busy ? <Loader2 className="animate-spin" /> : <ArrowUp />}</Button>
    </div>
  </div>
  const openInfo = (tab: typeof infoTab) => { setInfoTab(tab); setInfoOpen(true) }
  const openSearch = () => { setSearchOpen(true); setQuery(""); setMatchIndex(0) }
  const closeSearch = () => { setSearchOpen(false); setQuery(""); input.current?.focus() }
  const openSummary = () => { setError(""); setSummaryOpen(true) }
  const roleOf = (pub: string) => community.owner === pub ? "Owner" : community.coOwners?.includes(pub) ? "Co-owner" : community.moderators.includes(pub) ? "Moderator" : ""
  const inRun = (a?: CommunityMessage, b?: CommunityMessage) => !!a && !!b && !a.hidden && !b.hidden && a.senderPubKey === b.senderPubKey && !b.replyTo && a.delivery !== "failed" && b.delivery !== "failed" && b.timestamp >= a.timestamp && b.timestamp - a.timestamp < 300_000 && messageTime(a.timestamp).dayKey === messageTime(b.timestamp).dayKey

  return <div ref={chatRoot} className="thread" data-selecting={selectedMessages !== null || undefined}>
    <ChannelHeader community={community} channel={channel} listOpen={listOpen} onToggleList={onToggleList} onDetails={() => openInfo("settings")}>
      {pinned.length > 0 && <button type="button" className="thread-pin" aria-label={pinned.length === 1 ? "Go to the pinned message" : `Show ${pinned.length} pinned messages`} onClick={() => { if (pinned.length === 1) jumpToMessage(pinned[0].id); else openInfo("pins") }}><PinSmall />{pinned.length > 1 && <b>{pinned.length}</b>}<span>{displaySummary(pinned.at(-1)!)}</span></button>}
      <div className="thread-actions">
        <button type="button" className="thread-action" aria-label="Select messages" title="Select messages" disabled={!usable || sending} aria-pressed={selectedMessages !== null} onClick={() => setSelectedMessages(current => current === null ? [] : null)}><ListChecks /></button>
        {summaryAllowed && <button type="button" className="thread-action community-wide" aria-label="Summarize channel" title="Summarize channel" disabled={sending} onClick={openSummary}><Sparkles /></button>}
        <button type="button" className="thread-action community-wide" aria-label="Search channel" title="Search channel" aria-expanded={searchOpen} onClick={() => { if (searchOpen) closeSearch(); else openSearch() }}><Search /></button>
        <div className="community-narrow"><DropdownMenu>
          <DropdownMenuTrigger asChild><button type="button" className="thread-action" aria-label="Channel options" title="More options"><MoreHorizontal /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={16}>
            <DropdownMenuItem onSelect={() => requestAnimationFrame(openSearch)}><Search />Search channel</DropdownMenuItem>
            {summaryAllowed && <DropdownMenuItem disabled={sending} onSelect={() => requestAnimationFrame(openSummary)}><Sparkles />Summarize channel</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => requestAnimationFrame(() => openInfo("settings"))}><Info />Channel details</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu></div>
      </div>
    </ChannelHeader>
    {notices}
    {selectedMessages !== null && <MessageSelectionToolbar source={{ conversationId: community.id, channelId: channel.id }} messages={messages} selected={selectedMessages} onCancel={() => setSelectedMessages(null)} />}
    {searchOpen && <div role="search" aria-label="Search this channel" className="thread-search">
      <div className="search-field"><Search aria-hidden="true" /><input ref={searchInput} type="text" enterKeyHint="search" aria-label="Search messages" placeholder="Search this channel" value={query} onChange={event => { setQuery(event.target.value); setMatchIndex(0) }} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") { event.preventDefault(); moveMatch(event.shiftKey ? -1 : 1) } else if (event.key === "Escape") closeSearch() }} /></div>
      <span role="status" data-idle={!searchTerm || undefined}>{searchTerm ? matches.length ? `${selectedMatch + 1} of ${matches.length}` : "No matches" : ""}</span>
      <button type="button" className="thread-action" aria-label="Previous match" title="Previous match" disabled={!matches.length} onClick={() => moveMatch(-1)}><ChevronUp /></button>
      <button type="button" className="thread-action" aria-label="Next match" title="Next match" disabled={!matches.length} onClick={() => moveMatch(1)}><ChevronDown /></button>
      <button type="button" className="thread-action" aria-label="Close search" title="Close search" onClick={closeSearch}><X /></button>
    </div>}
    {error && <div className="thread-alert"><p role="alert">{error}</p><button type="button" className="thread-action" aria-label="Dismiss channel error" title="Dismiss" onClick={() => setError("")}><X /></button></div>}
    <span className="sr-only" role="status" aria-live="polite">{announcement}</span>
    <div className="thread-scroll">
      <RelayPill status={api.status} />
      <div ref={viewport} role="region" aria-label="Channel messages" tabIndex={0} className="thread-list channel-list" onScroll={event => {
        const node = event.currentTarget, wasNear = nearBottom.current, box = `${node.clientHeight}:${node.scrollHeight}`
        // A photo that just took its room moves the end away; the observer above follows it there.
        if (wasNear && box !== measured.current) { measured.current = box; return }
        measured.current = box; nearBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120; setAwayFromBottom(!nearBottom.current); if (nearBottom.current) { setUnseen(0); if (!wasNear) acknowledgeVisible() } }}><div ref={viewportContent}>
        <div className="thread-start" data-empty={!messages.length || undefined}><div className="thread-intro">
          <ChannelMark channel={channel} size={72} />
          <div className="thread-name">{channel.name}</div>
          {!messages.length && <h3 className="sr-only">No messages in #{channel.name} yet.</h3>}
          <p>Messages are visible to community members. Your history starts when you join.</p>
        </div></div>
        {messages.map((message, index) => <MessageRow key={message.id} shows={[
          message, messages[index - 1], messages[index + 1], message.replyTo && byId.get(message.replyTo), api, community, myPub, displayName, today, usable, canPost, moderator,
          sending, deleting, actionBusy, query.trim(), activeMatch === message.id || highlightedId === message.id, retrying === message.id,
          selectedMessages?.includes(message.id), selectedMessages && selectedMessages.length >= MAX_SHARED_MESSAGES,
        ]}>{() => {
          const mine = message.senderPubKey === myPub, previous = messages[index - 1], next = messages[index + 1], time = messageTime(message.timestamp)
          const continuation = inRun(previous, message), joinedNext = inRun(message, next)
          const showMetadata = !joinedNext || !!message.editedAt || message.pinned || message.delivery === "pending" || message.delivery !== next?.delivery
          const quoted = message.replyTo ? byId.get(message.replyTo) : undefined, quotable = !!quoted && !quoted.hidden
          const kind = message.hidden ? "text" : bubbleKind(message)
          const loose = message.hidden ? [] : (message.mentions || []).filter(pub => formatMentionText(message.content, [pub], () => "\u0000") === message.content)
          // Channels share no reads and no deliveries, so a sent message never claims more than that.
          const shownAs = { ...message, delivery: message.delivery === "delivered" || message.delivery === "read" ? "sent" as const : message.delivery, ...(message.hidden ? { pinned: false, editedAt: undefined } : {}) }
          const meta = <MessageMeta message={shownAs} mine={mine} self={false} group shown={!!showMetadata} time={time} />
          return <div id={`community-message-${message.id}`} ref={node => { if (node) messageNodes.current.set(message.id, node); else messageNodes.current.delete(message.id) }} data-message-run={continuation ? "continuation" : "start"} data-mine={mine || undefined} data-last={index === messages.length - 1 || undefined} className="message">
            {(!previous || messageTime(previous.timestamp).dayKey !== time.dayKey) && <p className="message-day">{dayLabel(message.timestamp)}</p>}
            <div className={`message-line ${openedWith.has(message.id) ? "" : `message-enter ${mine ? "origin-bottom-right" : "origin-bottom-left"}`}`}>
              {selectedMessages !== null && canShareMessage(message) && <label className="message-check"><input type="checkbox" aria-label={`Select message ${message.id}`} checked={selectedMessages.includes(message.id)} disabled={!selectedMessages.includes(message.id) && selectedMessages.length >= MAX_SHARED_MESSAGES} onChange={() => setSelectedMessages(current => toggleSharedSelection(current || [], message.id))} /></label>}
              {!mine && <span aria-hidden="true" className="message-avatar">{!joinedNext && <IdentityIcon pubKey={message.senderPubKey} name={displayName(message.senderPubKey)} size={32} />}</span>}
              <div className="bubble" data-kind={kind} data-joined-top={continuation || undefined} data-joined-bottom={joinedNext || undefined} data-tail={(!joinedNext && !(kind === "media" && !message.content)) || undefined} data-found={activeMatch === message.id || highlightedId === message.id || undefined}>
                {!mine && !continuation ? <MemberName pub={message.senderPubKey} name={displayName(message.senderPubKey)} role={roleOf(message.senderPubKey)} /> : <span className="sr-only">{displayName(message.senderPubKey)}:</span>}
                {message.hidden ? <BubbleText content="hidden"><span className="bubble-hidden">Message hidden by a moderator.</span>{meta}</BubbleText> : <>
                  {message.replyTo && <ReplyQuote name={quoted ? displayName(quoted.senderPubKey) : ""} text={quotable ? displaySummary(quoted) : ""} available={quotable} onJump={() => { if (quoted) jumpToMessage(quoted.id) }} />}
                  {attachmentView(message)}
                  {message.shared && <SharedMessageBundle bundle={message.shared} />}
                  {message.poll && <PollCard question={message.poll.question} options={message.poll.options.map((text, i) => ({ id: String(i), text }))} votes={Object.fromEntries(Object.entries(message.poll.votes).map(([pub, option]) => [pub, String(option)]))} myPub={myPub} disabled={!usable} onVote={option => api.vote(community.id, channel.id, message.id, Number(option))} />}
                  {!!message.mentions?.length && <p className={loose.length ? "bubble-note" : "sr-only"}>Mentioned: {message.mentions.map(displayName).join(", ")}</p>}
                  {!message.shared && !message.poll && message.content
                    ? <BubbleText content={[message.content, searchTerm, !!showMetadata, message.delivery, message.pinned, message.editedAt].join("\n")}><RichMessage text={message.content} highlight={query.trim()} mentions={message.mentions} displayName={displayName} />{meta}</BubbleText> : meta}
                </>}
              </div>
              <MessageActions align={mine ? "end" : "start"} onReply={canPost && !message.hidden ? () => { setReplyTo(message.id); input.current?.focus() } : undefined} onCloseAutoFocus={event => { const action = afterMenuClose.current; if (action) { event.preventDefault(); afterMenuClose.current = null; action() } }}>
                <div className="px-2.5 py-1.5 text-[13px] text-muted-foreground"><time dateTime={time.iso}>{time.full}</time></div>
                {!message.hidden && <>
                  <DropdownMenuItem disabled={!canPost} onSelect={() => { afterMenuClose.current = () => { setReplyTo(message.id); input.current?.focus() } }}><Reply />Reply</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void act(() => navigator.clipboard.writeText(summary(message)), "Message copied.")}><Copy />Copy</DropdownMenuItem>
                  {!!message.content && !message.shared && !message.poll && <DropdownMenuItem className="touch-only" onSelect={() => { afterMenuClose.current = () => selectMessageText(messageNodes.current.get(message.id)) }}><TextFormat />Select text</DropdownMenuItem>}
                  {mine && !!message.content && !message.attachment && !message.poll && !message.shared && <DropdownMenuItem disabled={!canPost || actionBusy} onSelect={() => { afterMenuClose.current = () => setEditing(message) }}><Pencil />Edit</DropdownMenuItem>}
                  <DropdownMenuItem disabled={!canPost || actionBusy} onSelect={() => void act(() => api.pinMessage(community.id, channel.id, message.id, !message.pinned), message.pinned ? "Message unpinned." : "Message pinned.")}>{message.pinned ? <PinOff /> : <Pin />}{message.pinned ? "Unpin" : "Pin"}</DropdownMenuItem>
                  {mine && message.delivery === "failed" && <DropdownMenuItem disabled={sending} onSelect={() => void retryMessages([message])}><RotateCw />Retry message</DropdownMenuItem>}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => { afterMenuClose.current = () => onReport(message) }}><Flag />Report message</DropdownMenuItem>
                  {moderator && <DropdownMenuItem disabled={actionBusy} onSelect={() => onHide(message)}><Shield />Hide message</DropdownMenuItem>}
                </>}
                <DropdownMenuItem variant="destructive" disabled={sending || deleting} onSelect={() => { afterMenuClose.current = () => { deleteMenu.current = messageNodes.current.get(message.id)?.querySelector<HTMLButtonElement>('button[aria-label="Message actions"]') || null; setDeleteError(""); setDeleteTarget(message) } }}><Trash2 />Delete for me…</DropdownMenuItem>
              </MessageActions>
            </div>
            {mine && message.delivery === "failed" && <button type="button" disabled={sending} title={message.error} className="message-retry" onClick={() => void retryMessages([message])}><RotateCw className={retrying === message.id ? "animate-spin" : ""} />{retrying === message.id ? "Retrying" : "Failed · Retry"}</button>}
            {message.error && <p className="message-error">{message.error}</p>}
          </div>
        }}</MessageRow>)}
      </div></div>
      {(awayFromBottom || unseen > 0) && <button type="button" className="thread-jump" title="Jump to latest" onClick={jumpToLatest}><ArrowDown />{unseen > 0 && <span aria-hidden="true" className="count-badge">{unseen > 99 ? "99+" : unseen}</span>}<span className="sr-only" aria-live="polite">{unseen ? `${unseen} new message${unseen === 1 ? "" : "s"}` : "Jump to latest"}</span></button>}
    </div>
    <footer className="chat-composer">
      <div className="composer">
        {(failed.length > 1 || batchProgress) && <div className="composer-note text-destructive"><span role="status">{batchProgress || `${failed.length} messages need another delivery attempt`}</span><Button type="button" size="sm" variant="ghost" disabled={sending} onClick={() => void retryMessages([...failed])}><RotateCw className={batchProgress ? "animate-spin" : ""} />Retry all</Button></div>}
        {canPost ? <>
          <form aria-label="Message composer" onSubmit={event => { event.preventDefault(); if (event.target === event.currentTarget) void submit() }}>
            <div className="composer-field">
              {replyTo && byId.get(replyTo) && <div className="composer-reply"><Reply aria-hidden="true" /><p><span>Replying to {byId.get(replyTo)!.senderPubKey === myPub ? "yourself" : displayName(byId.get(replyTo)!.senderPubKey)}</span><span>{displaySummary(byId.get(replyTo)!)}</span></p><button type="button" className="tray-action" aria-label="Cancel reply" title="Cancel reply" onClick={() => setReplyTo(undefined)}><X /></button></div>}
              <AttachmentComposer scopeKey={`${myPub}:${community.id}:${channel.id}`} owner={myPub} captureRef={chatRoot} pasteRef={input} composerRef={attachmentComposer} onStateChange={setAttachmentState} maxFileBytes={attachmentFileLimit(attachmentGroup)} toolbarId="community-message-tools" toolbarVisible={toolsOpen} onToolbarClose={() => setToolsOpen(false)} voiceTool={!!content.trim()} disabled={!canPost || !draftReady} extraActions={<>
                <button type="button" className="tool" disabled={!canPost || sending} onClick={() => setPollOpen(true)}><BarChart3 /><span>Poll</span></button>
                <button type="button" className="tool" disabled={!canPost || sending} onClick={() => { setMentionQuery(findMentionQuery(content, input.current?.selectionStart ?? content.length, input.current?.selectionEnd ?? content.length)); setMentionIndex(0); setMentionOpen(!mentionOpen); if (!mentionOpen) requestAnimationFrame(() => document.getElementById("community-mention-0")?.focus()); else input.current?.focus() }}><AtSign /><span>Mention</span></button>
                <MessageFormattingTools content={content} inputRef={input} disabled={!canPost || sending || !draftReady} onInsert={insertFormatting} />
              </>} onSelectGif={url => {
        if (!canPost || sending || !draftReady) return
        const next = content.trim() ? `${content}\n${url}` : url
        if (next.length > MAX_MESSAGE_LENGTH) { setError("Send or shorten your draft before adding this GIF."); return }
        changeMessage(next, next.length); requestAnimationFrame(() => input.current?.focus())
      }} onStage={async (file, kind, onProgress, signal) => {
        if (!api.identity || !canPost) throw new Error("This channel is not available for attachments.")
        return stageAttachment((_id, eventKind, payload) => api.sendEvent(community.id, channel.id, eventKind, payload), community.id, file, api.identity, kind, onProgress, signal, attachmentGroup)
      }} onPublish={async (prepared, caption) => {
        if (!api.identity || !canPost) throw new Error("This channel is not available for attachments.")
        const scope = `${myPub}:${community.id}:${channel.id}`
        const id = await publishAttachment((_id, eventKind, payload) => {
          if (!mounted.current || attachmentAccess.current !== scope) throw new Error("This channel is no longer available for attachments.")
          return api.sendEvent(community.id, channel.id, eventKind, payload)
        }, community.id, prepared, caption ? replyTo : undefined, caption)
        if (mounted.current) jumpToLatest()
        return id
      }} onDiscard={prepared => prepared.discard()} onSend={async (file, kind, onProgress, caption) => {
        const id = await sendAttachment((_id, eventKind, payload) => api.sendEvent(community.id, channel.id, eventKind, payload), community.id, file, kind, onProgress, caption ? replyTo : undefined, attachmentGroup, caption)
        if (mounted.current) jumpToLatest()
        return id
      }}>{messageInput}</AttachmentComposer>
            </div>
          </form>
          {mentionOpen && <div id="community-mention-options" role="listbox" aria-label="Mention suggestions" className="mention-list" onKeyDown={event => {
        if (event.key === "Escape") { event.preventDefault(); setMentionOpen(false); input.current?.focus() }
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && mentionCandidates.length) { event.preventDefault(); const current = mentionCandidates.findIndex((_, i) => document.activeElement?.id === `community-mention-${i}`), next = event.key === "Home" ? 0 : event.key === "End" ? mentionCandidates.length - 1 : (current + (event.key === "ArrowDown" ? 1 : mentionCandidates.length - 1)) % mentionCandidates.length; setMentionIndex(next); document.getElementById(`community-mention-${next}`)?.focus() }
      }}>
            {mentionCandidates.map((pub, i) => <button key={pub} id={`community-mention-${i}`} type="button" role="option" aria-selected={i === selectedMentionIndex} onPointerDown={event => event.preventDefault()} onClick={() => chooseMention(pub)}><IdentityIcon pubKey={pub} name={displayName(pub)} size={28} /><span>@{displayName(pub)}</span>{displayName(pub) !== shortAddress(pub) && <span>{shortAddress(pub)}</span>}</button>)}
            {!mentionCandidates.length && <p>No matching members.</p>}
          </div>}
          <MessageFormattingPreview content={content} />
          {mentions.length > 0 && <div className="composer-mentions">{mentions.map(pub => <button key={pub} type="button" disabled={sending} aria-label={`Remove mention of ${displayName(pub)}`} title="Remove mention" onClick={() => removeMention(pub)}>@{displayName(pub)}<X /></button>)}</div>}
          <div data-below="" className={!draftSaved ? "composer-note text-destructive" : "sr-only"}><span>{!draftSaved ? draftIssue === "read" ? "Saved draft could not be loaded" : draftIssue === "clear" ? "Sent draft cleanup is pending" : "Draft is only in this tab · Do not close it" : content ? "Draft saved on this browser" : "History saved on this browser"}</span>{!draftSaved && <Button type="button" size="sm" variant="ghost" onClick={retryDraftSave}>{draftIssue === "read" ? "Try loading draft again" : draftIssue === "clear" ? "Retry draft cleanup" : "Try saving draft again"}</Button>}</div>
          {content.length > MAX_MESSAGE_LENGTH - 1000 && <p className="composer-count">{content.length.toLocaleString()} / {MAX_MESSAGE_LENGTH.toLocaleString()}</p>}
        </> : <p className="composer-note" data-closed="">{membershipPending ? "A member left. Messaging resumes when the owner opens Serotine and updates membership." : "Only owners and moderators can post in this announcement channel."}</p>}
      </div>
    </footer>
    {summaryOpen && summaryAllowed && api.identity && <AiSummaryDialog key={`summary:${myPub}:${key}`} identity={api.identity} conversationId={community.id} messages={summaryMessages}
      isAllowed={() => mounted.current && summaryAccess.current && plugins.getPluginAvailability(AI_SUMMARY_PLUGIN_ID, community.id).available}
      onClose={() => setSummaryOpen(false)} canSend={canPost}
      onSend={async text => {
        if (!mounted.current || !summaryAccess.current || !canPost || sendLock.current || !plugins.getPluginAvailability(AI_SUMMARY_PLUGIN_ID, community.id).available) throw new Error("This channel is no longer available for sharing the summary.")
        sendLock.current = true
        try { await api.sendMessage(community.id, channel.id, text); if (mounted.current) jumpToLatest() }
        finally { sendLock.current = false }
      }} />}
    <PollCreator open={pollOpen && canPost} onOpenChange={setPollOpen} onCreate={async (question, options) => { if (!canPost) throw new Error("You cannot post in this channel."); await api.createPoll(community.id, channel.id, question, options); if (mounted.current) jumpToLatest() }} />
    <EditMessageDialog message={canPost ? editing : null} displayName={displayName} onClose={() => setEditing(null)} onSave={(id, value) => api.editMessage(community.id, channel.id, id, value)} />
    <Dialog open={!!deleteTarget} onOpenChange={open => { if (!open && !deleting) setDeleteTarget(null) }}><DialogContent onOpenAutoFocus={event => { event.preventDefault(); cancelDelete.current?.focus() }} onCloseAutoFocus={event => { event.preventDefault(); if (deleteMenu.current?.isConnected) deleteMenu.current.focus(); else if (input.current && !input.current.disabled) input.current.focus(); else viewport.current?.focus() }}><DialogHeader><DialogTitle>Delete this message for you?</DialogTitle><DialogDescription>This removes the message and its attachment from saved history on this device. Other participants and linked devices keep their copies. This cannot be undone here.</DialogDescription></DialogHeader>{deleteTarget && <p className="line-clamp-3 break-words rounded-xl bg-muted p-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">{displaySummary(deleteTarget)}</p>}{deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}<DialogFooter><Button ref={cancelDelete} variant="outline" disabled={deleting} onClick={() => setDeleteTarget(null)}>Cancel</Button><Button variant="destructive" disabled={deleting} onClick={async () => {
      if (!deleteTarget || deleting) return
      setDeleting(true); setDeleteError("")
      try { await api.deleteMessage(community.id, channel.id, deleteTarget.id); if (mounted.current) { setDeleteTarget(null); setAnnouncement("Message deleted for you on this device.") } }
      catch (cause) { if (mounted.current) setDeleteError(failure(cause)) }
      finally { if (mounted.current) setDeleting(false) }
    }}>{deleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}Delete for me</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={infoOpen} onOpenChange={setInfoOpen}><DialogContent className="details max-h-[90dvh] overflow-y-auto">
      <DialogHeader><ChannelMark channel={channel} size={72} /><DialogTitle>{channel.name}</DialogTitle><DialogDescription className="break-words">{community.name} · {memberCount(community)}</DialogDescription></DialogHeader>
      <div role="tablist" aria-label="Channel details" className="segmented">{detailTabs.map(([tab, label], i) => <button type="button" key={tab} id={`channel-details-${tab}`} role="tab" aria-selected={infoTab === tab} tabIndex={infoTab === tab ? 0 : -1} aria-controls={`channel-panel-${tab}`} onClick={() => setInfoTab(tab)} onKeyDown={event => { const next = event.key === "ArrowRight" ? detailTabs[(i + 1) % 4][0] : event.key === "ArrowLeft" ? detailTabs[(i + 3) % 4][0] : event.key === "Home" ? "settings" : event.key === "End" ? "pins" : null; if (next) { event.preventDefault(); setInfoTab(next); document.getElementById(`channel-details-${next}`)?.focus() } }}>{label}</button>)}</div>
      <div role="tabpanel" id={`channel-panel-${infoTab}`} aria-labelledby={`channel-details-${infoTab}`} className="details-panel" data-tab={infoTab}>
        {infoTab === "settings" && <>
          <div className="details-row"><Bell /><label htmlFor="channel-notifications">Channel notifications</label><select id="channel-notifications" value={api.preferences.notifications[key] ?? community.notificationMode} disabled={actionBusy} onChange={event => void act(() => api.setNotificationMode(key, event.target.value as NotificationMode))}><option value="all">All messages</option><option value="mentions">Mentions only</option><option value="muted">Muted</option></select></div>
          <div className="details-row"><Bell /><label htmlFor="community-all-notifications">Community notifications</label><select id="community-all-notifications" value={community.notificationMode} disabled={actionBusy} onChange={event => void act(() => api.setNotificationMode(community.id, event.target.value as NotificationMode))}><option value="all">All messages</option><option value="mentions">Mentions only</option><option value="muted">Muted</option></select></div>
          <p className="community-note px-3 pt-3">New members see messages sent after they join. Channel history stays on this browser.</p>
        </>}
        {infoTab === "files" && (files.length ? [...files].reverse().map(message => <div key={message.id} className="details-item">{attachmentView(message)}<button type="button" className="details-jump" onClick={() => openMessageFromInfo(message.id)}>View message · {new Date(message.timestamp).toLocaleDateString()}</button></div>) : <p className="details-empty">Files and voice messages will appear here.</p>)}
        {infoTab === "links" && (links.length ? links.map(({ message, url }, i) => <div key={`${message.id}:${i}`} className="details-item"><a href={url} target="_blank" rel="noopener noreferrer">{url}</a><button type="button" className="details-jump" onClick={() => openMessageFromInfo(message.id)}>View message · {displayName(message.senderPubKey)}</button></div>) : <p className="details-empty">Links from this channel will appear here.</p>)}
        {infoTab === "pins" && (pinned.length ? [...pinned].reverse().map(message => <div key={message.id} className="details-item details-pin"><button type="button" title="Jump to message" onClick={() => openMessageFromInfo(message.id)}><b>{displayName(message.senderPubKey)}</b><span className="line-clamp-4">{displaySummary(message)}</span></button><Button size="sm" variant="ghost" disabled={!canPost || actionBusy} onClick={() => void act(() => api.pinMessage(community.id, channel.id, message.id, false))}><PinOff className="size-4" />Unpin</Button></div>) : <p className="details-empty">Pin a message to find it quickly here.</p>)}
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </DialogContent></Dialog>
  </div>
}
