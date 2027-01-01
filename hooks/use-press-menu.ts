"use client"

import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react"
import { ignoreThisClick } from "@/lib/focus"

const LONG_PRESS = 420
// A right-click on these keeps the browser's own menu: open, copy or save the thing itself.
const OWN_MENU = "input, textarea, select, img, video, audio, [data-own-menu], .bubble a"
// A finger has no other way to the row's menu, so holding a photo, file or link opens it too.
const OWN_TOUCH = "input, textarea, select, audio, [data-own-menu]"
const VIDEO_CONTROLS = 64

/** Opens a row's menu from a right-click or a long press anywhere on the row that holds the
 * trigger. The visible button remains for keyboards, screen readers and hover.
 *
 * While the menu is open the row has data-menu. Styles use that instead of :has([aria-expanded]),
 * which makes the browser restyle the whole page every time any menu opens.
 *
 * Returns what to do with the focus when that menu closes: a press never touched the button, so
 * whoever was writing goes on writing, and nobody else gets a ring around a button they never used. */
export function usePressMenu(trigger: RefObject<HTMLElement | null>, scope: string, shown: boolean, onOpen: () => void) {
  const open = useRef(onOpen)
  open.current = onOpen
  useLayoutEffect(() => {
    const row = shown && trigger.current?.closest<HTMLElement>(scope)
    if (!row) return
    row.dataset.menu = ""
    return () => { delete row.dataset.menu }
  }, [shown, trigger, scope])
  const writing = useRef<HTMLElement | null | undefined>(undefined)
  useEffect(() => {
    const row = trigger.current?.closest<HTMLElement>(scope)
    if (!row) return
    let timer: ReturnType<typeof setTimeout> | undefined, focused: Element | null = null, held = false, pressedAt = 0, from = { x: 0, y: 0 }
    const release = () => { held = false; clearTimeout(timer) }
    const usable = (event: Event, own: string) => event.target instanceof Element && !event.target.closest(own) && !(trigger.current as HTMLButtonElement | null)?.disabled
    const show = () => { writing.current = focused?.matches("input, textarea") ? focused as HTMLElement : null; open.current() }
    // The button is still down when a right-click opens the menu. Letting go over an item must not
    // choose it: only a press that started in the menu does.
    const awaitRelease = () => {
      const end = (event: PointerEvent) => { if (event.type === "pointerup") event.stopPropagation(); for (const type of ["pointerup", "pointerdown", "pointercancel"] as const) window.removeEventListener(type, end, true) }
      for (const type of ["pointerup", "pointerdown", "pointercancel"] as const) window.addEventListener(type, end, true)
    }
    // A press moves the focus before the menu opens, so look first.
    const pointerDown = () => { focused = document.activeElement }
    const openFromTouch = () => { release(); pressedAt = Date.now(); show() }
    const contextMenu = (event: MouseEvent) => {
      // Android reports a long press here as well, sometimes before the timer below.
      if (held) { event.preventDefault(); openFromTouch(); return }
      if (Date.now() - pressedAt < 1000) { event.preventDefault(); return }
      if (!usable(event, OWN_MENU) || window.getSelection()?.toString()) return
      event.preventDefault(); awaitRelease(); show()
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
    // Lifting the finger after a long press must not also open the photo, follow the row's link
    // or choose what the menu has put under it.
    const touchEnd = () => { release(); if (pressedAt) { pressedAt = Date.now(); ignoreThisClick() } }
    row.addEventListener("pointerdown", pointerDown, true)
    row.addEventListener("contextmenu", contextMenu)
    row.addEventListener("touchstart", touchStart, { passive: true })
    row.addEventListener("touchmove", touchMove, { passive: true })
    row.addEventListener("touchend", touchEnd)
    row.addEventListener("touchcancel", release)
    return () => {
      release()
      row.removeEventListener("pointerdown", pointerDown, true); row.removeEventListener("contextmenu", contextMenu); row.removeEventListener("touchstart", touchStart); row.removeEventListener("touchmove", touchMove)
      row.removeEventListener("touchend", touchEnd); row.removeEventListener("touchcancel", release);
    }
  }, [trigger, scope])
  return useCallback((event: Event) => {
    const field = writing.current
    writing.current = undefined
    if (field === undefined || event.defaultPrevented) return
    event.preventDefault()
    if (field?.isConnected) field.focus({ preventScroll: true })
  }, [])
}
