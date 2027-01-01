"use client"

import { FIGURE } from "@/components/ui/figure"
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react"
import { ArrowUp, Ticks } from "@/components/ui/icons"
import { MAX_SEAL_INPUT, DEFAULT_SEAL_TEXT, placeholderPacket, toHex } from "./landing-seal"
import { prefersCalm, useHydrated, usePacket, useSeal } from "./landing-client"
import styles from "./landing.module.css"

/** The figure from the app icon: a keyhole, or somebody standing there. */
const FIGURE_BOX = "0 0 364 496"

/* ── The light ──────────────────────────────────────────────────────────────── */

/** Lays a flat sheet on the floor as the shadow of something standing between `left` and `right`.
 * Every edge runs away from the light, as it does on a real floor. */
function cast(left: number, right: number, light: { x: number; height: number }, length: number, width: number, depth: number) {
  const grow = (light.height + length) / light.height
  const farLeft = light.x + (left - light.x) * grow
  const near = 1 / grow, a = (right - left) / width
  const b = (near * farLeft - left) / depth, e = length * near / depth, g = (near - 1) / depth
  return `matrix3d(${a},0,0,0,${b},${e},0,${g},0,0,1,0,${left},0,0,1)`
}

/** Moves one light over a scene. It drifts by itself until somebody points at it. */
function useLight(scene: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = scene.current
    if (!root) return
    const floor = root.querySelector<HTMLElement>("[data-floor]")!, sun = root.querySelector<HTMLElement>("[data-sun]")
    const calm = prefersCalm()
    const light = { x: root.clientWidth * .72, y: root.clientHeight * .2 }, goal = { ...light }
    let held = 0, frame = 0, visible = false, last = ""
    const draw = (now: number) => {
      frame = 0
      const width = root.clientWidth, horizon = floor.offsetTop, room = floor.offsetHeight
      if (!calm && now > held) { goal.x = width * (.54 + .25 * Math.sin(now / 5200 + .6)); goal.y = horizon * (.3 + .14 * Math.cos(now / 4100)) }
      const ease = calm ? 1 : .09
      light.x += (goal.x - light.x) * ease; light.y += (goal.y - light.y) * ease
      const height = Math.max(horizon - light.y, 120)
      if (sun) sun.style.transform = `translate(${light.x}px, ${light.y}px)`
      for (const shadow of floor.querySelectorAll<HTMLElement>("[data-shadow]")) {
        const thing: HTMLElement | null = root.querySelector(`[data-stands="${shadow.dataset.shadow}"]`)
        if (!thing || !thing.offsetWidth) { shadow.style.visibility = "hidden"; continue }
        const size = thing.offsetWidth
        let left = 0
        for (let node: HTMLElement | null = thing; node && node !== root; node = node.offsetParent as HTMLElement | null) left += node.offsetLeft
        const length = room * Math.min(1.5, Math.max(.62, .96 * (thing.offsetHeight / 120) ** .32 * (horizon * .62 / height) ** .7))
        const depth = room * 1.16, bytes = Number(shadow.dataset.bytes)
        shadow.style.visibility = "visible"
        shadow.style.width = `${size}px`; shadow.style.height = `${depth}px`
        // As large as the bytes allow: a longer message really is a bigger one.
        if (bytes) shadow.style.fontSize = `${Math.min(size / 5.4, Math.sqrt((size - 24) * (depth - 20) / (bytes * 2.62)) * .93)}px`
        shadow.style.transform = cast(left, left + size, { x: light.x, height }, length, size, depth)
      }
      const state = `${light.x.toFixed(1)} ${light.y.toFixed(1)}`
      if (visible && (!calm || state !== last)) { last = state; frame = requestAnimationFrame(draw) }
    }
    const wake = () => { last = ""; if (!frame) frame = requestAnimationFrame(draw) }
    const point = (event: PointerEvent) => {
      const box = root.getBoundingClientRect()
      goal.x = event.clientX - box.left
      goal.y = Math.min(Math.max(event.clientY - box.top, 40), floor.offsetTop - 130)
      held = performance.now() + 3500
      wake()
    }
    const watch = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) wake() })
    const resize = new ResizeObserver(wake)
    watch.observe(root); resize.observe(root)
    for (const thing of root.querySelectorAll("[data-stands]")) resize.observe(thing)
    const change = new MutationObserver(wake)
    change.observe(root, { childList: true, subtree: true, characterData: true })
    root.addEventListener("pointermove", point); root.addEventListener("pointerdown", point)
    return () => { cancelAnimationFrame(frame); watch.disconnect(); resize.disconnect(); change.disconnect(); root.removeEventListener("pointermove", point); root.removeEventListener("pointerdown", point) }
  }, [scene])
}

function PacketShadow({ of, packet, kind }: { of: string; packet: Uint8Array; kind: "you" | "mara" }) {
  return <p data-shadow={of} data-bytes={packet.length} data-kind={kind} className={styles.packet} {...(of === "draft" ? { "data-seal-output": "" } : {})}>{toHex(packet)}</p>
}

function FigureShadow({ of }: { of: string }) {
  return <svg data-shadow={of} className={styles.figureShadow} viewBox={FIGURE_BOX} preserveAspectRatio="none"><path d={FIGURE} transform="matrix(1 0 0 -1 0 496)" /></svg>
}

/* ── What Mara says ─────────────────────────────────────────────────────────── */

const SAYINGS = ["My lips are sealed.", "Ha! Deal.", "On it.", "Got it. Burn after reading?", "You had me at hello."]
function answer(text: string, turn: number) {
  if (/\b(hi|hey|hello|hallo|hola|yo)\b/i.test(text)) return "Hey you!"
  if (/\b(dad|secret|surprise|party|tell)\b/i.test(text)) return turn ? "He suspects nothing." : SAYINGS[0]
  if (/\b(love|miss)\b/i.test(text)) return "Aw. Right back at you."
  if (/\?\s*$/.test(text)) return "Ask me over coffee."
  return SAYINGS[1 + turn % (SAYINGS.length - 1)]
}

/* ── The opening ────────────────────────────────────────────────────────────── */

export function Opening({ children }: { children: ReactNode }) {
  const scene = useRef<HTMLElement>(null), field = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState(DEFAULT_SEAL_TEXT)
  const [state, setState] = useState<"draft" | "sent" | "read">("draft")
  const [reply, setReply] = useState<string | null>(null)
  const { send } = useSeal(), id = useId(), hydrated = useHydrated()
  const packet = usePacket(text), replyPacket = usePacket(reply || "…")
  const turn = useRef(0), timers = useRef<ReturnType<typeof setTimeout>[]>([]), touched = useRef(false)
  useLight(scene)

  const later = (run: () => void, wait: number) => { timers.current.push(setTimeout(run, wait)) }
  const clear = () => { timers.current.forEach(clearTimeout); timers.current = [] }
  const submit = (words: string) => {
    const said = words.trim()
    if (!said) return field.current?.focus()
    clear(); void send(said)
    setText(said); setState("sent"); setReply(null)
    const hop = scene.current?.querySelector(`.${styles.draft}`)
    if (!prefersCalm()) hop?.animate([{ transform: "none" }, { transform: "translateY(-22px) rotate(-1.2deg)", easing: "ease-in" }, { transform: "none" }], { duration: 380, easing: "ease-out" })
    later(() => { setState("read"); setReply("") }, 620)
    later(() => { setReply(answer(said, turn.current++)) }, 1900)
  }

  // It writes the first message itself, once, unless somebody is quicker.
  const start = useRef(submit)
  useEffect(() => { start.current = submit })
  useEffect(() => {
    if (prefersCalm()) return
    let index = 0
    const queue = timers.current
    const type = () => {
      if (touched.current) return
      index += 1
      setText(DEFAULT_SEAL_TEXT.slice(0, index))
      if (index < DEFAULT_SEAL_TEXT.length) queue.push(setTimeout(type, DEFAULT_SEAL_TEXT[index - 1] === "." ? 420 : 46))
      else queue.push(setTimeout(() => { if (!touched.current) start.current(DEFAULT_SEAL_TEXT) }, 700))
    }
    setText("")
    queue.push(setTimeout(type, 300))
    return () => queue.forEach(clearTimeout)
  }, [])

  const begin = () => { if (!touched.current) { touched.current = true; clear() } }
  return <section ref={scene} className={`${styles.scene} ${styles.opening}`} aria-labelledby="hero-title">
    <span data-sun className={styles.sun} aria-hidden="true" />
    <div className={styles.words}>{children}</div>
    <div className={styles.ground}>
      <form data-stands="draft" data-state={state} data-seal className={styles.draft} onSubmit={event => { event.preventDefault(); begin(); submit(text); if (event.currentTarget.contains(document.activeElement)) field.current?.focus() }}>
        <label htmlFor={id} className="sr-only">Your message to Mara</label>
        <div className={styles.grow} data-words={`${text || "Say something"} `}>
          <textarea ref={field} id={id} data-waiting={!hydrated || undefined} name="seal-note" rows={1} value={text} readOnly={!hydrated} maxLength={MAX_SEAL_INPUT} placeholder="Say something" autoComplete="off" spellCheck={false} data-seal-input
            onFocus={event => { begin(); event.currentTarget.select() }}
            onChange={event => { begin(); setText(event.target.value.replaceAll("\n", " ")); setState("draft") }}
            onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); submit(text) } }} />
        </div>
        {state === "draft" ? <button type="submit" aria-label="Send to Mara" title="Send" disabled={!hydrated || !text.trim()} className={styles.send} onMouseDown={event => event.preventDefault()}><ArrowUp /></button>
          : <span className={styles.ticks} data-read={state === "read" || undefined}><Ticks double={state === "read"} /><span className="sr-only">{state === "read" ? "Read" : "Sent"}</span></span>}
      </form>
      <div className={styles.friend}>
        {reply !== null && <p data-stands="reply" key={reply} className={styles.reply} data-seal-recipient={reply || undefined}>{reply || <span className={styles.dots} aria-label="Mara is typing"><i /><i /><i /></span>}</p>}
        <div data-stands="mara" className={styles.figure} data-hop={reply ? turn.current % 2 : undefined}><svg viewBox={FIGURE_BOX} role="img" aria-label="Mara"><path d={FIGURE} /></svg></div>
      </div>
    </div>
    <div data-floor className={styles.floor} aria-hidden="true">
      <FigureShadow of="mara" />
      {reply !== null && <PacketShadow of="reply" kind="mara" packet={reply ? replyPacket : placeholderPacket("")} />}
      <PacketShadow of="draft" kind="you" packet={packet} />
    </div>
    <p className="sr-only" role="status">{reply ? `Mara: ${reply}` : ""}</p>
    <p className="sr-only">The long shadow of each message is filled with its encrypted bytes, which are all the server would receive.</p>
  </section>
}

/* ── The end ────────────────────────────────────────────────────────────────── */

export function Ending({ children, footer }: { children: ReactNode; footer: ReactNode }) {
  const scene = useRef<HTMLElement>(null)
  useLight(scene)
  return <section ref={scene} className={`${styles.scene} ${styles.ending}`} aria-labelledby="closing-title">
    <span data-sun className={styles.sun} aria-hidden="true" />
    <div className={styles.words}>{children}</div>
    <div className={styles.ground} aria-hidden="true">
      {[1, .78, .6].map((size, index) => <div key={size} data-stands={`end-${index}`} className={styles.figure} style={{ "--size": size } as CSSProperties}><svg viewBox={FIGURE_BOX}><path d={FIGURE} /></svg></div>)}
    </div>
    <div data-floor className={styles.floor}>
      {[0, 1, 2].map(index => <FigureShadow key={index} of={`end-${index}`} />)}
      {footer}
    </div>
  </section>
}
