"use client"

import { useContext } from "react"
import Link from "next/link"
import { Bookmark, QrCode, UserRoundPlus } from "lucide-react"
import { InboxContext } from "@/components/chat/inbox-context"
import { useMessaging } from "@/components/messaging-provider"
import { Button } from "@/components/ui/button"
import { Lake } from "@/components/ui/lake"
import { conversationHref } from "@/lib/conversation-route"

export default function ChatIndexPage() {
  const { identity, ready } = useMessaging()
  const inbox = useContext(InboxContext)
  if (!inbox || !identity || !ready) return <p role="status" className="m-auto text-sm text-muted-foreground">Opening your inbox…</p>
  const { count, unread, addContact, invite } = inbox

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="lakeside flex min-h-full flex-col items-center justify-center px-6 pt-14 pb-[clamp(11rem,16vw,18rem)] text-center">
        <Lake />
        <h1 className="display-title text-[clamp(2.2rem,3.9vw,3.5rem)]">
          {count ? "Select a conversation" : "Start a conversation"}
        </h1>
        <p className="mt-3 max-w-sm text-[15px] leading-relaxed text-balance text-muted-foreground">
          {unread ? `You have ${unread} unread message${unread === 1 ? "" : "s"}.`
            : count ? "Choose a chat in your inbox or invite a friend."
              : "Add a friend with their address or QR code, or share yours so they can find you."}
        </p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          <Button className="h-11 has-[>svg]:px-5" onClick={addContact}><UserRoundPlus />Add a friend</Button>
          <Button variant="outline" className="h-11 has-[>svg]:px-5" onClick={invite}><QrCode />Share my QR code</Button>
        </div>
        <Link className="mt-4 inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-primary focus-visible:outline-2 focus-visible:outline-ring" href={conversationHref(identity.publicKey)}>
          <Bookmark className="size-4" /> Message yourself
        </Link>
      </div>
    </div>
  )
}
