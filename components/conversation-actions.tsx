"use client"

import { useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Archive, ArchiveRestore, Loader2, MoreHorizontal, Trash2, UserRound, Users } from "@/components/ui/icons"
import { ProfileSharingDialog, ProfileViewDialog } from "@/components/profile/profile-settings"
import { useMessaging } from "@/components/messaging-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { usePressMenu } from "@/hooks/use-press-menu"
import { conversationFromPathname } from "@/lib/conversation-route"
import type { ConversationRecord } from "@/lib/messaging-types"

const errorText = (cause: unknown) => cause instanceof Error ? cause.message : "This chat could not be updated. Please try again."

const ARCHIVED = "Chat archived. Its messages are saved in Archived."
const DELETED = "Chat and saved history deleted from this device."

/** One menu for a chat, on its inbox row and in its header. What you can do now comes first,
 * anything that removes something comes last. */
export function ConversationActions({ conversation, disabled = false, header = false, children, destructive, onError, onNotice }: {
  conversation: ConversationRecord
  disabled?: boolean
  header?: boolean
  children?: React.ReactNode
  destructive?: React.ReactNode
  onError: (message: string) => void
  onNotice?: (message: string) => void
}) {
  const messaging = useMessaging()
  const router = useRouter()
  const [sharingOpen, setSharingOpen] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState("")
  const actionLock = useRef(false)
  const openDeleteAfterMenu = useRef(false)
  const cancelDelete = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const returnFocus = usePressMenu(trigger, ".chat-row", open, () => setOpen(true))
  const restoreLabel = conversation.blocked ? "Unarchive chat" : conversation.request ? "Restore to requests" : "Restore to inbox"

  /** The open chat is gone, and its own notice with it: the inbox says what happened. */
  function leave(notice: string) {
    if (conversationFromPathname(window.location.pathname) !== conversation.id) return
    router.replace("/chat")
    window.dispatchEvent(new CustomEvent("serotine:inbox-notice", { detail: notice }))
  }

  async function archive() {
    if (actionLock.current) return
    actionLock.current = true
    setBusy(true); onError("")
    try {
      await messaging.archiveConversation(conversation.id, !conversation.archived)
      onNotice?.(conversation.archived
        ? conversation.blocked ? "Chat unarchived. This person is still blocked." : conversation.request ? "Chat restored to message requests." : "Chat restored to your inbox."
        : ARCHIVED)
      if (!conversation.archived) leave(ARCHIVED)
    } catch (cause) { onError(errorText(cause)) }
    finally { actionLock.current = false; setBusy(false) }
  }

  async function deleteChat() {
    if (actionLock.current) return
    actionLock.current = true
    setBusy(true); setDeleteError(""); onError("")
    try {
      await messaging.deleteConversation(conversation.id)
      setDeleteOpen(false)
      onNotice?.(DELETED)
      leave(DELETED)
    } catch (cause) { setDeleteError(errorText(cause)) }
    finally { actionLock.current = false; setBusy(false) }
  }

  // Notes to yourself have nobody to block and always keep their place in the inbox.
  const own = conversation.kind === "self"
  return <>
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild><button ref={trigger} type="button" className={header ? "thread-action" : "chat-row-menu"} aria-label={`Options for ${conversation.name}`} title={header ? "More options" : "Chat options"} aria-busy={busy} disabled={disabled || busy || !messaging.ready}>{busy ? <Loader2 className="animate-spin" /> : <MoreHorizontal />}</button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={header ? 16 : 6} onCloseAutoFocus={event => {
        if (!openDeleteAfterMenu.current) { returnFocus(event); return }
        event.preventDefault()
        openDeleteAfterMenu.current = false
        trigger.current?.focus({ preventScroll: true })
        setDeleteError(""); setDeleteOpen(true)
      }}>
        {children}
        {conversation.kind === "direct" && <>{children && header && <DropdownMenuSeparator />}<DropdownMenuItem onSelect={() => setProfileOpen(true)}><UserRound />View profile</DropdownMenuItem>{!conversation.request && !conversation.blocked && <DropdownMenuItem onSelect={() => setSharingOpen(true)}><Users />Profile sharing</DropdownMenuItem>}</>}
        {!own && <>
          {(children || conversation.kind === "direct") && <DropdownMenuSeparator />}
          <DropdownMenuItem disabled={busy} onSelect={() => void archive()}>{conversation.archived ? <ArchiveRestore /> : <Archive />}{conversation.archived ? restoreLabel : "Archive chat"}</DropdownMenuItem>
          {destructive}
          <DropdownMenuItem disabled={busy} variant="destructive" onSelect={() => { openDeleteAfterMenu.current = true }}><Trash2 />Delete chat…</DropdownMenuItem>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
    {sharingOpen && <ProfileSharingDialog peer={conversation.id} onClose={() => setSharingOpen(false)} />}
    {profileOpen && <ProfileViewDialog peer={conversation.id} onClose={() => setProfileOpen(false)} />}
    <Dialog open={deleteOpen} onOpenChange={open => { if (!actionLock.current) setDeleteOpen(open) }}>
      <DialogContent showCloseButton={!busy} onOpenAutoFocus={event => { event.preventDefault(); cancelDelete.current?.focus() }}>
        <DialogHeader><DialogTitle>Delete this chat?</DialogTitle><DialogDescription className="break-words">Delete the saved messages and files for {conversation.name} from this device. This cannot be undone.</DialogDescription></DialogHeader>
        <p className="text-sm leading-relaxed text-muted-foreground">Your contacts stay saved. This does not delete anyone else’s copy or leave a group. New messages may make this chat appear again.</p>
        <p className="text-sm leading-relaxed text-muted-foreground">To hide the chat and keep its history, choose Archive chat instead.</p>
        {deleteError && <p role="alert" className="break-words text-sm text-destructive">{deleteError}</p>}
        <DialogFooter><Button ref={cancelDelete} variant="outline" disabled={busy} onClick={() => setDeleteOpen(false)}>Cancel</Button><Button variant="destructive" disabled={busy} onClick={() => void deleteChat()}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}Delete chat</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
