"use client"

import Link from "next/link"
import { appLinkOrigin, getNativeBridge } from "@/native/shared/bridge"
import { usePathname, useRouter } from "next/navigation"
import { useEffect, useMemo, useRef, useState } from "react"
import { Plus, Bookmark, ListFilter, Copy, Check, Loader2, Search, Pencil, Users, QrCode, Archive, UserRound, Settings2, Bell, Ban, Trash2, Inbox, RefreshCw, PanelLeftClose, PanelLeftOpen, CircleAlert, Hash, Puzzle } from "lucide-react"
import { InboxContext } from "@/components/chat/inbox-context"
import { clearTabUnread, setTabUnread } from "@/components/chat/tab-indicator"
import { AppLogo } from "@/components/ui/app-logo"
import { ActivityList } from "@/components/ui/activity-list"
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
import { useLocalNickname } from "@/hooks/use-local-nickname"
import { AccountTools } from "@/components/account-tools"
import { PluginSettings } from "@/components/chat/plugin-settings"
import { ModeToggle } from "@/components/mode-toggle"
import { CommunityInboxActions, CommunityRow, ConversationRow, messagePreview } from "@/components/conversation-sidebar"
import { ConversationActions } from "@/components/conversation-actions"
import { QrCodeCard } from "@/components/qr-code"
import { QrScanner } from "@/components/qr-scanner"
import { loadContacts, saveContacts, shortAddress, type Contact } from "@/lib/identity"
import { parseContactCode } from "@/lib/contact-code"
import type { ConversationRecord } from "@/lib/messaging-types"
import type { CommunityRecord } from "@/lib/community-types"
import { requestMessagingNotifications } from "@/lib/message-notifications"
import { communityHref, conversationFromPathname, conversationHref } from "@/lib/conversation-route"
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
  const [newPub, setNewPub] = useState("")
  const [newAlias, setNewAlias] = useState("")
  const [adding, setAdding] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  const [addError, setAddError] = useState("")
  const [filter, setFilter] = useState("")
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
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  const [shareOpen, setShareOpen] = useState(false)
  const [inviteLink, setInviteLink] = useState("")
  const [copied, setCopied] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [addSharing, setAddSharing] = useState<ProfileField[]>([])
  const [acceptSharing, setAcceptSharing] = useState<Record<string, ProfileField[]>>({})
  useEffect(() => { if (addOpen) setAddSharing([]) }, [addOpen])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [settingsError, setSettingsError] = useState("")
  const [requestsOpen, setRequestsOpen] = useState(false)
  const [requestError, setRequestError] = useState("")
  const [busyRequest, setBusyRequest] = useState<string | null>(null)
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default")
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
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
    setInviteLink(`${appLinkOrigin()}/chat#invite=${identity.publicKey}`)
    const readInvite = () => {
      const hashAddress = new URLSearchParams(window.location.hash.slice(1)).get("invite")
      let address = hashAddress
      try {
        address ||= sessionStorage.getItem("serotine_pending_invite")
        sessionStorage.removeItem("serotine_pending_invite")
      } catch { /* Direct invitations also work when session storage is unavailable. */ }
      if (!address) return
      setNewPub(address.slice(0, 150)); setNewAlias(""); setAddError(""); setAddOpen(true)
      // An invitation only opens the form; adding a contact always requires a click.
      if (hashAddress) window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`)
    }
    readInvite()
    window.addEventListener("hashchange", readInvite)
    return () => window.removeEventListener("hashchange", readInvite)
  }, [identity, pathname, router])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault(); setSearchOpen(true)
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  const listedConversations = useMemo(() => sortByRecentActivity(conversations.filter(item => item.kind !== "self" && (item.archived || (!item.blocked && !item.request))), navigationPreferences), [conversations, navigationPreferences])
  const joinedCommunities = useMemo(() => communityContext.model.communities.filter(item => item.joined && !item.deleted), [communityContext.model.communities])
  const allConversations = sortByRecentActivity<InboxEntry>([...listedConversations, ...joinedCommunities.map(item => ({ ...item, kind: "community" as const, archived: preferences.archived.includes(item.id) }))], navigationPreferences)
  const archivedConversations = allConversations.filter(item => item.archived)
  const inboxConversations = allConversations.filter(item => !item.archived)
  const visibleConversations = conversationView === "archived" ? archivedConversations : inboxConversations
  const filteredConversations = visibleConversations.filter(item => `${item.name} ${item.id}`.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()))
  const selfConversation = conversations.find(item => item.kind === "self")
  const totalUnread = inboxConversations.reduce((count, item) => count + item.unreadCount, 0)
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
  const searchResults = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase()
    if (!query) return []
    const allowed = new Set(conversations.filter(item => !item.blocked && !item.request).map(item => item.id))
    const allowedCommunityChannels = new Map(joinedCommunities.map(item => [item.id, new Set(item.channels.map(channel => channel.id))]))
    const communityMessages = communityContext.model.messages.filter(message => !message.hidden && allowedCommunityChannels.get(message.conversationId)?.has(message.channelId))
    return [...messages.filter(message => allowed.has(message.conversationId)), ...communityMessages].filter(message => !message.private && [message.content, message.attachment?.name, message.poll?.question, ...(message.poll?.options || [])].filter(Boolean).join(" ").toLocaleLowerCase().includes(query)).sort((a, b) => b.timestamp - a.timestamp)
  }, [searchQuery, messages, conversations, joinedCommunities, communityContext.model.messages])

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
      if (pub !== identity.publicKey) {
        const current = loadContacts(identity.publicKey)
        if (!current.some(contact => contact.pub === pub)) saveContacts(identity.publicKey, [...current, { pub, alias: newAlias.trim().slice(0, 60) }])
        await messaging.acceptRequest(pub)
        await messaging.setProfileSharing(pub, addSharing)
      }
      setNewPub(""); setNewAlias(""); setAddOpen(false); setFilter(""); setConversationView("inbox"); router.push(conversationHref(pub))
    } catch (cause) { setAddError(errorMessage(cause)) }
    finally { setAdding(false) }
  }
  const createGroup = async (event: React.FormEvent) => {
    event.preventDefault()
    if (creating) return
    setCreating(true); setGroupError("")
    try {
      const id = await messaging.createGroup(groupName.trim(), groupMembers)
      setGroupOpen(false); setGroupName(""); setGroupMembers([]); setFilter(""); setConversationView("inbox"); router.push(conversationHref(id))
    } catch (cause) { setGroupError(errorMessage(cause)) }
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
  const showFilter = visibleConversations.length > 3 || !!filter
  const openAddContact = () => { setAddError(""); setAddOpen(true) }
  const invite = () => { setCopied(false); setShareOpen(true) }
  const newGroup = () => { setGroupError(""); setGroupOpen(true) }
  return <div className="chat-shell flex min-h-0 overflow-hidden bg-background text-foreground">
    <aside id="serotine-sidebar" aria-label="Inbox" data-collapsed={sidebarCollapsed} className={`${inConversation ? "hidden md:flex" : "flex"} min-h-0 min-w-0 w-full flex-col overflow-hidden border-r border-sidebar-border bg-card text-sidebar-foreground transition-[width] duration-200 ease-out motion-reduce:transition-none md:shrink-0 ${sidebarCollapsed ? "md:w-16" : "md:w-[18.5rem] lg:w-[20rem] xl:w-[21rem]"}`}>
      <div className={`flex h-17 shrink-0 items-center gap-0.5 px-4 ${sidebarCollapsed ? "md:justify-center md:px-2" : ""}`}>
        <Link href="/chat" aria-label="Serotine inbox" className={`flex min-h-11 min-w-0 flex-1 items-center rounded-lg focus-visible:outline-2 focus-visible:outline-ring ${sidebarCollapsed ? "md:hidden" : ""}`}><AppLogo /></Link>
        <Button variant="ghost" size="icon" className={`size-11 text-muted-foreground md:size-9 ${sidebarCollapsed ? "md:hidden" : ""}`} aria-label="Invite a friend" title="Invite a friend" onClick={invite}><QrCode className="size-[18px]" /></Button>
        <Button variant="ghost" size="icon" className="hidden size-9 text-muted-foreground md:inline-flex" title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => changeSidebar(!sidebarCollapsed)}>
          {sidebarCollapsed ? <PanelLeftOpen className="size-[18px]" /> : <PanelLeftClose className="size-[18px]" />}
        </Button>
      </div>
      <div className={`flex items-center gap-1.5 px-3 pb-1 ${sidebarCollapsed ? "md:hidden" : ""}`}>
        {showFilter && <div className="relative min-w-0 flex-1">
          <ListFilter className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Filter conversations" placeholder="Filter conversations" value={filter} onChange={event => setFilter(event.target.value)} className="h-11 border-transparent bg-sidebar/70 pl-9 text-sm shadow-none md:h-10" />
        </div>}
        <Button variant={showFilter ? "ghost" : "secondary"} aria-label="Search all messages" title="Search all messages (Ctrl ⇧ F)" className={`h-11 gap-2 text-[13px] text-muted-foreground shadow-none md:h-10 ${showFilter ? "w-11 md:w-10" : "w-full justify-start bg-sidebar/70 px-3 hover:bg-sidebar"}`} onClick={() => setSearchOpen(true)}>
          <Search className="size-[17px]" />
          {!showFilter && <>Search all messages<kbd className="ml-auto hidden font-sans text-xs lg:inline">Ctrl ⇧ F</kbd></>}
        </Button>
      </div>
      <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain ${sidebarCollapsed ? "md:hidden" : ""}`}>
        <div className="px-3 pt-1">
          {selfConversation?.lastMessage
            ? <ConversationRow conversation={selfConversation} selected={selectedConversation === identity.publicKey} owner={identity.publicKey} displayName={displayName} />
            : <Link href={conversationHref(identity.publicKey)} aria-current={selectedConversation === identity.publicKey ? "page" : undefined} className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-sm font-medium hover:bg-sidebar-accent/40 aria-[current=page]:bg-sidebar-accent/60"><Bookmark className="size-[17px] text-primary" /> Message yourself</Link>}
        </div>
        <div className="mx-3 mt-2 mb-2 flex items-center justify-between gap-1 border-b border-sidebar-border/70">
          <h2 className="sr-only">Chats{totalUnread > 0 ? ` · ${totalUnread} unread` : ""}</h2>
          <div className="flex min-w-0 gap-2 sm:gap-3" role="group" aria-label="Conversation view">
            <button type="button" aria-pressed={conversationView === "inbox"} title={`${inboxConversations.length} conversations${totalUnread ? ` · ${totalUnread} unread` : ""}`} onClick={() => { setConversationView("inbox"); setFilter(""); setNotice("") }} className="inbox-tab">Inbox
              {totalUnread > 0 && <span className="inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground">{totalUnread > 99 ? "99+" : totalUnread}<span className="sr-only"> unread</span></span>}
            </button>
            <button type="button" aria-pressed={conversationView === "archived"} title={`${archivedConversations.length} archived conversations`} onClick={() => { setConversationView("archived"); setFilter(""); setNotice("") }} className="inbox-tab">Archived</button>
          </div>
          <div className="flex shrink-0 items-center">
            <Button asChild size="icon" variant="ghost" className="size-11 text-muted-foreground md:size-9"><Link href="/chat/communities" aria-label="Create or join a community" title="Create or join a community"><Hash className="size-[17px]" /></Link></Button>
            <Button size="icon" variant="ghost" className="size-11 text-muted-foreground md:size-9" aria-label="Create group chat" title="Create group chat" onClick={newGroup}><Users className="size-[17px]" /></Button>
            <Button size="icon" className="size-11 rounded-full border-5 border-card bg-clip-padding shadow-none md:size-9 md:border-3" aria-label="Add contact" title="Add contact" onClick={openAddContact}><Plus className="size-[18px]" /></Button>
          </div>
        </div>
        {conversationView === "archived" && <p className="mx-5 mb-3 text-xs leading-relaxed text-muted-foreground">Hidden from your inbox. Messages stay saved until you delete the chat.</p>}
        {conversationView === "inbox" && requests.length > 0 && <button type="button" onClick={() => { setRequestError(""); setRequestsOpen(true) }} className="mx-4 mb-3 flex w-[calc(100%-2rem)] items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 px-3 py-3 text-left text-sm text-primary"><Inbox className="size-4" /><span className="flex-1">Message requests</span><span className="rounded-full bg-primary/15 px-2 py-0.5 text-xs">{requests.length}</span></button>}
        {(error || messaging.error) && <p role="alert" className="mx-5 mb-4 break-words text-sm leading-relaxed text-destructive">{error || messaging.error}</p>}
        {notice && <p role="status" className="mx-5 mb-4 text-sm text-primary">{notice}</p>}
        <nav className="space-y-0.5 px-3 pb-2" aria-label={conversationView === "archived" ? "Archived conversations" : "Conversations"}>
          {!ready && <p role="status" className="px-4 py-6 text-sm text-muted-foreground">Loading conversations…</p>}
          {ready && conversationView === "inbox" && inboxConversations.length === 0 && <div className="px-2 py-9 text-center">
            <Inbox className="mx-auto mb-3 size-6 text-muted-foreground" strokeWidth={1.6} />
            <p className="text-sm font-medium">No chats yet</p>
            <p className="mt-1 text-[13px] leading-relaxed text-balance text-muted-foreground">{archivedConversations.length ? "Open Archived to restore a conversation." : "New conversations will appear here."}</p>
            <div className="mt-4 flex flex-wrap justify-center gap-2 md:hidden">
              <Button className="h-11" onClick={openAddContact}><Plus /> Add a friend</Button>
              <Button className="h-11" variant="outline" onClick={invite}><QrCode /> Share QR</Button>
            </div>
          </div>}
          {ready && conversationView === "archived" && archivedConversations.length === 0 && <div className="px-2 py-6 text-left"><Archive className="mb-4 size-6 text-primary" /><p className="text-sm text-muted-foreground">No archived chats.</p><p className="mt-2 text-xs leading-6 text-muted-foreground">Open a chat’s options and choose Archive chat to hide it here.</p></div>}
          {visibleConversations.length > 0 && filteredConversations.length === 0 && <p role="status" className="px-2 py-6 text-left text-sm text-muted-foreground">No conversations match your filter.</p>}
          <ActivityList items={filteredConversations} scope={`${identity.publicKey}:${conversationView}:${filter}`} className="space-y-1">{conversation => {
            if (conversation.kind === "community") return <CommunityRow key={conversation.id} community={conversation} archived={conversation.archived} selected={selectedCommunity === conversation.id} owner={identity.publicKey} displayName={displayName} actions={<CommunityInboxActions community={conversation} archived={conversation.archived} selected={selectedCommunity === conversation.id} onError={setError} onNotice={setNotice} />} />
            const contact = contacts.find(item => item.pub === conversation.id)
            return <ConversationRow key={conversation.id} conversation={conversation} selected={selectedConversation === conversation.id} owner={identity.publicKey} displayName={displayName} actions={<ConversationActions conversation={conversation} onError={setError} onNotice={setNotice}>{conversation.kind === "direct" && <>{contact ? <DropdownMenuItem onSelect={() => { setEditing(contact); setEditAlias(contact.alias); setEditError("") }}><Pencil /> Rename contact</DropdownMenuItem> : <DropdownMenuItem onSelect={() => { setNewPub(conversation.id); setNewAlias(""); setAddError(""); setAddOpen(true) }}><Plus /> Add to contacts</DropdownMenuItem>}<DropdownMenuItem onSelect={() => void copy(conversation.id)}><Copy /> Copy address</DropdownMenuItem><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => { void messaging.blockContact(conversation.id).catch(cause => setError(errorMessage(cause))) }}><Ban /> Block messages</DropdownMenuItem>{contact && <DropdownMenuItem variant="destructive" onSelect={() => setRemove(contact)}><Trash2 /> Remove contact</DropdownMenuItem>}</>}</ConversationActions>} />
          }}</ActivityList>
        </nav>
      </div>
      <div className={`${sidebarCollapsed ? "hidden md:flex" : "hidden"} min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto overflow-x-hidden overscroll-contain px-2 py-2`}>
        <Button variant="ghost" size="icon" className="size-11 text-muted-foreground" aria-label="Search all messages" title="Search all messages" onClick={() => setSearchOpen(true)}><Search className="size-[18px]" /></Button>
        <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="size-11 text-muted-foreground" aria-label="Start a chat" title="Start a chat"><Plus className="size-[18px]" /></Button></DropdownMenuTrigger><DropdownMenuContent side="right" align="start">
          <DropdownMenuItem onSelect={openAddContact}><Plus />Add contact</DropdownMenuItem>
          <DropdownMenuItem onSelect={newGroup}><Users />Create group chat</DropdownMenuItem>
          <DropdownMenuItem asChild><Link href="/chat/communities"><Hash />Create or join a community</Link></DropdownMenuItem>
          <DropdownMenuItem onSelect={invite}><QrCode />Invite a friend</DropdownMenuItem>
        </DropdownMenuContent></DropdownMenu>
        <Button variant="ghost" size="icon" className={`size-11 ${conversationView === "archived" ? "bg-primary/10 text-primary" : "text-muted-foreground"}`} aria-label={conversationView === "archived" ? "Show inbox" : "Show archived chats"} title={conversationView === "archived" ? "Show inbox" : "Show archived chats"} onClick={() => { setConversationView(current => current === "archived" ? "inbox" : "archived"); setFilter(""); setNotice("") }}>{conversationView === "archived" ? <Inbox className="size-[18px]" /> : <Archive className="size-[18px]" />}</Button>
        {requests.length > 0 && <Button variant="ghost" size="icon" className="relative size-11 text-primary" aria-label={`${requests.length} message requests`} title="Message requests" onClick={() => { setRequestError(""); setRequestsOpen(true) }}><Inbox className="size-[18px]" /><span aria-hidden="true" className="absolute right-0 top-0 rounded-full bg-primary px-1 text-[11px] leading-4 text-primary-foreground">{requests.length > 99 ? "99+" : requests.length}</span></Button>}
        <div className="my-1 h-px w-7 shrink-0 bg-border" />
        {selfConversation ? <ConversationRow collapsed conversation={selfConversation} selected={selectedConversation === identity.publicKey} owner={identity.publicKey} displayName={displayName} /> : <Link href={conversationHref(identity.publicKey)} title="Message yourself" aria-label="Message yourself" className="flex size-11 shrink-0 items-center justify-center rounded-lg text-primary hover:bg-sidebar-accent/45 focus-visible:outline-2 focus-visible:outline-ring"><UserRound className="size-[18px]" /></Link>}
        <nav aria-label={conversationView === "archived" ? "Archived conversations" : "Conversations"} className="flex flex-col items-center gap-1 pt-1">
          <ActivityList items={visibleConversations} scope={`${identity.publicKey}:${conversationView}:compact`} className="space-y-1">{conversation => conversation.kind === "community" ? <CommunityRow collapsed community={conversation} archived={conversation.archived} selected={selectedCommunity === conversation.id} owner={identity.publicKey} displayName={displayName} /> : <ConversationRow collapsed conversation={conversation} selected={selectedConversation === conversation.id} owner={identity.publicKey} displayName={displayName} />}</ActivityList>
        </nav>
        {(error || messaging.error) && <Button variant="ghost" size="icon" className="size-11 text-destructive" aria-label={`Show inbox error: ${error || messaging.error}`} title={error || messaging.error || undefined} onClick={() => changeSidebar(false)}><CircleAlert className="size-[18px]" /></Button>}
      </div>
      <div className={`chat-bottom shrink-0 border-t border-sidebar-border/70 px-3 pt-2 text-muted-foreground ${sidebarCollapsed ? "md:px-2" : ""}`}>
        <button type="button" onClick={() => void copy(identity.publicKey)} title={`My identity · ${shortAddress(identity.publicKey)} · Copy public address`} aria-label="Copy your public address" className={`mb-1 flex min-h-10 w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-sidebar/75 focus-visible:outline-2 focus-visible:outline-ring ${sidebarCollapsed ? "md:justify-center md:px-0" : ""}`}>
          {copied ? <Check className="m-1 size-5 shrink-0 text-primary" /> : <IdentityIcon pubKey={identity.publicKey} name={nickname || undefined} size={34} />}
          <span className={`min-w-0 ${sidebarCollapsed ? "md:hidden" : ""}`}><span className="block truncate text-sm font-semibold text-foreground">{nickname || "Your identity"}</span><span className="block truncate font-mono text-[11px] text-muted-foreground">{copied ? "Address copied" : shortAddress(identity.publicKey)}</span></span>
          <Copy className={`ml-auto mr-1 size-4 shrink-0 ${sidebarCollapsed ? "md:hidden" : ""}`} />
        </button>
        <div className={`flex items-center justify-between gap-1 ${sidebarCollapsed ? "md:flex-col" : ""}`}>
          <span className={`flex min-w-0 flex-1 items-center gap-1.5 pl-2 text-xs ${sidebarCollapsed ? "md:py-1 md:pl-0" : ""}`} role="status" title={status === "online" ? "Inbox connected" : status === "connecting" ? "Connecting inbox…" : "Inbox sync unavailable"}><span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${status === "online" ? "bg-primary" : status === "connecting" ? "animate-pulse bg-muted-foreground motion-reduce:animate-none" : "bg-muted-foreground"}`} /><span className={sidebarCollapsed ? "truncate md:sr-only" : "truncate"}>{status === "online" ? "Connected" : status === "connecting" ? "Connecting…" : "Offline"}</span></span>
          {status === "offline" && <Button variant="ghost" size="icon" className="size-11 md:size-8" aria-label="Reconnect inbox" title="Reconnect inbox" onClick={() => void messaging.sync().catch(cause => setError(errorMessage(cause)))}><RefreshCw className="size-3.5" /></Button>}
          <div className={`flex items-center [&>button]:size-11 md:[&>button]:size-9 ${sidebarCollapsed ? "md:flex-col" : ""}`}>
            <AccountTools identity={identity} />
            <ModeToggle />
            <Button variant="ghost" size="icon" aria-label="Notification and privacy settings" title="Notification and privacy settings" onClick={() => { setSettingsError(""); setSettingsOpen(true) }}><Settings2 className="size-4" /></Button>
          </div>
        </div>
      </div>
    </aside>
    <main className={`${inConversation ? "flex" : "hidden md:flex"} min-h-0 min-w-0 flex-1 flex-col`}>
      <InboxContext.Provider value={{ count: inboxConversations.length, unread: totalUnread, addContact: openAddContact, invite }}>
        {children}
      </InboxContext.Provider>
    </main>

    <Dialog open={addOpen} onOpenChange={setAddOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Add a contact</DialogTitle><DialogDescription>Scan your friend's QR code or paste their public address or invite link. Review it, then choose Add contact.</DialogDescription></DialogHeader><form onSubmit={event => void addContact(event)} className="space-y-4">
      <QrScanner disabled={adding || !addOpen} onScan={address => { setNewPub(address); setAddError("") }} />
      <div className="space-y-2"><Label htmlFor="contact-address">Address or invite link</Label><Input id="contact-address" placeholder="Scan a QR code or paste their address" value={newPub} onChange={event => setNewPub(event.target.value)} required maxLength={2048} spellCheck={false} autoComplete="off" /></div><div className="space-y-2"><Label htmlFor="contact-name">Name <span className="text-muted-foreground">(optional)</span></Label><Input id="contact-name" placeholder="How you know them" value={newAlias} onChange={event => setNewAlias(event.target.value)} maxLength={60} /></div><ProfileSharingFields owner={identity.publicKey} values={messaging.profile.values} selected={addSharing} onChange={setAddSharing} disabled={adding} />{addError && <p role="alert" className="text-sm text-destructive">{addError}</p>}<DialogFooter><Button type="button" variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button><Button type="submit" disabled={!newPub.trim() || adding}>{adding ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Add contact</Button></DialogFooter></form></DialogContent></Dialog>

    <Dialog open={groupOpen} onOpenChange={open => { if (!creating) setGroupOpen(open) }}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Create a group chat</DialogTitle><DialogDescription>Choose a name and the people to invite. You will be the group admin.</DialogDescription></DialogHeader><form onSubmit={event => void createGroup(event)} className="space-y-4"><div className="space-y-2"><Label htmlFor="group-name">Group name</Label><Input id="group-name" placeholder="Study group, weekend plans…" value={groupName} onChange={event => setGroupName(event.target.value)} maxLength={80} required /></div><fieldset className="space-y-2"><legend className="mb-2 text-sm font-medium">Add members <span className="font-normal text-muted-foreground">({groupMembers.length} selected)</span></legend><div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border p-2">{contacts.filter(contact => !preferences.blocked.includes(contact.pub)).map(contact => <label key={contact.pub} className="flex cursor-pointer items-center gap-3 rounded-lg p-2 hover:bg-accent"><input type="checkbox" className="size-4 accent-primary" checked={groupMembers.includes(contact.pub)} onChange={event => setGroupMembers(current => event.target.checked ? [...current, contact.pub] : current.filter(pub => pub !== contact.pub))} /><IdentityIcon pubKey={contact.pub} size={28} /><span className="min-w-0"><span className="block truncate text-sm">{contact.alias || shortAddress(contact.pub)}</span><span className="block font-mono text-[10px] text-muted-foreground">{shortAddress(contact.pub)}</span></span></label>)}{contacts.filter(contact => !preferences.blocked.includes(contact.pub)).length === 0 && <p className="p-3 text-sm text-muted-foreground">Add a contact first to invite them to a group.</p>}</div></fieldset>{groupError && <p role="alert" className="text-sm text-destructive">{groupError}</p>}<DialogFooter><Button type="button" variant="outline" disabled={creating} onClick={() => setGroupOpen(false)}>Cancel</Button><Button type="submit" disabled={creating || !groupName.trim() || groupMembers.length === 0}>{creating ? <Loader2 className="size-4 animate-spin" /> : <Users className="size-4" />} Create group</Button></DialogFooter></form></DialogContent></Dialog>

    <Dialog open={shareOpen} onOpenChange={setShareOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Invite a friend</DialogTitle><DialogDescription>Ask your friend to scan this code in Serotine or send them your invite link.</DialogDescription></DialogHeader>
      <QrCodeCard value={identity.publicKey} title="Your address QR code" caption="Only your public address is shared." />
      <div className="space-y-2"><Label htmlFor="invite-link">Your invite link</Label><div className="flex gap-2"><Input id="invite-link" readOnly value={inviteLink} onFocus={event => event.target.select()} className="font-mono text-xs" /><Button aria-label="Copy invite link" onClick={() => void copy(inviteLink)}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}</Button></div><p aria-live="polite" className="min-h-4 text-xs text-primary">{copied ? "Copied to clipboard" : ""}</p></div><details className="text-xs text-muted-foreground"><summary className="cursor-pointer">View full public address</summary><p className="mt-2 select-all break-all rounded-lg bg-muted p-3 font-mono leading-relaxed text-muted-foreground">{identity.publicKey}</p></details></DialogContent></Dialog>

    <Dialog open={searchOpen} onOpenChange={setSearchOpen}><DialogContent className="max-h-[90dvh] sm:max-w-2xl"><DialogHeader><DialogTitle>Search all messages</DialogTitle><DialogDescription>Find messages, links, filenames, and polls across chats and community channels.</DialogDescription></DialogHeader><div className="relative"><Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" /><Input autoFocus aria-label="Search messages, links, and files" placeholder="Search messages, links, and files" value={searchQuery} onChange={event => setSearchQuery(event.target.value)} className="pl-9" /></div><div className="max-h-[55dvh] space-y-2 overflow-y-auto" aria-live="polite">{!searchQuery.trim() ? <p className="py-8 text-center text-sm text-muted-foreground">Enter a word, phrase, or filename.</p> : searchResults.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No matching messages.</p> : <><p className="text-xs text-muted-foreground">{searchResults.length} result{searchResults.length === 1 ? "" : "s"}{searchResults.length > 100 ? " · showing the latest 100" : ""}</p>{searchResults.slice(0, 100).map(message => { const conversation = conversations.find(item => item.id === message.conversationId); const community = joinedCommunities.find(item => item.id === message.conversationId); const channelId = "channelId" in message && typeof message.channelId === "string" ? message.channelId : undefined; const channel = community?.channels.find(item => item.id === channelId); const href = community ? communityHref(community.id, channelId, message.id) : `${conversationHref(message.conversationId)}#message-${message.id}`; return <Link key={`${message.conversationId}:${message.id}`} href={href} onClick={() => setSearchOpen(false)} className="block rounded-lg border border-border p-3 hover:border-primary/40 hover:bg-muted"><span className="flex gap-3 text-xs"><span className="truncate font-medium text-primary">{conversation?.kind === "self" ? "Message yourself" : conversation?.name || (community ? `${community.name}${channel ? ` · #${channel.name}` : ""}` : shortAddress(message.conversationId))}</span><time className="ml-auto shrink-0 text-muted-foreground" dateTime={new Date(message.timestamp).toISOString()}>{new Date(message.timestamp).toLocaleDateString()}</time></span><p className="mt-2 line-clamp-3 break-words text-sm text-foreground">{messagePreview(message, displayName)}</p></Link> })}</>}</div></DialogContent></Dialog>

    <Dialog open={requestsOpen} onOpenChange={setRequestsOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Message requests</DialogTitle><DialogDescription>Accept a request to start talking. Blocking stops messages from that sender.</DialogDescription></DialogHeader>{requestError && <p role="alert" className="text-sm text-destructive">{requestError}</p>}{requests.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No pending requests.</p>}<div className="space-y-3">{requests.map(request => <div key={request.id} className="rounded-lg border border-border p-4"><div className="flex items-center gap-3">{request.kind === "group" ? <Users className="size-7 text-primary" /> : <IdentityIcon pubKey={request.id} size={32} />}<span className="min-w-0"><span className="block truncate text-sm font-medium">{request.name}</span><span className="block text-xs text-muted-foreground">{request.kind === "group" ? `Group invitation · ${request.invitation?.memberCount ?? request.members.length} members · From ${shortAddress(request.invitation?.invitation.admin ?? request.group?.admin ?? "")}` : shortAddress(request.id)}</span></span></div><p className="mt-3 line-clamp-3 break-words text-sm text-muted-foreground">{messagePreview(request.lastMessage, displayName)}</p>{request.kind === "direct" && <div className="mt-3"><ProfileSharingFields owner={identity.publicKey} values={messaging.profile.values} selected={acceptSharing[request.id] || []} onChange={fields => setAcceptSharing(current => ({ ...current, [request.id]: fields }))} disabled={busyRequest !== null} /></div>}<div className="mt-4 flex justify-end gap-2"><Button size="sm" variant="outline" disabled={busyRequest !== null} onClick={() => void requestAction(request, false)}><Ban className="size-3.5" />{request.invitation ? "Decline" : request.kind === "group" ? "Block sender" : "Block"}</Button><Button size="sm" disabled={busyRequest !== null || request.invitationStatus === "joining"} onClick={() => void requestAction(request, true)}>{busyRequest === request.id ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}{request.invitationStatus === "joining" ? "Joining…" : "Accept"}</Button></div></div>)}</div></DialogContent></Dialog>

    {profileOpen && <ProfileEditor key={identity.publicKey} onClose={() => setProfileOpen(false)} />}
    <PluginSettings open={pluginsOpen} onOpenChange={setPluginsOpen} />
    <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Notifications and privacy</DialogTitle><DialogDescription>Choose what Serotine shares and who can contact you.</DialogDescription></DialogHeader><div className="space-y-5"><LocalNicknameSetting key={identity.publicKey} owner={identity.publicKey} /><Button variant="outline" onClick={() => { setSettingsOpen(false); setProfileOpen(true) }}><UserRound className="size-4" />Edit profile</Button><section className="space-y-2 border-t border-border pt-4"><h3 className="text-sm font-medium">Optional features</h3><p className="text-sm text-muted-foreground">Manage Private Chat, AI Summary, and their permissions.</p><Button variant="outline" onClick={() => { setSettingsOpen(false); setPluginsOpen(true) }}><Puzzle className="size-4" />Manage plugins</Button></section><section className="space-y-2 border-t border-border pt-4"><h3 className="text-sm font-medium">Browser notifications</h3><p className="text-sm text-muted-foreground">{permission === "granted" ? "Notifications are enabled. Mute a chat or choose mentions only from its conversation menu." : permission === "unsupported" ? "Notifications are unavailable in this browser." : permission === "denied" ? "Notifications are blocked. Allow them in this site's browser settings to turn them on." : "Get notified of new messages while Serotine is open."}</p>{permission !== "granted" && permission !== "unsupported" && permission !== "denied" && <Button size="sm" onClick={() => void requestNotifications()}><Bell className="size-4" /> Enable notifications</Button>}</section><WakeBridgeSettings key={identity.publicKey} /><label className="flex items-start gap-3 border-t border-border pt-4"><input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={preferences.readReceipts} onChange={event => { void messaging.setReadReceipts(event.target.checked).catch(cause => setSettingsError(errorMessage(cause))) }} /><span><span className="block text-sm font-medium">Send read receipts</span><span className="mt-1 block text-sm text-muted-foreground">Let people know when you have opened their messages.</span></span></label><section className="space-y-3 border-t border-border pt-4"><h3 className="text-sm font-medium">Blocked contacts</h3>{preferences.blocked.length === 0 ? <p className="text-sm text-muted-foreground">No blocked contacts.</p> : preferences.blocked.map(pub => <div key={pub} className="flex items-center gap-3"><IdentityIcon pubKey={pub} size={28} /><span className="min-w-0 flex-1 truncate text-sm">{contacts.find(contact => contact.pub === pub)?.alias || messaging.getProfile(pub).displayName || shortAddress(pub)}</span><Button size="sm" variant="outline" onClick={() => { void messaging.blockContact(pub, false).catch(cause => setSettingsError(errorMessage(cause))) }}>Unblock</Button></div>)}</section>{settingsError && <p role="alert" className="text-sm text-destructive">{settingsError}</p>}</div></DialogContent></Dialog>

    <Dialog open={!!editing} onOpenChange={open => { if (!open) setEditing(null) }}><DialogContent><DialogHeader><DialogTitle>Rename contact</DialogTitle><DialogDescription>This name is only shown to you. Their address stays the same.</DialogDescription></DialogHeader><form onSubmit={renameContact} className="space-y-4"><Label htmlFor="edit-contact-name">Contact name</Label><Input id="edit-contact-name" value={editAlias} onChange={event => setEditAlias(event.target.value)} maxLength={60} placeholder="How you know them" />{editError && <p role="alert" className="text-sm text-destructive">{editError}</p>}<DialogFooter><Button type="button" variant="outline" onClick={() => setEditing(null)}>Cancel</Button><Button type="submit">Save name</Button></DialogFooter></form></DialogContent></Dialog>
    <Dialog open={!!remove} onOpenChange={open => { if (!open) setRemove(null) }}><DialogContent><DialogHeader><DialogTitle>Remove this contact?</DialogTitle><DialogDescription>This removes {remove?.alias || "the contact"} and ends server retention for this direct relationship. Already downloaded history stays on both devices. Both people must add or accept the contact again before new relay messages can be retained.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" onClick={() => setRemove(null)}>Cancel</Button><Button variant="destructive" onClick={async () => { if (!remove) return; try { await messaging.removeFriend(remove.pub); setNotice("Contact removed. Server retention ended; downloaded history remains on this device."); setRemove(null) } catch (cause) { setError(errorMessage(cause)) } }}>Remove contact</Button></DialogFooter></DialogContent></Dialog>
  </div>
}
