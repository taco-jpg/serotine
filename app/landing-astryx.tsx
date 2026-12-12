"use client"

import type { ReactNode } from "react"
import { useSyncExternalStore } from "react"
import { useTheme } from "next-themes"
import { Theme } from "@astryxdesign/core/theme"
import "@astryxdesign/core/astryx.css"
import "./astryx/serotine.css"
import { serotineTheme } from "./astryx/serotine"

// Astryx is scoped to the landing page: these are the only Astryx parts the
// page renders, and the theme points every Astryx token at the app's own
// palette and font (see app/astryx/serotine-theme.ts).
export { Code } from "@astryxdesign/core/Code"
export { Heading } from "@astryxdesign/core/Heading"
export { Link } from "@astryxdesign/core/Link"
export { Text } from "@astryxdesign/core/Text"

const subscribe = () => () => {}

export function LandingTheme({ children }: { children: ReactNode }) {
  const { resolvedTheme } = useTheme()
  // The server cannot know the chosen theme, so Astryx follows the system
  // until hydration and then the app's own light or dark choice.
  const hydrated = useSyncExternalStore(subscribe, () => true, () => false)
  const mode = hydrated && (resolvedTheme === "light" || resolvedTheme === "dark") ? resolvedTheme : "system"
  return <Theme theme={serotineTheme} mode={mode}>{children}</Theme>
}
