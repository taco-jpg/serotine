"use client"

import { PEER_ONLY, PEER_LIMITS } from "@/lib/peer-mode"
import { focusMessageField } from "@/lib/focus"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { ArrowDown, ArrowUp, AtSign, BarChart3, Ban, Bell, BellOff, Check, ChevronDown, ChevronUp, Copy, KeyRound, ListChecks, Loader2, Mic, MoreHorizontal, Pencil, Pin, PinOff, PinSmall, Plus, Puzzle, Reply, RotateCw, Search, Send, Sparkles, TextFormat, Timer, Trash2, X } from "@/components/ui/icons"
import { useMessaging } from "@/components/messaging-provider"
import { ConversationActions } from "@/components/conversation-actions"
import { GroupAvatar, NoteAvatar } from "@/components/ui/avatars"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog"
import { QrCodeCard } from "@/components/qr-code"
import { shortAddress } from "@/lib/identity"
import { parseContactCode } from "@/lib/contact-code"
import { MAX_MESSAGE_LENGTH } from "@/lib/protocol"
import { useChatDraft } from "@/hooks/use-chat-draft"
import { useLocalNickname } from "@/hooks/use-local-nickname"
import { formatMentionText } from "@/lib/mention-display"
import { useMentionDraft } from "@/hooks/use-mention-draft"
import { BackLink } from "@/components/chat/back-link"
import { dayLabel, messageTime } from "@/lib/message-dates"
import { useToday } from "@/hooks/use-today"
import { literalSearch } from "@/components/message-text"
import { type MessageRecord, type NotificationMode } from "@/lib/messaging-types"
import { AttachmentComposer, type AttachmentComposerHandle, type AttachmentComposerState } from "@/components/chat/attachment-composer"
import { AttachmentView } from "@/components/chat/attachment-view"
import { MessageActions, selectMessageText } from "@/components/chat/message-actions"
import { bubbleKind, BubbleText, MessageMeta, refitText, ReplyQuote, SenderName } from "@/components/chat/message-parts"
import { ToolMenu } from "@/components/chat/tool-menu"
import { RichMessage } from "@/components/chat/rich-message"
import { MessageRow } from "@/components/chat/message-row"
import { growField } from "@/lib/field-height"
import { inRun, messageHeights } from "@/lib/message-height"
import { MessageFormattingPreview, MessageFormattingTools } from "@/components/chat/message-formatting"
import type { FormattedInsertion } from "@/lib/composer-formatting"
import { attachmentFileLimit, sendAttachment, stageAttachment, publishAttachment } from "@/lib/attachments"
import { findMentionQuery, insertMention, serializeMentionDraft, updateMentionSpans, validMentionSpans, type MentionQuery } from "@/lib/composer-mentions"
import { EditMessageDialog, GroupSettings, PollCard, PollCreator } from "@/components/chat/conversation-controls"
import { PrivateChatControls, ShareSecretDialog, privateDurationLabel } from "@/components/chat/private-chat-controls"
import { ProfileSharingFields } from "@/components/profile/profile-settings"
import type { ProfileField } from "@/lib/profiles"
import { SecretMessage } from "@/components/chat/secret-message"
import { PluginSettings } from "@/components/chat/plugin-settings"
import { DirectDelivery } from "@/components/chat/direct-delivery"
import { KeyHoldAlert } from "@/components/chat/key-hold-alert"
import { AiSummaryDialog } from "@/components/chat/ai-summary-dialog"
import { canShareMessage, MAX_SHARED_MESSAGES } from "@/lib/shared-messages"
import { SharedMessageBundle } from "@/components/chat/shared-message-bundle"
import { MessageSelectionToolbar, toggleSharedSelection } from "@/components/chat/share-messages-dialog"
import { AI_SUMMARY_PLUGIN_ID, PRIVATE_CHAT_PLUGIN_ID, resolvePluginCommand } from "@/lib/plugins"
import { CallActions } from "@/components/calling/call-actions"
import { RoomCallActions } from "@/components/calling/room-call-actions"
import { CallHistory } from "@/components/calling/call-history"
import { Virtuoso, type ListRange, type VirtuosoHandle } from "react-virtuoso"

type ListHeaderContext = { empty: boolean; ready: boolean; isSelf: boolean; isGroup: boolean; title: string; conversationId: string; missingGroup: boolean; members: string[]; displayName: (pub: string) => string }
// Virtuoso remounts a component whose identity changes, so the header lives
// outside the chat window and receives its data through `context`.
function ChatListHeader({ context }: { context?: ListHeaderContext }) {
  if (!context) return null
  const { empty, ready, isSelf, isGroup, title, conversationId, missingGroup, members, displayName } = context
  return <div className="thread-start" data-empty={empty || undefined}>
    {ready && !missingGroup && <div className="thread-intro">
      {isSelf ? <NoteAvatar size={72} /> : isGroup ? <GroupAvatar members={members} displayName={displayName} size={72} /> : <IdentityIcon pubKey={conversationId} name={title} size={72} />}
      {/* The page's heading already names the person or group. */}
      {isSelf ? <h2>Saved messages</h2> : <div className="thread-name">{title}</div>}
      <p>{isSelf ? "Keep notes, links and files here for yourself." : isGroup ? "Messages are encrypted before they leave your device." : empty ? "Check your contact’s address over another trusted channel before sending a message." : "Messages and calls are end-to-end encrypted."}</p>
      {empty && !isGroup && <details><summary>{isSelf ? "Your address" : "Contact address"}</summary><p>{conversationId}</p></details>}
    </div>}
    {!ready && <p role="status" className="thread-loading"><Loader2 className="animate-spin" />Opening conversation…</p>}
    {missingGroup && <p role="status" className="thread-missing">This group is not saved on this device. Ask a group member for an invitation, or restore your chat backup.</p>}
    {!isSelf && !isGroup && <CallHistory conversationId={conversationId} />}
  </div>
}
const listComponents = { Header: ChatListHeader }
const listOverscan = { top: 800, bottom: 400 }
const lastItem = { index: "LAST", align: "end" } as const
// Messages that already played their arrival animation, so remounting a row
// while scrolling never replays it.
const animatedMessages = new Set<string>()

const messageSummary = (message: MessageRecord) => message.private ? message.secret ? "Private access key" : "Private message" : message.content || message.poll?.question || message.attachment?.name || "Message"
const searchableText = (message: MessageRecord) => message.private ? "" : [message.content, message.attachment?.name, message.poll?.question, ...(message.poll?.options || [])].filter(Boolean).join(" ")
const errorText = (error: unknown) => error instanceof Error ? error.message : "That action could not be completed. Try again."
function extractLinks(content: string) {
  return [...new Set((content.match(/https?:\/\/[^\s<>"`]+/g) || []).map(value => value.replace(/[.,;!?)\]}]+$/, "")))].filter(value => {
    try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:" } catch { return false }
  })
}

export default function ChatWindow({ params }: { params: { pubkey: string } }) {
  const messaging = useMessaging()
  const { identity, ready, error, status, contacts, preferences, markRead } = messaging
  const myPub = identity?.publicKey || ""
  const nickname = useLocalNickname(myPub)
  const conversationId = params.pubkey
  const conversation = messaging.conversations.find(item => item.id === conversationId)
  const deliveryError = conversation?.sendError
  const [dismissedIssue, setDismissedIssue] = useState<string | undefined>()
  const group = messaging.groups.find(item => item.id === conversationId)
  const isSelf = conversationId === myPub
  const isGroup = conversationId.startsWith("group:")
  const canUsePrivate = !isGroup && !isSelf
  const privateTtlSeconds = messaging.getPrivateMode(conversationId)
  const privateMode = canUsePrivate && privateTtlSeconds > 0
  const directOnly = messaging.getDeliveryMode(conversationId) === "direct-only"
  const directUnavailable = directOnly && messaging.getDirectStatus(conversationId).state !== "connected"
  const privatePlugin = messaging.plugins.find(plugin => plugin.manifest.id === PRIVATE_CHAT_PLUGIN_ID)
  const privateAvailability = messaging.getPluginAvailability(PRIVATE_CHAT_PLUGIN_ID, conversationId)
  const summaryAvailability = messaging.getPluginAvailability(AI_SUMMARY_PLUGIN_ID, conversationId)
  const privateSendingPaused = privateMode && !privateAvailability.available
  const activeMembers = useMemo(() => conversation?.members || [], [conversation?.members])
  const unavailableGroup = isGroup && !conversation
  const blocked = conversation?.blocked || preferences.blocked.includes(conversationId)
  const request = conversation?.request || false
  const leftGroup = isGroup && !!conversation && !!group && !activeMembers.includes(myPub)
  const closedGroup = isGroup && !!conversation && !!group && activeMembers.length === 0
  const membershipUpdating = isGroup && !!conversation && !!group && !leftGroup && group.members.length !== activeMembers.length
  const usable = (!PEER_ONLY || (!isGroup && !isSelf)) && ready && !blocked && !request && !membershipUpdating && (!isGroup || (!!conversation && !!group && !leftGroup))
  const keyHolds = usable && !directOnly && !isGroup && !isSelf ? conversation?.heldForKeys : undefined
  const canCall = !isSelf && !isGroup && !blocked && !request && (contacts.some(contact => contact.pub === conversationId) || preferences.accepted.includes(conversationId))
  const title = isSelf ? nickname || "You" : group?.name || conversation?.name || contacts.find(contact => contact.pub === conversationId)?.alias || (isGroup ? "Group conversation" : ready ? shortAddress(conversationId) : "")
  const contactNames = useMemo(() => new Map(contacts.map(contact => [contact.pub, contact.alias])), [contacts])
  const displayName = useCallback((pub: string) => pub === myPub ? nickname || "You" : contactNames.get(pub) || messaging.getProfile(pub).displayName || shortAddress(pub), [myPub, nickname, contactNames, messaging])
  const displaySummary = (message: MessageRecord) => formatMentionText(messageSummary(message), message.private ? [] : message.mentions || [], displayName)
  const messages = useMemo(() => messaging.messages.filter(message => message.conversationId === conversationId), [messaging.messages, conversationId])
  // Only the first list shown needs guesses; from then on the real heights are known.
  const firstHeights = useRef<{ of: string; heights: number[] }>(undefined)
  if (messages.length && firstHeights.current?.of !== `${myPub}:${conversationId}`) firstHeights.current = { of: `${myPub}:${conversationId}`, heights: messageHeights(messages, { width: window.innerWidth, group: isGroup, owner: myPub }) }
  const heights = firstHeights.current?.heights
  const byId = useMemo(() => new Map(messages.map(message => [message.id, message])), [messages])
  const today = useToday()
  const pinned = useMemo(() => messages.filter(message => message.pinned && !message.private), [messages])
  const files = useMemo(() => messages.filter(message => message.attachment && !message.private), [messages])
  const sharedLinks = useMemo(() => messages.filter(message => !message.private).flatMap(message => extractLinks(message.content).map(url => ({ url, message }))).reverse(), [messages])
  const { content, setContent, clearSubmittedDraft, retryDraftSave, draftReady, draftSaved, draftIssue } = useChatDraft(myPub, conversationId, !privateMode)
  const [busy, setBusy] = useState(false)
  // Who had the focus when this conversation opened. Once it is ready the message field takes over.
  const openedFrom = useRef<Element | null | undefined>(undefined)
  const [actionBusy, setActionBusy] = useState(false)
  const [sendError, setSendError] = useState("")
  const [retrying, setRetrying] = useState<string | null>(null)
  const [batchProgress, setBatchProgress] = useState<{ current: number; total: number } | null>(null)
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  const [unseen, setUnseen] = useState(0)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [matchIndex, setMatchIndex] = useState(0)
  const [copiedMessage, setCopiedMessage] = useState("")
  const [announcement, setAnnouncement] = useState("")
  const [replyTo, setReplyTo] = useState<string | undefined>()
  const [editing, setEditing] = useState<MessageRecord | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<MessageRecord | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState("")
  const cancelDelete = useRef<HTMLButtonElement>(null)
  const deleteMessageMenu = useRef<HTMLButtonElement | null>(null)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [pollOpen, setPollOpen] = useState(false)
  const [requestSharing, setRequestSharing] = useState<ProfileField[]>([])
  const [privateOpen, setPrivateOpen] = useState(false)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [selectedMessages, setSelectedMessages] = useState<string[] | null>(null)
  const [secretOpen, setSecretOpen] = useState(false)
  const [infoOpen, setInfoOpen] = useState(false)
  const [deliveryOpen, setDeliveryOpen] = useState(false)
  const [infoTab, setInfoTab] = useState<"settings" | "files" | "links" | "pins">("settings")
  const [mentionOpen, setMentionOpen] = useState(false)
  const { mentionSpans, saveMentionDraft } = useMentionDraft(myPub, conversationId, content, draftReady, !privateMode)
  const [mentionQuery, setMentionQuery] = useState<MentionQuery | null>(null)
  const [mentionIndex, setMentionIndex] = useState(0)
  const chatRoot = useRef<HTMLDivElement>(null)
  const pendingMentionEdit = useRef<{ before: string; start: number; end: number } | null>(null)
  const [highlightedId, setHighlightedId] = useState("")
  const afterMessageMenuClose = useRef<(() => void) | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const seenIds = useRef<Set<string> | null>(null)
  const messageNodes = useRef(new Map<string, HTMLDivElement>())
  const messagesList = useRef<VirtuosoHandle>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const messagesViewport = useRef<HTMLDivElement>(null)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const visibleRange = useRef<ListRange>({ startIndex: 0, endIndex: 0 })
  const openedWith = useRef<{ key: string; ids: Set<string> } | null>(null)
  const nearBottom = useRef(true)
  // Exactly at the end (not merely near it): rows that reflow or images that load keep it there.
  const pinnedToEnd = useRef(true)
  // While a jump to an older message starts from the end, the end must not claim it back.
  const jumpingUntil = useRef(0)
  const input = useRef<HTMLTextAreaElement>(null)
  const typed = useRef("")
  const sendLock = useRef(false)
  const attachmentComposer = useRef<AttachmentComposerHandle | null>(null)
  const [attachmentState, setAttachmentState] = useState<AttachmentComposerState>({ count: 0, unavailable: false })
  const attachmentsUnavailable = !privateMode && attachmentState.unavailable
  const hasAttachments = !privateMode && attachmentState.count > 0
  const attachmentAccess = useRef(false)
  attachmentAccess.current = !!identity && usable && !privateMode && !directOnly
  const actionScope = useRef<object | null>(null)
  const summaryAllowed = usable && !privateMode && !directOnly && summaryAvailability.available
  const currentSummaryScope = useRef({ owner: myPub, conversationId, allowed: summaryAllowed })
  currentSummaryScope.current = { owner: myPub, conversationId, allowed: summaryAllowed }
  const isSummaryAllowed = () => {
    const scope = currentSummaryScope.current
    return scope.owner === myPub && scope.conversationId === conversationId && scope.allowed && messaging.getPluginAvailability(AI_SUMMARY_PLUGIN_ID, conversationId).available && messaging.getPrivateMode(conversationId) === 0 && messaging.getDeliveryMode(conversationId) !== "direct-only"
  }
  typed.current = content
  const searchTerm = query.trim()
  const matches = useMemo(() => {
    const pattern = literalSearch(searchTerm)
    return pattern ? messages.filter(message => !message.private && pattern.test(searchableText(message))).map(message => message.id) : []
  }, [messages, searchTerm])
  const selectedIndex = matches.length ? Math.min(matchIndex, matches.length - 1) : 0
  const activeMatch = matches[selectedIndex]
  const unconfirmed = useMemo(() => messages.filter(message => message.senderPubKey === myPub && message.delivery === "failed"), [messages, myPub])
  const sending = busy || retrying !== null || batchProgress !== null
  const notificationMode = preferences.notifications[conversationId] || "all"
  const mentionMembers = privateMode ? [] : (isGroup ? activeMembers : (isSelf ? [] : [conversationId])).filter(pub => pub !== myPub)
  const mentions = [...new Set(validMentionSpans(content, mentionSpans).map(span => span.publicKey))].filter(pub => mentionMembers.includes(pub))
  const mentionCandidates = mentionMembers.filter(pub => !mentions.includes(pub)
    && (!mentionQuery?.query || displayName(pub).toLocaleLowerCase().includes(mentionQuery.query.toLocaleLowerCase()) || pub.includes(mentionQuery.query.toLowerCase())))
  const selectedMentionIndex = Math.min(mentionIndex, Math.max(0, mentionCandidates.length - 1))

  function updateMentionQuery(value: string, start: number, end = start) {
    if (privateMode) { setMentionOpen(false); setMentionQuery(null); return }
    const query = findMentionQuery(value, start, end)
    const withinMention = validMentionSpans(value, mentionSpans).some(span => start > span.start && start <= span.end)
    setMentionQuery(query); setMentionIndex(0); setMentionOpen(!isSelf && !!query && !withinMention)
  }
  function changeMessage(value: string, start: number, end = start) {
    const edit = pendingMentionEdit.current
    pendingMentionEdit.current = null
    const nextSpans = updateMentionSpans(content, value, mentionSpans, edit?.before === content ? edit : undefined)
    setContent(value)
    saveMentionDraft(value, nextSpans)
    updateMentionQuery(value, start, end)
  }
  function insertFormatting(result: FormattedInsertion) {
    if (!usable || sending || !draftReady || privateMode) return
    pendingMentionEdit.current = null
    setContent(result.content)
    saveMentionDraft(result.content, updateMentionSpans(content, result.content, mentionSpans, result))
    setMentionOpen(false); setMentionQuery(null)
  }
  function chooseMention(pub: string) {
    const node = input.current
    if (!node || !usable || busy) return
    const range = mentionQuery || { start: node.selectionStart, end: node.selectionEnd }
    const result = insertMention(content, range, pub, displayName(pub))
    if (result.content.length > MAX_MESSAGE_LENGTH) { setSendError("There is not enough room for this mention. Shorten the message first."); return }
    const nextSpans = [...updateMentionSpans(content, result.content, mentionSpans, range), result.span]
    setContent(result.content); saveMentionDraft(result.content, nextSpans); setMentionOpen(false); setMentionQuery(null)
    requestAnimationFrame(() => { node.focus(); node.setSelectionRange(result.caret, result.caret) })
  }
  function removeMention(pub: string) {
    if (busy) return
    let next = content, spans = mentionSpans
    for (const span of validMentionSpans(content, mentionSpans).filter(item => item.publicKey === pub).sort((a, b) => b.start - a.start)) {
      const changed = next.slice(0, span.start) + next.slice(span.end)
      spans = updateMentionSpans(next, changed, spans, { start: span.start, end: span.end })
      next = changed
    }
    setContent(next); saveMentionDraft(next, spans); setMentionOpen(false)
    input.current?.focus()
  }

  const incomingLatest = useMemo(() => messages.findLast(message => message.senderPubKey !== myPub)?.timestamp || 0, [messages, myPub])

  useEffect(() => {
    const node = input.current
    if (!node) return
    const beforeInput = (event: Event) => {
      const kind = (event as InputEvent).inputType
      // Undo, autocorrect and composition can edit somewhere other than the caret.
      // Let the conservative text diff handle them rather than guessing a recipient.
      if (!["insertText", "insertFromPaste", "insertFromDrop", "deleteByCut", "deleteContentBackward", "deleteContentForward"].includes(kind)) {
        pendingMentionEdit.current = null; return
      }
      let start = node.selectionStart, end = node.selectionEnd
      if (start === end && kind?.startsWith("delete")) {
        if (kind === "deleteContentBackward") start -= Array.from(node.value.slice(0, start)).at(-1)?.length || 0
        else if (kind === "deleteContentForward") end += Array.from(node.value.slice(end))[0]?.length || 0
        else { pendingMentionEdit.current = null; return }
      }
      pendingMentionEdit.current = { before: node.value, start, end }
    }
    node.addEventListener("beforeinput", beforeInput)
    return () => node.removeEventListener("beforeinput", beforeInput)
  }, [myPub, conversationId, privateMode])
  useEffect(() => () => { clearTimeout(copyTimer.current); clearTimeout(highlightTimer.current); clearTimeout(jumpTimer.current) }, [])
  useEffect(() => {
    setToolsOpen(false)
    const scope = {}
    actionScope.current = scope; sendLock.current = false; seenIds.current = null; nearBottom.current = true; pinnedToEnd.current = true; setAwayFromBottom(false); setUnseen(0)
    setBusy(false); setRetrying(null); setBatchProgress(null); setSendError(""); setReplyTo(undefined); setDeleteTarget(null); setDeleteError(""); setEditing(null); setPrivateOpen(false); setSecretOpen(false); setSummaryOpen(false); setPluginsOpen(false); setDeliveryOpen(false); setSelectedMessages(null); setRequestSharing([])
    return () => { if (actionScope.current === scope) actionScope.current = null }
  }, [myPub, conversationId])
  useEffect(() => {
    if (!summaryAllowed) setSummaryOpen(false)
    if (!privateAvailability.available) setSecretOpen(false)
  }, [summaryAllowed, privateAvailability.available])
  useEffect(() => {
    if (privateMode) { setSelectedMessages(null); setReplyTo(undefined); setEditing(null); setPollOpen(false); setMentionOpen(false); setMentionQuery(null) }
  }, [privateMode])
  useEffect(() => {
    if (replyTo && (!byId.has(replyTo) || byId.get(replyTo)?.private)) setReplyTo(undefined)
    if (editing && (!byId.has(editing.id) || byId.get(editing.id)?.private)) setEditing(null)
    if (deleteTarget && !byId.has(deleteTarget.id)) setDeleteTarget(null)
  }, [byId, replyTo, editing, deleteTarget])
  useEffect(() => growField(input.current), [content, ready])
  const acknowledgeVisible = useCallback(() => {
    if (ready && !request && document.visibilityState === "visible" && document.hasFocus() && nearBottom.current && !window.location.hash) {
      void markRead(conversationId).catch(cause => setSendError(errorText(cause)))
    }
  }, [ready, request, markRead, conversationId])
  useEffect(() => {
    if (incomingLatest > (preferences.readAt[conversationId] || 0)) acknowledgeVisible()
    window.addEventListener("focus", acknowledgeVisible)
    document.addEventListener("visibilitychange", acknowledgeVisible)
    return () => { window.removeEventListener("focus", acknowledgeVisible); document.removeEventListener("visibilitychange", acknowledgeVisible) }
  }, [acknowledgeVisible, incomingLatest, preferences.readAt, conversationId])
  useEffect(() => {
    if (!ready) return
    const ids = new Set(messages.map(message => message.id))
    if (seenIds.current) {
      const added = messages.filter(message => message.senderPubKey !== myPub && !seenIds.current!.has(message.id)).length
      if (added) {
        if (!nearBottom.current) setUnseen(previous => previous + added)
        setAnnouncement(`${added} new message${added === 1 ? "" : "s"} received.`)
      }
    }
    seenIds.current = ids
  }, [messages, ready, myPub])
  // Growing the composer or opening the keyboard shrinks the list; keep the
  // newest message in view instead of letting it slide under the composer.
  useEffect(() => {
    if (!scroller || typeof ResizeObserver === "undefined") return
    let height = scroller.clientHeight, width = scroller.clientWidth
    // Text wraps anew at another width. Whoever is reading further up keeps the message they were reading.
    let reading: { id: string; top: number } | undefined, noting = 0, holding = 0
    const note = () => {
      noting = 0
      if (holding || scroller.clientWidth !== width) return
      const edge = scroller.getBoundingClientRect().top
      for (const row of scroller.querySelectorAll<HTMLElement>(".message[id]")) { const box = row.getBoundingClientRect(); if (box.bottom > edge) { reading = { id: row.id, top: box.top - edge }; return } }
    }
    const keep = (place: { id: string; top: number }) => {
      cancelAnimationFrame(holding)
      let frames = 12
      const hold = () => {
        const row = document.getElementById(place.id)
        if (row) { const off = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - place.top; if (Math.abs(off) > 1) scroller.scrollTop += off }
        holding = --frames > 0 ? requestAnimationFrame(hold) : 0
      }
      hold()
    }
    const observer = new ResizeObserver(() => {
      const next = scroller.clientHeight
      const reflowed = scroller.clientWidth !== width
      if (reflowed) { width = scroller.clientWidth; refitText() }
      const settled = () => (nearBottom.current || pinnedToEnd.current) && performance.now() > jumpingUntil.current
      // Let Virtuoso re-measure rows that reflowed at the new size before settling on the end.
      if (next !== height && settled()) {
        scroller.scrollTop = scroller.scrollHeight
        requestAnimationFrame(() => requestAnimationFrame(() => { if (settled()) scroller.scrollTop = scroller.scrollHeight }))
      } else if (reflowed && reading && performance.now() > jumpingUntil.current) keep(reading)
      height = next
    })
    observer.observe(scroller)
    // Only a person leaves the end of the list. Virtuoso replacing estimated row
    // heights with measured ones also moves scrollTop; that must not unpin it.
    let gestureUntil = 0, dragging = false
    const gesture = () => { jumpTarget.current = ""; gestureUntil = performance.now() + 400; cancelAnimationFrame(holding); holding = 0 }
    const wheel = (event: WheelEvent) => { jumpTarget.current = ""; if (event.deltaY < 0) gesture() }
    const key = (event: KeyboardEvent) => { if (["ArrowUp", "PageUp", "Home", " "].includes(event.key)) gesture() }
    const press = (event: PointerEvent) => { if (event.target === scroller) dragging = true }
    const release = () => { dragging = false }
    // Tabbing to an older message scrolls it into view, which is leaving the end on purpose too.
    const focusMoved = (event: FocusEvent) => { if (event.target instanceof Element && event.target.matches(":focus-visible")) gesture() }
    const trackPin = () => {
      if (!noting) noting = window.setTimeout(note, 120)
      if (performance.now() < jumpingUntil.current) return
      const atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 4
      if (atEnd) pinnedToEnd.current = true
      else if (dragging || performance.now() < gestureUntil) pinnedToEnd.current = false
      else if (pinnedToEnd.current) scroller.scrollTop = scroller.scrollHeight
    }
    scroller.addEventListener("scroll", trackPin, { passive: true })
    scroller.addEventListener("wheel", wheel, { passive: true })
    scroller.addEventListener("touchmove", gesture, { passive: true })
    scroller.addEventListener("keydown", key)
    scroller.addEventListener("focusin", focusMoved)
    scroller.addEventListener("pointerdown", press)
    window.addEventListener("pointerup", release)
    return () => {
      observer.disconnect(); clearTimeout(noting); cancelAnimationFrame(holding)
      scroller.removeEventListener("scroll", trackPin); scroller.removeEventListener("wheel", wheel); scroller.removeEventListener("touchmove", gesture)
      scroller.removeEventListener("focusin", focusMoved); scroller.removeEventListener("keydown", key); scroller.removeEventListener("pointerdown", press); window.removeEventListener("pointerup", release)
    }
  }, [scroller])
  if (ready && openedWith.current?.key !== `${myPub}:${conversationId}`) openedWith.current = { key: `${myPub}:${conversationId}`, ids: new Set(messages.map(message => message.id)) }
  const missingGroup = ready && isGroup && !group && !conversation?.invitation
  const empty = messages.length === 0
  const listContext = useMemo<ListHeaderContext>(() => ({ empty, ready, isSelf, isGroup, title, conversationId, missingGroup, members: activeMembers.filter(pub => pub !== myPub), displayName }), [empty, ready, isSelf, isGroup, title, conversationId, missingGroup, activeMembers, myPub, displayName])
  const followOutput = useCallback((atBottom: boolean) => atBottom || nearBottom.current ? "auto" as const : false, [])
  const nearbyIndex = (index: number) => index >= visibleRange.current.startIndex - 25 && index <= visibleRange.current.endIndex + 25
  // Every background change makes a new list. Reading it here keeps this function, and the effects
  // that jump, from running again and pulling the reader back to a message they have left.
  const currentMessages = useRef(messages)
  currentMessages.current = messages
  const visitedHash = useRef(""), jumpTarget = useRef(""), jumpTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const jumpToMessage = useCallback((id: string) => {
    const index = currentMessages.current.findIndex(item => item.id === id)
    if (index < 0) return false
    nearBottom.current = false; pinnedToEnd.current = false; setAwayFromBottom(true)
    jumpingUntil.current = performance.now() + 900
    // Long smooth scrolls through a virtual list re-measure rows mid-flight and jitter.
    const near = nearbyIndex(index)
    messagesList.current?.scrollToIndex({ index, align: "center", behavior: near ? "smooth" : "auto" })
    // A chat that is still opening settles on its end and can pull the list back. Go again until it stays.
    jumpTarget.current = id
    const settle = (tries: number, wait = 260) => {
      clearTimeout(jumpTimer.current)
      jumpTimer.current = setTimeout(() => {
        const view = messagesViewport.current, row = document.getElementById(`message-${id}`)
        if (jumpTarget.current !== id || !view) return
        const box = row?.getBoundingClientRect(), frame = view.getBoundingClientRect()
        if (box && box.bottom > frame.top && box.top < frame.bottom) { if (tries > 3) settle(3); return }
        const at = currentMessages.current.findIndex(item => item.id === id)
        if (at < 0 || !tries) return
        jumpingUntil.current = performance.now() + 900
        messagesList.current?.scrollToIndex({ index: at, align: "center", behavior: "auto" })
        settle(tries - 1)
      }, wait)
    }
    settle(6, near ? 900 : 260)
    clearTimeout(highlightTimer.current); setHighlightedId(id)
    highlightTimer.current = setTimeout(() => setHighlightedId(""), 4000)
    return true
  }, [])
  useEffect(() => { if (activeMatch) jumpToMessage(activeMatch) }, [activeMatch, searchTerm, jumpToMessage])
  useEffect(() => {
    const visitHash = () => {
      const hash = window.location.hash
      if (hash.startsWith("#message-") && jumpToMessage(hash.slice(9))) visitedHash.current = conversationId + hash
    }
    // The message may arrive after the page does, but it is only jumped to once.
    if (visitedHash.current !== conversationId + window.location.hash) visitHash()
    window.addEventListener("hashchange", visitHash)
    return () => window.removeEventListener("hashchange", visitHash)
  }, [conversationId, ready, messages.length, jumpToMessage])
  useEffect(() => { if (searchOpen) searchInput.current?.focus() }, [searchOpen])
  const writable = usable && draftReady
  useEffect(() => { openedFrom.current = document.activeElement }, [conversationId])
  useEffect(() => {
    // Opening a chat is for writing in it, unless the focus has moved on or a link leads to a message.
    if (!writable || openedFrom.current === undefined) return
    const from = openedFrom.current, now = document.activeElement
    openedFrom.current = undefined
    if ((now === from || !now || now === document.body) && !window.location.hash && !document.querySelector('[role="dialog"]')) focusMessageField()
  }, [writable, conversationId])
  const selecting = selectedMessages !== null
  useEffect(() => {
    if (!selecting) return
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"]')) setSelectedMessages(null)
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [selecting])
  const jumpToLatest = () => {
    nearBottom.current = true; jumpTarget.current = ""; jumpingUntil.current = 0; setAwayFromBottom(false); setUnseen(0)
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search)
    // A distant jump lands instantly and stays pinned while rows settle; a short one glides and pins on arrival.
    const smooth = nearbyIndex(messages.length - 1)
    if (!smooth) pinnedToEnd.current = true
    if (messages.length) messagesList.current?.scrollToIndex({ index: "LAST", align: "end", behavior: smooth ? "smooth" : "auto" })
    acknowledgeVisible()
  }
  const moveMatch = (direction: number) => { if (matches.length) setMatchIndex((selectedIndex + direction + matches.length) % matches.length) }
  const act = async (action: () => Promise<unknown>, success?: string) => {
    if (actionBusy) return
    setActionBusy(true); setSendError("")
    try { await action(); if (success) setAnnouncement(success) } catch (cause) { setSendError(errorText(cause)) }
    finally { setActionBusy(false) }
  }
  // Shown at once, so a second press is a change of mind and never one too many.
  const setBlocked = (pub: string, value: boolean) => { setSendError(""); return messaging.blockContact(pub, value).catch(cause => setSendError(errorText(cause))) }
  const openSummary = () => {
    if (messaging.getDeliveryMode(conversationId) === "direct-only") { setSendError("AI Summary is unavailable in Force P2P. No conversation content was sent."); return }
    if (!summaryAvailability.available) { setSendError("Enable AI Summary in Manage plugins to use /summarize. This command was not sent."); return }
    if (privateMode) { setSendError("Turn off private mode before summarizing ordinary messages. This command was not sent."); return }
    if (!usable) { setSendError("This conversation is not available for a summary. This command was not sent."); return }
    setSendError(""); setSummaryOpen(true)
  }
  const submit = async () => {
    // Reserved local command even when unavailable: never fall through to message sending.
    if (resolvePluginCommand(content) === AI_SUMMARY_PLUGIN_ID) { openSummary(); return }
    if (directUnavailable) { setSendError("Connect directly while both people have Force P2P enabled. Your draft stays here."); return }
    if (privateSendingPaused) { setSendError(privateAvailability.reason); return }
    const scope = actionScope.current
    const attachments = privateMode || directOnly ? null : attachmentComposer.current
    const pending = attachments?.getState()
    if (!scope || (!content.trim() && !pending?.count) || pending?.unavailable || sendLock.current || !usable || !draftReady) return
    sendLock.current = true; setBusy(true); setSendError(""); jumpToLatest()
    try {
      const outgoing = privateMode ? { content, mentions: [] } : serializeMentionDraft(content, mentionSpans)
      if (outgoing.content.trim().length > MAX_MESSAGE_LENGTH) throw new Error("This message is too long after including mention addresses. Shorten it and try again.")
      const caption = { content: outgoing.content.trim(), mentions: outgoing.mentions.filter(pub => mentionMembers.includes(pub)) }
      const clearSentText = () => {
        // Words typed while the message was being saved belong to the next one.
        const rest = typed.current !== content && typed.current.startsWith(content) && actionScope.current === scope ? typed.current.slice(content.length) : ""
        clearSubmittedDraft()
        if (rest) { setContent(rest); saveMentionDraft(rest, []) }
        if (actionScope.current === scope) { setReplyTo(undefined); setMentionOpen(false) }
      }
      if (attachments && pending?.count) {
        await attachments.sendAll(caption, clearSentText)
      } else {
        await messaging.sendText(conversationId, outgoing.content, privateMode ? undefined : replyTo, caption.mentions, privateTtlSeconds)
        clearSentText()
      }
    } catch (cause) { if (actionScope.current === scope) setSendError(errorText(cause)) }
    finally { if (actionScope.current === scope) { sendLock.current = false; setBusy(false); input.current?.focus() } }
  }
  const retryFailed = async (snapshot: MessageRecord[], batch = false) => {
    const scope = actionScope.current
    if (!scope || sendLock.current || !ready || !snapshot.length) return
    sendLock.current = true; setSendError("")
    try {
      for (let index = 0; index < snapshot.length; index++) {
        if (actionScope.current !== scope) return
        setRetrying(snapshot[index].id)
        if (batch) setBatchProgress({ current: index + 1, total: snapshot.length })
        await messaging.retry(snapshot[index].id)
      }
      if (actionScope.current === scope && batch) setAnnouncement(`Retried ${snapshot.length} messages.`)
    } catch (cause) { if (actionScope.current === scope) setSendError(errorText(cause)) }
    finally { if (actionScope.current === scope) { sendLock.current = false; setRetrying(null); setBatchProgress(null) } }
  }
  const deleteSelectedMessage = async () => {
    if (!deleteTarget || deleting) return
    const scope = actionScope.current
    const target = deleteTarget
    setDeleting(true); setDeleteError("")
    try {
      await messaging.deleteMessage(target.conversationId, target.id)
      if (scope !== actionScope.current) return
      if (replyTo === target.id) setReplyTo(undefined)
      setDeleteTarget(null)
      setAnnouncement("Message deleted for you on this device.")
    } catch (cause) {
      if (scope === actionScope.current) setDeleteError(errorText(cause))
    } finally { setDeleting(false) }
  }
  const attachmentView = (message: MessageRecord) => !message.private && message.attachment && (directOnly && message.attachment.remote ? <p className="bubble-note">Earlier relay attachment. Change delivery mode to retrieve it from server storage.</p> : <AttachmentView identity={identity} metadata={message.attachment} chunks={messaging.getAttachmentChunks(conversationId, message.id)} />)
  const openMessageFromInfo = (id: string) => { setInfoOpen(false); requestAnimationFrame(() => jumpToMessage(id)) }
  const statusLabel = { connecting: "Connecting inbox…", online: "Inbox connected", offline: "Inbox sync unavailable" }[status]
  // Nothing typed yet: the field offers a voice message where Send will be.
  const canRecord = !privateMode && !directOnly && !content.trim() && !hasAttachments
  const messageInput = <div className="composer-row">
    {!directOnly && <button type="button" className="composer-plus" aria-label="More message tools" title="Files, GIFs and more" aria-expanded={toolsOpen} aria-controls="message-tools" onClick={() => setToolsOpen(value => !value)}><Plus /></button>}
    <Textarea ref={input} aria-label="Message" aria-busy={busy} autoComplete={privateMode ? "off" : undefined} autoCorrect={privateMode ? "off" : undefined} spellCheck={!privateMode} placeholder={blocked ? "Unblock this person to send messages" : request ? "Accept this conversation to reply" : unavailableGroup ? "This group is unavailable on this device" : closedGroup ? "This group is closed" : leftGroup ? "You left this group" : membershipUpdating ? "Updating group membership…" : ready ? privateMode ? "Write a private message…" : isSelf ? "Message yourself…" : "Write a message…" : "Opening conversation…"} value={content} onChange={event => changeMessage(event.target.value, event.target.selectionStart, event.target.selectionEnd)} onSelect={event => { const node = event.currentTarget; if (document.activeElement === node) updateMentionQuery(node.value, node.selectionStart, node.selectionEnd) }} onBlur={() => setMentionOpen(false)} aria-autocomplete="list" aria-controls={mentionOpen ? "message-mention-options" : undefined} aria-activedescendant={mentionOpen && mentionCandidates.length ? `message-mention-${selectedMentionIndex}` : undefined} maxLength={MAX_MESSAGE_LENGTH} disabled={!usable || !draftReady} readOnly={busy && hasAttachments} rows={1} className="composer-input max-h-[min(11rem,calc(var(--app-height,100dvh)*.36))] min-h-9 min-w-0 flex-1 resize-none rounded-none border-0 bg-transparent px-1.5 py-2 text-[.9375rem] leading-5 shadow-none focus-visible:border-0 focus-visible:ring-0 max-md:min-h-11 max-md:py-3 max-md:text-base md:text-[.9375rem] pointer-coarse:min-h-11 pointer-coarse:py-3 pointer-coarse:text-base" onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          if (mentionOpen) {
            if (event.key === "Escape") { event.preventDefault(); setMentionOpen(false); return }
            if (mentionCandidates.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); setMentionIndex((selectedMentionIndex + (event.key === "ArrowDown" ? 1 : mentionCandidates.length - 1)) % mentionCandidates.length); return }
            if (mentionCandidates.length && ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab")) { event.preventDefault(); chooseMention(mentionCandidates[selectedMentionIndex]); return }
          }
          if (event.key === "Escape" && replyTo) { event.preventDefault(); setReplyTo(undefined); return }
          if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void submit() }
        }} />
    <div className="composer-send" data-mode={canRecord ? "voice" : "send"}>
      {canRecord && <button type="button" className="composer-mic" aria-label="Record voice message" title="Record a voice message" disabled={!usable || !draftReady || sending || attachmentState.unavailable} onClick={() => attachmentComposer.current?.record()}><Mic /></button>}
      <Button type="submit" aria-label="Send message" title="Send" onMouseDown={event => event.preventDefault()} disabled={!usable || !draftReady || (!content.trim() && !hasAttachments) || sending || attachmentsUnavailable || (privateSendingPaused && resolvePluginCommand(content) !== AI_SUMMARY_PLUGIN_ID)} size="icon" className="composer-submit size-full min-h-0 min-w-0 rounded-full shadow-none">{busy ? <Loader2 className="animate-spin" /> : <ArrowUp />}</Button>
    </div>
  </div>
  const openInfo = (tab: typeof infoTab) => { setInfoTab(tab); setInfoOpen(true) }
  const openSearch = () => { setSearchOpen(true); setQuery(""); setMatchIndex(0) }
  const closeSearch = () => { setSearchOpen(false); setQuery(""); input.current?.focus() }
  const toggleSelection = () => setSelectedMessages(current => current === null ? [] : null)
  const conversationStatus = conversation?.archived ? "Archived · History saved"
    : isGroup ? conversation?.invitation ? "Invitation pending · Encrypted"
      : unavailableGroup ? "Group history unavailable"
      : closedGroup ? "Closed group · Encrypted"
      : leftGroup ? "Left group · Encrypted"
      : `${activeMembers.length} member${activeMembers.length === 1 ? "" : "s"} · Encrypted`
    : privateMode ? `Private · ${privateDurationLabel(privateTtlSeconds)} timer`
    : "End-to-end encrypted"

  const menuItems = <>
    <DropdownMenuItem className="sm:hidden" onSelect={() => requestAnimationFrame(openSearch)}><Search />Search conversation</DropdownMenuItem>
    {!privateMode && <DropdownMenuItem disabled={!usable || sending} onSelect={toggleSelection}><ListChecks />{selectedMessages ? "Cancel selection" : "Select messages"}</DropdownMenuItem>}
    {!isSelf && conversation && !request && !blocked && <DropdownMenuItem disabled={actionBusy} onSelect={() => void act(() => messaging.setNotificationMode(conversationId, notificationMode === "muted" ? "all" : "muted"), notificationMode === "muted" ? "Notifications on." : "Notifications muted.")}>{notificationMode === "muted" ? <Bell /> : <BellOff />}{notificationMode === "muted" ? "Unmute" : "Mute"}</DropdownMenuItem>}
    {canUsePrivate && <DropdownMenuItem disabled={!usable || sending} onSelect={() => requestAnimationFrame(() => setPrivateOpen(true))}><Timer />Private chat settings</DropdownMenuItem>}
    {canCall && <DropdownMenuItem onSelect={() => requestAnimationFrame(() => setDeliveryOpen(true))}><Send />Delivery settings</DropdownMenuItem>}
  </>

  return <div ref={chatRoot} className="thread" data-selecting={selectedMessages !== null || undefined}>
    <header className="thread-header">
      <BackLink />
      <div className="thread-about">
        {isSelf ? <NoteAvatar size={36} /> : isGroup ? <GroupAvatar members={activeMembers.filter(pub => pub !== myPub)} displayName={displayName} size={36} /> : <IdentityIcon pubKey={conversationId} name={title} size={36} />}
        <div>
          <h1>{title}{isSelf && nickname && <span>(you)</span>}</h1>
          <p>{conversationStatus}</p>
        </div>
        <button type="button" aria-label="Conversation details, files and settings" title="Conversation details" onClick={() => openInfo("settings")} />
      </div>
      {pinned.length > 0 && <button type="button" className="thread-pin" aria-label={pinned.length === 1 ? "Go to the pinned message" : `Show ${pinned.length} pinned messages`} onClick={() => { if (pinned.length === 1) jumpToMessage(pinned[0].id); else openInfo("pins") }}><PinSmall />{pinned.length > 1 && <b>{pinned.length}</b>}<span>{displaySummary(pinned.at(-1)!)}</span></button>}
      <div className="thread-actions">
        {!PEER_ONLY && canCall && <CallActions conversationId={conversationId} disabled={!usable} />}
        {!PEER_ONLY && isGroup && group && !group.deleted && !preferences.terminatedGroups?.includes(conversationId) && conversation?.members.includes(myPub) && <RoomCallActions group={group} disabled={!usable || closedGroup} />}
        <button type="button" className="thread-action max-sm:hidden" aria-label="Search conversation" title="Search conversation" aria-expanded={searchOpen} onClick={() => { if (searchOpen) closeSearch(); else openSearch() }}><Search /></button>
        {conversation ? <ConversationActions header conversation={conversation} disabled={sending || actionBusy} onError={setSendError} onNotice={setAnnouncement}>{menuItems}</ConversationActions>
          : <DropdownMenu><DropdownMenuTrigger asChild><button type="button" className="thread-action" aria-label="Conversation options" title="More options"><MoreHorizontal /></button></DropdownMenuTrigger><DropdownMenuContent align="end" sideOffset={16}>{menuItems}</DropdownMenuContent></DropdownMenu>}
      </div>
    </header>
    {PEER_ONLY && (isGroup || isSelf) && <div className="thread-bar"><p role="status">{PEER_LIMITS} This history is read-only.</p></div>}
    {canCall && <DirectDelivery key={conversationId} messaging={messaging} conversationId={conversationId} privateMode={privateMode} open={deliveryOpen} onOpenChange={setDeliveryOpen} />}
    {privateMode && <div className="thread-bar"><Timer aria-hidden="true" /><p>{privateSendingPaused ? "Private sending is paused until both people have compatible Private Chat enabled. Existing timers continue." : `New text messages disappear ${privateDurationLabel(privateTtlSeconds)} after sending. Copies may remain with the recipient.`}</p><Button variant="ghost" size="sm" disabled={!usable || sending} onClick={() => setPrivateOpen(true)}>Change</Button></div>}
    {selectedMessages !== null && <MessageSelectionToolbar source={{ conversationId }} messages={messages} selected={selectedMessages} onCancel={() => setSelectedMessages(null)} />}
    {searchOpen && <div role="search" aria-label="Search saved messages" className="thread-search" onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) closeSearch() }}>
      <div className="search-field"><Search aria-hidden="true" /><input ref={searchInput} type="text" enterKeyHint="search" aria-label="Search messages" placeholder="Search this conversation" value={query} onChange={event => { setQuery(event.target.value); setMatchIndex(0) }} onKeyDown={event => { if (event.nativeEvent.isComposing) return; if (event.key === "Enter") { event.preventDefault(); moveMatch(event.shiftKey ? -1 : 1) } }} /></div>
      <span role="status" data-idle={!searchTerm || undefined}>{searchTerm ? matches.length ? `${selectedIndex + 1} of ${matches.length}` : "No matches" : "Private messages excluded"}</span>
      <button type="button" className="thread-action" aria-label="Previous match" title="Previous match" disabled={!matches.length} onClick={() => moveMatch(-1)}><ChevronUp /></button>
      <button type="button" className="thread-action" aria-label="Next match" title="Next match" disabled={!matches.length} onClick={() => moveMatch(1)}><ChevronDown /></button>
      <button type="button" className="thread-action" aria-label="Close search" title="Close search" onClick={closeSearch}><X /></button>
    </div>}
    {error && <div className="thread-alert" data-sync=""><p role="alert">{error}</p><Button type="button" size="sm" variant="outline" disabled={sending || actionBusy} onClick={() => void act(() => messaging.sync())}><RotateCw /><span>Reconnect<span className="max-md:sr-only"> inbox</span></span></Button></div>}
    {keyHolds && <KeyHoldAlert key={`${myPub}:${conversationId}`} peer={conversationId} ids={keyHolds} disabled={sending || actionBusy} />}
    {deliveryError && deliveryError !== dismissedIssue && <div className="thread-alert"><p role="alert"><strong>Delivery issue in this conversation</strong><span>{deliveryError}</span></p><button type="button" className="thread-action" aria-label="Dismiss delivery issue" title="Dismiss" onClick={() => setDismissedIssue(deliveryError)}><X /></button></div>}
    {sendError && sendError !== deliveryError && sendError !== error && <div className="thread-alert"><p role="alert">{sendError}</p><button type="button" className="thread-action" aria-label="Dismiss conversation error" onClick={() => setSendError("")}><X /></button></div>}
    <span className="sr-only" role="status" aria-live="polite">{announcement}</span>
    <div className="thread-scroll">
    {status !== "online" && !error && <div role="status" className="thread-pill" data-status={status}><span>{status === "connecting" ? <Loader2 className="animate-spin" /> : <i aria-hidden="true" />}{statusLabel}</span></div>}
    <Virtuoso key={`${myPub}:${conversationId}`} ref={messagesList} data={messages} context={listContext} components={listComponents} computeItemKey={(_, message) => message.id} role="region" aria-label="Conversation messages" tabIndex={0} className="thread-list" style={{ minHeight: 0 }} alignToBottom heightEstimates={heights} initialTopMostItemIndex={messages.length ? lastItem : undefined} followOutput={followOutput} increaseViewportBy={listOverscan} rangeChanged={range => { visibleRange.current = range }} totalListHeightChanged={() => { if (pinnedToEnd.current && scroller) scroller.scrollTop = scroller.scrollHeight }} atBottomThreshold={120} atBottomStateChange={atBottom => { const wasNearBottom = nearBottom.current; nearBottom.current = atBottom; setAwayFromBottom(!atBottom); if (atBottom) { setUnseen(0); if (!wasNearBottom) acknowledgeVisible() } }} scrollerRef={node => { const element = node instanceof HTMLElement ? node : null; messagesViewport.current = element as HTMLDivElement | null; if (element) { element.style.overflowX = "hidden"; element.style.overflowAnchor = "none" } setScroller(element) }} itemContent={(index, message) => <MessageRow shows={[
          message, messages[index - 1], messages[index + 1], message.replyTo && byId.get(message.replyTo), messaging, identity, myPub, displayName, today, privateMode, directOnly, isSelf, isGroup,
          usable, ready, sending, deleting, actionBusy, searchTerm, activeMatch === message.id || highlightedId === message.id, copiedMessage === message.id, retrying === message.id,
          selectedMessages?.includes(message.id), selectedMessages && selectedMessages.length >= MAX_SHARED_MESSAGES, message.delivery === "failed" && (deliveryError || sendError),
        ]}>{() => {
          const mine = message.senderPubKey === myPub
          const time = messageTime(message.timestamp)
          const previousDay = index ? messageTime(messages[index - 1].timestamp).dayKey : ""
          const quoted = !message.private && message.replyTo ? byId.get(message.replyTo) : undefined
          const continuesRun = inRun(messages[index - 1], message)
          const next = messages[index + 1]
          const continuesNext = inRun(message, next)
          const arriving = !!openedWith.current && !openedWith.current.ids.has(message.id) && !animatedMessages.has(message.id)
          const showMetadata = !inRun(message, next) || message.editedAt || message.pinned
            || message.delivery === "pending" || message.delivery !== next?.delivery
          const kind = bubbleKind(message, directOnly)
          const canReply = !message.private && !privateMode && !directOnly && message.route !== "direct-only"
          // A mention is already highlighted in the text; name it separately only when an older app left it out.
          const loose = message.private ? [] : (message.mentions || []).filter(pub => formatMentionText(message.content, [pub], () => "\u0000") === message.content)
          const meta = <MessageMeta message={message} mine={mine} self={isSelf} group={isGroup} shown={!!showMetadata} time={time} />
          return <div id={`message-${message.id}`} ref={node => { if (node) messageNodes.current.set(message.id, node); else messageNodes.current.delete(message.id) }} data-message-run={continuesRun ? "continuation" : "start"} data-mine={mine || undefined} data-last={index === messages.length - 1 || undefined} className="message">
            {previousDay !== time.dayKey && <p className="message-day">{dayLabel(message.timestamp, Date.parse(today))}</p>}
            <div onAnimationEnd={event => { if (event.target === event.currentTarget) animatedMessages.add(message.id) }} className={`message-line ${arriving ? `message-enter ${mine ? "origin-bottom-right" : "origin-bottom-left"}` : ""}`}>
              {selectedMessages !== null && canShareMessage(message) && <label className="message-check"><input type="checkbox" aria-label={`Select message ${message.id}`} checked={selectedMessages.includes(message.id)} disabled={!selectedMessages.includes(message.id) && selectedMessages.length >= MAX_SHARED_MESSAGES} onChange={() => setSelectedMessages(current => toggleSharedSelection(current || [], message.id))} /></label>}
              {isGroup && !mine && <span aria-hidden="true" className="message-avatar">{!continuesNext && <IdentityIcon pubKey={message.senderPubKey} name={displayName(message.senderPubKey)} size={32} />}</span>}
              <div className="bubble" data-kind={kind} data-joined-top={continuesRun || undefined} data-joined-bottom={continuesNext || undefined} data-tail={(!continuesNext && !(kind === "media" && !message.content)) || undefined} data-found={activeMatch === message.id || highlightedId === message.id || undefined}>
                {isGroup && !mine && !continuesRun ? <SenderName pub={message.senderPubKey} name={displayName(message.senderPubKey)} /> : <span className="sr-only">{displayName(message.senderPubKey)}:</span>}
                {!message.private && message.replyTo && <ReplyQuote name={quoted ? displayName(quoted.senderPubKey) : ""} text={quoted ? displaySummary(quoted) : ""} available={!!quoted} onJump={() => { if (quoted) jumpToMessage(quoted.id) }} />}
                {!message.private && message.attachment && attachmentView(message)}
                {message.private ? <SecretMessage content={message.content} expiresAt={message.expiresAt || 0} secret={message.secret} /> : message.shared ? <SharedMessageBundle bundle={message.shared} /> : null}
                {!message.private && message.poll && <PollCard question={message.poll.question} options={message.poll.options.map((text, i) => ({ id: String(i), text }))} votes={Object.fromEntries(Object.entries(message.poll.votes).map(([pub, option]) => [pub, String(option)]))} myPub={myPub} disabled={!usable || directOnly} onVote={option => messaging.vote(conversationId, message.id, Number(option))} />}
                {!!message.mentions?.length && !message.private && <p className={loose.length ? "bubble-note" : "sr-only"}>Mentioned: {message.mentions.map(displayName).join(", ")}</p>}
                {!message.private && !message.shared && !message.poll && message.content
                  ? <BubbleText content={[message.content, searchTerm, !!showMetadata, message.delivery, message.pinned, message.editedAt].join("\n")}><RichMessage text={message.content} highlight={searchTerm} mentions={message.mentions} displayName={displayName} />{meta}</BubbleText> : meta}
              </div>
              <MessageActions align={mine ? "end" : "start"} onReply={canReply && usable ? () => { setReplyTo(message.id); input.current?.focus() } : undefined} onCloseAutoFocus={event => {
                const action = afterMessageMenuClose.current
                if (action) { event.preventDefault(); afterMessageMenuClose.current = null; action() }
              }}>
                <div className="px-2.5 py-1.5 text-[13px] text-muted-foreground"><time dateTime={time.iso}>{time.full}</time></div>
                {canReply && <DropdownMenuItem disabled={!usable} onSelect={() => { afterMessageMenuClose.current = () => { setReplyTo(message.id); input.current?.focus() } }}><Reply />Reply</DropdownMenuItem>}
                {!message.secret && <DropdownMenuItem onSelect={async () => { if (message.private && (!message.expiresAt || Date.now() >= message.expiresAt)) return; try { await navigator.clipboard.writeText(message.private ? message.content : messageSummary(message)); clearTimeout(copyTimer.current); setCopiedMessage(message.id); setAnnouncement("Message copied."); copyTimer.current = setTimeout(() => setCopiedMessage(""), 2500) } catch { setSendError("Clipboard access was blocked. Select the message text to copy it.") } }}>{copiedMessage === message.id ? <Check /> : <Copy />}{copiedMessage === message.id ? "Copied" : "Copy"}</DropdownMenuItem>}
                {!message.secret && !!message.content && !message.shared && !message.poll && <DropdownMenuItem className="touch-only" onSelect={() => { afterMessageMenuClose.current = () => selectMessageText(messageNodes.current.get(message.id)) }}><TextFormat />Select text</DropdownMenuItem>}
                {canReply && mine && !!message.content && !message.attachment && !message.poll && !message.shared && <DropdownMenuItem disabled={!usable || actionBusy} onSelect={() => { afterMessageMenuClose.current = () => setEditing(message) }}><Pencil />Edit</DropdownMenuItem>}
                {!directOnly && !message.private && <DropdownMenuItem disabled={!usable || actionBusy} onSelect={() => void act(() => messaging.pinMessage(conversationId, message.id, !message.pinned), message.pinned ? "Message unpinned." : "Message pinned.")}>{message.pinned ? <PinOff /> : <Pin />}{message.pinned ? "Unpin" : "Pin"}</DropdownMenuItem>}
                {!message.secret && <DropdownMenuSeparator />}
                <DropdownMenuItem variant="destructive" disabled={!ready || sending || deleting} onSelect={() => { afterMessageMenuClose.current = () => { deleteMessageMenu.current = messageNodes.current.get(message.id)?.querySelector<HTMLButtonElement>('button[aria-label="Message actions"]') ?? null; setDeleteError(""); setDeleteTarget(message) } }}><Trash2 />Delete for me…</DropdownMenuItem>
              </MessageActions>
            </div>
            {mine && message.delivery === "failed" && <button type="button" disabled={sending || !ready} title={message.error} className="message-retry" onClick={() => void retryFailed([message])}><RotateCw className={retrying === message.id ? "animate-spin" : ""} />{retrying === message.id ? "Retrying" : "Failed · Retry"}</button>}
            {mine && message.delivery === "failed" && message.error && message.error !== deliveryError && message.error !== sendError && <p className="message-error">{message.error}</p>}
          </div>
        }}</MessageRow>
    } />
    {(awayFromBottom || unseen > 0) && <button type="button" className="thread-jump" title="Jump to latest" onClick={jumpToLatest}><ArrowDown />{unseen > 0 && <span aria-hidden="true" className="count-badge">{unseen > 99 ? "99+" : unseen}</span>}<span className="sr-only" aria-live="polite">{unseen ? `${unseen} new message${unseen === 1 ? "" : "s"}` : "Jump to latest"}</span></button>}
    </div>
    <footer className="chat-composer">
      <div className="composer">
      {ready && unavailableGroup && <p className="composer-note">This group has no saved conversation on this device. A new group message may make it available again.</p>}
      {leftGroup && <p className="composer-note">{closedGroup ? "This group is closed. Saved messages are still available." : "You are no longer a member of this group. Your saved conversation is still available."}</p>}
      {membershipUpdating && <p className="composer-note">Updating group membership before sending more messages…</p>}
      {request && !blocked && <div className="composer-card"><p>{isGroup ? conversation?.invitation ? `Invitation from ${displayName(conversation.invitation.invitation.admin)} · ${conversation.invitation.memberCount} current member${conversation.invitation.memberCount === 1 ? "" : "s"}. You receive no group messages until you accept.` : "Ask the administrator for a fresh invitation to join this group." : "This person is not in your accepted conversations."} Accept to reply.</p><div className="composer-card-actions"><Button disabled={actionBusy || (isGroup && !conversation?.invitation) || conversation?.invitationStatus === "joining"} onClick={() => void act(async () => { await messaging.acceptRequest(conversationId); if (!isGroup) await messaging.setProfileSharing(conversationId, requestSharing) })}>{conversation?.invitationStatus === "joining" ? "Waiting for administrator…" : "Accept"}</Button>{conversation?.invitation && conversation.invitationStatus !== "joining" && <Button variant="outline" disabled={actionBusy} onClick={() => void act(() => messaging.declineGroupInvitation(conversationId))}>Decline</Button>}{!isGroup && <Button variant="outline" disabled={actionBusy} onClick={() => void setBlocked(conversationId, true)}>Block</Button>}</div>{!isGroup && <div className="composer-card-sharing"><ProfileSharingFields owner={myPub} values={messaging.profile.values} selected={requestSharing} onChange={setRequestSharing} disabled={actionBusy} /></div>}</div>}
      {blocked && <div className="composer-card"><p>{isGroup ? "This group’s administrator is blocked." : "This person is blocked."}</p><Button variant="outline" disabled={actionBusy || (isGroup && !group)} onClick={() => void setBlocked(isGroup ? group!.admin : conversationId, false)}>Unblock</Button></div>}
      {(unconfirmed.length > 1 || batchProgress) && <div className="composer-note text-destructive"><span role="status">{batchProgress ? `Retrying ${batchProgress.current} of ${batchProgress.total}…` : `${unconfirmed.length} messages need another attempt.`}</span><Button type="button" size="sm" variant="ghost" disabled={!ready || sending} onClick={() => void retryFailed(unconfirmed, true)}><RotateCw className={batchProgress ? "animate-spin" : ""} />{batchProgress ? "Retrying…" : "Retry failed messages"}</Button></div>}
        <form aria-label="Message composer" onSubmit={event => { event.preventDefault(); if (event.target === event.currentTarget) void submit() }}>
          <div className="composer-field" data-disabled={!usable || undefined}>
            {!privateMode && replyTo && <div className="composer-reply"><Reply aria-hidden="true" /><p><span>Replying to {!byId.get(replyTo) ? "message" : byId.get(replyTo)!.senderPubKey === myPub ? "yourself" : displayName(byId.get(replyTo)!.senderPubKey)}</span><span>{byId.get(replyTo) ? displaySummary(byId.get(replyTo)!) : "Original message"}</span></p><button type="button" className="tray-action" aria-label="Cancel reply" title="Cancel reply" onClick={() => { setReplyTo(undefined); input.current?.focus() }}><X /></button></div>}
            {directOnly ? <>{messageInput}<p className="composer-hint">Direct text only here. Use Send direct file above for files up to 2 MiB.</p></> : privateMode ? <>{messageInput}<ToolMenu id="message-tools" open={toolsOpen} onClose={() => setToolsOpen(false)}><button type="button" className="tool" aria-label="Share access key" disabled={!usable || sending || !privateAvailability.available} onClick={() => setSecretOpen(true)}><KeyRound /><span>Share access key</span></button><p className="tool-settings">Private messages are plain text only: no files or polls.</p></ToolMenu></> : <AttachmentComposer key={`${myPub}:${conversationId}`} scopeKey={`${myPub}:${conversationId}`} composerRef={attachmentComposer} onStateChange={setAttachmentState} owner={myPub} maxFileBytes={attachmentFileLimit(group)} toolbarVisible={toolsOpen} toolbarId="message-tools" onToolbarClose={() => setToolsOpen(false)} voiceTool={!!content.trim()} extraActions={<>
          <button type="button" className="tool" disabled={!usable} onClick={() => setPollOpen(true)}><BarChart3 /><span>Poll</span></button>
          {!isSelf && <button type="button" className="tool" disabled={!usable} onClick={() => { setMentionQuery(findMentionQuery(content, input.current?.selectionStart ?? content.length, input.current?.selectionEnd ?? content.length)); setMentionIndex(0); setMentionOpen(!mentionOpen); if (!mentionOpen) requestAnimationFrame(() => document.getElementById("message-mention-0")?.focus()); else input.current?.focus() }}><AtSign /><span>Mention</span></button>}
          <MessageFormattingTools key={`format:${myPub}:${conversationId}`} content={content} inputRef={input} disabled={!usable || sending || !draftReady} onInsert={insertFormatting} />
          {canUsePrivate && privateAvailability.available && <button type="button" className="tool" aria-label="Share access key" disabled={!usable || sending} onClick={() => setSecretOpen(true)}><KeyRound /><span>Access key</span></button>}
          {summaryAvailability.available && <button type="button" className="tool" disabled={!usable || sending} onClick={openSummary}><Sparkles /><span>Summarize</span></button>}
        </>} captureRef={chatRoot} pasteRef={input} disabled={!usable || !draftReady} onSelectGif={url => {
          if (!usable || sending || !draftReady) return
          const next = content.trim() ? `${content}\n${url}` : url
          if (next.length > MAX_MESSAGE_LENGTH) { setSendError("There is not enough room for this GIF. Send or shorten your draft first."); return }
          changeMessage(next, next.length)
          requestAnimationFrame(() => input.current?.focus())
        }} onStage={async (file, kind, onProgress, signal) => {
          if (!identity || !usable || privateMode || messaging.getDeliveryMode(conversationId) === "direct-only") throw new Error("This conversation is not available for attachments.")
          return stageAttachment(messaging.sendEvent, conversationId, file, identity, kind, onProgress, signal, group)
        }} onPublish={async (prepared, caption) => {
          if (!identity || !usable || privateMode || messaging.getDeliveryMode(conversationId) === "direct-only") throw new Error("This conversation is not available for attachments.")
          const scope = actionScope.current
          const id = await publishAttachment((id, kind, payload) => {
            if (actionScope.current !== scope || !attachmentAccess.current) throw new Error("This conversation is no longer available for attachments.")
            return messaging.sendEvent(id, kind, payload)
          }, conversationId, prepared, caption ? replyTo : undefined, caption)
          if (actionScope.current === scope) jumpToLatest()
          return id
        }} onDiscard={prepared => prepared.discard()} onSend={async (file, kind, onProgress, caption) => { const scope = actionScope.current; const id = await sendAttachment(messaging.sendEvent, conversationId, file, kind, onProgress, caption ? replyTo : undefined, group, caption); if (actionScope.current === scope) jumpToLatest(); return id }}>{messageInput}</AttachmentComposer>}
          </div>
        </form>
        {!privateMode && mentionOpen && <div id="message-mention-options" role="listbox" aria-label="Mention suggestions" onKeyDown={event => {
          if (event.key === "Escape") { event.preventDefault(); setMentionOpen(false); input.current?.focus() }
          if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && mentionCandidates.length) {
            event.preventDefault()
            const current = mentionCandidates.findIndex((_, index) => document.activeElement?.id === `message-mention-${index}`)
            const next = event.key === "Home" ? 0 : event.key === "End" ? mentionCandidates.length - 1 : (current + (event.key === "ArrowDown" ? 1 : mentionCandidates.length - 1)) % mentionCandidates.length
            setMentionIndex(next); document.getElementById(`message-mention-${next}`)?.focus()
          }
        }} className="mention-list">
          {mentionCandidates.map((pub, index) => <button type="button" role="option" id={`message-mention-${index}`} aria-selected={index === selectedMentionIndex} key={pub} onPointerDown={event => event.preventDefault()} onClick={() => chooseMention(pub)} ><IdentityIcon pubKey={pub} name={displayName(pub)} size={28} /><span>@{displayName(pub)}</span>{displayName(pub) !== shortAddress(pub) && <span>{shortAddress(pub)}</span>}</button>)}
          {!mentionCandidates.length && <p>{mentionQuery?.query ? "No matching members." : "Everyone is already mentioned."}</p>}
        </div>}
        {!privateMode && <MessageFormattingPreview content={content} />}
        {mentions.length > 0 && <div className="composer-mentions">{mentions.map(pub => <button type="button" key={pub} aria-label={`Remove mention of ${displayName(pub)}`} title="Remove mention" disabled={busy} onClick={() => removeMention(pub)}>@{displayName(pub)}<X /></button>)}</div>}
        <div className={!privateMode && !draftSaved ? "composer-note text-destructive" : "sr-only"}><span>{privateMode ? "Private draft stays only in this tab" : !draftSaved ? draftIssue === "read" ? "Saved draft could not be loaded" : draftIssue === "clear" ? "Sent text is waiting to be cleared from storage" : "Draft is only in this tab · Do not close it" : content ? "Draft saved on this browser" : "History saved on this browser"}</span>{!privateMode && !draftSaved && <Button type="button" size="sm" variant="ghost" onClick={retryDraftSave}>{draftIssue === "read" ? "Try loading draft again" : draftIssue === "clear" ? "Retry draft cleanup" : "Try saving draft again"}</Button>}</div>
        {content.length > MAX_MESSAGE_LENGTH - 1000 && <p className="composer-count">{content.length.toLocaleString()} / {MAX_MESSAGE_LENGTH.toLocaleString()}</p>}
      </div>
    </footer>
    {canUsePrivate && <PrivateChatControls key={`private:${myPub}:${conversationId}`} open={privateOpen} onOpenChange={setPrivateOpen} ttlSeconds={privateTtlSeconds} disabled={!usable || sending} pluginEnabled={!!privatePlugin?.enabled} available={privateAvailability.available} availabilityReason={privateAvailability.reason} onCheckPeer={() => messaging.refreshPeerCapabilities(conversationId)} onManagePlugins={() => { setPrivateOpen(false); setPluginsOpen(true) }} onSetMode={seconds => messaging.setPrivateMode(conversationId, seconds)} onDestroy={async () => { await messaging.destroyPrivateHistory(conversationId); setAnnouncement("Private history destroyed here. The other person’s updated app will remove it when it receives the request.") }} />}
    {canUsePrivate && privateAvailability.available && secretOpen && <ShareSecretDialog key={`secret:${myPub}:${conversationId}`} recipientName={title} recipientAddress={conversationId} disabled={!usable || sending} onClose={() => setSecretOpen(false)} onSend={async (secret, seconds) => { await messaging.sendSecret(conversationId, secret, seconds); jumpToLatest() }} />}
    <PluginSettings open={pluginsOpen} onOpenChange={setPluginsOpen} />
    {identity && summaryAllowed && summaryOpen && <AiSummaryDialog key={`summary:${myPub}:${conversationId}`} identity={identity} conversationId={conversationId} messages={messages} isAllowed={isSummaryAllowed} onClose={() => setSummaryOpen(false)} onSend={async summary => {
      if (!isSummaryAllowed()) throw new Error("This conversation changed. Open a new summary before sending.")
      await messaging.sendText(conversationId, summary, undefined, [], 0)
      jumpToLatest()
    }} />}
    <PollCreator open={!privateMode && pollOpen} onOpenChange={setPollOpen} onCreate={async (question, options) => { await messaging.createPoll(conversationId, question, options); jumpToLatest() }} />
    <EditMessageDialog message={editing} displayName={displayName} onClose={() => setEditing(null)} onSave={(id, value) => messaging.editMessage(conversationId, id, value)} />
    <Dialog open={!!deleteTarget} onOpenChange={open => { if (!open && !deleting) setDeleteTarget(null) }}>
      <DialogContent onOpenAutoFocus={event => { event.preventDefault(); cancelDelete.current?.focus() }} onCloseAutoFocus={event => {
        event.preventDefault()
        if (deleteMessageMenu.current?.isConnected) deleteMessageMenu.current.focus()
        else if (input.current && !input.current.disabled) input.current.focus()
        else messagesViewport.current?.focus()
      }}>
        <DialogHeader><DialogTitle>Delete this message for you?</DialogTitle><DialogDescription>This removes the message and its attachment from saved history on this device. Other participants and linked devices keep their copies. This cannot be undone here.</DialogDescription></DialogHeader>
        {deleteTarget && <p className="line-clamp-3 break-words rounded-xl bg-muted p-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">{displaySummary(deleteTarget)}</p>}
        {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
        <DialogFooter><Button ref={cancelDelete} variant="outline" disabled={deleting} onClick={() => setDeleteTarget(null)}>Cancel</Button><Button variant="destructive" disabled={deleting} onClick={() => void deleteSelectedMessage()}>{deleting ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}Delete for me</Button></DialogFooter>
      </DialogContent>
    </Dialog>
    <Dialog open={infoOpen} onOpenChange={setInfoOpen}><DialogContent className="details max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        {isSelf ? <NoteAvatar size={72} /> : isGroup ? <GroupAvatar members={activeMembers.filter(pub => pub !== myPub)} displayName={displayName} size={72} /> : <IdentityIcon pubKey={conversationId} name={title} size={72} />}
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{conversationStatus}</DialogDescription>
      </DialogHeader>
      <div role="tablist" aria-label="Conversation details" className="segmented">{([['settings', 'Settings'], ['files', 'Files'], ['links', 'Links'], ['pins', 'Pinned']] as const).map(([tab, label]) => <button key={tab} type="button" id={`details-tab-${tab}`} role="tab" aria-selected={infoTab === tab} tabIndex={infoTab === tab ? 0 : -1} aria-controls={`details-panel-${tab}`} onKeyDown={event => { const tabs = ["settings", "files", "links", "pins"] as const; const index = tabs.indexOf(tab); const next = event.key === "ArrowRight" ? tabs[(index + 1) % tabs.length] : event.key === "ArrowLeft" ? tabs[(index + tabs.length - 1) % tabs.length] : event.key === "Home" ? tabs[0] : event.key === "End" ? tabs[tabs.length - 1] : null; if (next) { event.preventDefault(); setInfoTab(next); document.getElementById(`details-tab-${next}`)?.focus() } }} onClick={() => setInfoTab(tab)}>{label}</button>)}</div>
      <div role="tabpanel" id={`details-panel-${infoTab}`} aria-labelledby={`details-tab-${infoTab}`} className="details-panel" data-tab={infoTab}>
        {infoTab === "files" && (files.length ? [...files].reverse().map(message => <div key={message.id} className="details-item">{attachmentView(message)}<button type="button" className="details-jump" onClick={() => openMessageFromInfo(message.id)}>View message · {new Date(message.timestamp).toLocaleDateString()}</button></div>) : <p className="details-empty">Files and voice messages will appear here.</p>)}
        {infoTab === "links" && (sharedLinks.length ? sharedLinks.map(({ url, message }, index) => <div key={`${message.id}:${index}`} className="details-item"><a href={url} target="_blank" rel="noopener noreferrer">{url}</a><button type="button" className="details-jump" onClick={() => openMessageFromInfo(message.id)}>View message · {displayName(message.senderPubKey)}</button></div>) : <p className="details-empty">Links from this conversation will appear here.</p>)}
        {infoTab === "pins" && (pinned.length ? [...pinned].reverse().map(message => <div key={message.id} className="details-item details-pin"><button type="button" title="Jump to message" onClick={() => openMessageFromInfo(message.id)}><b>{displayName(message.senderPubKey)}</b><span className="line-clamp-4">{displaySummary(message)}</span></button><Button size="sm" variant="ghost" disabled={!usable || actionBusy} onClick={() => void act(() => messaging.pinMessage(conversationId, message.id, false))}><PinOff className="size-4" />Unpin</Button></div>) : <p className="details-empty">Pin a message to find it quickly here.</p>)}
        {infoTab === "settings" && <>
          {!isSelf && <div className="details-row"><Bell /><label htmlFor="conversation-notifications">Notifications</label><select id="conversation-notifications" value={notificationMode} disabled={actionBusy} onChange={event => void act(() => messaging.setNotificationMode(conversationId, event.target.value as NotificationMode))}><option value="all">All messages</option><option value="mentions">Mentions only</option><option value="muted">Muted</option></select></div>}
          <button type="button" className="details-row" onClick={() => { setInfoOpen(false); setPluginsOpen(true) }}><Puzzle /><span>Manage plugins</span></button>
          {!isGroup && !isSelf && <button type="button" className="details-row text-destructive" disabled={actionBusy} title="Blocking stops new direct messages from this address" onClick={() => void setBlocked(conversationId, !blocked)}><Ban /><span>{blocked ? "Unblock contact" : "Block contact"}</span></button>}
          {isGroup && group && conversation && <GroupSettings groupName={group.name} members={activeMembers.map(pub => ({ pub, label: displayName(pub) }))} candidates={contacts.filter(contact => !activeMembers.includes(contact.pub)).map(contact => ({ pub: contact.pub, label: contact.alias || shortAddress(contact.pub) }))} canManage={group.admin === myPub && !membershipUpdating} left={leftGroup} ownerPub={group.admin} myPub={myPub} onRename={name => messaging.updateGroup(conversationId, { name })} onAdd={async pub => { const address = await parseContactCode(pub); if (activeMembers.includes(address)) throw new Error("This person is already in the group."); await messaging.updateGroup(conversationId, { members: [...activeMembers, address] }) }} onRemove={pub => messaging.updateGroup(conversationId, { members: activeMembers.filter(member => member !== pub) })} onLeave={() => messaging.leaveGroup(conversationId)} onDissolve={() => messaging.dissolveGroup(conversationId)} pendingInvitations={messaging.getPendingGroupInvitations(conversationId).map(item => ({ id: item.invitation.id, label: displayName(item.invitation.invitee) }))} onRevoke={id => messaging.revokeGroupInvitation(conversationId, id)} />}
          {!isGroup && <div className="details-code"><QrCodeCard value={conversationId} title={isSelf ? "Your address QR code" : "Contact address QR code"} caption={isSelf ? "Others scan this in Serotine to add you." : "Scan this in Serotine to add the same contact."} /><details><summary>View full public address</summary><p>{conversationId}</p></details></div>}
        </>}
      </div>
      {sendError && <p role="alert" className="text-sm text-destructive">{sendError}</p>}
    </DialogContent></Dialog>
  </div>
}
