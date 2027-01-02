"use client"

import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react"
import { flushSync } from "react-dom"
import Link from "next/link"
import { useTheme } from "next-themes"
import { Button } from "@astryxdesign/core/Button"
import { usePalette } from "@/components/theme-provider"
import { PRESET_THEMES } from "@/lib/themes"
import { hasSavedIdentity } from "@/lib/saved-identity"
import { createChannel, DEFAULT_SEAL_TEXT, placeholderPacket, type Channel } from "./landing-seal"
import styles from "./landing.module.css"

const subscribe = () => () => {}
export const useHydrated = () => useSyncExternalStore(subscribe, () => true, () => false)
export const prefersCalm = () => matchMedia("(prefers-reduced-motion: reduce)").matches

/* ── Where somebody goes from here ──────────────────────────────────────────── */

const onSaved = (changed: () => void) => { addEventListener("storage", changed); return () => removeEventListener("storage", changed) }

/** Straight to their messages if this browser already has an identity, otherwise to make one. */
export const useWayIn = () => useSyncExternalStore(onSaved, () => hasSavedIdentity() ? "/chat" : "/login", () => "/login")

export function CreateIdentity() {
  const to = useWayIn()
  return <Link prefetch={false} href={to} className="site-go">{to === "/chat" ? "Open your messages" : "Create your identity"}</Link>
}

/* ── One channel for the whole page ─────────────────────────────────────────── */

type Sent = { text: string; packet: Uint8Array; at?: string }
const clock = () => new Date().toLocaleTimeString("en-GB")
const Seal = createContext<{ channel: Channel | null; sent: Sent; send: (text: string) => Promise<void> } | null>(null)
const FIRST: Sent = { text: DEFAULT_SEAL_TEXT, packet: placeholderPacket(DEFAULT_SEAL_TEXT) }

export function useSeal() {
  const value = useContext(Seal)
  if (!value) throw new Error("The examples need SealProvider.")
  return value
}

/** Everything stays in this component's state; nothing is sent or stored. */
export function SealProvider({ children }: { children: ReactNode }) {
  const [channel, setChannel] = useState<Channel | null>(null)
  const [sent, setSent] = useState<Sent>(FIRST)
  useEffect(() => {
    let active = true
    // Without a secure connection a browser offers no encryption; the page then keeps its stand-in.
    createChannel().then(async made => { const packet = await made.seal(DEFAULT_SEAL_TEXT); if (active) { setChannel(made); setSent({ text: DEFAULT_SEAL_TEXT, packet, at: clock() }) } }).catch(() => {})
    return () => { active = false }
  }, [])
  const value = useMemo(() => ({
    channel, sent,
    send: async (text: string) => {
      const packet = channel ? await channel.seal(text) : placeholderPacket(text)
      // The same words stay the same packet, so bytes somebody is already changing are not swapped under them.
      setSent(prior => prior.text === text ? { ...prior, at: clock() } : { text, packet, at: clock() })
    },
  }), [channel, sent])
  return <Seal.Provider value={value}>{children}</Seal.Provider>
}

/** The packet for a text that is still being written. */
export function usePacket(text: string): Uint8Array {
  const { channel } = useSeal()
  const [packet, setPacket] = useState<{ text: string; bytes: Uint8Array } | null>(null)
  useEffect(() => {
    let active = true
    if (channel) void channel.seal(text).then(bytes => { if (active) setPacket({ text, bytes }) })
    return () => { active = false }
  }, [channel, text])
  return useMemo(() => packet?.bytes ?? placeholderPacket(text), [packet, text])
}

/* ── Colours that spread from where you press ───────────────────────────────── */

function spread(event: MouseEvent, change: () => void) {
  const root = document.documentElement
  if (!document.startViewTransition || prefersCalm()) return change()
  const box = event.currentTarget.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2
  const reach = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))
  root.dataset.spread = ""
  const transition = document.startViewTransition(async () => { flushSync(change); await new Promise(resolve => setTimeout(resolve, 30)) })
  transition.ready.then(() => root.animate({ clipPath: [`circle(0 at ${x}px ${y}px)`, `circle(${reach}px at ${x}px ${y}px)`] }, { duration: 620, easing: "cubic-bezier(.5, 0, .2, 1)", pseudoElement: "::view-transition-new(root)" })).catch(() => {})
  // While a transition runs, the browser gives every press to the bare page. End it and pass the press on.
  const hurry = () => transition.skipTransition()
  const pass = (press: globalThis.MouseEvent) => {
    if (press.target !== root) return
    void transition.finished.finally(() => { const under = document.elementFromPoint(press.clientX, press.clientY)?.closest<HTMLElement>("a, button, input, textarea"); under?.focus({ preventScroll: true }); under?.click() })
  }
  addEventListener("pointerdown", hurry); addEventListener("click", pass)
  transition.finished.finally(() => { delete root.dataset.spread; removeEventListener("pointerdown", hurry); setTimeout(() => removeEventListener("click", pass), 400) })
}

export function ThemeToggle({ className = styles.themeToggle }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme()
  const hydrated = useHydrated()
  const next = resolvedTheme === "dark" ? "light" : "dark"
  return <Button variant="ghost" isIconOnly isDisabled={!hydrated} className={className}
    label={hydrated ? `Switch to ${next} theme` : "Change color theme"} onClick={event => spread(event as MouseEvent, () => setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark"))}
    icon={<svg className={styles.themeGlyph} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false"><circle cx="10" cy="10" r="7.5" stroke="currentColor" strokeWidth="1.5" /><path d="M10 2.5a7.5 7.5 0 0 1 0 15Z" fill="currentColor" /></svg>} />
}

export function PalettePicker() {
  const { palette, selectPalette } = usePalette()
  const hydrated = useHydrated()
  return <div role="group" aria-label="Colors" className={styles.palettes}>
    {PRESET_THEMES.map(theme => <button key={theme.id} type="button" title={theme.name} aria-label={`${theme.name} colors`} aria-pressed={hydrated && palette.id === theme.id} disabled={!hydrated}
      className={styles.swatch} style={{ "--a": theme.light.background, "--b": theme.light.outgoing } as React.CSSProperties}
      onClick={event => spread(event, () => { try { selectPalette(theme.id) } catch { /* Without storage the page keeps its colours. */ } })} />)}
  </div>
}
