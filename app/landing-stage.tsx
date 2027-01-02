"use client"

import { Pawn } from "@/components/ui/figure"
import { PEER_ONLY } from "@/lib/peer-mode"
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react"
import { ArrowUp, Ticks } from "@/components/ui/icons"
import { MAX_SEAL_INPUT, DEFAULT_SEAL_TEXT, placeholderPacket, toHex } from "./landing-seal"
import { createStage, readColors, writeBytes, type Box, type Stage } from "./landing-light"
import { prefersCalm, useHydrated, usePacket, useSeal } from "./landing-client"
import { AddressMaker } from "./landing-door"
import styles from "./landing.module.css"

/* ── The light ──────────────────────────────────────────────────────────────── */

const LEAN = .52

/** Lays a flat sheet on the floor as the shadow of something that stands up from `from` to `from + up`,
 * for a page that cannot draw its light. `up` is negative for a sheet whose first row is the highest. */
function cast(left: number, from: number, up: number, depth: number, light: { x: number; height: number }, reach: number) {
  const rise = up / depth / light.height, start = from / light.height
  return `matrix3d(1,0,0,0,${-rise * light.x},${rise * reach * LEAN},0,${-rise},0,0,1,0,${left - start * light.x},${start * reach * LEAN},0,${1 - start})`
}

/** Hangs one lamp in a scene and keeps every shadow true to it. It sways by itself until somebody points. */
function useLight(scene: RefObject<HTMLElement | null>, hour: "dusk" | "night") {
  useEffect(() => {
    const root = scene.current
    if (!root) return
    const one = <T extends Element>(name: string) => root.querySelector<T>(`[data-${name}]`)
    const canvas = one<HTMLCanvasElement>("light")!, floor = one<HTMLElement>("floor")!, words = one<HTMLElement>("words")!
    const cable = one<SVGPathElement>("cable"), bulb = one<SVGGElement>("bulb"), pane = one<HTMLCanvasElement>("pane"), hole = pane?.parentElement
    const calm = prefersCalm(), night = hour === "night"
    const light = { x: root.clientWidth * .7, y: root.clientHeight * .24 }, goal = { ...light }, speed = { x: 0, y: 0 }
    let stage: Stage | null = createStage(canvas, hour), held = 0, frame = 0, visible = false, running = false, last = "", lit = 0, before = 0
    const written = ["", ""]
    if (stage) { stage.colors(readColors(root)); root.dataset.drawn = "" }

    const draw = (now: number) => {
      frame = 0
      const since = running ? now - before : 0, passed = Math.min(Math.max(now - before, 1), 40) / 16.7
      before = now; running = false
      const width = root.clientWidth, height = root.clientHeight, frameBox = root.getBoundingClientRect()
      const horizon = floor.offsetTop, base = horizon + Number.parseFloat(getComputedStyle(root).getPropertyValue("--step") || "0"), stacked = night && width <= 960
      // Stacked up, the small print lies right below the door, and the light has to end before it.
      const foot = stacked ? floor.querySelector("footer")?.offsetHeight ?? 0 : 0, room = height - base - foot
      const place = (thing: Element): Box => { const box = thing.getBoundingClientRect(); return { left: box.left - frameBox.left, width: box.width, height: base - (box.top - frameBox.top) } }
      const things = [...root.querySelectorAll<HTMLElement>("[data-stands]")].map(thing => ({ thing, name: thing.dataset.stands!, box: place(thing) }))
      const find = (name: string) => things.find(item => item.name === name)
      const people = things.filter(item => item.thing.dataset.person !== undefined), door = find("door")
      // Where the pane is while the door is shut. The renderer turns it with the door.
      const paneBox = door && hole ? { left: door.box.left + hole.offsetLeft, width: hole.offsetWidth, height: door.box.height - hole.offsetTop } : null, ajar = Number(door?.thing.dataset.open ?? 0)
      const tallest = night ? paneBox?.height ?? 300 : Math.max(...things.map(item => item.box.height), 60)

      if (!calm && now > held) {
        goal.x = night ? width * (.5 + .3 * Math.sin(now / 5600)) : width * (.66 + .13 * Math.sin(now / 4300 + .4))
        goal.y = night ? height * (.35 + .2 * Math.sin(now / 7900)) : horizon * (.37 + .05 * Math.cos(now / 3100))
      }
      let x = goal.x, y = goal.y
      if (night) {
        // The lamp is on the other side of the door, and answers from there.
        const middle = door ? door.box.left + door.box.width / 2 : width / 2
        x = middle + Math.max(-1, Math.min(1, (goal.x - middle) / (width / 2))) * door!.box.width * .72
        y = base - tallest * ((stacked ? 1.85 : 1.95) - (stacked ? .2 : .55) * Math.max(0, Math.min(1, goal.y / height)))
      } else {
        // Never in front of anybody, and never behind the words.
        const text = words.getBoundingClientRect(), right = text.right - frameBox.left + 56, bottom = text.bottom - frameBox.top + 44, lowest = base - tallest * 1.3 - 26
        x = Math.max(28, Math.min(width - 28, x)); y = Math.max(104, Math.min(lowest, y))
        if (x < right && y < bottom) { if (bottom <= lowest) y = bottom; else if (right < width - 60) x = right; else y = Math.max(104, Math.min(bottom, base - tallest * 1.12 - 12)) }
      }
      if (calm || !lit) { light.x = x; light.y = y }
      else for (const side of ["x", "y"] as const) {
        // A weight on a cable: it arrives, goes a little past, and comes back.
        speed[side] = (speed[side] + ((side === "x" ? x : y) - light[side]) * .016 * passed) * .86 ** passed
        light[side] += speed[side] * passed
      }
      lit = calm ? 1 : Math.min(1, (lit || .25) + .016 * passed)
      const lamp = { x: light.x, height: base - light.y }, reach = room * (stacked ? 1.1 : night ? 1.5 : 2.05), power = 1 - (1 - lit) ** 3

      if (cable && bulb) {
        const from = width * (width < 1100 ? .52 : .62), drag = Math.max(-60, Math.min(60, -speed.x * 7)), bend = { x: from + (light.x - from) * .36 + drag, y: light.y * .56 + Math.abs(light.x - from) * .1 }
        const turn = Math.max(-38, Math.min(38, Math.atan2(bend.x - light.x, light.y - bend.y) * 57.3))
        cable.setAttribute("d", `M${from} -8Q${bend.x} ${bend.y} ${light.x + Math.sin(turn / 57.3) * 42} ${light.y - Math.cos(turn / 57.3) * 42}`)
        bulb.setAttribute("transform", `translate(${light.x} ${light.y}) rotate(${turn})`)
      }
      if (!night) for (const { thing, box } of things) if (thing.dataset.person === undefined) {
        thing.style.setProperty("--lamp-x", `${Math.round(light.x - box.left)}px`); thing.style.setProperty("--lamp-y", `${Math.round(light.y - base + box.height)}px`)
      }

      if (stage) {
        const slabs = ["draft", "reply"].flatMap((name, slot) => {
          const item = find(name)
          // On a phone Mara answers out loud, and words in the air throw no shadow here.
          if (!item || item.thing.getBoundingClientRect().bottom - frameBox.top < base - 12) return []
          const words = root.querySelector(`[data-shadow="${name}"]`)?.textContent ?? "", size = [item.thing.offsetWidth, item.thing.offsetHeight]
          const key = `${size} ${words} ${document.fonts.status}`
          if (key !== written[slot] && words) { written[slot] = key; const sheet = document.createElement("canvas"); writeBytes(sheet, words.split(" "), size[0], size[1], getComputedStyle(root).fontFamily); stage!.sheet(slot as 0 | 1, sheet) }
          return [{ ...item.box, radius: Number.parseFloat(getComputedStyle(item.thing).borderTopRightRadius) }]
        })
        if (pane && pane.dataset.drawn !== written[0]) { written[0] = pane.dataset.drawn ?? ""; stage.sheet(0, pane) }
        const kept = stage.draw({ width, height, horizon, base, light: lamp, power, reach, slabs, people: people.map(item => item.box),
          door: door && paneBox ? { ...door.box, open: ajar, pane: { left: paneBox.left, bottom: paneBox.height - paneBox.width, size: paneBox.width } } : undefined }, since)
        if (!kept) without()
      } else for (const shadow of floor.querySelectorAll<HTMLElement>("[data-shadow]")) {
        const item = shadow.dataset.shadow === "pane" ? paneBox && { box: paneBox } : find(shadow.dataset.shadow!)
        if (!item || !item.box.width) { shadow.style.visibility = "hidden"; continue }
        const { left, width: size, height: tall } = item.box, bytes = Number(shadow.dataset.bytes), depth = bytes ? tall * 1.5 : tall, flat = shadow.dataset.shadow === "pane"
        shadow.style.visibility = "visible"; shadow.style.width = `${size}px`; shadow.style.height = `${flat ? size : depth}px`
        // As large as the bytes allow: a longer message really is a bigger one.
        if (bytes) shadow.style.fontSize = `${Math.min(size / 5.4, Math.sqrt((size - 40) * (depth - 20) / (bytes * 2.62)) * .9)}px`
        shadow.style.transform = flat ? cast(left, tall, -size, size, lamp, reach) : cast(left, 0, tall, depth, lamp, reach)
      }
      const state = `${light.x.toFixed(1)} ${light.y.toFixed(1)} ${lit}`
      root.dataset.lamp = state
      if (visible && (!calm || state !== last)) { last = state; running = true; frame = requestAnimationFrame(draw) }
    }
    const without = () => { stage?.destroy(); stage = null; delete root.dataset.drawn }
    const wake = () => { last = ""; if (!frame) frame = requestAnimationFrame(draw) }
    const point = (event: PointerEvent) => {
      const box = root.getBoundingClientRect()
      goal.x = event.clientX - box.left; goal.y = event.clientY - box.top; held = performance.now() + 3500
      wake()
    }
    const repaint = () => { stage?.colors(readColors(root)); cancelAnimationFrame(frame); draw(performance.now()) }
    const lost = (event: Event) => { event.preventDefault(); without(); wake() }
    const watch = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) wake() })
    const resize = new ResizeObserver(wake), change = new MutationObserver(wake), palette = new MutationObserver(repaint)
    watch.observe(root); resize.observe(root)
    for (const thing of root.querySelectorAll("[data-stands]")) resize.observe(thing)
    change.observe(root, { childList: true, subtree: true, characterData: true })
    if (pane) change.observe(pane, { attributeFilter: ["data-drawn"] })
    const door = one<HTMLElement>("stands"); if (night && door) change.observe(door, { attributeFilter: ["data-open"] })
    palette.observe(document.documentElement, { attributeFilter: ["class", "style", "data-palette"] })
    void document.fonts?.ready.then(wake)
    root.addEventListener("pointermove", point); root.addEventListener("pointerdown", point); canvas.addEventListener("webglcontextlost", lost)
    return () => {
      cancelAnimationFrame(frame); for (const observer of [watch, resize, change, palette]) observer.disconnect()
      root.removeEventListener("pointermove", point); root.removeEventListener("pointerdown", point); canvas.removeEventListener("webglcontextlost", lost)
      stage?.destroy(); delete root.dataset.drawn
    }
  }, [scene, hour])
}

/** An opal globe on a cloth cable. */
function Lamp() {
  const id = useId()
  return <svg className={styles.lamp} aria-hidden="true" focusable="false">
    <defs>
      <radialGradient id={`${id}-globe`} cx=".5" cy=".46" r=".56"><stop className="globe-core" /><stop offset=".58" className="globe-core" /><stop offset="1" className="globe-rim" /></radialGradient>
      <linearGradient id={`${id}-brass`}><stop className="brass-dark" /><stop offset=".3" className="brass-lit" /><stop offset=".55" className="brass-mid" /><stop offset="1" className="brass-dark" /></linearGradient>
    </defs>
    <path data-cable className={styles.cable} d="M0 0" />
    <g data-bulb transform="translate(-99 -99)">
      <path d="M-3 -43H3V-36H-3Z" className={styles.cord} />
      <path d="M-5.5 -38.5Q0 -41 5.5 -38.5L7.5 -24H-7.5Z" fill={`url(#${id}-brass)`} />
      <path d="M-9.5 -24.5H9.5V-19.5H-9.5Z" fill={`url(#${id}-brass)`} /><path d="M-9.5 -22H9.5" className={styles.groove} />
      <circle r="21" fill={`url(#${id}-globe)`} />
    </g>
  </svg>
}

function PacketShadow({ of, packet, kind }: { of: string; packet: Uint8Array; kind: "you" | "mara" }) {
  return <p data-shadow={of} data-bytes={packet.length} data-kind={kind} className={styles.packet} {...(of === "draft" ? { "data-seal-output": "" } : {})}>{toHex(packet)}</p>
}

function FigureShadow({ of }: { of: string }) {
  return <svg data-shadow={of} className={styles.figureShadow} viewBox="0 0 364 496" preserveAspectRatio="none"><path d="M342 496 274.811 338.557A182 182 0 1 0 89.189 338.557L22 496Z" transform="matrix(1 0 0 -1 0 496)" /></svg>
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
  useLight(scene, "dusk")

  const later = (run: () => void, wait: number) => { timers.current.push(setTimeout(run, wait)) }
  const clear = () => { timers.current.forEach(clearTimeout); timers.current = [] }
  const submit = (words: string) => {
    const said = words.trim()
    if (!said) return field.current?.focus()
    clear(); void send(said)
    setText(said); setState("sent"); setReply(null)
    const hop = scene.current?.querySelector(`.${styles.draft}`)
    if (!prefersCalm()) hop?.animate([{ transform: "none" }, { transform: "translateY(-18px) rotate(-.7deg)", easing: "ease-in" }, { transform: "none" }], { duration: 400, easing: "ease-out" })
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
    queue.push(setTimeout(type, 700))
    return () => queue.forEach(clearTimeout)
  }, [])

  const begin = () => { if (!touched.current) { touched.current = true; clear() } }
  return <section ref={scene} className={`${styles.scene} ${styles.opening}`} aria-labelledby="hero-title">
    <canvas data-light className={styles.light} aria-hidden="true" />
    <Lamp />
    <div className={styles.words}><div data-words className="site-say">{children}</div></div>
    <div className={styles.ground}>
      <form data-stands="draft" data-state={state} data-seal className={styles.draft} style={{ "--long": Math.max(1, text.length / 48) } as CSSProperties} onSubmit={event => { event.preventDefault(); begin(); submit(text); if (event.currentTarget.contains(document.activeElement)) field.current?.focus() }}>
        <label htmlFor={id} className="sr-only">Your message to Mara</label>
        <div className={styles.grow} data-text={`${text || "Say something"} `}>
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
        <div data-stands="mara" data-person className={styles.figure} data-hop={reply ? turn.current % 2 : undefined}><Pawn id="mara" label="Mara" /></div>
      </div>
    </div>
    <div data-floor className={styles.floor}>
      <div aria-hidden="true">
        <FigureShadow of="mara" />
        {reply !== null && <PacketShadow of="reply" kind="mara" packet={reply ? replyPacket : placeholderPacket("")} />}
        <PacketShadow of="draft" kind="you" packet={packet} />
      </div>
      <p className={styles.count}>{PEER_ONLY ? "Your message on its way" : "Your message, as the server sees it"}: <span>{packet.length}</span> bytes</p>
    </div>
    <p className="sr-only" role="status">{reply ? `Mara: ${reply}` : ""}</p>
    <p className="sr-only">The long shadow of each message is filled with its encrypted bytes.</p>
  </section>
}

/* ── The end ────────────────────────────────────────────────────────────────── */

/** The other way around: a dark room, and light that comes through a door. */
export function Ending({ children, footer }: { children: ReactNode; footer: ReactNode }) {
  const scene = useRef<HTMLElement>(null)
  useLight(scene, "night")
  return <section ref={scene} className={`${styles.scene} ${styles.ending}`} aria-labelledby="address-title">
    <canvas data-light className={styles.light} aria-hidden="true" />
    <AddressMaker words={children}>
      {[1, .8].map((size, index) => <div key={size} data-stands={`end-${index}`} data-person className={styles.figure} style={{ "--size": size } as CSSProperties} aria-hidden="true"><Pawn id={`end-${index}`} /></div>)}
    </AddressMaker>
    <div data-floor className={styles.floor}>
      <canvas data-shadow="pane" data-pane-copy width={512} height={512} className={styles.paneLight} aria-hidden="true" />
      <div data-shadow="door" className={styles.doorLight} aria-hidden="true" />
      {footer}
    </div>
  </section>
}
