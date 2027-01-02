import { prefersCalm } from "./landing-client"

/** How far the door stands open, in radians: when the knob is touched, when it is let go and
 * swings on by itself, and when it is wide open. */
const AJAR = .1, ENOUGH = .4, WIDE = 1.26
/** Long enough to load a page over a slow connection; after that the door gives up and shuts. */
const PATIENCE = 6000

/** Hangs the door on its hinges. It follows the hand that pulls it, falls shut when it is let go
 * too soon, and once it is open it lets whoever opened it through. Returns what takes it down. */
export function hang(door: HTMLElement, knob: HTMLElement, goThrough: () => void): () => void {
  const scene = door.closest("section")!
  let angle = 0, speed = 0, goal = 0, frame = 0, before = 0
  let hand: { id: number; x: number; y: number; from: number } | null = null, pulled = false, leaving = false
  let light: HTMLElement | null = null, push: Animation | undefined, patience = 0

  const turn = (now: number) => {
    const passed = Math.min(40, now - before) / 16.7, pull = hand ? .2 : leaving ? .0022 : .02
    before = now
    speed = (speed + (goal - angle) * pull * passed) * (hand ? .55 : leaving ? .955 : .88) ** passed
    angle += speed * passed
    // It meets its frame, and the frame gives a little of that back.
    if (angle < 0) { angle = 0; speed = speed < -.01 ? speed * -.22 : 0 }
    const still = Math.abs(goal - angle) < .001 && Math.abs(speed) < .001
    if (still) { angle = goal; speed = 0 }
    scene.style.setProperty("--open", angle.toFixed(4)); door.dataset.open = angle.toFixed(4)
    if (leaving && !light && angle > WIDE * .56) walk()
    frame = still ? 0 : requestAnimationFrame(turn)
  }
  const swing = (to: number) => { goal = to; if (!frame) { before = performance.now(); frame = requestAnimationFrame(turn) } }

  const lift = () => {
    clearTimeout(patience)
    const covering = light
    light = null
    covering?.animate({ opacity: [1, 0] }, { duration: 420, easing: "ease-out", fill: "forwards" }).finished.finally(() => covering.remove())
  }
  // Through the doorway: the light in it grows until there is nothing else, and the next page is on the other side.
  const walk = () => {
    const box = door.getBoundingClientRect(), glow = getComputedStyle(door).getPropertyValue("--glow"), covering = light = document.createElement("div")
    covering.setAttribute("aria-hidden", "true"); covering.dataset.doorLight = ""
    Object.assign(covering.style, { position: "fixed", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`, zIndex: "2147483000", pointerEvents: "none", background: "currentColor", color: glow, boxShadow: "0 0 18px 20px currentColor" })
    document.body.append(covering)
    const around = scene.getBoundingClientRect(), timing = { duration: 620, easing: "cubic-bezier(.6, 0, .35, 1)", fill: "forwards" as const }
    scene.style.transformOrigin = `${box.left + box.width / 2 - around.left}px ${box.top + box.height * .55 - around.top}px`
    push = scene.animate({ transform: ["none", "scale(1.5)"] }, timing)
    const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    const reach = 1.1 * Math.max(Math.max(middle.x, innerWidth - middle.x) / box.width, Math.max(middle.y, innerHeight - middle.y) / box.height) * 2
    void covering.animate([{ transform: "none", opacity: 0 }, { opacity: 1, offset: .45 }, { transform: `scale(${reach})`, opacity: 1 }], timing).finished.then(() => {
      if (light !== covering) return
      covering.animate({ color: [glow, getComputedStyle(document.body).backgroundColor] }, { duration: 240, fill: "forwards" })
      patience = window.setTimeout(() => { lift(); push?.cancel(); leaving = false; swing(0) }, PATIENCE)
      goThrough()
    }).catch(() => {})
  }
  const open = () => {
    if (leaving) return
    hand = null; delete door.dataset.held
    // Without movement the door is simply a way in.
    if (prefersCalm()) return goThrough()
    leaving = true; swing(WIDE)
  }

  const down = (event: PointerEvent) => {
    pulled = false
    if (!leaving && event.isPrimary && !event.button) hand = { id: event.pointerId, x: event.clientX, y: event.clientY, from: angle }
  }
  const move = (event: PointerEvent) => {
    if (hand?.id !== event.pointerId) return
    const x = event.clientX - hand.x, y = event.clientY - hand.y
    if (!pulled) {
      if (Math.hypot(x, y) < 6) return
      pulled = true; door.dataset.held = ""; door.setPointerCapture(event.pointerId)
    }
    // Towards the hinge or towards you. Pulling the other way works too, only harder.
    swing(Math.min(WIDE, hand.from + Math.max(0, -x, y * .7, x * .5) / door.offsetWidth * 1.7))
  }
  const up = (event: PointerEvent) => {
    if (hand?.id !== event.pointerId) return
    hand = null; delete door.dataset.held
    if (!pulled) return
    if (event.type === "pointerup" && goal > ENOUGH) open()
    else swing(0)
    // The press that ends a pull is not a press on whatever lies under it.
    setTimeout(() => { pulled = false })
  }
  const press = (event: MouseEvent) => {
    const aside = (pulled && event.detail > 0) || leaving
    if (!aside && (!knob.contains(event.target as Node) || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return
    event.preventDefault(); event.stopPropagation()
    if (!aside) open()
  }
  const touch = (event: Event) => {
    if (hand || leaving || prefersCalm() || (event instanceof PointerEvent && event.pointerType !== "mouse")) return
    swing(event.type === "pointerenter" || (event.type === "focus" && knob.matches(":focus-visible")) ? AJAR : 0)
  }

  const heard: [HTMLElement, string, (event: never) => void, boolean?][] = [
    [door, "pointerdown", down], [door, "pointermove", move], [door, "pointerup", up], [door, "pointercancel", up], [door, "click", press, true],
    [knob, "pointerenter", touch], [knob, "pointerleave", touch], [knob, "focus", touch], [knob, "blur", touch],
  ]
  for (const [on, name, call, first] of heard) on.addEventListener(name, call as EventListener, first)
  return () => {
    for (const [on, name, call, first] of heard) on.removeEventListener(name, call as EventListener, first)
    cancelAnimationFrame(frame); lift(); push?.cancel()
    scene.style.removeProperty("--open"); delete door.dataset.open; delete door.dataset.held
  }
}
