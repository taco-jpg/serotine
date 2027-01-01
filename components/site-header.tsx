import type { ReactNode } from "react"
import Link from "next/link"
import { AppLogo } from "@/components/ui/app-logo"

/** The bar of every page outside the messenger. The name leads home; the page brings the rest. */
export function SiteHeader({ children }: { children?: ReactNode }) {
  return (
    <header className="site-bar">
      <Link href="/" aria-label="Serotine home" className="site-brand"><AppLogo /></Link>
      {children}
    </header>
  )
}
