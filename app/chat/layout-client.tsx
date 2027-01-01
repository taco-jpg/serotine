"use client"

import { PEER_ONLY } from "@/lib/peer-mode"
import Link from "next/link"
import { appLinkOrigin, getNativeBridge } from "@/native/shared/bridge"
import { usePathname, useRouter } from "next/navigation"
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react"
import { Archive, ArrowLeft, Ban, Bell, Bookmark, Check, ChevronDown, ChevronRight, CircleAlert, Compose, Copy, Hash, Loader2, MessageText, PanelLeft, Pencil, Plus, Puzzle, QrCode, RefreshCw, Search, UserMinus, UserRound, UserRoundPlus, Users, X } from "@/components/ui/icons"
import { AccountMenu } from "@/components/chat/account-menu"
import { InboxContext } from "@/components/chat/inbox-context"
import { MessageResults, useMessageSearch } from "@/components/chat/inbox-search"
import { clearTabUnread, setTabUnread } from "@/components/chat/tab-indicator"
import { AppLogo } from "@/components/ui/app-logo"
import { ActivityList } from "@/components/ui/activity-list"
import { GroupAvatar } from "@/components/ui/avatars"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { MessagingProvider, useMessaging, useCommunities } from "@/components/messaging-provider"
import { ProfileEditor, ProfileSharingFields } from "@/components/profile/profile-settings"
import type { ProfileField } from "@/lib/profiles"
import { LocalNicknameSetting } from "@/components/local-nickname-setting"
import { WakeBridgeSettings } from "@/components/wake-bridge-settings"
import { focusMessageField } from "@/lib/focus"
import { useLocalNickname } from "@/hooks/use-local-nickname"
import { PluginSettings } from "@/components/chat/plugin-settings"
import { CommunityInboxActions, CommunityRow, ConversationRow, spokenPreview } from "@/components/conversation-sidebar"
import { ConversationActions } from "@/components/conversation-actions"
import { QrCodeCard } from "@/components/qr-code"
import { QrScanner } from "@/components/qr-scanner"
import { loadContacts, saveContacts, shortAddress, type Contact } from "@/lib/identity"
import { parseContactCode } from "@/lib/contact-code"
import { GroupInvitesError } from "@/lib/group-admission"
import type { ConversationRecord } from "@/lib/messaging-types"
import type { CommunityRecord } from "@/lib/community-types"
import { requestMessagingNotifications } from "@/lib/message-notifications"
import { conversationFromPathname, conversationHref } from "@/lib/conversation-route"
import { useNavigationPreferences } from "@/hooks/use-navigation-preferences"
import { loadNavigationPreferences, rememberNavigation, restoredChatHref, sortByRecentActivity } from "@/lib/navigation-preferences"

function errorMessage(cause: unknown) { return cause instanceof Error ? cause.message : "Something went wrong. Please try again." }
const SIDEBAR_STORAGE_KEY = "serotine_sidebar_collapsed"
type InboxEntry = ConversationRecord | (CommunityRecord & { kind: "community"; archived: boolean })

export default function ChatLayoutClient({ children }: { children: React.ReactNode }) {
  return <MessagingProvider><InboxLayout>{children}</InboxLayout></MessagingProvider>
}

function InboxLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const pathname = usePathname()
  const selectedConversation = conversationFromPathname(pathname)
  const messaging = useMessaging()
  const communityContext = useCommunities()
  const { identity, contacts, conversations, messages, requests, preferences, ready, status } = messaging
  const navigationPreferences = useNavigationPreferences(identity?.publicKey || "")
  const selectedCommunity = pathname === "/chat/communities" && navigationPreferences.lastView?.kind === "community" ? navigationPreferences.lastView.id : null
  const initialNavigation = useRef<{ owner: string; explicit: boolean; restored: boolean } | null>(null)
  const recordedConversation = useRef("")
  const nickname = useLocalNickname(identity?.publicKey || "")
  const displayName = (pub: string) => pub === identity?.publicKey ? nickname || "You" : contacts.find(contact => contact.pub === pub)?.alias || messaging.getProfile(pub).displayName || shortAddress(pub)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  useEffect(() => {
    const tell = (event: Event) => setNotice((event as CustomEvent<string>).detail)
    window.addEventListener("serotine:inbox-notice", tell)
    return () => window.removeEventListener("serotine:inbox-notice", tell)
  }, [])
  const [newPub, setNewPub] = useState("")
  const [newAlias, setNewAlias] = useState("")
  const [adding, setAdding] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [pairOnAdd, setPairOnAdd] = useState(false)
  const [addError, setAddError] = useState("")
  const [query, setQuery] = useState("")
  // Matching chats show on the keystroke; reading through every message may take a moment longer.
  const term = query.trim()
  const searchFor = useDeferredValue(term)
  const entered = useRef(false)
  useEffect(() => {
    if (!entered.current || searchFor !== term) return
    entered.current = false
    if (term) document.querySelector<HTMLElement>('#serotine-sidebar [aria-label="Search results"] .chat-row-link')?.click()
  }, [searchFor, term])
  const [conversationView, setConversationView] = useState<"inbox" | "archived">("inbox")
  const [editing, setEditing] = useState<Contact | null>(null)
  const [editAlias, setEditAlias] = useState("")
  const [editError, setEditError] = useState("")
  const [remove, setRemove] = useState<Contact | null>(null)
  const [groupOpen, setGroupOpen] = useState(false)
  const [groupName, setGroupName] = useState("")
  const [groupMembers, setGroupMembers] = useState<string[]>([])
  const [groupError, setGroupError] = useState("")
  const [creating, setCreating] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [inviteLink, setInviteLink] = useState("")
  const [copied, setCopied] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [addSharing, setAddSharing] = useState<ProfileField[]>([])
  const [acceptSharing, setAcceptSharing] = useState<Record<string, ProfileField[]>>({})
  useEffect(() => { if (addOpen) { setAddSharing([]); setPairOnAdd(false) } }, [addOpen])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [settingsError, setSettingsError] = useState("")
  const [requestsOpen, setRequestsOpen] = useState(false)
  const [requestError, setRequestError] = useState("")
  const [busyRequest, setBusyRequest] = useState<string | null>(null)
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default")
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [shortcut, setShortcut] = useState("")
  const searchField = useRef<HTMLInputElement>(null)
  const focusSearch = useRef(false)
  const inConversation = pathname !== "/chat"

  useEffect(() => {
    if (!identity) return
    if (initialNavigation.current?.owner !== identity.publicKey) {
      let pendingInvite = false
      try { pendingInvite = !!(sessionStorage.getItem("serotine_pending_invite") || sessionStorage.getItem("serotine_pending_community_invite")) } catch { /* Direct links still take priority. */ }
      initialNavigation.current = { owner: identity.publicKey, explicit: pathname !== "/chat" || !!window.location.hash || !!window.location.search || pendingInvite, restored: false }
    }
    const initial = initialNavigation.current
    if (!ready || initial.restored) return
    initial.restored = true
    if (initial.explicit || pathname !== "/chat") return
    const href = restoredChatHref(loadNavigationPreferences(identity.publicKey), conversations, communityContext.model.communities, identity.publicKey, preferences.archived)
    if (href) router.replace(href)
  }, [identity, ready, pathname, conversations, communityContext.model.communities, preferences.archived, router])

  useEffect(() => {
    if (!ready || !identity) return
    if (!selectedConversation) { recordedConversation.current = ""; return }
    const conversation = conversations.find(item => item.id === selectedConversation)
    const visit = `${identity.publicKey}:${selectedConversation}`
    if (!conversation || conversation.blocked || conversation.request || recordedConversation.current === visit) return
    recordedConversation.current = visit
    rememberNavigation(identity.publicKey, { kind: "conversation", id: selectedConversation })
  }, [identity, ready, selectedConversation, conversations])

  useEffect(() => {
    try { setSidebarCollapsed(localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true") } catch { /* The sidebar still works when storage is unavailable. */ }
    const syncSidebar = (event: StorageEvent) => {
      if (event.key === SIDEBAR_STORAGE_KEY) setSidebarCollapsed(event.newValue === "true")
    }
    window.addEventListener("storage", syncSidebar)
    return () => window.removeEventListener("storage", syncSidebar)
  }, [])
  const changeSidebar = (collapsed: boolean) => {
    setSidebarCollapsed(collapsed)
    try { localStorage.setItem(SIDEBAR_STORAGE_KEY, String(collapsed)) } catch { /* Keep the current session preference without storage. */ }
  }

  useEffect(() => {
    if (!ready || identity) return
    const invite = new URLSearchParams(window.location.hash.slice(1)).get("invite")
    if (invite) {
      try { sessionStorage.setItem("serotine_pending_invite", invite.slice(0, 150)) } catch { /* The public invitation can still be pasted after signing in. */ }
    }
    const communityInvite = new URLSearchParams(window.location.hash.slice(1)).get("community")
    if (communityInvite) {
      try { sessionStorage.setItem("serotine_pending_community_invite", communityInvite.slice(0, 48_000)) } catch { /* The invite can be pasted after signing in. */ }
    }
    router.replace("/login")
  }, [ready, identity, router])
  useEffect(() => {
    setPermission("Notification" in window ? Notification.permission : "unsupported")
  }, [])
  useEffect(() => {
    if (!identity) return
    try {
      if (pathname !== "/chat/communities" && sessionStorage.getItem("serotine_pending_community_invite")) router.replace("/chat/communities")
    } catch { /* Session storage may be unavailable. */ }
    setInviteLink(PEER_ONLY ? identity.publicKey : `${appLinkOrigin()}/chat#invite=${identity.publicKey}`)
    const readInvite = () => {
      const hashAddress = new URLSearchParams(window.location.hash.slice(1)).get("invite")
      let address = hashAddress
      try {
        address ||= sessionStorage.getItem("serotine_pending_invite")
        sessionStorage.removeItem("serotine_pending_invite")
      } catch { /* Direct invitations also work when session storage is unavailable. */ }
      if (!address) return
      setNewPub(address.slice(0, 150)); setNewAlias(""); setAddError(""); setAddOpen(true)
      void parseContactCode(address).catch(() => setAddError("This invite link is damaged. Ask your friend to send it again."))
      // An invitation only opens the form; adding a contact always requires a click.
      if (hashAddress) window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`)
    }
    readInvite()
    window.addEventListener("hashchange", readInvite)
    return () => window.removeEventListener("hashchange", readInvite)
  }, [identity, pathname, router])
  const openSearch = () => {
    focusSearch.current = true
    // On a phone the list is a page of its own; beside a conversation it may only be collapsed.
    if (!window.matchMedia("(max-width: 767px)").matches) changeSidebar(false)
    else if (inConversation) router.push("/chat")
    searchField.current?.focus()
    if (document.activeElement === searchField.current) { focusSearch.current = false; searchField.current?.select() }
  }
  const openSearchRef = useRef(openSearch)
  openSearchRef.current = openSearch
  useEffect(() => {
    // The field may only exist on screen once the sidebar has opened or the phone has gone back.
    if (focusSearch.current && searchField.current?.offsetParent) { focusSearch.current = false; searchField.current.focus() }
  }, [sidebarCollapsed, pathname])
  useEffect(() => {
    setShortcut(/Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl K")
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase()
      if (!(event.ctrlKey || event.metaKey) || event.altKey || (event.shiftKey ? key !== "f" : key !== "k")) return
      if (document.querySelector('[role="dialog"]')) return
      event.preventDefault(); openSearchRef.current()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const listedConversations = useMemo(() => conversations.filter(item => item.kind === "self" ? !!item.lastMessage : item.archived || (!item.blocked && !item.request)), [conversations])
  const joinedCommunities = useMemo(() => communityContext.model.communities.filter(item => item.joined && !item.deleted), [communityContext.model.communities])
  const allConversations = useMemo(() => sortByRecentActivity<InboxEntry>([...listedConversations, ...joinedCommunities.map(item => ({ ...item, kind: "community" as const, archived: preferences.archived.includes(item.id) }))], navigationPreferences), [listedConversations, joinedCommunities, preferences.archived, navigationPreferences])
  const archivedConversations = allConversations.filter(item => item.archived)
  const inboxConversations = allConversations.filter(item => !item.archived)
  const visibleConversations = conversationView === "archived" ? archivedConversations : inboxConversations
  const totalUnread = inboxConversations.reduce((count, item) => count + item.unreadCount, 0)
  const foundConversations = term ? allConversations.filter(item => `${item.kind === "self" ? "Message yourself" : item.name} ${item.id}`.toLocaleLowerCase().includes(term.toLocaleLowerCase())) : []
  const foundMessages = useMessageSearch(searchFor, { conversations, messages, communities: joinedCommunities, communityMessages: communityContext.model.messages })
  const hasTabUnread = ready && !!identity && totalUnread > 0
  useEffect(() => {
    if (getNativeBridge()) return // Browser tabs only; installed app chrome is unchanged.
    setTabUnread(hasTabUnread)
    window.addEventListener("serotine:identity-changing", clearTabUnread)
    return () => {
      window.removeEventListener("serotine:identity-changing", clearTabUnread)
      clearTabUnread()
    }
  }, [hasTabUnread])

  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 2500) }
    catch { setError("Clipboard access was blocked. Open Invite a friend to select and copy your address or link.") }
  }
  const renameContact = (event: React.FormEvent) => {
    event.preventDefault()
    if (!identity || !editing) return
    try {
      const current = loadContacts(identity.publicKey)
      if (!current.some(contact => contact.pub === editing.pub)) throw new Error("This contact was removed in another tab.")
      saveContacts(identity.publicKey, current.map(contact => contact.pub === editing.pub ? { ...contact, alias: editAlias.trim().slice(0, 60) } : contact))
      setEditing(null)
    } catch (cause) { setEditError(errorMessage(cause)) }
  }
  const addContact = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!identity || adding) return
    setAdding(true); setAddError("")
    try {
      const pub = await parseContactCode(newPub)
      if (pub === identity.publicKey) throw new Error("This is your own address. To keep notes for yourself, choose Message yourself.")
      if (conversations.some(item => item.id === pub && item.blocked)) throw new Error("You blocked this person. Unblock them in Notifications and privacy first.")
      const current = loadContacts(identity.publicKey), alias = newAlias.trim().slice(0, 60)
      if (!current.some(contact => contact.pub === pub)) saveContacts(identity.publicKey, [...current, { pub, alias }])
      else if (alias) saveContacts(identity.publicKey, current.map(contact => contact.pub === pub ? { ...contact, alias } : contact))
      // Install the direct-only policy before acceptance can register the relationship.
      if (pairOnAdd) await messaging.setDeliveryMode(pub, "direct-only", "code")
      await messaging.acceptRequest(pub)
      // Adding someone again never takes back what they could already see.
      if (messaging.getDeliveryMode(pub) === "relay") await messaging.setProfileSharing(pub, [...new Set([...messaging.getProfileSharing(pub), ...addSharing])])
      setNewPub(""); setNewAlias(""); setAddOpen(false); setQuery(""); setConversationView("inbox"); router.push(conversationHref(pub))
    } catch (cause) { setAddError(errorMessage(cause)) }
    finally { setAdding(false) }
  }
  const createGroup = async (event: React.FormEvent) => {
    event.preventDefault()
    if (creating) return
    setCreating(true); setGroupError("")
    try {
      const id = await messaging.createGroup(groupName.trim(), groupMembers)
      setGroupOpen(false); setGroupName(""); setGroupMembers([]); setQuery(""); setConversationView("inbox"); router.push(conversationHref(id))
    } catch (cause) {
      if (!(cause instanceof GroupInvitesError)) { setGroupError(errorMessage(cause)); return }
      // It exists already: open it instead of offering to make a second one.
      setGroupOpen(false); setGroupName(""); setGroupMembers([]); setError(cause.message); router.push(conversationHref(cause.groupId))
    }
    finally { setCreating(false) }
  }
  const requestNotifications = async () => {
    setSettingsError("")
    try {
      if (!("Notification" in window)) { setPermission("unsupported"); return }
      const result = await requestMessagingNotifications()
      setPermission(result)
      if (result === "denied") setSettingsError("Notifications are blocked in this browser. You can allow them in this site's browser settings.")
    } catch (cause) { setSettingsError(errorMessage(cause)) }
  }
  const requestAction = async (conversation: ConversationRecord, accept: boolean) => {
    setBusyRequest(conversation.id); setRequestError("")
    try {
      if (accept) { await messaging.acceptRequest(conversation.id); if (conversation.kind === "direct") await messaging.setProfileSharing(conversation.id, acceptSharing[conversation.id] || []); setRequestsOpen(false); router.push(conversationHref(conversation.id)) }
      else if (conversation.invitation) await messaging.declineGroupInvitation(conversation.id)
      else await messaging.blockContact(conversation.group?.admin || conversation.id)
    } catch (cause) { setRequestError(errorMessage(cause)) }
    finally { setBusyRequest(null) }
  }
  if (!identity) return <main className="flex min-h-dvh flex-col items-center justify-center gap-3 p-6 text-muted-foreground" role="status"><Loader2 className="size-5 animate-spin" /><p>Opening your identity…</p>{messaging.error && <p role="alert" className="max-w-md text-center text-sm text-destructive">{messaging.error}</p>}</main>
  const openAddContact = () => { setAddError(""); setAddOpen(true) }
  const invite = () => { setCopied(false); setShareOpen(true) }
  const newGroup = () => { setGroupError(""); setGroupOpen(true) }
  const showRequests = () => { setRequestError(""); setRequestsOpen(true) }
  const reconnect = () => { void messaging.sync().catch(cause => setError(errorMessage(cause))) }
  const show = (view: "inbox" | "archived") => {
    setConversationView(view); setNotice("")
    // The button that was pressed is gone in the other view; its counterpart takes the focus.
    requestAnimationFrame(() => {
      const buttons = document.querySelectorAll<HTMLElement>(view === "archived" ? '#serotine-sidebar button[aria-label="Inbox"]' : "#serotine-sidebar [data-archived]")
      ;[...buttons].find(button => button.offsetParent)?.focus({ preventScroll: true })
    })
  }
  // A menu hands focus back before the dialog it opened takes it.
  const later = (action: () => void) => () => { requestAnimationFrame(action) }
  const entry = (conversation: InboxEntry, collapsed = false) => {
    if (conversation.kind === "community") return <CommunityRow collapsed={collapsed} community={conversation} archived={conversation.archived} selected={selectedCommunity === conversation.id} owner={identity.publicKey} displayName={displayName} actions={collapsed ? undefined : <CommunityInboxActions community={conversation} archived={conversation.archived} selected={selectedCommunity === conversation.id} onError={setError} onNotice={setNotice} />} />
    const contact = contacts.find(item => item.pub === conversation.id)
    return <ConversationRow collapsed={collapsed} conversation={conversation} selected={selectedConversation === conversation.id} owner={identity.publicKey} displayName={displayName} actions={collapsed || conversation.kind === "self" ? undefined : <ConversationActions
      conversation={conversation} onError={setError} onNotice={setNotice}
      destructive={conversation.kind === "direct" && <>
        <DropdownMenuItem onSelect={() => { void messaging.blockContact(conversation.id, !conversation.blocked).catch(cause => setError(errorMessage(cause))) }}><Ban />{conversation.blocked ? "Unblock messages" : "Block messages"}</DropdownMenuItem>
        {contact && <DropdownMenuItem variant="destructive" onSelect={later(() => setRemove(contact))}><UserMinus />Remove contact</DropdownMenuItem>}
      </>}
    >{conversation.kind === "direct" && <>
      {contact ? <DropdownMenuItem onSelect={later(() => { setEditing(contact); setEditAlias(contact.alias); setEditError("") })}><Pencil />Rename contact</DropdownMenuItem>
        : <DropdownMenuItem onSelect={later(() => { setNewPub(conversation.id); setNewAlias(""); setAddError(""); setAddOpen(true) })}><Plus />Add to contacts</DropdownMenuItem>}
      <DropdownMenuItem onSelect={() => void copy(conversation.id)}><Copy />Copy address</DropdownMenuItem>
    </>}</ConversationActions>} />
  }
  const list = (items: InboxEntry[], collapsed = false) => <ActivityList items={items} scope={`${identity.publicKey}:${conversationView}:${collapsed ? "compact" : term}`} className="inbox-list">{conversation => entry(conversation, collapsed)}</ActivityList>
  // Arrow keys walk from the search field through whatever the list shows.
  const walk = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(".chat-row-link, .inbox-line, .rail-chat")].filter(row => row.offsetParent)
    const at = rows.indexOf(document.activeElement as HTMLElement), typing = document.activeElement === searchField.current
    if (event.key === "Enter" && typing && query.trim()) { event.preventDefault()
      // The messages below may still answer the previous search; Enter waits for the ones typed.
      if (searchFor === term) rows[0]?.click(); else entered.current = true
      return
    }
    if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || (at < 0 && !typing) || event.altKey || event.metaKey || event.ctrlKey) return
    event.preventDefault()
    if (event.key === "ArrowUp" && at <= 0) searchField.current?.focus()
    else rows[Math.min(rows.length - 1, at + (event.key === "ArrowDown" ? 1 : -1))]?.focus()
  }
  return <div className="chat-shell">
    <aside id="serotine-sidebar" aria-label="Inbox" data-view={conversationView} data-collapsed={sidebarCollapsed} className={`inbox ${inConversation ? "max-md:hidden" : ""}`} onKeyDown={walk}>
      <div className="inbox-brand">
        <Link href="/chat" aria-label="Serotine inbox"><AppLogo /></Link>
        {PEER_ONLY && <span className="inbox-state" title="Messages go directly between devices">Peer to peer</span>}
        {status === "connecting" && <span aria-hidden="true" className="inbox-state">Connecting…</span>}
        {status === "offline" && <button type="button" className="inbox-state" aria-label="Reconnect inbox" title="Reconnect inbox" onClick={reconnect}><span>Offline</span><RefreshCw /></button>}
      </div>
      <div className="inbox-header">
        <div className="search-field">
          <Search />
          <input ref={searchField} type="search" aria-label="Search chats and messages" aria-keyshortcuts="Control+K Meta+K" placeholder="Search" value={query} autoComplete="off" spellCheck={false} enterKeyHint="search"
            onChange={event => { entered.current = false; setQuery(event.target.value) }} onKeyDown={event => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); if (query) setQuery(""); else { event.currentTarget.blur(); focusMessageField() } } }} />
          {query ? <button type="button" aria-label="Clear search" title="Clear search" onClick={() => { setQuery(""); searchField.current?.focus() }}><X /></button> : shortcut && <kbd>{shortcut}</kbd>}
        </div>
        {sidebarCollapsed && <button type="button" className="thread-action inbox-action max-md:hidden" aria-label="Search chats and messages" title={`Search (${shortcut})`} onClick={openSearch}><Search /></button>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><button type="button" className="thread-action inbox-action" aria-label="Start a chat" title="Start a chat"><Compose /></button></DropdownMenuTrigger>
          <DropdownMenuContent side={sidebarCollapsed ? "right" : "bottom"} align={sidebarCollapsed ? "start" : "end"} className="w-64">
            <DropdownMenuItem onSelect={later(openAddContact)}><UserRoundPlus />Add contact</DropdownMenuItem>
            {!PEER_ONLY && <><DropdownMenuItem onSelect={later(newGroup)}><Users />Create group chat</DropdownMenuItem>
            <DropdownMenuItem asChild><Link href="/chat/communities"><Hash />Create or join a community</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link href={conversationHref(identity.publicKey)}><Bookmark />Message yourself</Link></DropdownMenuItem></>}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={later(invite)}><QrCode />Invite a friend</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <h2 className="inbox-title">{conversationView === "archived" ? "Archived" : "Chats"}{totalUnread > 0 && <span className="sr-only"> · {totalUnread} unread</span>}</h2>
      <div className="inbox-body">
        {(error || messaging.error) && <p role="alert" data-sync={!error || undefined} className="inbox-note text-destructive">{error || messaging.error}</p>}
        {notice && <p role="status" className="inbox-note">{notice}</p>}
        <p role="status" className="sr-only">{term && searchFor ? `${foundConversations.length} ${foundConversations.length === 1 ? "chat" : "chats"} and ${foundMessages.length} ${foundMessages.length === 1 ? "message" : "messages"} found` : ""}</p>
        {term ? <nav aria-label="Search results" onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.target instanceof Element && event.target.closest("a")) setQuery("") }}>
          {foundConversations.length > 0 && <><h3 className="inbox-heading">Chats</h3>{list(foundConversations)}</>}
          <h3 className="inbox-heading">Messages</h3>
          <MessageResults query={searchFor} results={foundMessages} owner={identity.publicKey} conversations={conversations} communities={joinedCommunities} displayName={displayName} onOpen={() => setQuery("")} />
        </nav> : conversationView === "archived" ? <>
          <div className="inbox-subhead"><button type="button" className="thread-action inbox-action" aria-label="Inbox" title="Back to inbox" onClick={() => show("inbox")}><ArrowLeft /></button><h3>Archived</h3></div>
          <p className="inbox-note">{archivedConversations.length ? "Hidden from your inbox. Messages stay saved until you delete the chat." : "No archived chats. Open a chat’s options and choose Archive chat to hide it here."}</p>
          <nav aria-label="Archived conversations">{list(archivedConversations)}</nav>
        </> : <>
          {requests.length > 0 && <button type="button" className="inbox-line text-foreground" onClick={showRequests}><MessageText /><span>{requests.length === 1 ? "1 message request" : `${requests.length} message requests`}</span><ChevronRight /></button>}
          <nav aria-label="Conversations">
            {!ready && <p role="status" className="inbox-note">Loading conversations…</p>}
            {ready && inboxConversations.length === 0 && <div className="inbox-empty">
              <p>No chats yet</p>
              <p>{archivedConversations.length ? "Open Archived to restore a conversation." : "People you add will show up here."}</p>
              <div className="md:hidden">
                <Button onClick={openAddContact}><UserRoundPlus />Add contact</Button>
                <Button variant="secondary" onClick={invite}><QrCode />Invite a friend</Button>
                {!PEER_ONLY && <Button asChild variant="ghost"><Link href={conversationHref(identity.publicKey)}><Bookmark />Message yourself</Link></Button>}
              </div>
            </div>}
            {list(inboxConversations)}
          </nav>
          {archivedConversations.length > 0 && <button type="button" data-archived="" className="inbox-line" onClick={() => show("archived")}><Archive /><span>Archived</span><ChevronRight /></button>}
        </>}
      </div>
      <div className="inbox-rail">
        {status === "offline" && <button type="button" className="thread-action inbox-action text-destructive" aria-label="Reconnect inbox" title="Offline. Reconnect inbox" onClick={reconnect}><RefreshCw /></button>}
        {requests.length > 0 && <button type="button" className="thread-action inbox-action" aria-label={`${requests.length} message requests`} title="Message requests" onClick={showRequests}><MessageText /><span aria-hidden="true" className="count-badge">{requests.length > 99 ? "99+" : requests.length}</span></button>}
        {conversationView === "archived" && <button type="button" className="thread-action inbox-action" aria-label="Inbox" title="Back to inbox" onClick={() => show("inbox")}><ArrowLeft /></button>}
        <nav aria-label={conversationView === "archived" ? "Archived conversations" : "Conversations"}>{list(visibleConversations, true)}</nav>
        {conversationView === "inbox" && archivedConversations.length > 0 && <button type="button" className="thread-action inbox-action" data-archived="" aria-label="Archived" title="Archived" onClick={() => show("archived")}><Archive /></button>}
        {(error || messaging.error) && <button type="button" className="thread-action inbox-action text-destructive" aria-label={`Show inbox error: ${error || messaging.error}`} title={error || messaging.error || undefined} onClick={() => changeSidebar(false)}><CircleAlert /></button>}
      </div>
      <div className="inbox-account">
        <AccountMenu identity={identity} name={nickname || messaging.profile.values.displayName || ""} status={status} copied={copied} onCopy={() => void copy(identity.publicKey)} onInvite={invite} onProfile={() => setProfileOpen(true)} onSettings={() => { setSettingsError(""); setSettingsOpen(true) }} onPlugins={() => setPluginsOpen(true)} />
        <button type="button" className="thread-action inbox-action inbox-toggle" title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => changeSidebar(!sidebarCollapsed)}><PanelLeft /></button>
      </div>
    </aside>
    <main className={`chat-main ${inConversation ? "" : "max-md:hidden"}`}>
      <InboxContext.Provider value={{ count: inboxConversations.length, unread: totalUnread, addContact: openAddContact, invite, search: openSearch, shortcut }}>
        {children}
      </InboxContext.Provider>
    </main>

    <Dialog open={addOpen} onOpenChange={setAddOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Add a contact</DialogTitle><DialogDescription>Scan your friend's QR code or paste their public address or invite link. Review it, then choose Add contact.</DialogDescription></DialogHeader><form onSubmit={event => void addContact(event)} className="space-y-4">
      <QrScanner disabled={adding || !addOpen} onScan={address => { setNewPub(address); setAddError("") }} />
      <div className="space-y-2"><Label htmlFor="contact-address">Address or invite link</Label><Input id="contact-address" placeholder="Scan a QR code or paste their address" value={newPub} onChange={event => { setNewPub(event.target.value); setAddError("") }} required maxLength={2048} spellCheck={false} autoComplete="off" /></div><div className="space-y-2"><Label htmlFor="contact-name">Name <span className="text-muted-foreground">(optional)</span></Label><Input id="contact-name" placeholder="How you know them" value={newAlias} onChange={event => setNewAlias(event.target.value)} maxLength={60} /></div>
      {!PEER_ONLY && messaging.canPairByCode && <label className="check">
        <input type="checkbox" disabled={adding} checked={pairOnAdd} onChange={event => setPairOnAdd(event.target.checked)} />
        Pair by code. Send directly when both devices are online.
      </label>}
      {!PEER_ONLY && !pairOnAdd && <ProfileSharingFields owner={identity.publicKey} values={messaging.profile.values} selected={addSharing} onChange={setAddSharing} disabled={adding} />}{addError && <p role="alert" className="text-sm text-destructive">{addError}</p>}<DialogFooter><Button type="button" variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button><Button type="submit" disabled={!newPub.trim() || adding}>{adding ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Add contact</Button></DialogFooter></form></DialogContent></Dialog>

    <Dialog open={groupOpen} onOpenChange={open => { if (!creating) setGroupOpen(open) }}><DialogContent className="dialog-group max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Create a group chat</DialogTitle><DialogDescription>Choose a name and the people to invite. You will be the group admin.</DialogDescription></DialogHeader><form onSubmit={event => void createGroup(event)} className="space-y-4"><div className="space-y-2"><Label htmlFor="group-name">Group name</Label><Input id="group-name" placeholder="Study group, weekend plans…" value={groupName} onChange={event => setGroupName(event.target.value)} maxLength={80} required /></div><fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Add members <span className="font-normal text-muted-foreground">({groupMembers.length} selected)</span></legend><div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border p-2">{contacts.filter(contact => !preferences.blocked.includes(contact.pub)).map(contact => <label key={contact.pub} className="flex cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-accent"><input type="checkbox" className="size-4 accent-primary" checked={groupMembers.includes(contact.pub)} onChange={event => setGroupMembers(current => event.target.checked ? [...current, contact.pub] : current.filter(pub => pub !== contact.pub))} /><IdentityIcon pubKey={contact.pub} name={contact.alias} size={36} /><span className="min-w-0"><span className="block truncate text-sm">{contact.alias || shortAddress(contact.pub)}</span><span className="block font-mono text-[10px] text-muted-foreground">{shortAddress(contact.pub)}</span></span></label>)}{contacts.filter(contact => !preferences.blocked.includes(contact.pub)).length === 0 && <p className="p-3 text-sm text-muted-foreground">Add a contact first to invite them to a group.</p>}</div></fieldset>{groupError && <p role="alert" className="text-sm text-destructive">{groupError}</p>}<DialogFooter><Button type="button" variant="outline" disabled={creating} onClick={() => setGroupOpen(false)}>Cancel</Button><Button type="submit" disabled={creating || !groupName.trim() || groupMembers.length === 0}>{creating ? <Loader2 className="size-4 animate-spin" /> : <Users className="size-4" />} Create group</Button></DialogFooter></form></DialogContent></Dialog>

    <Dialog open={shareOpen} onOpenChange={setShareOpen}><DialogContent className="dialog-invite max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Invite a friend</DialogTitle><DialogDescription>{"Ask your friend to scan this code in Serotine or send them your " + (PEER_ONLY ? "public address." : "invite link.")}</DialogDescription></DialogHeader>
      <QrCodeCard value={identity.publicKey} title="Your address QR code" caption="Only your public address is shared." />
      <div className="space-y-2"><Label htmlFor="invite-link">{PEER_ONLY ? "Your public address" : "Your invite link"}</Label><div className="invite-field flex gap-2"><Input id="invite-link" readOnly value={inviteLink} onFocus={event => event.target.select()} className="font-mono text-xs" /><Button aria-label={PEER_ONLY ? "Copy public address" : "Copy invite link"} onClick={() => void copy(inviteLink)}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}</Button></div><p aria-live="polite" className="min-h-4 text-xs text-primary">{copied ? "Copied to clipboard" : ""}</p></div><details className="text-xs text-muted-foreground"><summary className="cursor-pointer">View full public address</summary><p className="mt-2 select-all break-all rounded-lg bg-muted p-3 font-mono leading-relaxed text-muted-foreground">{identity.publicKey}</p></details></DialogContent></Dialog>

    <Dialog open={requestsOpen} onOpenChange={setRequestsOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Message requests</DialogTitle><DialogDescription>Accept a request to start talking. Blocking stops messages from that sender.</DialogDescription></DialogHeader>{requestError && <p role="alert" className="text-sm text-destructive">{requestError}</p>}{requests.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No pending requests.</p>}<div className="request-list">{requests.map(request => {
      const group = request.kind === "group", named = request.name !== shortAddress(request.id)
      return <article key={request.id}>
        <header>{group ? <GroupAvatar members={request.members.filter(pub => pub !== identity.publicKey)} displayName={displayName} size={48} /> : <IdentityIcon pubKey={request.id} name={request.name} size={48} />}<div><h3>{request.name}</h3>{group ? <p>Group invitation · {request.invitation?.memberCount ?? request.members.length} members · From {shortAddress(request.invitation?.invitation.admin ?? request.group?.admin ?? "")}</p> : <p>{named ? shortAddress(request.id) : "Not in your contacts"}</p>}</div></header>
        <p className="request-words line-clamp-4" dir="auto">{spokenPreview(request.lastMessage, displayName)}</p>
        {!group && <details><summary>Choose what this person can see<ChevronDown /></summary><ProfileSharingFields owner={identity.publicKey} values={messaging.profile.values} selected={acceptSharing[request.id] || []} onChange={fields => setAcceptSharing(current => ({ ...current, [request.id]: fields }))} disabled={busyRequest !== null} /></details>}
        <footer><Button variant="secondary" disabled={busyRequest !== null} onClick={() => void requestAction(request, false)}>{request.invitation ? "Decline" : group ? "Block sender" : "Block"}</Button><Button disabled={busyRequest !== null || request.invitationStatus === "joining"} onClick={() => void requestAction(request, true)}>{busyRequest === request.id && <Loader2 className="size-4 animate-spin" />}{request.invitationStatus === "joining" ? "Joining…" : "Accept"}</Button></footer>
      </article>
    })}</div></DialogContent></Dialog>

    {profileOpen && <ProfileEditor key={identity.publicKey} onClose={() => setProfileOpen(false)} />}
    <PluginSettings open={pluginsOpen} onOpenChange={setPluginsOpen} />
    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Notifications and privacy</DialogTitle><DialogDescription>Choose what Serotine shares and who can contact you.</DialogDescription></DialogHeader><div className="settings-list space-y-5"><LocalNicknameSetting key={`nickname-${identity.publicKey}`} owner={identity.publicKey} /><Button variant="outline" onClick={() => { setSettingsOpen(false); setProfileOpen(true) }}><UserRound className="size-4" />Edit profile</Button><section className="space-y-2 border-t border-border pt-4"><h3 className="text-sm font-medium">Optional features</h3><p className="text-sm text-muted-foreground">Manage Private Chat, AI Summary, and their permissions.</p><Button variant="outline" onClick={() => { setSettingsOpen(false); setPluginsOpen(true) }}><Puzzle className="size-4" />Manage plugins</Button></section><section className="space-y-2 border-t border-border pt-4"><h3 className="text-sm font-medium">Browser notifications</h3><p className="text-sm text-muted-foreground">{permission === "granted" ? "Notifications are enabled. Mute a chat or choose mentions only from its conversation menu." : permission === "unsupported" ? "Notifications are unavailable in this browser." : permission === "denied" ? "Notifications are blocked. Allow them in this site's browser settings to turn them on." : "Get notified of new messages while Serotine is open."}</p>{permission !== "granted" && permission !== "unsupported" && permission !== "denied" && <Button size="sm" onClick={() => void requestNotifications()}><Bell className="size-4" /> Enable notifications</Button>}</section><WakeBridgeSettings key={`wake-${identity.publicKey}`} /><label className="flex items-start gap-3 border-t border-border pt-4"><input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={preferences.readReceipts} onChange={event => { void messaging.setReadReceipts(event.target.checked).catch(cause => setSettingsError(errorMessage(cause))) }} /><span><span className="block text-sm font-medium">Send read receipts</span><span className="mt-1 block text-sm text-muted-foreground">Let people know when you have opened their messages.</span></span></label><section className="space-y-3 border-t border-border pt-4"><h3 className="text-sm font-medium">Blocked contacts</h3>{preferences.blocked.length === 0 ? <p className="text-sm text-muted-foreground">No blocked contacts.</p> : preferences.blocked.map(pub => <div key={pub} className="flex items-center gap-3"><IdentityIcon pubKey={pub} size={28} /><span className="min-w-0 flex-1 truncate text-sm">{contacts.find(contact => contact.pub === pub)?.alias || messaging.getProfile(pub).displayName || shortAddress(pub)}</span><Button size="sm" variant="outline" onClick={() => { void messaging.blockContact(pub, false).catch(cause => setSettingsError(errorMessage(cause))) }}>Unblock</Button></div>)}</section>{settingsError && <p role="alert" className="text-sm text-destructive">{settingsError}</p>}</div></DialogContent></Dialog>

    <Dialog open={!!editing} onOpenChange={open => { if (!open) setEditing(null) }}><DialogContent><DialogHeader><DialogTitle>Rename contact</DialogTitle><DialogDescription>This name is only shown to you. Their address stays the same.</DialogDescription></DialogHeader><form onSubmit={renameContact} className="space-y-4"><Label htmlFor="edit-contact-name">Contact name</Label><Input id="edit-contact-name" value={editAlias} onChange={event => setEditAlias(event.target.value)} maxLength={60} placeholder="How you know them" />{editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}<DialogFooter><Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button><Button type="submit">Save name</Button></DialogFooter></form></DialogContent></Dialog>
    <Dialog open={!!remove} onOpenChange={open => { if (!open) setRemove(null) }}><DialogContent><DialogHeader><DialogTitle>Remove this contact?</DialogTitle><DialogDescription>This removes {remove?.alias || "the contact"} and ends server retention for this direct relationship. Already downloaded history stays on both devices. Both people must add or accept the contact again before new relay messages can be retained.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setRemove(null)}>Cancel</Button><Button variant="destructive" onClick={async () => { if (!remove) return; try { await messaging.removeFriend(remove.pub); setNotice("Contact removed. Server retention ended; downloaded history remains on this device."); setRemove(null) } catch (cause) { setError(errorMessage(cause)) } }}>Remove contact</Button></DialogFooter></DialogContent></Dialog>
  </div>
}
