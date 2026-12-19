"use client"

import { useId, useState, useSyncExternalStore } from "react"
import { useTheme } from "next-themes"
import { Button } from "@astryxdesign/core/Button"
import { DEFAULT_SEAL_TEXT, MAX_SEAL_INPUT, sealPreview } from "./landing-seal-preview"
import styles from "./landing.module.css"

const subscribe = () => () => {}
const useHydrated = () => useSyncExternalStore(subscribe, () => true, () => false)

// Everything stays in this component's state; nothing is sent or stored.
export function SealDemo() {
  const [text, setText] = useState(DEFAULT_SEAL_TEXT)
  const id = useId()
  const hydrated = useHydrated()
  return (
    <figure className={styles.seal} data-seal>
      <div className={styles.sealWrite}>
        <label htmlFor={id} className={styles.sealLabel}>You write<svg viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
          <path d="m4 12-1 5 5-1L18 6l-4-4L4 12Zm7-7 4 4" />
        </svg></label>
        <textarea id={id} name="seal-note" className={styles.sealInput} value={text} readOnly={!hydrated} maxLength={MAX_SEAL_INPUT} rows={3} placeholder="Type a message…"
          autoComplete="off" spellCheck={false} aria-describedby={`${id}-note`} onChange={event => setText(event.target.value)} data-seal-input />
      </div>
      <div className={styles.sealCarry}>
        <span className={styles.sealLabel} aria-hidden="true">The relay sees</span>
        <p className={styles.cipher} aria-hidden="true" data-seal-output>{sealPreview(text)}</p>
      </div>
      <div className={styles.sealRead} aria-hidden="true">
        <span className={styles.sealLabel}>Mara reads</span>
        <p className={styles.bubble} dir="auto" data-seal-recipient>{text}</p>
      </div>
      <figcaption id={`${id}-note`} className={styles.sealNote}>
        <span className="sr-only">In the example, the relay sees scrambled text and Mara reads your original message. </span>
        Illustration only. Nothing you type leaves this page, and this is not real encryption.
      </figcaption>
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
