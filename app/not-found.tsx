import Link from "next/link"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { Figure } from "@/components/ui/figure"

export default function NotFound() {
  return (
    <div className="app-surface site-field site-scene site-page">
      <Figure />
      <SiteHeader />
      <main>
        <h1 className="site-title">This address isn’t here.</h1>
        <p>Check the link, or open your contacts to choose a conversation.</p>
        <div className="site-actions">
          <Button asChild className="h-[52px] rounded-[26px] border-0 bg-[var(--wall-ink)] px-[26px] text-base font-semibold text-[var(--figure-ink)] shadow-none hover:bg-[var(--figure)] hover:text-[var(--figure-ink)]"><Link href="/chat">Open conversations</Link></Button>
        </div>
      </main>
    </div>
  )
}
