"use client"

import { useEffect, useRef, type ReactNode } from "react"

/** Everything the message field can add, listed by name above the "+" that opens it. It stays
 * mounted while closed, because the pickers opened from it keep their own state. */
export function ToolMenu({ id, open, onClose, children }: { id?: string; open: boolean; onClose?: () => void; children: ReactNode }) {
  const menu = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const toggle = () => id ? document.querySelector<HTMLElement>(`[aria-controls="${id}"]`) : null
    const outside = (event: Event) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target) && !toggle()?.contains(event.target)) close.current?.()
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
    if (event.target instanceof Element && menu.current?.contains(event.target) && event.target.closest("button.tool:not([data-keep-open])")) onClose?.()
  }}>{children}</div>
}
