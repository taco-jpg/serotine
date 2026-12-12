"use client"

import { useId, useState, useSyncExternalStore } from "react"
import { useTheme } from "next-themes"
import { Button } from "@astryxdesign/core/Button"
import { DEFAULT_SEAL_TEXT, MAX_SEAL_INPUT, sealPreview } from "./landing-seal-preview"
import styles from "./landing.module.css"

const subscribe = () => () => {}
const useHydrated = () => useSyncExternalStore(subscribe, () => true, () => false)

// The hero's one idea: what you write, next to what the relay carries.
// Everything stays in this component's state; nothing is sent or stored.
export function SealDemo() {
  const [text, setText] = useState(DEFAULT_SEAL_TEXT)
  const id = useId()
  return (
    <figure className={styles.seal} data-seal>
      <div className={styles.sealWrite}>
        <label htmlFor={id} className={styles.sealLabel}>You write</label>
        <textarea id={id} name="seal-note" className={styles.sealInput} value={text} maxLength={MAX_SEAL_INPUT} rows={3}
          autoComplete="off" spellCheck={false} aria-describedby={`${id}-note`} onChange={event => setText(event.target.value)} data-seal-input />
      </div>
      <div className={styles.sealCarry}>
        <span className={styles.sealLabel} aria-hidden="true">The relay carries</span>
        <p className={styles.cipher} aria-hidden="true" data-seal-output>{sealPreview(text)}</p>
        <p className={styles.sealTo}>Addressed to Mara’s key. Opened only on her device.</p>
      </div>
      <figcaption id={`${id}-note`} className={styles.sealNote}>Illustration only. Nothing you type leaves this page, and this is not real encryption.</figcaption>
    </figure>
  )
}

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme()
  const hydrated = useHydrated()
  const next = resolvedTheme === "dark" ? "light" : "dark"
  return <Button variant="ghost" isIconOnly isDisabled={!hydrated} className={styles.themeToggle}
    label={hydrated ? `Switch to ${next} theme` : "Change color theme"} onClick={() => setTheme(next)}
    icon={<svg className={styles.themeGlyph} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false"><circle cx="10" cy="10" r="6.5" stroke="currentColor" strokeWidth="1.4" /><path d="M10 3.5a6.5 6.5 0 0 1 0 13Z" fill="currentColor" /></svg>} />
}
