"use client"

import { PEER_ONLY } from "@/lib/peer-mode"
import { useRef, useState } from "react"
import { WarmUp } from "@/components/warm-up"
import { AccountTools } from "@/components/account-tools"
import { useAppearance } from "@/components/mode-toggle"
import { Bell, Check, Copy, MonitorSmartphone, Puzzle, QrCode, UserRound } from "@/components/ui/icons"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { shortAddress, type Identity } from "@/lib/identity"
import type { MessagingContextValue } from "@/lib/messaging-types"

const STATUS = {
  online: PEER_ONLY ? { short: "Peer to peer", full: "Peer to peer · no relay" } : { short: "Connected", full: "Inbox connected" },
  connecting: { short: "Connecting…", full: "Connecting inbox…" },
  offline: { short: "Offline", full: "Inbox sync unavailable" },
}

/** You, your connection and every setting, behind your own picture. */
export function AccountMenu({ identity, name, status, copied, onCopy, onInvite, onProfile, onSettings, onPlugins }: {
  identity: Identity
  name: string
  status: MessagingContextValue["status"]
  copied: boolean
  onCopy: () => void
  onInvite: () => void
  onProfile: () => void
  onSettings: () => void
  onPlugins: () => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [toolsOpen, setToolsOpen] = useState(false)
  const { label, recoveryStyle, items, dialog } = useAppearance(trigger)
  // Dialogs opened from a menu item wait a frame so the menu hands focus back first.
  const later = (action: () => void) => () => requestAnimationFrame(action)
  const contents = <>
    <div className="account-card">
      <IdentityIcon pubKey={identity.publicKey} name={name || undefined} size={40} />
      <p><span>{name || "Your identity"}</span><span>{STATUS[status].short}</span></p>
    </div>
    <DropdownMenuItem onSelect={later(onProfile)}><UserRound />Edit profile</DropdownMenuItem>
    <DropdownMenuItem onSelect={later(onInvite)}><QrCode />Invite a friend</DropdownMenuItem>
    <DropdownMenuItem onSelect={event => { event.preventDefault(); onCopy() }}>{copied ? <Check /> : <Copy />}<span className="min-w-0 flex-1 whitespace-nowrap">{copied ? "Address copied" : "Copy my address"}</span><span className="menu-hint">{shortAddress(identity.publicKey)}</span></DropdownMenuItem>
    <DropdownMenuSeparator />
    <DropdownMenuItem onSelect={later(onSettings)}><Bell />Notifications and privacy</DropdownMenuItem>
    <DropdownMenuItem onSelect={later(() => setToolsOpen(true))}><MonitorSmartphone />Backups and linked devices</DropdownMenuItem>
    <DropdownMenuItem onSelect={later(onPlugins)}><Puzzle />Plugins</DropdownMenuItem>
    <DropdownMenuSeparator />
    <div role="group" aria-label={label}>{items}</div>
  </>
  return <>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button ref={trigger} type="button" className="account-button" data-status={status} aria-label="Account and settings" title={STATUS[status].full}>
          <IdentityIcon pubKey={identity.publicKey} name={name || undefined} size={32} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} style={recoveryStyle} className="w-76">
        {contents}
      </DropdownMenuContent>
    </DropdownMenu>
    <span role="status" className="sr-only">{STATUS[status].full}</span>
    <AccountTools identity={identity} open={toolsOpen} onOpenChange={setToolsOpen} />
    {dialog}
    <WarmUp>{contents}</WarmUp>
  </>
}
