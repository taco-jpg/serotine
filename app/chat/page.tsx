"use client"

import { useContext } from "react"
import Link from "next/link"
import { InboxContext } from "@/components/chat/inbox-context"
import { useMessaging } from "@/components/messaging-provider"
import { AppLogo } from "@/components/ui/app-logo"
import { Button } from "@/components/ui/button"
import { Bookmark, QrCode, UserRoundPlus } from "@/components/ui/icons"
import { conversationHref } from "@/lib/conversation-route"

/** The space beside the inbox while no conversation is open. */
export default function ChatIndexPage() {
  const { identity, ready } = useMessaging()
  const inbox = useContext(InboxContext)
  if (!inbox || !identity || !ready) return <p role="status" className="m-auto text-sm text-muted-foreground">Opening your inbox…</p>
  const { count, unread, addContact, invite } = inbox

  const quiet = "bg-[var(--well)] text-foreground shadow-[var(--lift)] hover:bg-[var(--well)] hover:text-primary"
  return (
    <div className="welcome">
      <AppLogo compact />
      <h1>{count ? "Select a conversation" : "Start a conversation"}</h1>
      <p>
        {unread ? `You have ${unread} unread message${unread === 1 ? "" : "s"}.`
          : count ? "You’re all caught up."
            : "Add a friend with their address or QR code, or share yours so they can find you."}
      </p>
      <div className="welcome-actions">
        <Button className={count ? quiet : ""} onClick={addContact}><UserRoundPlus />Add a friend</Button>
        <Button className={quiet} onClick={invite}><QrCode />Share my QR code</Button>
        <Button asChild className={quiet}><Link href={conversationHref(identity.publicKey)}><Bookmark />Message yourself</Link></Button>
      </div>
    </div>
  )
}
