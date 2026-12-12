import { defineTheme } from "@astryxdesign/core/theme"
import { matchaTheme } from "@astryxdesign/theme-matcha"

// The landing page's Astryx theme. Every token points at the app's own
// semantic palette and font, so light, dark and custom palettes stay in step
// with the chat app instead of carrying a second set of colours.
export const serotineTheme = defineTheme({
  name: "serotine",
  extends: matchaTheme,
  tokens: {
    "--font-family-body": "var(--font-sans)",
    "--font-family-heading": "var(--font-sans)",
    "--font-family-code": "var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)",
    "--color-text-primary": "var(--foreground)",
    "--color-text-secondary": "var(--muted-foreground)",
    "--color-text-accent": "var(--foreground)",
    "--color-accent": "var(--primary)",
    "--color-on-accent": "var(--primary-foreground)",
    "--color-icon-primary": "var(--foreground)",
    "--color-icon-secondary": "var(--muted-foreground)",
    "--color-background-body": "var(--background)",
    "--color-background-surface": "var(--card)",
    "--color-background-card": "var(--card)",
    "--color-background-muted": "var(--muted)",
    "--color-background-popover": "var(--popover)",
    "--color-border": "var(--border)",
    "--color-border-control": "var(--input)",
  },
})
