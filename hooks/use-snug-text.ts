"use client"

import { useLayoutEffect, useRef } from "react"

/* A box whose text wraps stays as wide as it may get, which leaves a gap beside the words.
 * This closes it up around its longest line. Reads and writes are batched, so a whole screen
 * of messages costs one layout. A stale width can only wrap a line early, never cut text. */

const mounted = new Set<HTMLElement>()
const waiting = new Set<HTMLElement>()

function fit(nodes: Iterable<HTMLElement>) {
  const wrapped = [...nodes].filter(node => node.isConnected)
  for (const node of wrapped) node.style.maxWidth = ""
  const widths = wrapped.map(node => {
    const scale = node.offsetWidth && node.getBoundingClientRect().width / node.offsetWidth
    // Pictures, formulas and code size themselves, and one line already fits.
    if (!scale || node.querySelector("img, pre, button, .katex, .gif-card") || node.offsetHeight < parseFloat(getComputedStyle(node).lineHeight) * 1.5) return 0
    const end = node.querySelector(":scope > [data-inline-end]")
    const range = document.createRange()
    range.selectNodeContents(node)
    if (end) range.setEndBefore(end)
    const boxes = [...range.getClientRects(), ...(end ? [end.getBoundingClientRect()] : [])].filter(box => box.width)
    return (Math.max(...boxes.map(box => box.right)) - Math.min(...boxes.map(box => box.left))) / scale
  })
  wrapped.forEach((node, index) => { if (widths[index]) node.style.maxWidth = `${Math.ceil(widths[index] + 0.1)}px` })
}

/** Measures every message on screen again, once the pane or the font has changed. */
export function refitText() { fit(mounted) }

/** `content` names whatever decides how the text wraps; the box is measured again when it changes. */
export function useSnugText<T extends HTMLElement>(content: string) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    if (!mounted.size && document.fonts?.status === "loading") void document.fonts.ready.then(refitText)
    mounted.add(node)
    if (!waiting.size) queueMicrotask(() => { const nodes = [...waiting]; waiting.clear(); fit(nodes) })
    waiting.add(node)
    return () => { mounted.delete(node); waiting.delete(node) }
  }, [content])
  return ref
}
