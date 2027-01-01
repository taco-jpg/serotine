"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { FIGURE } from "@/components/ui/figure"
import { createAddress } from "./landing-seal"
import { prefersCalm, useHydrated } from "./landing-client"
import styles from "./landing.module.css"

type Code = { size: number; dark: (x: number, y: number) => boolean }
const MARGIN = 3, OPENED = .4

/** Cuts the opening in the door: a keyhole, then as it grows a whole pane, then the code ring by ring.
 * The same picture is used for the door and for the light it lets through. */
function cut(canvas: HTMLCanvasElement, code: Code | null, progress: number, color: string) {
  const brush = canvas.getContext("2d")!, side = canvas.width
  brush.setTransform(1, 0, 0, 1, 0, 0); brush.clearRect(0, 0, side, side); brush.fillStyle = color
  const grown = Math.min(progress / OPENED, 1), scale = side / 496 * .6 * (1 + 7 * grown ** 2.4)
  if (code && grown === 1) brush.fillRect(0, 0, side, side)
  else {
    // It opens around the middle of the keyhole, so the pane fills evenly.
    brush.setTransform(scale, 0, 0, scale, side / 2 - 182 * scale, side / 2 - 246 * scale)
    brush.fill(new Path2D(FIGURE))
    brush.setTransform(1, 0, 0, 1, 0, 0)
  }
  if (!code || progress <= OPENED) return
  const cell = side / (code.size + MARGIN * 2), middle = code.size / 2, reached = (progress - OPENED) / (1 - OPENED) * (middle + 1)
  for (let y = 0; y < code.size; y++) for (let x = 0; x < code.size; x++) {
    if (!code.dark(x, y) || Math.max(Math.abs(x + .5 - middle), Math.abs(y + .5 - middle)) > reached) continue
    const left = Math.round((x + MARGIN) * cell), top = Math.round((y + MARGIN) * cell)
    brush.clearRect(left, top, Math.round((x + MARGIN + 1) * cell) - left, Math.round((y + MARGIN + 1) * cell) - top)
  }
}

export function AddressMaker({ words, children }: { words: ReactNode; children: ReactNode }) {
  const hydrated = useHydrated(), pane = useRef<HTMLCanvasElement>(null), code = useRef<Code | null>(null), frame = useRef(0), turn = useRef(0)
  const [address, setAddress] = useState(""), [failed, setFailed] = useState(false)
  const paint = (progress: number) => {
    const canvas = pane.current!, color = getComputedStyle(canvas).color
    cut(canvas, code.current, progress, color)
    const copy = canvas.closest("section")?.querySelector<HTMLCanvasElement>("[data-pane-copy]")
    if (copy) cut(copy, code.current, progress, color)
    canvas.dataset.drawn = `${turn.current += 1}`
  }
  const start = useRef(paint)
  useEffect(() => { start.current(0); const running = frame; return () => cancelAnimationFrame(running.current) }, [])

  const make = async () => {
    try {
      const [made, { default: qr }] = await Promise.all([createAddress(), import("qrcode")])
      const { data, size } = qr.create(made, { errorCorrectionLevel: "M" }).modules
      const from = code.current ? OPENED : 0, began = performance.now()
      code.current = { size, dark: (x, y) => Boolean(data[y * size + x]) }
      setAddress(made); setFailed(false); cancelAnimationFrame(frame.current)
      if (prefersCalm()) return paint(1)
      const step = (now: number) => {
        const progress = Math.min(1, from + Math.max(0, now - began) / 1100)
        paint(progress)
        if (progress < 1) frame.current = requestAnimationFrame(step)
      }
      frame.current = requestAnimationFrame(step)
    } catch { setFailed(true) }
  }
  return <>
    <div className={styles.words}>
      <div data-words className="site-say">{words}</div>
      <p className={styles.address} role="status">
        {failed ? "This browser can’t make keys on this page." : address && <><span className="sr-only">An address: </span><span data-address className={styles.groups}>{address.match(/.{1,4}/g)!.map((group, index) => <span key={index}>{group}</span>)}</span></>}
      </p>
    </div>
    <div className={styles.ground}>
      <div data-stands="door" className={styles.door}>
        <button type="button" className={styles.pane} disabled={!hydrated} aria-label={address ? "Make another address" : "Make an address"} onClick={() => void make()} data-address-maker data-made={address ? "" : undefined}>
          <canvas ref={pane} data-pane width={512} height={512} aria-hidden="true" />
        </button>
        <span className={styles.panel} aria-hidden="true" /><span className={styles.knob} aria-hidden="true" />
      </div>
      {children}
    </div>
  </>
}
