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

/** Drops clicks for a moment after the button under the pointer has been replaced by another one. */
export function ignoreClicksFor(milliseconds: number) {
  const stop = (event: Event) => { event.preventDefault(); event.stopPropagation() }
  window.addEventListener("click", stop, true)
  setTimeout(() => window.removeEventListener("click", stop, true), milliseconds)
}
