import Link from "next/link"
import { SiteHeader } from "@/components/site-header"
import { Figure } from "@/components/ui/figure"

export default function NotFound() {
  return (
    <div className="app-surface site-field site-scene site-page">
      <Figure />
      <SiteHeader />
      <main>
        <div className="site-say">
          <h1>This address isn’t here.</h1>{" "}
          <p>Check the link, or open your contacts to choose a conversation.</p>
          <Link href="/chat" className="site-go">Open conversations</Link>
        </div>
      </main>
    </div>
  )
}
