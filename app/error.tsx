"use client"
import Link from "next/link"
import { SiteHeader } from "@/components/site-header"
import { Figure } from "@/components/ui/figure"

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="app-surface site-field site-scene site-page">
      <Figure />
      <SiteHeader />
      <main>
        <div className="site-say">
          <h1>Something interrupted this page.</h1>{" "}
          <p>Try opening it again. Your saved identity and message history have not been cleared.</p>
          <div className="site-actions">
            <button type="button" className="site-go" onClick={reset}>Try again</button>
            <Link href="/login" className="site-go">Open identity</Link>
          </div>
        </div>
      </main>
    </div>
  )
}
