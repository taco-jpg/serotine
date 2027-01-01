export const PRESSES = ["pointerdown", "pointermove", "wheel", "keydown", "touchstart"] as const
export const LISTEN = { capture: true, passive: true }

/** Runs `work` once, after the page is visible, `free`, and has had no input for `quiet` milliseconds. */
export function whenQuiet(work: () => void, quiet = 800, free = () => true) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    for (const name of PRESSES) window.removeEventListener(name, wait, LISTEN)
    document.removeEventListener("visibilitychange", wait)
  }
  const wait = () => {
    clearTimeout(timer)
    if (document.visibilityState === "visible") timer = setTimeout(() => { if (!free()) { wait(); return } stop(); work() }, quiet)
  }
  for (const name of PRESSES) window.addEventListener(name, wait, LISTEN)
  document.addEventListener("visibilitychange", wait)
  wait()
  return stop
}
