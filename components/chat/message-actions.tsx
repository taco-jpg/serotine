"use client"

import { useRef, useState, type ComponentProps, type ReactNode } from "react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { MoreHorizontal, Reply } from "@/components/ui/icons"
import { usePressMenu } from "@/hooks/use-press-menu"

/** What you can do with one message. Beside the bubble on hover and focus; a right-click or a
 * long press anywhere on the message opens the same menu. */
export function MessageActions({ align, onReply, onCloseAutoFocus, children }: {
  align: "start" | "end"
  onReply?: () => void
  onCloseAutoFocus: ComponentProps<typeof DropdownMenuContent>["onCloseAutoFocus"]
  children: ReactNode
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  usePressMenu(trigger, ".message-line", () => setOpen(true))
  return <div className="message-actions">
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild><button ref={trigger} type="button" className="message-action" aria-label="Message actions" title="Message actions"><MoreHorizontal /></button></DropdownMenuTrigger>
      <DropdownMenuContent align={align} onCloseAutoFocus={onCloseAutoFocus}>{children}</DropdownMenuContent>
    </DropdownMenu>
    {/* A shortcut for the mouse. Keyboards and screen readers have Reply in the menu. */}
    {onReply && <button type="button" className="message-action" tabIndex={-1} aria-hidden="true" title="Reply" onClick={onReply}><Reply /></button>}
  </div>
}
