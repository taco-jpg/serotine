"use client"

import { useEffect, useRef, type ReactNode } from "react"
import { ignoreThisClick } from "@/lib/focus"

const toggleFor = (menu?: Element | null) => menu?.id ? document.querySelector<HTMLElement>(`[aria-controls="${menu.id}"]`) : null

/** By the time a picker closes, the menu that lists its button is closed as well, so the focus
 * goes to the button that opens the menu, unless the choice already moved it to the message. */
export function focusAfterPicker(event: Event, trigger: HTMLElement | null) {
  const toggle = trigger && !trigger.offsetParent ? toggleFor(trigger.closest(".tool-menu")) : null
  if (!toggle) return
  event.preventDefault()
  if (!document.activeElement || document.activeElement === document.body) toggle.focus()
}

/** Everything the message field can add, listed by name above the "+" that opens it. It stays
 * mounted while closed, because the pickers opened from it keep their own state. */
export function ToolMenu({ id, open, onClose, children }: { id?: string; open: boolean; onClose?: () => void; children: ReactNode }) {
  const menu = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const toggle = () => toggleFor(menu.current)
    const outside = (event: Event) => {
      if (!(event.target instanceof Element) || menu.current?.contains(event.target) || toggle()?.contains(event.target)) return
      close.current?.()
      // Like every other menu: a click beside it only closes it. The message field stays live.
      if (!event.target.closest(".composer")) ignoreThisClick()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { close.current?.(); toggle()?.focus(); return }
      if (!["ArrowDown", "ArrowUp"].includes(event.key) || !(event.target instanceof Node) || !(menu.current?.contains(event.target) || toggle()?.contains(event.target))) return
      const items = [...menu.current!.querySelectorAll<HTMLButtonElement>("button.tool:not(:disabled)")]
      const from = items.indexOf(document.activeElement as HTMLButtonElement)
      event.preventDefault()
      items[event.key === "ArrowDown" ? (from + 1) % items.length : (from < 0 ? items.length : from + items.length - 1) % items.length]?.focus()
    }
    document.addEventListener("pointerdown", outside, true)
    document.addEventListener("keydown", key)
    return () => { document.removeEventListener("pointerdown", outside, true); document.removeEventListener("keydown", key) }
  }, [open, id])
  return <div ref={menu} id={id} className={`tool-menu ${open ? "" : "hidden"}`} onClick={event => {
    if (!(event.target instanceof Element) || !menu.current?.contains(event.target) || !event.target.closest("button.tool:not([data-keep-open])")) return
    if (menu.current.contains(document.activeElement)) toggleFor(menu.current)?.focus()
    onClose?.()
  }}>{children}</div>
}
