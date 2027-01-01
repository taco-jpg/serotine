"use client"

import Link from "next/link"
import { useContext } from "react"
import { InboxContext } from "@/components/chat/inbox-context"
import { ChevronLeft } from "@/components/ui/icons"

/** Leads back to the list on a phone, with what is still unread there. */
export function BackLink() {
  const unread = useContext(InboxContext)?.unread ?? 0
  return <Link href="/chat" aria-label="Back to conversations" className="thread-back">
    <ChevronLeft />{unread > 0 && <span aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
  </Link>
}
