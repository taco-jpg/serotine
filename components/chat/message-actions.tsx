"use client"

import { useRef, useState, type ComponentProps, type ReactNode } from "react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { MoreHorizontal, Reply } from "@/components/ui/icons"
import { usePressMenu } from "@/hooks/use-press-menu"

/** On a touch screen, holding a message opens its menu, so its words can only be selected once
 * someone asks for it. Until that selection is gone, holding the text selects as usual. */
export function selectMessageText(row?: HTMLElement | null) {
  const text = row?.querySelector<HTMLElement>(".rich-text, [data-private-message] > p")
  if (!text) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const check = () => {
    clearTimeout(timer)
    const selection = window.getSelection()
    if (selection?.toString() && text.contains(selection.anchorNode)) return
    timer = setTimeout(() => { delete text.dataset.ownMenu; document.removeEventListener("selectionchange", check) }, 800)
  }
  text.dataset.ownMenu = ""
  window.getSelection()?.selectAllChildren(text)
  document.addEventListener("selectionchange", check)
}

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
  const returnFocus = usePressMenu(trigger, ".message-line", open, () => setOpen(true))
  return <div className="message-actions">
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild><button ref={trigger} type="button" className="message-action" aria-label="Message actions" title="Message actions"><MoreHorizontal /></button></DropdownMenuTrigger>
      <DropdownMenuContent align={align} onCloseAutoFocus={event => { onCloseAutoFocus?.(event); returnFocus(event) }}>{children}</DropdownMenuContent>
    </DropdownMenu>
    {/* A shortcut for the mouse. Keyboards and screen readers have Reply in the menu. */}
    {onReply && <button type="button" className="message-action" tabIndex={-1} aria-hidden="true" title="Reply" onClick={onReply}><Reply /></button>}
  </div>
}
