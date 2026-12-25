"use client"

import { useEffect, useRef, type RefObject } from "react"

const LONG_PRESS = 420
// These keep the browser's own menu: open, copy or save the thing itself.
const OWN_MENU = "input, textarea, select, img, video, audio, [data-own-menu], .bubble a"

/** Opens a row's menu from a right-click or a long press anywhere on the row that holds the
 * trigger. The visible button remains for keyboards, screen readers and hover. */
export function usePressMenu(trigger: RefObject<HTMLElement | null>, scope: string, onOpen: () => void) {
  const open = useRef(onOpen)
  open.current = onOpen
  useEffect(() => {
    const row = trigger.current?.closest<HTMLElement>(scope)
    if (!row) return
    let timer: ReturnType<typeof setTimeout> | undefined, pressedAt = 0, from = { x: 0, y: 0 }
    const cancel = () => clearTimeout(timer)
    const usable = (event: Event) => event.target instanceof Element && !event.target.closest(OWN_MENU) && !(trigger.current as HTMLButtonElement | null)?.disabled
    const contextMenu = (event: MouseEvent) => {
      if (!usable(event) || (pressedAt === 0 && !!window.getSelection()?.toString())) return
      event.preventDefault(); cancel()
      if (Date.now() - pressedAt > 1000) open.current()
    }
    // iOS never sends contextmenu for a long press, so time it here as well.
    const touchStart = (event: TouchEvent) => {
      cancel(); pressedAt = 0
      if (event.touches.length !== 1 || !usable(event)) return
      from = { x: event.touches[0].clientX, y: event.touches[0].clientY }
      timer = setTimeout(() => { pressedAt = Date.now(); open.current() }, LONG_PRESS)
    }
    const touchMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch || Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > 8) cancel()
    }
    // Lifting the finger after a long press must not also follow the row's link.
    const click = (event: MouseEvent) => { if (Date.now() - pressedAt < 1000) { event.preventDefault(); event.stopPropagation() } }
    row.addEventListener("contextmenu", contextMenu)
    row.addEventListener("touchstart", touchStart, { passive: true })
    row.addEventListener("touchmove", touchMove, { passive: true })
    row.addEventListener("touchend", cancel)
    row.addEventListener("touchcancel", cancel)
    row.addEventListener("click", click, true)
    return () => {
      cancel()
      row.removeEventListener("contextmenu", contextMenu); row.removeEventListener("touchstart", touchStart); row.removeEventListener("touchmove", touchMove)
      row.removeEventListener("touchend", cancel); row.removeEventListener("touchcancel", cancel); row.removeEventListener("click", click, true)
    }
  }, [trigger, scope])
}
