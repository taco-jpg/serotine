"use client"

import { startTransition, useEffect, useState, type ReactNode } from "react"
import { createPortal, flushSync } from "react-dom"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Check } from "@/components/ui/icons"
import { LISTEN, PRESSES, whenQuiet } from "@/lib/when-quiet"

// Twice each: the browser only starts to optimise code it has seen run more than once.
const STAGES = ["pause", "menu", "pause", "dialog", "pause", "menu", "pause", "dialog", "done"] as const
// The hidden menu would count as the top layer, and take the Escape meant for one that is really open.
const nothingOpen = () => !document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')
const keepFocus = (event: Event) => event.preventDefault()

/** Somewhere to lay things out that cannot be seen, pressed, focused or read aloud. */
function hiddenPlace() {
  const place = document.createElement("div")
  place.inert = true
  place.setAttribute("aria-hidden", "true")
  place.style.cssText = "position:fixed;inset:0;visibility:hidden;pointer-events:none;contain:strict"
  return place
}

/**
 * A browser reads each piece of code the first time it runs, which made the first menu and the first
 * dialog of a visit open far slower than the ones after them. This opens one of each for a moment,
 * out of sight, while nobody is doing anything. `children` are the items of a real menu.
 */
export function WarmUp({ children }: { children: ReactNode }) {
  const [stage, setStage] = useState(0)
  const [place, setPlace] = useState<HTMLElement | null>(null)
  const name = STAGES[stage]
  useEffect(() => {
    if (name === "done") return
    const next = () => startTransition(() => setStage(stage + 1))
    if (name === "pause") return whenQuiet(next, stage ? 300 : 800, nothingOpen)
    // Long enough for the menu to have measured and placed itself.
    const shown = hiddenPlace()
    document.body.append(shown)
    setPlace(shown)
    const timer = setTimeout(() => setStage(stage + 1), 60)
    // Whatever someone does next must find nothing in its way, so this is gone before the press arrives.
    const leave = () => flushSync(() => setStage(stage + 1))
    for (const press of PRESSES) window.addEventListener(press, leave, LISTEN)
    return () => {
      clearTimeout(timer); setPlace(null); shown.remove()
      for (const press of PRESSES) window.removeEventListener(press, leave, LISTEN)
    }
  }, [name, stage])
  if (!place) return null
  return createPortal(name === "menu" ? <DropdownMenu open>
    <DropdownMenuTrigger>Open</DropdownMenuTrigger>
    <DropdownMenuContent align="end" container={place} onCloseAutoFocus={keepFocus}>
      {children}
    </DropdownMenuContent>
  </DropdownMenu> : name === "dialog" ? <Dialog open modal={false}>
    <DialogContent container={place} onOpenAutoFocus={keepFocus} onCloseAutoFocus={keepFocus}>
      <DialogHeader><DialogTitle>Title</DialogTitle><DialogDescription>Description</DialogDescription></DialogHeader>
      {/* The arrow that both of these draw is a picture the browser has to load. */}
      <details className="more"><summary>More</summary></details>
      <div className="details-row"><Check /><span>Row</span><select><option>One</option></select></div>
    </DialogContent>
  </Dialog> : null, place)
}
