"use client"

import { rustClient } from "@/lib/rust-client"
import { createElement, useContext } from "react"
import { PEER_ONLY } from "@/lib/peer-mode"
import Link from "next/link"
import { InboxContext } from "@/components/chat/inbox-context"
import { useMessaging } from "@/components/messaging-provider"
import { AppLogo } from "@/components/ui/app-logo"
import { Button } from "@/components/ui/button"
import { Bookmark, QrCode, Search, UserRoundPlus } from "@/components/ui/icons"
import { conversationHref } from "@/lib/conversation-route"

const components = { peerOnly: PEER_ONLY, createElement, Link, AppLogo, Button, Bookmark, QrCode, Search, UserRoundPlus }

/** The space beside the inbox while no conversation is open. */
export default function ChatIndexPage() {
  const { identity, ready } = useMessaging()
  const inbox = useContext(InboxContext)
  if (rustClient) return rustClient.renderWelcome(components, ready && identity ? inbox : null,
    identity ? conversationHref(identity.publicKey) : "")
  if (!inbox || !identity || !ready) return <p role="status" className="m-auto text-sm text-muted-foreground">Opening your inbox…</p>
  const { count, unread, addContact, invite, search, shortcut } = inbox

  if (count) return (
    <div className="welcome">
      <AppLogo compact />
      <h1 className="sr-only">Select a conversation</h1>
      <p role="status" className="sr-only">{unread ? `You have ${unread} unread message${unread === 1 ? "" : "s"}.` : "You’re all caught up."}</p>
      <ul>
        <li><button type="button" onClick={addContact}><UserRoundPlus />Add contact</button></li>
        <li><button type="button" onClick={search}><Search />Search{shortcut && <kbd>{shortcut}</kbd>}</button></li>
        <li><button type="button" onClick={invite}><QrCode />Invite a friend</button></li>
        {!PEER_ONLY && <li><Link href={conversationHref(identity.publicKey)}><Bookmark />Message yourself</Link></li>}
      </ul>
    </div>
  )
  const quiet = "bg-card text-foreground shadow-[var(--lift)] hover:bg-card hover:text-primary"
  return (
    <div className="welcome">
      <AppLogo compact />
      <h1>Start a conversation</h1>
      <p>{PEER_ONLY ? "Add each other as contacts, then open the chat and exchange connection codes. Both devices must stay online." : "Add someone with their address or QR code, or invite a friend with yours."}</p>
      <div className="welcome-actions">
        <Button onClick={addContact}><UserRoundPlus />Add contact</Button>
        <Button className={quiet} onClick={invite}><QrCode />Invite a friend</Button>
        {!PEER_ONLY && <Button asChild className={quiet}><Link href={conversationHref(identity.publicKey)}><Bookmark />Message yourself</Link></Button>}
      </div>
    </div>
  )
}
