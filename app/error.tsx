"use client"
import Link from "next/link"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { Figure } from "@/components/ui/figure"

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="app-surface site-field site-scene site-page">
      <Figure />
      <SiteHeader />
      <main>
        <h1 className="site-title">Something interrupted this page.</h1>
        <p>Try opening it again. Your saved identity and message history have not been cleared.</p>
        <div className="site-actions">
          <Button className="h-[52px] rounded-[26px] border-0 bg-[var(--wall-ink)] px-[26px] text-base font-semibold text-[var(--figure-ink)] shadow-none hover:bg-[var(--figure)] hover:text-[var(--figure-ink)]" onClick={reset}>Try again</Button>
          <Button asChild className="h-[52px] rounded-[26px] border-0 bg-[color-mix(in_oklab,var(--wall-ink)_14%,transparent)] px-[26px] text-base font-semibold text-[var(--wall-ink)] shadow-none hover:bg-[color-mix(in_oklab,var(--wall-ink)_24%,transparent)] hover:text-[var(--wall-ink)]"><Link href="/login">Open identity</Link></Button>
        </div>
      </main>
    </div>
  )
}
