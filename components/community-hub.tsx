"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { Bell, BellOff, Check, ChevronDown, Copy, Hash, Link2, Loader2, LogOut, MoreHorizontal, Plus, RefreshCw, Settings2, Trash2, Users, Volume2, X } from "@/components/ui/icons"
import { useCommunities, useMessaging } from "@/components/messaging-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { BackLink } from "@/components/chat/back-link"
import { CommunityAvatar } from "@/components/ui/avatars"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { QrCodeCard } from "@/components/qr-code"
import { QrScanner } from "@/components/qr-scanner"
import { shortAddress } from "@/lib/identity"
import { communityChannelKey, isCommunityModerator, parseCommunityInvite } from "@/lib/community-protocol"
import type { CommunityAdmission, CommunityChannel, CommunityInvite, CommunityJoinRequest, CommunityMessage, CommunityRecord } from "@/lib/community-types"
import { ChannelIcon, CommunityConversation, RelayPill } from "@/components/community-conversation"
import { useNavigationPreferences } from "@/hooks/use-navigation-preferences"
import { loadNavigationPreferences, preferredCommunity, rememberNavigation, sortByRecentActivity } from "@/lib/navigation-preferences"

type CommunityApi = ReturnType<typeof useCommunities>
const failure = (cause: unknown) => cause instanceof Error ? cause.message : "Something went wrong. Please try again."
const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`
const deliveryLabels: Record<string, string> = { delete: "Community deletion", transfer: "Ownership transfer", state: "Community update", join: "Join request", decision: "Admission decision", command: "Management request", leave: "Departure", hide: "Message hiding", report: "Report" }
const deliveryLabel = (kind: string) => deliveryLabels[kind] || "Community action"

function latestRequests(requests: CommunityJoinRequest[], key: (request: CommunityJoinRequest) => string) {
  const latest = new Map<string, CommunityJoinRequest>()
  for (const request of requests) {
    const previous = latest.get(key(request))
    if (!previous || request.timestamp >= previous.timestamp) latest.set(key(request), request)
  }
  return [...latest.values()]
}

function StatusText({ error, notice }: { error?: string | null; notice?: string }) {
  return <>{error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}{notice && <p role="status" className="break-words text-sm text-foreground">{notice}</p>}</>
}

function AdmissionSelect({ value, onChange, id }: { value: CommunityAdmission; onChange: (value: CommunityAdmission) => void; id: string }) {
  return <div className="community-field"><Label htmlFor={id}>Joining</Label><select id={id} value={value} onChange={event => onChange(event.target.value as CommunityAdmission)}><option value="approval">Primary owner approval</option><option value="direct">Anyone with a valid invite</option></select><p className="community-note">The primary owner must have Serotine open to complete admissions. Communities hold up to 20 members.</p></div>
}

function CreateCommunity({ api, onClose, onCreated }: { api: CommunityApi; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [admission, setAdmission] = useState<CommunityAdmission>("approval")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const create = async (event: FormEvent) => {
    event.preventDefault(); setBusy(true); setError("")
    try { const id = await api.createCommunity({ name: name.trim(), description: description.trim(), admission }); onCreated(id); onClose() }
    catch (cause) { setError(failure(cause)) } finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}><DialogContent>
    <DialogHeader><DialogTitle>Create a community</DialogTitle><DialogDescription>People join by invitation. There is no public directory.</DialogDescription></DialogHeader>
    <form onSubmit={event => void create(event)} className="community-form">
      <div className="community-field"><Label htmlFor="community-name">Name</Label><Input id="community-name" autoFocus required maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="Your community" /></div>
      <div className="community-field"><Label htmlFor="community-description">Description</Label><Textarea id="community-description" maxLength={500} value={description} onChange={event => setDescription(event.target.value)} placeholder="What is this space for?" /></div>
      <AdmissionSelect id="community-admission" value={admission} onChange={setAdmission} />
      <p className="community-note">New members see messages sent after they join.</p>
      <StatusText error={error} />
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !name.trim()}>{busy && <Loader2 className="size-4 animate-spin" />}Create community</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>
}

function JoinCommunity({ api, initialInvite, onClose, onRequested }: { api: CommunityApi; initialInvite: string; onClose: () => void; onRequested: (id: string) => void }) {
  const [input, setInput] = useState(initialInvite)
  const [preview, setPreview] = useState<{ input: string; invite: CommunityInvite } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const ticket = useRef(0)
  const inspect = async (value: string) => {
    const current = ++ticket.current
    setBusy(true); setError(""); setPreview(null)
    try { const invite = await parseCommunityInvite(value); if (current === ticket.current) setPreview({ input: value, invite }) }
    catch (cause) { if (current === ticket.current) setError(failure(cause)) }
    finally { if (current === ticket.current) setBusy(false) }
  }
  useEffect(() => { if (initialInvite) void inspect(initialInvite); return () => { ticket.current++ } }, [initialInvite])
  const invite = preview?.input === input ? preview.invite : null
  const alreadyJoined = invite && api.model.communities.some(item => item.id === invite.communityId && item.joined && !item.deleted)
  const pending = invite && api.model.requests.some(item => item.communityId === invite.communityId && item.author === api.identity?.publicKey && item.status === "pending")
  const join = async () => {
    if (!invite || busy) return
    setBusy(true); setError("")
    try { const id = await api.joinCommunity(input); onRequested(id); onClose() }
    catch (cause) { setError(failure(cause)) } finally { setBusy(false) }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}><DialogContent className="max-h-[90dvh] overflow-y-auto">
    <DialogHeader><DialogTitle>Join a community</DialogTitle><DialogDescription>Paste an invitation or scan its QR code. You can look at it before you join.</DialogDescription></DialogHeader>
    <form className="community-form" onSubmit={event => { event.preventDefault(); void inspect(input) }}>
      <div className="community-field"><Label htmlFor="community-invite">Community invite</Label><Textarea id="community-invite" value={input} disabled={busy} maxLength={48000} className="max-h-32 min-h-20 break-all font-mono text-xs" placeholder="Paste an invite link" onChange={event => { ticket.current++; setBusy(false); setInput(event.target.value); setPreview(null); setError("") }} /></div>
      <div className="community-actions items-start"><Button type="submit" size="sm" variant={invite ? "outline" : "default"} disabled={busy || !input.trim()}>{busy && <Loader2 className="size-4 animate-spin" />}Preview invitation</Button><QrScanner disabled={busy} parseValue={async value => { await parseCommunityInvite(value); return value }} onScan={value => { setInput(value); void inspect(value) }} description="Scan a Serotine community invitation. QR images are read on this device." successMessage="Invitation read. Review the community before joining." /></div>
    </form>
    {invite && <section className="community-card" aria-label="Invitation">
      <header><CommunityAvatar id={invite.communityId} name={invite.name} size={48} /><div><h3>{invite.name}</h3>{invite.description && <p>{invite.description}</p>}</div></header>
      <dl><dt>Owner</dt><dd className="font-mono text-[.8125rem]" title={invite.owner}>{shortAddress(invite.owner)}</dd><dt>Admission</dt><dd>{invite.admission === "approval" ? "Approval required" : "Anyone with this invite"}</dd><dt>Expires</dt><dd>{new Date(invite.expiresAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</dd><dt>History</dt><dd>Messages sent after you join</dd></dl>
      <p className="community-note">Your public address is shared with the owner when you request to join, and with the community after admission. The owner must have Serotine open to complete your admission, and may have changed or revoked this invitation.</p>
      {alreadyJoined ? <p role="status" className="text-sm font-medium">You are already a member.</p> : pending ? <p role="status" className="text-sm font-medium">Your request is pending. You have not joined yet.</p> : null}
    </section>}
    <StatusText error={error} />
    <DialogFooter><Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>{invite && <Button disabled={busy || !!alreadyJoined || !!pending} onClick={() => void join()}>{busy && <Loader2 className="size-4 animate-spin" />}{invite.admission === "direct" ? "Join community" : "Request to join"}</Button>}</DialogFooter>
  </DialogContent></Dialog>
}

type EditableCommunitySettings = Pick<CommunityRecord, "name" | "description" | "admission" | "joiningPaused" | "channels">
const settingsSnapshot = (settings: EditableCommunitySettings) => JSON.stringify({
  name: settings.name.trim(), description: settings.description.trim(), admission: settings.admission,
  joiningPaused: settings.joiningPaused,
  channels: settings.channels.map(channel => ({ id: channel.id, name: channel.name.trim(), posting: channel.posting,
    ...(channel.kind !== undefined ? { kind: channel.kind } : {}) })),
})

type SettingsTab = "about" | "members" | "requests" | "reports" | "ownership"
type OwnershipConfirmation =
  | { kind: "coOwner"; target: string; enabled: boolean }
  | { kind: "transfer"; target: string; keepAsCoOwner: boolean }
  | { kind: "delete" }

const sameName = (left: string, right: string) => left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase()
/** A name like channel-4 that no other channel has yet. */
function freeName(word: string, channels: CommunityChannel[]) {
  let number = channels.length + 1
  while (channels.some(channel => sameName(channel.name, `${word}-${number}`))) number++
  return `${word}-${number}`
}

function CommunitySettings({ api, community, displayName, initialTab = "about", onClose, onCompleted }: {
  api: CommunityApi; community: CommunityRecord; displayName: (pub: string) => string
  initialTab?: SettingsTab; onClose: () => void; onCompleted: (message: string) => void
}) {
  const owner = community.owner === api.identity?.publicKey
  const coOwner = !!api.identity && !!community.coOwners?.includes(api.identity.publicKey)
  const manager = owner || coOwner
  const moderator = !!api.identity && isCommunityModerator(community, api.identity.publicKey)
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [name, setName] = useState(community.name)
  const [description, setDescription] = useState(community.description)
  const [admission, setAdmission] = useState(community.admission)
  const [paused, setPaused] = useState(community.joiningPaused)
  const [channels, setChannels] = useState(community.channels)
  const latestSettings = settingsSnapshot(community)
  const draftSettings = settingsSnapshot({ name, description, admission, joiningPaused: paused, channels })
  const [baseSettings, setBaseSettings] = useState(latestSettings)
  const settingsConflict = latestSettings !== baseSettings && draftSettings !== baseSettings && draftSettings !== latestSettings
  const reloadSettings = useCallback(() => {
    const latest = JSON.parse(latestSettings) as EditableCommunitySettings
    setName(latest.name); setDescription(latest.description); setAdmission(latest.admission)
    setPaused(latest.joiningPaused); setChannels(latest.channels); setBaseSettings(latestSettings)
  }, [latestSettings])
  useEffect(() => {
    // Follow incoming settings while pristine, and acknowledge our own accepted
    // save. A different incoming edit never replaces an unsaved local draft.
    if (latestSettings !== baseSettings && !settingsConflict) reloadSettings()
  }, [latestSettings, baseSettings, settingsConflict, reloadSettings])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [invite, setInvite] = useState("")
  const [copied, setCopied] = useState(false)
  const [successor, setSuccessor] = useState("")
  const [keepAsCoOwner, setKeepAsCoOwner] = useState(false)
  const [confirmation, setConfirmation] = useState<OwnershipConfirmation | null>(null)
  const [deleteName, setDeleteName] = useState("")
  const run = async (action: () => Promise<unknown>, success: string) => {
    if (busy) return false
    setBusy(true); setError(""); setNotice("")
    try { await action(); setNotice(success); return true }
    catch (cause) { setError(failure(cause)); return false }
    finally { setBusy(false) }
  }
  const managementNotice = owner
    ? "Community updated on this device. Changes are queued for delivery to members."
    : "Action queued for the primary owner. It takes effect after delivery and processing on their device."
  const requests = useMemo(() => latestRequests(api.model.requests.filter(item => item.communityId === community.id), item => item.author).filter(item => item.status === "pending"), [api.model.requests, community.id])
  const reports = api.model.reports.filter(item => item.communityId === community.id)
  const successors = community.effectiveMembers.filter(pub => pub !== community.owner)
  const validSuccessor = successors.includes(successor)
  const repeated = channels.find((item, index) => item.name.trim() && channels.findIndex(other => sameName(other.name, item.name)) !== index)
  const updateChannel = (id: string, changes: Partial<CommunityChannel>) => setChannels(current => current.map(item => item.id === id ? { ...item, ...changes } : item))
  const ask = (value: OwnershipConfirmation) => { setError(""); setNotice(""); setDeleteName(""); setConfirmation(value) }
  const confirm = async (event: FormEvent) => {
    event.preventDefault()
    if (!confirmation || !owner || busy) return
    if (confirmation.kind === "coOwner") {
      const { target, enabled } = confirmation
      if (await run(() => api.setCoOwner(community.id, target, enabled), `${enabled ? "Co-owner role added" : "Co-owner role removed"}. The update is queued for members.`)) setConfirmation(null)
    } else if (confirmation.kind === "transfer") {
      const { target, keepAsCoOwner: keep } = confirmation
      if (!successors.includes(target)) { setError("Choose someone who is still a member of this community."); return }
      if (await run(() => api.transferOwnership(community.id, target, keep), "")) {
        onCompleted(`Ownership transferred to ${displayName(target)} on this device. You are now ${keep ? "a co-owner" : "a member"}. Previous invitations are revoked; the update is queued for members.`)
        onClose()
      }
    } else if (deleteName === community.name) {
      if (await run(() => api.deleteCommunity(community.id), "")) {
        onCompleted("Community deleted on this device. The deletion is queued for members and closes their community when it arrives. Saved copies cannot be recalled.")
        onClose()
      }
    }
  }
  const confirmationTitle = confirmation?.kind === "delete" ? "Delete this community?"
    : confirmation?.kind === "transfer" ? "Transfer primary ownership?"
    : confirmation?.enabled ? "Make this member a co-owner?" : "Remove the co-owner role?"
  const confirmationLabel = confirmation?.kind === "delete" ? "Delete community"
    : confirmation?.kind === "transfer" ? "Confirm transfer"
    : confirmation?.enabled ? "Make co-owner" : "Remove co-owner role"
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="community-settings max-h-[90dvh] overflow-y-auto sm:max-w-2xl" showCloseButton={!busy}>
      <DialogHeader><DialogTitle>Community settings</DialogTitle><DialogDescription className="break-words">{community.name} · {plural(community.effectiveMembers.length, "member")}</DialogDescription></DialogHeader>
      <nav aria-label="Community settings sections" className="segmented community-tabs">
        {(["about", "members", ...(owner ? ["requests", "reports", "ownership"] : moderator ? ["reports"] : [])] as SettingsTab[]).map(item => <button key={item} type="button" disabled={busy} onClick={() => setTab(item)} aria-current={tab === item ? "page" : undefined}>{item[0].toUpperCase() + item.slice(1)}{item === "requests" && requests.length > 0 && <> <span className="count-badge">{requests.length}</span></>}</button>)}
      </nav>
      {!owner && moderator && <p className="community-note">{coOwner ? "As a co-owner, you can manage settings, channels, moderators, and members. " : "Membership decisions are queued for the primary owner. "}Changes take effect when the primary owner has Serotine open and processes them. Hiding a message updates this device immediately and is queued for other members.</p>}
      {tab === "about" && <div className="community-form">
        {manager ? <form className="community-form" onSubmit={event => { event.preventDefault(); if (settingsConflict) return; void run(() => api.updateCommunity(community.id, { name: name.trim(), description: description.trim(), admission, joiningPaused: paused, channels: channels.map(channel => ({ ...channel, name: channel.name.trim() })) }), managementNotice) }}>
          {settingsConflict && <div role="alert" className="grid justify-items-start gap-2 rounded-[14px] bg-muted p-4">
            <p className="font-semibold">Community settings changed while you were editing.</p>
            <p className="community-note">Your edits are still here. Reload the latest settings before saving. Reloading discards your unsaved edits.</p>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { reloadSettings(); setError(""); setNotice("Latest settings loaded. Review them before making changes.") }}><RefreshCw className="size-4" />Reload latest settings</Button>
          </div>}
          <div className="community-field"><Label htmlFor="edit-community-name">Name</Label><Input id="edit-community-name" required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></div>
          <div className="community-field"><Label htmlFor="edit-community-description">Description</Label><Textarea id="edit-community-description" maxLength={500} value={description} onChange={event => setDescription(event.target.value)} /></div>
          <AdmissionSelect id="edit-community-admission" value={admission} onChange={setAdmission} />
          <label className="community-check"><input type="checkbox" checked={paused} onChange={event => setPaused(event.target.checked)} />Pause new members</label>
          <fieldset><legend className="mb-1">Channels ({channels.length}/8)</legend>
            {channels.map(channel => <div key={channel.id} className="channel-editor">
              {channel.kind === "voice" ? <Volume2 aria-label="Voice channel" /> : <Hash aria-label="Text channel" />}
              <Input aria-label={`Channel name ${channel.name}`} maxLength={40} required value={channel.name} onChange={event => updateChannel(channel.id, { name: event.target.value })} />
              <select aria-label={`Who can ${channel.kind === "voice" ? "join" : "post in"} ${channel.name}`} value={channel.posting} onChange={event => updateChannel(channel.id, { posting: event.target.value as CommunityChannel["posting"] })}><option value="members">{channel.kind === "voice" ? "All members can join" : "Everyone can post"}</option><option value="moderators">{channel.kind === "voice" ? "Owners and moderators only" : "Announcements"}</option></select>
              <button type="button" className="thread-action" aria-label={`Remove channel ${channel.name}`} title="Remove channel" disabled={channels.length <= 1 || busy} onClick={() => setChannels(current => current.filter(item => item.id !== channel.id))}><Trash2 /></button>
            </div>)}
            <div className="community-actions my-3"><Button type="button" variant="outline" size="sm" disabled={channels.length >= 8 || busy} onClick={() => setChannels(current => [...current, { id: crypto.randomUUID(), name: freeName("channel", current), posting: "members", kind: "text" }])}><Hash className="size-4" />Add text channel</Button><Button type="button" variant="outline" size="sm" disabled={channels.length >= 8 || busy} onClick={() => setChannels(current => [...current, { id: crypto.randomUUID(), name: freeName("voice", current), posting: "members", kind: "voice" }])}><Volume2 className="size-4" />Add voice channel</Button></div>
            <p className="community-note">Voice channels are live, with no recording or message history. Removed channels disappear from navigation.</p>
            {repeated && <p role="alert">Two channels are called “{repeated.name.trim()}”. Give each one its own name.</p>}
          </fieldset>
          <Button type="submit" className="justify-self-start" disabled={busy || settingsConflict || !name.trim() || !!repeated || channels.some(channel => !channel.name.trim())}>{busy && <Loader2 className="size-4 animate-spin" />}{owner ? "Save settings" : "Request settings update"}</Button>
        </form> : <div className="community-form">
          <p className="whitespace-pre-wrap break-words">{community.description || "No description yet."}</p>
          <p className="community-note">{community.admission === "approval" ? "Joining requires approval." : "Anyone with a valid invite may request admission."} {community.joiningPaused && "New memberships are paused."} New members see messages sent after they join.</p>
          <p className="community-note break-words">Primary owner: {displayName(community.owner)}</p>
        </div>}
        {manager && <section className="community-section">
          <h3>Invitations</h3>
          <p className="community-note">{owner ? "Generate a signed invitation to share. " : "The primary owner generates invitations and completes admissions. "}Revoking invitations makes all previously issued invitations unusable for new joins.</p>
          <div className="community-actions">
            {owner && <Button variant="outline" size="sm" disabled={busy || community.joiningPaused} onClick={() => void run(async () => { setInvite(await api.createInvite(community.id)); setCopied(false) }, "Invitation ready to share.")}><Link2 className="size-4" />Generate invite</Button>}
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(async () => { await api.revokeInvites(community.id); setInvite("") }, owner ? "Previous invitations revoked on this device. The update is queued for members." : managementNotice)}>{owner ? "Revoke all invites" : "Request invite revocation"}</Button>
          </div>
          {owner && invite && <div className="community-invite"><QrCodeCard value={invite} title="Community invitation QR code" caption="Scan this invitation in Serotine, review the community, and choose to join." downloadName="serotine-community-invite.png" /><div className="community-field"><Label htmlFor="share-community-invite">Invite link</Label><div className="flex min-w-0 gap-2"><Input id="share-community-invite" readOnly value={invite} className="font-mono text-xs" onFocus={event => event.target.select()} /><Button aria-label="Copy community invite" title="Copy" variant="outline" size="icon" onClick={() => void run(async () => { await navigator.clipboard.writeText(invite); setCopied(true) }, "Invite copied.")}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}</Button></div></div></div>}
        </section>}
      </div>}
      {tab === "members" && <div className="community-form">

        <div>{community.effectiveMembers.map(pub => {
          const isOwner = pub === community.owner
          const isCoOwner = !!community.coOwners?.includes(pub)
          const isModerator = community.moderators.includes(pub)
          const editable = moderator && !isOwner && pub !== api.identity?.publicKey && (owner || (!isCoOwner && (coOwner || !isModerator)))
          return <div key={pub} className="person-row">
            <IdentityIcon pubKey={pub} name={displayName(pub)} size={40} /><div><p title={pub}>{displayName(pub)}</p><p>{isOwner ? "Primary owner" : isCoOwner ? "Co-owner" : isModerator ? "Moderator" : "Member"}</p></div>
            {editable && <DropdownMenu><DropdownMenuTrigger asChild><button type="button" className="thread-action" disabled={busy} aria-label={`Manage ${displayName(pub)}`} title="Manage"><MoreHorizontal /></button></DropdownMenuTrigger><DropdownMenuContent align="end">
              {owner && <DropdownMenuItem onClick={() => ask({ kind: "coOwner", target: pub, enabled: !isCoOwner })}>{isCoOwner ? "Remove co-owner role" : "Make co-owner"}</DropdownMenuItem>}
              {owner && <DropdownMenuItem onClick={() => { setSuccessor(pub); setTab("ownership"); setError(""); setNotice("") }}>Transfer ownership…</DropdownMenuItem>}
              {!isCoOwner && <>
                {manager && <DropdownMenuItem onClick={() => void run(() => api.moderate(community.id, isModerator ? "demote" : "promote", pub), managementNotice)}>{isModerator ? "Remove moderator role" : "Make moderator"}</DropdownMenuItem>}
                <DropdownMenuItem onClick={() => void run(() => api.moderate(community.id, "remove", pub), managementNotice)}>Remove member</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onClick={() => void run(() => api.moderate(community.id, "ban", pub), managementNotice)}>Ban member</DropdownMenuItem>
              </>}
            </DropdownMenuContent></DropdownMenu>}
          </div>
        })}</div>
        {moderator && community.bans.length > 0 && <section className="community-section"><h3>Banned addresses</h3><div>{community.bans.map(pub => <div key={pub} className="person-row"><IdentityIcon pubKey={pub} name={displayName(pub)} size={40} /><div><p title={pub}>{displayName(pub)}</p></div><Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => api.moderate(community.id, "unban", pub), managementNotice)}>Unban</Button></div>)}</div></section>}
        {owner && <p className="community-note">Co-owners manage settings, channels, moderators, and members. Only the primary owner can change co-owners, transfer ownership, or delete the community.</p>}
      </div>}
      {tab === "requests" && owner && <div className="request-list">
        {requests.length === 0 && <p className="details-empty">No pending join requests.</p>}
        {requests.map(request => <article key={request.id}>
          <header><IdentityIcon pubKey={request.author} name={displayName(request.author)} size={44} /><div><h3 title={request.author}>{displayName(request.author)}</h3><p>Requested {new Date(request.timestamp).toLocaleDateString()}</p></div></header>
          <footer><Button variant="outline" disabled={busy} onClick={() => void run(() => api.rejectRequest(community.id, request.id), managementNotice)}>Reject</Button><Button disabled={busy || community.effectiveMembers.length >= 20 || community.joiningPaused} onClick={() => void run(() => api.approveRequest(community.id, request.id), managementNotice)}>Approve</Button></footer>
        </article>)}
      </div>}
      {tab === "reports" && moderator && <div className="community-form">
        {reports.length === 0 ? <p className="details-empty">No reports.</p> : <div className="request-list">{reports.map(report => { const message = api.model.messages.find(item => item.id === report.targetId && item.conversationId === community.id); return <article key={report.id}>
          <header><IdentityIcon pubKey={report.author} name={displayName(report.author)} size={44} /><div><h3>{displayName(report.author)}</h3><p>Reported in #{community.channels.find(channel => channel.id === report.channelId)?.name || "removed-channel"}</p></div></header>
          <p className="whitespace-pre-wrap break-words">{report.reason}</p>
          <blockquote className="request-words max-h-32 overflow-y-auto whitespace-pre-wrap">{message?.hidden ? "Message hidden by a moderator." : message?.content || "Message is not available on this device."}</blockquote>
          {message && !message.hidden && <Button size="sm" variant="outline" className="justify-self-start" disabled={busy} onClick={() => void run(() => api.hideMessage(community.id, report.targetId), "Message hidden on this device. The moderation update is queued for members.")}>Hide message</Button>}
        </article> })}</div>}
        <p className="community-note">Reports are shared with owners and moderators. Hiding a message conceals it in Serotine; it cannot erase copies someone already saved.</p>
      </div>}
      {tab === "ownership" && owner && <div className="community-form">
        <p>You are the primary owner. To leave, transfer ownership to a current member first. You can also delete the community for everyone.</p>
        <section className="community-section"><h3>Co-owners</h3><p className="community-note">Co-owners can manage settings, channels, moderators, and members. Their changes wait for you to have Serotine open. Only you can assign co-owners, transfer ownership, delete the community, generate invitations, and complete admissions.</p><Button size="sm" variant="outline" className="justify-self-start" onClick={() => setTab("members")}><Users className="size-4" />Manage co-owners</Button></section>
        <section className="community-section"><h3>Transfer ownership</h3>
          {successors.length > 0 ? <>
            <div className="community-field"><Label htmlFor="community-successor">New primary owner</Label><select id="community-successor" value={validSuccessor ? successor : ""} onChange={event => setSuccessor(event.target.value)}><option value="" disabled>Choose a current member</option>{successors.map(pub => <option key={pub} value={pub}>{displayName(pub)}{displayName(pub) !== shortAddress(pub) && ` · ${shortAddress(pub)}`}</option>)}</select></div>
            {validSuccessor && <p className="break-all font-mono text-xs text-muted-foreground" aria-label="New owner public address">{successor}</p>}
            <label className="community-check"><input type="checkbox" checked={keepAsCoOwner} onChange={event => setKeepAsCoOwner(event.target.checked)} />Keep me as a co-owner</label>
            <p className="community-note">Channels, members, and existing message history stay in place. Previous invitations are revoked. {keepAsCoOwner ? "You keep co-owner permissions." : "You become a regular member and can leave afterward."} The new primary owner must open Serotine to receive the transfer and manage the community.</p>
            <Button size="sm" variant="outline" className="justify-self-start" disabled={busy || !validSuccessor} onClick={() => ask({ kind: "transfer", target: successor, keepAsCoOwner })}>Review ownership transfer</Button>
          </> : <p className="community-note">Another member must join before you can transfer ownership.</p>}
        </section>
        <section className="community-section"><h3>Delete community</h3><p className="community-note">Closes this community and its channels for all members when the deletion reaches their devices. Messages or copies someone already saved cannot be recalled.</p><Button size="sm" variant="destructive" className="justify-self-start" disabled={busy} onClick={() => ask({ kind: "delete" })}><Trash2 className="size-4" />Delete community…</Button></section>
      </div>}
      {!confirmation && <StatusText error={error} notice={notice} />}
      </DialogContent>
    <Dialog open={!!confirmation && owner} onOpenChange={open => { if (!open && !busy) { setConfirmation(null); setError("") } }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" showCloseButton={!busy}>
        <DialogHeader><DialogTitle>{confirmationTitle}</DialogTitle><DialogDescription className="break-words">{confirmation?.kind === "delete" ? `This permanently closes ${community.name}. This action cannot be undone.` : confirmation?.kind === "transfer" ? `${displayName(confirmation.target)} will become the primary owner of ${community.name}.` : confirmation ? `${displayName(confirmation.target)} ${confirmation.enabled ? "will gain" : "will lose"} co-owner permissions.` : ""}</DialogDescription></DialogHeader>
        <form className="community-form" onSubmit={event => void confirm(event)}>
          {confirmation?.kind === "delete" ? <>
            <p className="text-sm leading-5 text-pretty text-muted-foreground">The community closes on this device immediately and on other members’ devices when they receive the deletion. New messages and joins stop after that update. Saved message copies cannot be recalled.</p>
            <div className="community-field"><Label htmlFor="confirm-delete-community" className="block break-words">Type the community name to confirm: <strong>{community.name}</strong></Label><Input id="confirm-delete-community" autoFocus autoComplete="off" spellCheck={false} value={deleteName} disabled={busy} onChange={event => setDeleteName(event.target.value)} /></div>
          </> : confirmation?.kind === "transfer" ? <>
            <p className="break-all font-mono text-xs text-muted-foreground">{confirmation.target}</p>
            <p className="text-sm leading-5 text-pretty text-muted-foreground">You will become {confirmation.keepAsCoOwner ? "a co-owner" : "a regular member"}. Only the new primary owner can transfer ownership back, change co-owners, or delete the community.</p>
            <p className="text-sm leading-5 text-pretty text-muted-foreground">Channels, members, and existing message history stay in place. Previous invitations are revoked. The update is queued for members; the new owner must open Serotine to receive it.</p>
          </> : confirmation && <>
            <p className="break-all font-mono text-xs text-muted-foreground">{confirmation.target}</p>
            <p className="text-sm leading-5 text-pretty text-muted-foreground">{confirmation.enabled ? "They can manage settings, channels, moderators, and members. Their changes wait for the primary owner to process them. Only the primary owner can assign co-owners, transfer ownership, or delete the community." : "They stay in the community as a regular member. The role change is queued for all members."}</p>
          </>}
          <StatusText error={error} />
          <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={() => { setConfirmation(null); setError("") }}>Cancel</Button><Button type="submit" variant={confirmation?.kind === "delete" ? "destructive" : "default"} disabled={busy || !confirmation || (confirmation.kind === "delete" && deleteName !== community.name) || (confirmation.kind === "transfer" && !successors.includes(confirmation.target))}>{busy && <Loader2 className="size-4 animate-spin" />}{confirmationLabel}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  </Dialog>
}

export function CommunityHub() {
  const api = useCommunities()
  const messaging = useMessaging()
  const owner = api.identity?.publicKey || ""
  const navigationPreferences = useNavigationPreferences(owner)
  const [selectionOwner, setSelectionOwner] = useState("")
  const [selectedId, setSelectedId] = useState("")
  const [pendingCommunityId, setPendingCommunityId] = useState("")
  const [channelId, setChannelId] = useState("")
  const [createOpen, setCreateOpen] = useState(false)
  const [joinInput, setJoinInput] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("about")
  const [leaveOpen, setLeaveOpen] = useState(false)
  const [report, setReport] = useState<CommunityMessage | null>(null)
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const communities = useMemo(() => sortByRecentActivity(api.model.communities.filter(item => item.joined && !item.deleted), navigationPreferences), [api.model.communities, navigationPreferences])
  const community = communities.find(item => item.id === selectedId) || communities[0]
  const channel = community?.channels.find(item => item.id === channelId) || community?.channels.find(item => item.id === navigationPreferences.channels[community.id]) || community?.channels[0]
  const key = community && channel ? communityChannelKey(community.id, channel.id) : ""
  const ownRequests = useMemo(() => latestRequests(api.model.requests.filter(item => item.author === api.identity?.publicKey), item => item.communityId).filter(item => item.status !== "approved" && !communities.some(community => community.id === item.communityId)), [api.model.requests, api.identity?.publicKey, communities])
  const deliveryIssues = (api.deliveryIssues ?? []).filter(issue => issue.kind !== "message" && (issue.communityId === community?.id || ownRequests.some(request => request.communityId === issue.communityId) || !communities.some(item => item.id === issue.communityId)))
  const displayName = (pub: string) => pub === api.identity?.publicKey ? "You" : messaging.contacts.find(item => item.pub === pub)?.alias || messaging.getProfile(pub).displayName || shortAddress(pub)
  const run = useCallback(async (action: () => Promise<unknown>, success = "") => {
    if (busy) return
    setBusy(true); setError(""); setNotice("")
    try { await action(); if (success) setNotice(success) } catch (cause) { setError(failure(cause)) } finally { setBusy(false) }
  }, [busy])
  // Where the channels have no room beside the conversation, its header opens them over it.
  const [listOpen, setListOpen] = useState(false)
  const closeList = useCallback(() => {
    setListOpen(false)
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-controls="community-panel"]')?.focus())
  }, [])
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!listOpen) return
    const frame = requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[aria-current="page"]')?.focus())
    const outside = (event: Event) => {
      if (event.target instanceof Element && !panel.current?.contains(event.target) && !event.target.closest('[aria-controls="community-panel"], [role="menu"], [role="dialog"]')) setListOpen(false)
    }
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) closeList() }
    document.addEventListener("pointerdown", outside, true)
    document.addEventListener("keydown", key)
    return () => { cancelAnimationFrame(frame); document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", key) }
  }, [listOpen, closeList])
  const reportMessage = useCallback((message: CommunityMessage) => { setReport(message); setReason(""); setError("") }, [])
  const hideMessage = useCallback((message: CommunityMessage) => { void run(() => api.hideMessage(message.conversationId, message.id), "Message hidden on this device. The moderation update is queued for members.") }, [run, api.hideMessage])
  useEffect(() => {
    if (!owner || !api.ready || selectionOwner === owner) return
    const saved = loadNavigationPreferences(owner)
    const params = new URLSearchParams(window.location.hash.slice(1))
    const restored = preferredCommunity(api.model.communities, saved, params.get("id"))
    setSelectedId(restored?.id || "")
    if (params.get("id") && restored?.id !== params.get("id")) setError("That community is not in your communities. Ask someone there for an invitation.")
    setChannelId(restored?.channels.find(item => item.id === params.get("channel"))?.id || (restored && saved.channels[restored.id]) || "")
    setSelectionOwner(owner)
  }, [owner, api.ready, api.model.communities, selectionOwner])
  useEffect(() => {
    if (!owner || !api.ready || selectionOwner !== owner) return
    const newlyJoined = communities.find(item => item.id === pendingCommunityId)
    if (newlyJoined) {
      setSelectedId(newlyJoined.id); setChannelId(""); setPendingCommunityId("")
    } else if (community && selectedId !== community.id) {
      // Pin a surviving fallback so incoming activity cannot move the open server.
      setSelectedId(community.id); setChannelId(channel?.id || "")
    }
  }, [owner, api.ready, selectionOwner, communities, pendingCommunityId, selectedId, community?.id, channel?.id])
  useEffect(() => {
    if (!owner || !api.ready || selectionOwner !== owner || !community || !channel || selectedId !== community.id) return
    rememberNavigation(owner, { kind: "community", id: community.id }, channel.id)
  }, [owner, api.ready, selectionOwner, selectedId, community?.id, channel?.id])
  useEffect(() => {
    if (!api.identity || !api.ready || selectionOwner !== owner) return
    const consumeInvite = () => {
      const params = new URLSearchParams(window.location.hash.slice(1))
      const target = api.model.communities.find(item => item.id === params.get("id") && item.joined && !item.deleted)
      const targetChannel = target?.channels.find(item => item.id === params.get("channel"))
      if (target && (!params.has("channel") || targetChannel)) {
        setSelectedId(target.id); setChannelId(targetChannel?.id || "")
        params.delete("id"); params.delete("channel")
        const remaining = params.toString()
        window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}${remaining ? `#${remaining}` : ""}`)
      }
      const hash = params.get("community")
      let input = hash
      try { input ||= sessionStorage.getItem("serotine_pending_community_invite"); sessionStorage.removeItem("serotine_pending_community_invite") } catch { /* Direct links still work when session storage is unavailable. */ }
      if (!input) return
      if (input.length > 48000) { setError("This community invitation is too long."); return }
      setJoinInput(input)
      if (hash) window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`)
    }
    consumeInvite(); window.addEventListener("hashchange", consumeInvite)
    return () => window.removeEventListener("hashchange", consumeInvite)
  }, [api.identity, api.ready, api.model.communities, owner, selectionOwner])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(""), 12_000)
    return () => clearTimeout(timer)
  }, [notice])
  const communityId = community?.id
  useEffect(() => { setSettingsOpen(false) }, [owner, communityId])
  if (!api.ready || !api.identity || selectionOwner !== owner) return <div className="community"><p role="status" className="community-loading"><Loader2 className="animate-spin" />Loading communities…</p></div>
  const notices = <>
    {(error || api.error) && <div className="thread-alert"><p role="alert">{error || api.error}</p>{error && <button type="button" className="thread-action" aria-label="Dismiss community error" title="Dismiss" onClick={() => setError("")}><X /></button>}</div>}
    {notice && <div className="thread-bar"><p role="status">{notice}</p><button type="button" className="thread-action" aria-label="Dismiss notice" title="Dismiss" onClick={() => setNotice("")}><X /></button></div>}
    {deliveryIssues.length > 0 && <div role="alert" aria-label="Community delivery failures" className="thread-alert community-notes">{deliveryIssues.map(issue => <div key={issue.id}><p><strong>{deliveryLabel(issue.kind)} not fully delivered · {api.model.communities.find(item => item.id === issue.communityId)?.name || ownRequests.find(item => item.communityId === issue.communityId)?.invite.name || "Community"}</strong><span>{issue.error}</span></p><Button size="sm" variant="ghost" disabled={busy} aria-label={`Retry ${deliveryLabel(issue.kind).toLowerCase()}`} onClick={() => void run(() => api.retry(issue.id))}><RefreshCw />Retry</Button></div>)}</div>}
    {ownRequests.length > 0 && <div role="group" aria-label="Your community join requests" className="thread-bar community-notes">{ownRequests.map(request => <div key={request.id}><p><strong>{request.invite.name}</strong><span>{request.status === "rejected" ? `Request declined${request.reason ? `: ${request.reason}` : "."}` : api.status !== "online" ? "Waiting to reconnect. Your admission request or membership confirmation may still be in transit." : "Waiting for owner approval or membership confirmation. You have not joined on this device yet."}</span></p>{request.status === "pending" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(async () => { await api.sync(); await api.retryJoinRequest(request.communityId, request.id); await api.sync() }, "Admission recovery requested. Membership confirmation will appear when received.")}><RefreshCw />Retry<span className="sr-only"> admission</span></Button>}</div>)}</div>}
  </>
  const openSettings = (tab: SettingsTab) => { setSettingsTab(tab); setSettingsOpen(true); setListOpen(false) }
  const muted = community?.notificationMode === "muted"
  return <div className="community" data-open={listOpen || undefined}>
    {community && channel ? <>
      <h1 className="sr-only">Communities</h1>
      <aside ref={panel} id="community-panel" className="community-panel" aria-label="Community">
        <div className="community-head">
          <DropdownMenu>
            <DropdownMenuTrigger asChild><button type="button" className="community-switch" aria-label="Choose community" aria-describedby="community-current" title={community.name}><CommunityAvatar id={community.id} name={community.name} size={36} /><span id="community-current">{community.name}</span><ChevronDown aria-hidden="true" /></button></DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-64">
              {communities.length > 1 && <>{communities.map(item => <DropdownMenuItem key={item.id} aria-current={item.id === community.id || undefined} className="min-h-11" onSelect={() => { setSelectedId(item.id); setChannelId(""); setPendingCommunityId("") }}>
                <CommunityAvatar id={item.id} name={item.name} size={28} /><span className="min-w-0 flex-1 truncate">{item.name}</span>{item.id === community.id ? <Check /> : item.unreadCount > 0 && <span className="count-badge" aria-label={`${item.unreadCount} unread`} data-muted={item.notificationMode === "muted" || undefined}>{item.unreadCount > 99 ? "99+" : item.unreadCount}</span>}
              </DropdownMenuItem>)}<DropdownMenuSeparator /></>}
              <DropdownMenuItem disabled={busy} onSelect={() => void run(() => api.setNotificationMode(community.id, muted ? "all" : "muted"))}>{muted ? <Bell /> : <BellOff />}{muted ? "Unmute community" : "Mute community"}</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { if (community.owner === owner) openSettings("ownership"); else { setLeaveOpen(true); setListOpen(false) } }}><LogOut />{community.owner === owner ? "Leave or delete community" : "Leave community"}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => { setCreateOpen(true); setListOpen(false) }}><Plus />Create a community</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => { setJoinInput(""); setListOpen(false) }}><Link2 />Join with an invite</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button type="button" className="thread-action" aria-label="Community settings" title="Community settings" onClick={() => openSettings("about")}><Settings2 /></button>
        </div>
        <nav aria-label="Community channels">{community.channels.map(item => {
          const unread = community.channelUnread[item.id] || 0
          return <button key={item.id} type="button" className="channel-row" data-unread={unread > 0 || undefined} aria-current={channel.id === item.id ? "page" : undefined} title={item.name} onClick={() => { setChannelId(item.id); if (listOpen) closeList() }}><ChannelIcon channel={item} /><span>{item.name}</span>{unread > 0 && <span className="count-badge" data-muted={muted || undefined} aria-label={`${unread} unread messages`}>{unread > 99 ? "99+" : unread}</span>}</button>
        })}</nav>
      </aside>
      <CommunityConversation key={`${owner}:${key}`} api={api} community={community} channel={channel} notices={notices} listOpen={listOpen} onToggleList={() => setListOpen(value => !value)} onReport={reportMessage} onHide={hideMessage} />
    </> : <div className="thread">
      <header className="thread-header community-title"><BackLink /><div className="thread-about"><div><h1>Communities</h1></div></div></header>
      {notices}
      <div className="thread-scroll">
        <RelayPill status={api.status} />
        <div className="welcome">
          <span aria-hidden="true" className="channel-mark" style={{ width: 72, height: 72, borderRadius: 20 }}><Users /></span>
          <h2>No communities yet</h2>
          <p>An invite-only space for up to 20 people, with text, announcement and voice channels.</p>
          <div className="welcome-actions"><Button className="rounded-full max-md:h-11 pointer-coarse:h-11" size="lg" onClick={() => setCreateOpen(true)}><Plus />Create</Button><Button className="rounded-full max-md:h-11 pointer-coarse:h-11" size="lg" variant="outline" onClick={() => setJoinInput("")}><Link2 />Join with an invite</Button></div>
        </div>
      </div>
    </div>}
    {createOpen && <CreateCommunity api={api} onClose={() => setCreateOpen(false)} onCreated={id => { setSelectedId(id); setChannelId(""); setNotice("Community created. Open settings to share an invitation.") }} />}
    {joinInput !== null && <JoinCommunity api={api} initialInvite={joinInput} onClose={() => setJoinInput(null)} onRequested={id => { setPendingCommunityId(id); setNotice("Admission request queued. You will join after delivery and processing on the owner’s device.") }} />}
    {settingsOpen && community && <CommunitySettings key={community.id} api={api} community={community} displayName={displayName} initialTab={settingsTab} onClose={() => setSettingsOpen(false)} onCompleted={setNotice} />}
    <Dialog open={leaveOpen} onOpenChange={setLeaveOpen}><DialogContent><DialogHeader><DialogTitle>Leave {community?.name}?</DialogTitle><DialogDescription>You will leave this community on this device immediately. Other members stop sending when they receive your departure, until the owner updates membership. Joining again requires an invitation. Existing members may retain messages you sent.</DialogDescription></DialogHeader><DialogFooter><Button variant="outline" disabled={busy} onClick={() => setLeaveOpen(false)}>Cancel</Button><Button variant="destructive" disabled={busy || !community} onClick={() => { if (community) void run(async () => { await api.leave(community.id); setLeaveOpen(false) }, "You left on this device. Your departure is queued for delivery to members and the owner.") }}>Leave community</Button></DialogFooter></DialogContent></Dialog>
    <Dialog open={!!report} onOpenChange={open => { if (!open) setReport(null) }}><DialogContent><DialogHeader><DialogTitle>Report message</DialogTitle><DialogDescription>Owners and moderators receive your report and public address. Tell them what needs attention.</DialogDescription></DialogHeader><form className="community-form" onSubmit={event => { event.preventDefault(); if (report) void run(async () => { await api.reportMessage(report.conversationId, report.id, reason.trim()); setReport(null) }, "Report queued for delivery to owners and moderators.") }}><div className="community-field"><Label htmlFor="community-report-reason">Reason</Label><Textarea id="community-report-reason" value={reason} onChange={event => setReason(event.target.value)} maxLength={500} required placeholder="Why are you reporting this message?" /></div><StatusText error={error} /><DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={() => setReport(null)}>Cancel</Button><Button type="submit" disabled={busy || !reason.trim()}>Send report</Button></DialogFooter></form></DialogContent></Dialog>
  </div>
}
