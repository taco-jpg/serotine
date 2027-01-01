"use client"

import { useEffect, useState } from "react"
import { Loader2, Phone, RotateCw, Settings2, Video } from "@/components/ui/icons"
import { useCalling } from "@/components/calling-provider"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import type { CallAvailability } from "@/lib/call-types"

export function CallActions({ conversationId, disabled }: { conversationId: string; disabled?: boolean }) {
  const { engine, snapshot, run, setSettingsOpen } = useCalling()
  const [open, setOpen] = useState(false)
  const [availability, setAvailability] = useState<CallAvailability>("checking")
  const [check, setCheck] = useState(0)
  const occupied = !!snapshot && !["idle", "ended", "declined", "unanswered", "busy", "failed"].includes(snapshot.phase)
  useEffect(() => {
    if (!open || !engine) return
    let cancelled = false
    setAvailability("checking")
    void engine.availability(conversationId).then(value => { if (!cancelled) setAvailability(value) }).catch(() => { if (!cancelled) setAvailability("unavailable") })
    return () => { cancelled = true }
  }, [open, conversationId, engine, check])
  const unavailable = disabled || !engine || !snapshot?.supported || occupied || availability !== "available"
  return <DropdownMenu open={open} onOpenChange={setOpen}>
    <DropdownMenuTrigger asChild><button type="button" className="thread-action" aria-label="Voice and video call options" title="Call"><Phone /></button></DropdownMenuTrigger>
    <DropdownMenuContent align="end" sideOffset={16} className="max-w-[calc(100vw-2rem)]">
      <DropdownMenuItem disabled={unavailable} onSelect={() => { if (engine) void run(() => engine.prepareOutgoing(conversationId, "audio")) }}><Phone />Voice call</DropdownMenuItem>
      <DropdownMenuItem disabled={unavailable} onSelect={() => { if (engine) void run(() => engine.prepareOutgoing(conversationId, "video")) }}><Video />Video call</DropdownMenuItem>
      <p role="status" className="max-w-64 px-2.5 py-1.5 text-[13px] leading-[1.45] text-muted-foreground">{!snapshot?.supported ? "This browser does not support calling." : occupied ? "Finish your current call before starting another." : availability === "checking" ? <span className="flex items-center gap-2"><Loader2 className="size-3 animate-spin" />Checking calling support…</span> : availability === "unavailable" ? "Calling is unavailable or unconfirmed. Both people need an updated Serotine open." : "Review your microphone and camera before ringing."}</p>
      {snapshot?.supported && !occupied && availability === "unavailable" && <DropdownMenuItem onSelect={event => { event.preventDefault(); setCheck(value => value + 1) }}><RotateCw />Check calling support again</DropdownMenuItem>}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => requestAnimationFrame(() => setSettingsOpen(true))}><Settings2 />Call privacy and notifications</DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
}
