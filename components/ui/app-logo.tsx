import { cn } from "@/lib/utils"

/** The mark and the name. `compact` keeps the name for screen readers only. */
export function AppLogo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("app-logo", className)}>
      <svg className="app-logo-mark" viewBox="0 0 48 48" fill="currentColor" aria-hidden="true" focusable="false">
        <path fillRule="evenodd" d="M2 26.75V12A10 10 0 0 1 12 2H36A10 10 0 0 1 46 12V26.75H35L32.113 19.985A7.82 7.82 0 1 0 24.137 19.985L21.25 26.75ZM21.25 26.75H35L24 46H2Z" />
      </svg>
      <span className={compact ? "sr-only" : "app-logo-word"}>serotine</span>
    </span>
  )
}
