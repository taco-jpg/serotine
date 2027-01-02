/** Small helpers for where the keyboard goes after a menu, a dialog or a press. */

/** Opens or returns to the message field, except on a phone, where that would raise the keyboard. */
export function focusMessageField() {
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return
  document.querySelector<HTMLTextAreaElement>('.chat-composer textarea[aria-label="Message"]:not(:disabled)')?.focus({ preventScroll: true })
}

/** The press that opened or closed a menu must not also press what lies under it. */
export function ignoreThisClick() {
  const stop = (event: Event) => { event.preventDefault(); event.stopPropagation(); done() }
  const done = () => {
    window.removeEventListener("click", stop, true)
    window.removeEventListener("pointerdown", done, true); window.removeEventListener("keydown", done, true)
  }
  window.addEventListener("click", stop, true)
  // Whatever is pressed next counts again.
  setTimeout(() => { window.addEventListener("pointerdown", done, true); window.addEventListener("keydown", done, true) })
}

/** After a button is replaced by another one in the same place, drops the second click of a double-click on it.
 * A press anywhere else is meant, however quickly it comes. */
export function ignoreDoubleClick(from: { clientX: number; clientY: number }, milliseconds: number) {
  const stop = (event: MouseEvent) => {
    if (!event.detail || Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY) > 12) return
    event.preventDefault(); event.stopPropagation()
  }
  window.addEventListener("click", stop, true)
  setTimeout(() => window.removeEventListener("click", stop, true), milliseconds)
}

/** Remember a real pointer activation before a control changes position. Keyboard activation is not a pointer repeat. */
export type PointerPress = { clientX: number; clientY: number; at: number }
export function rememberPointerPress(event?: { clientX: number; clientY: number; detail: number }): PointerPress | null {
  return event?.detail ? { clientX: event.clientX, clientY: event.clientY, at: Date.now() } : null
}

/** A fast repeated pointer in the same place can hit a different control after a layout change. */
export function isRepeatedPointerPress(from: PointerPress | null, event: { clientX: number; clientY: number }, milliseconds = 500): boolean {
  return from !== null && Date.now() - from.at < milliseconds && Math.hypot(event.clientX - from.clientX, event.clientY - from.clientY) <= 12
}
