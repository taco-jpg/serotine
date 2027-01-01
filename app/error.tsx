"use client"
import Link from "next/link"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { Lake } from "@/components/ui/lake"

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="app-surface site-field lakeside site-page">
      <Lake />
      <SiteHeader />
      <main>
        <h1 className="site-title">Something interrupted this page.</h1>
        <p>Try opening it again. Your saved identity and message history have not been cleared.</p>
        <div className="site-actions">
          <Button className="h-11 rounded-[14px] px-5 text-[.9375rem] font-semibold shadow-none" onClick={reset}>Try again</Button>
          <Button asChild className="h-11 rounded-[14px] bg-card px-5 text-[.9375rem] font-semibold text-foreground shadow-[var(--lift)] hover:bg-card hover:text-primary"><Link href="/login">Open identity</Link></Button>
        </div>
      </main>
    </div>
  )
}
