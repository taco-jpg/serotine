import Link from "next/link"
import { LoginForm } from "@/components/auth/login-form"
import { ModeToggle } from "@/components/mode-toggle"
import { SiteHeader } from "@/components/site-header"
import { Figure } from "@/components/ui/figure"
import { ArrowLeft } from "@/components/ui/icons"

export default function LoginPage() {
  return (
    <div className="app-surface site-field h-dvh overflow-y-auto">
      <div className="site-scene site-page">
        <Figure />
        <SiteHeader>
          <nav aria-label="Login navigation">
            <Link href="/" className="site-link"><ArrowLeft />Home</Link>
            <ModeToggle />
          </nav>
        </SiteHeader>
        <main><LoginForm /></main>
      </div>
    </div>
  )
}
