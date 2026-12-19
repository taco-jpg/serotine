import Link from "next/link"
import { ArrowLeft } from "lucide-react"
import { LoginForm } from "@/components/auth/login-form"
import { AppLogo } from "@/components/ui/app-logo"
import { Lake } from "@/components/ui/lake"
import { ModeToggle } from "@/components/mode-toggle"

export default function LoginPage() {
  return (
    <div className="app-surface h-dvh overflow-y-auto bg-background text-foreground">
      <div className="lakeside flex min-h-full flex-col">
        <Lake />
        <header className="mx-auto flex min-h-18 w-[90%] max-w-[77.5rem] items-center justify-between gap-4 sm:min-h-20">
          <Link href="/" aria-label="Serotine home" className="inline-flex min-h-11 items-center"><AppLogo /></Link>
          <nav aria-label="Login navigation" className="flex items-center gap-3 sm:gap-5">
            <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-primary">
              <ArrowLeft className="size-4" /> Home
            </Link>
            <ModeToggle />
          </nav>
        </header>
        <main className="mx-auto flex w-full max-w-[27rem] flex-1 flex-col justify-center px-6 pt-10 pb-[clamp(10rem,15vw,17rem)]">
          <LoginForm />
        </main>
      </div>
    </div>
  )
}
