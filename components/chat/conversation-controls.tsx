"use client"

import { editableMentions } from "@/lib/mention-display"
import { useEffect, useRef, useState } from "react"
import { CheckSmall, Loader2, LogOut, Plus, UserMinus, X } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { QrScanner } from "@/components/qr-scanner"
import { focusMessageField } from "@/lib/focus"
import { MAX_MESSAGE_LENGTH } from "@/lib/protocol"
import { MessageFormattingPreview, MessageFormattingTools } from "@/components/chat/message-formatting"

const errorText = (error: unknown) => error instanceof Error ? error.message : "This change could not be saved. Try again."

export function PollCreator({ open, onOpenChange, onCreate }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreate: (question: string, options: string[]) => Promise<void>
}) {
  const [question, setQuestion] = useState("")
  const [options, setOptions] = useState(["", ""])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const valid = !!question.trim() && options.every(option => !!option.trim())
    && new Set(options.map(option => option.trim().toLocaleLowerCase())).size === options.length
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!valid || busy) return
    setBusy(true); setError("")
    try {
      await onCreate(question.trim(), options.map(option => option.trim()))
      setQuestion(""); setOptions(["", ""]); onOpenChange(false)
    } catch (cause) { setError(errorText(cause)) }
    finally { setBusy(false) }
  }
  return <Dialog open={open} onOpenChange={value => { if (!busy) onOpenChange(value) }}><DialogContent className="max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={event => { event.preventDefault(); focusMessageField() }}><DialogHeader><DialogTitle>Create a poll</DialogTitle><DialogDescription>Everyone in this conversation can choose one answer and change their vote.</DialogDescription></DialogHeader>
    <form className="stack" onSubmit={event => void submit(event)}>
      <div className="field"><Label htmlFor="poll-question">Question</Label><Input id="poll-question" required maxLength={240} value={question} disabled={busy} onChange={event => setQuestion(event.target.value)} placeholder="When should we meet?" /></div>
      <fieldset disabled={busy} className="min-w-0"><legend className="mb-1.5 !text-[length:var(--t2)] !font-medium">Answers</legend><div className="grid gap-2">{options.map((option, index) => <div key={index} className="relative"><Input aria-label={`Answer ${index + 1}`} required maxLength={120} value={option} placeholder={`Answer ${index + 1}`} className={options.length > 2 ? "!pr-12" : undefined} onChange={event => setOptions(current => current.map((item, i) => i === index ? event.target.value : item))} />{options.length > 2 && <button type="button" className="round absolute inset-y-0 right-1 my-auto !mx-0" aria-label={`Remove answer ${index + 1}`} title="Remove answer" onClick={() => setOptions(current => current.filter((_, i) => i !== index))}><X /></button>}</div>)}
        {options.length < 10 && <Button type="button" variant="ghost" className="justify-self-start" disabled={busy} onClick={() => setOptions(current => [...current, ""])}><Plus />Add answer</Button>}</div></fieldset>
      {options.every(option => option.trim()) && new Set(options.map(option => option.trim().toLocaleLowerCase())).size !== options.length && <p role="alert">Give each answer different text.</p>}
      {error && <p role="alert">{error}</p>}
      <DialogFooter><Button type="button" variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" disabled={busy || !valid}>{busy && <Loader2 className="size-4 animate-spin" />}Send poll</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>
}

export function PollCard({ question, options, votes, myPub, disabled, onVote }: {
  question: string
  options: { id: string; text: string }[]
  votes: Record<string, string>
  myPub: string
  disabled?: boolean
  onVote: (option: string) => Promise<void>
}) {
  // The choice shows at once; while one is being saved, the last tap is the one that counts.
  const [choice, setChoice] = useState<string | null>(null)
  const wanted = useRef<string | null>(null)
  const [error, setError] = useState("")
  const vote = async (option: string) => {
    const saving = wanted.current !== null
    wanted.current = option; setChoice(option); setError("")
    if (saving) return
    try {
      for (let saved = votes[myPub]; wanted.current !== saved;) { saved = wanted.current!; await onVote(saved) }
    } catch (cause) { setError(errorText(cause)) }
    finally { wanted.current = null; setChoice(null) }
  }
  const shown = choice === null ? votes : { ...votes, [myPub]: choice }
  const validVotes = Object.values(shown).filter(id => options.some(option => option.id === id))
  const total = validVotes.length
  return <div className="poll">
    <p className="poll-question" dir="auto">{question}</p>
    <div role="group" aria-label={question}>{options.map(option => {
      const count = validVotes.filter(id => id === option.id).length
      const selected = shown[myPub] === option.id
      return <button key={option.id} type="button" className="poll-option" disabled={disabled} aria-pressed={selected} onClick={() => { if (!selected) void vote(option.id) }}>
        <span aria-hidden="true" className="poll-mark">{selected && <CheckSmall />}</span>
        <span className="poll-text" dir="auto">{option.text}</span>
        <span className="poll-count">{count}<span className="sr-only"> {count === 1 ? "vote" : "votes"}</span></span>
        <span aria-hidden="true" className="poll-bar"><span style={{ transform: `translateX(${total ? (count / total - 1) * 100 : -100}%)` }} /></span>
      </button>
    })}</div>
    <p className="poll-total">{`${total} vote${total === 1 ? "" : "s"}`}</p>
    {error && <p role="alert">{error}</p>}
  </div>
}

export function EditMessageDialog({ message, displayName, onClose, onSave }: {
  message: { id: string; content: string; mentions?: string[] } | null
  displayName: (pub: string) => string
  onClose: () => void
  onSave: (id: string, content: string) => Promise<void>
}) {
  const [content, setContent] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const input = useRef<HTMLTextAreaElement>(null)
  const original = useRef({ text: "", restore: (text: string) => text })
  // Names are read once: one that changes while somebody writes must not replace their text.
  const nameOf = useRef(displayName)
  nameOf.current = displayName
  useEffect(() => {
    original.current = editableMentions(message?.content || "", message?.mentions, pub => nameOf.current(pub))
    setContent(original.current.text); setError("")
  }, [message])
  return <Dialog open={!!message} onOpenChange={open => { if (!open && !busy) onClose() }}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Edit message</DialogTitle><DialogDescription>The message will show an edited label for everyone in this conversation.</DialogDescription></DialogHeader><form className="stack" onSubmit={async event => {
    event.preventDefault()
    if (!message || busy || !content.trim()) return
    setBusy(true); setError("")
    try { await onSave(message.id, original.current.restore(content).trim()); onClose() } catch (cause) { setError(errorText(cause)) } finally { setBusy(false) }
  }}><Textarea ref={input} aria-label="Edited message" rows={5} maxLength={MAX_MESSAGE_LENGTH} disabled={busy} value={content} onChange={event => setContent(event.target.value)} /><div className="-my-2 -ml-2.5 flex flex-wrap gap-1"><MessageFormattingTools key={message?.id || "closed"} content={content} inputRef={input} disabled={busy || !message} onInsert={result => setContent(result.content)} /></div><MessageFormattingPreview content={content} />{error && <p role="alert">{error}</p>}<DialogFooter><Button type="button" variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || !content.trim() || content.trim() === original.current.text.trim()}>{busy && <Loader2 className="size-4 animate-spin" />}Save changes</Button></DialogFooter></form></DialogContent></Dialog>
}

export interface MemberLabel { pub: string; label: string }
export function GroupSettings({ groupName, members, candidates, canManage, left, ownerPub, myPub, onRename, onAdd, onRemove, onLeave, onDissolve, pendingInvitations, onRevoke }: {
  groupName: string
  members: MemberLabel[]
  candidates: MemberLabel[]
  canManage: boolean
  left: boolean
  ownerPub: string
  myPub: string
  onRename: (name: string) => Promise<void>
  onAdd: (pub: string) => Promise<void>
  onRemove: (pub: string) => Promise<void>
  onLeave: () => Promise<void>
  onDissolve: () => Promise<void>
  pendingInvitations: Array<{ id: string; label: string }>
  onRevoke: (id: string) => Promise<void>
}) {
  const [name, setName] = useState(groupName)
  const [newPub, setNewPub] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [remove, setRemove] = useState<MemberLabel | null>(null)
  // Admin identity does not change during membership reconciliation. Keep the
  // destructive action disabled then, rather than falling back to Leave group.
  const isAdmin = ownerPub === myPub
  const groupActionUnavailable = busy || (isAdmin && !canManage)
  const confirmGroupAction = () => {
    if (groupActionUnavailable) return
    void act(isAdmin ? onDissolve : onLeave)
  }
  const act = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError("")
    try { await action() } catch (cause) { setError(errorText(cause)) } finally { setBusy(false) }
  }
  return <div className="group-settings">
    {canManage && !left && <form className="field" onSubmit={event => { event.preventDefault(); void act(() => onRename(name.trim())) }}><Label htmlFor="group-rename">Group name</Label><div className="field-row"><Input id="group-rename" value={name} maxLength={80} required disabled={busy} onChange={event => setName(event.target.value)} /><Button type="submit" variant="secondary" disabled={busy || !name.trim() || name.trim() === groupName}>Save</Button></div></form>}
    <div><h3>Members · {members.length}</h3><ul>{members.map(member => <li key={member.pub} className="member"><IdentityIcon pubKey={member.pub} name={member.label} size={36} /><span>{member.pub === myPub ? "You" : member.label}</span>{member.pub === ownerPub && <small>Group admin</small>}{canManage && !left && member.pub !== myPub && <button type="button" className="round" aria-label={`Remove ${member.label} from group`} title="Remove from group" disabled={busy} onClick={() => setRemove(member)}><UserMinus /></button>}</li>)}</ul></div>
    {canManage && !left && <form className="set" onSubmit={event => { event.preventDefault(); void act(async () => { await onAdd(newPub.trim()); setNewPub("") }) }}>
      <div className="field"><Label htmlFor="group-add-member">Invite a member</Label><div className="field-row"><Input id="group-add-member" list="group-contact-candidates" required disabled={busy} value={newPub} onChange={event => setNewPub(event.target.value)} placeholder="Paste an address or link" maxLength={2048} spellCheck={false} autoComplete="off" /><datalist id="group-contact-candidates">{candidates.map(contact => <option key={contact.pub} value={contact.pub}>{contact.label}</option>)}</datalist><Button type="submit" variant="secondary" disabled={busy || !newPub.trim()}>Send invitation</Button></div>
      <p className="help">They must accept before becoming a member or receiving group messages. Invitations expire after seven days.</p></div>
      <QrScanner disabled={busy} onScan={address => {
        if (members.some(member => member.pub === address)) throw new Error("This person is already in the group.")
        setNewPub(address); setError("")
      }} /></form>}
    {error && <p role="alert">{error}</p>}
    {canManage && pendingInvitations.length > 0 && <div><h3>Pending invitations · {pendingInvitations.length}</h3><ul>{pendingInvitations.map(invitation => <li key={invitation.id} className="setting"><span>{invitation.label}</span><Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(() => onRevoke(invitation.id))}>Revoke</Button></li>)}</ul></div>}
    {isAdmin && !canManage && !left && <p role="status" className="help">Updating group membership. Dissolve group will be available when the update finishes.</p>}
    {left ? <p className="help">{members.length === 0 ? "This group is closed. Saved messages are still available here." : "You left this group. Saved messages are still available here."}</p> : confirmLeave ? <div className="set rule"><p>{isAdmin ? "Permanently dissolve this group? All invitations become invalid and no one can send more messages under this group address. Saved copies on other devices cannot be recalled." : "Leave this group? Your saved messages will remain on this device."}</p><DialogFooter><Button variant="secondary" disabled={busy} onClick={() => setConfirmLeave(false)}>Stay</Button><Button variant="destructive" disabled={groupActionUnavailable} onClick={confirmGroupAction}>{busy && <Loader2 className="size-4 animate-spin" />}{isAdmin ? "Dissolve group" : "Leave group"}</Button></DialogFooter></div> : <div className="rule -mb-2 !pt-2"><button type="button" className="details-row text-destructive" disabled={groupActionUnavailable} onClick={() => { if (!groupActionUnavailable) setConfirmLeave(true) }}><LogOut /><span>{isAdmin ? "Dissolve group" : "Leave group"}</span></button></div>}
    <Dialog open={!!remove} onOpenChange={open => { if (!open && !busy) setRemove(null) }}><DialogContent><DialogHeader><DialogTitle>Remove group member?</DialogTitle><DialogDescription>{remove?.label} will no longer receive new group messages.</DialogDescription></DialogHeader><DialogFooter><Button variant="secondary" disabled={busy} onClick={() => setRemove(null)}>Cancel</Button><Button variant="destructive" disabled={busy} onClick={() => void act(async () => { if (remove) { await onRemove(remove.pub); setRemove(null) } })}>Remove member</Button></DialogFooter></DialogContent></Dialog>
  </div>
}
