"use client"

import { useEffect, useRef, type RefObject } from "react"

const LONG_PRESS = 420
// A right-click on these keeps the browser's own menu: open, copy or save the thing itself.
const OWN_MENU = "input, textarea, select, img, video, audio, [data-own-menu], .bubble a"
// A finger has no other way to the row's menu, so holding a photo, file or link opens it too.
const OWN_TOUCH = "input, textarea, select, audio, [data-own-menu]"
const VIDEO_CONTROLS = 64

/** Opens a row's menu from a right-click or a long press anywhere on the row that holds the
 * trigger. The visible button remains for keyboards, screen readers and hover. */
export function usePressMenu(trigger: RefObject<HTMLElement | null>, scope: string, onOpen: () => void) {
  const open = useRef(onOpen)
  open.current = onOpen
  useEffect(() => {
    const row = trigger.current?.closest<HTMLElement>(scope)
    if (!row) return
    let timer: ReturnType<typeof setTimeout> | undefined, held = false, pressedAt = 0, from = { x: 0, y: 0 }
    const release = () => { held = false; clearTimeout(timer) }
    const usable = (event: Event, own: string) => event.target instanceof Element && !event.target.closest(own) && !(trigger.current as HTMLButtonElement | null)?.disabled
    const openFromTouch = () => { release(); pressedAt = Date.now(); open.current() }
    const contextMenu = (event: MouseEvent) => {
      // Android reports a long press here as well, sometimes before the timer below.
      if (held) { event.preventDefault(); openFromTouch(); return }
      if (Date.now() - pressedAt < 1000) { event.preventDefault(); return }
      if (!usable(event, OWN_MENU) || window.getSelection()?.toString()) return
      event.preventDefault(); open.current()
    }
    // iOS never sends contextmenu for a long press, so time it here.
    const touchStart = (event: TouchEvent) => {
      release(); pressedAt = 0
      if (event.touches.length !== 1 || !usable(event, OWN_TOUCH)) return
      const touch = event.touches[0], video = (event.target as Element).closest("video")
      if (video && touch.clientY > video.getBoundingClientRect().bottom - VIDEO_CONTROLS) return
      held = true
      from = { x: touch.clientX, y: touch.clientY }
      timer = setTimeout(openFromTouch, LONG_PRESS)
    }
    const touchMove = (event: TouchEvent) => {
      const touch = event.touches[0]
      if (!touch || Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > 8) release()
    }
    // Lifting the finger after a long press must not also open the photo or follow the row's link.
    const touchEnd = () => { release(); if (pressedAt) pressedAt = Date.now() }
    const click = (event: MouseEvent) => { if (Date.now() - pressedAt < 1000) { event.preventDefault(); event.stopPropagation() } }
    row.addEventListener("contextmenu", contextMenu)
    row.addEventListener("touchstart", touchStart, { passive: true })
    row.addEventListener("touchmove", touchMove, { passive: true })
    row.addEventListener("touchend", touchEnd)
    row.addEventListener("touchcancel", release)
    row.addEventListener("click", click, true)
    return () => {
      release()
      row.removeEventListener("contextmenu", contextMenu); row.removeEventListener("touchstart", touchStart); row.removeEventListener("touchmove", touchMove)
      row.removeEventListener("touchend", touchEnd); row.removeEventListener("touchcancel", release); row.removeEventListener("click", click, true)
    }
  }, [trigger, scope])
}
