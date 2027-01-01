import Link from "next/link"
import { SiteHeader } from "@/components/site-header"
import { Button } from "@/components/ui/button"
import { Lake } from "@/components/ui/lake"

export default function NotFound() {
  return (
    <div className="app-surface site-field lakeside site-page">
      <Lake />
      <SiteHeader />
      <main>
        <h1 className="site-title">This address isn’t here.</h1>
        <p>Check the link, or open your contacts to choose a conversation.</p>
        <div className="site-actions">
          <Button asChild className="h-11 rounded-[14px] px-5 text-[.9375rem] font-semibold shadow-none"><Link href="/chat">Open conversations</Link></Button>
        </div>
      </main>
    </div>
  )
}
