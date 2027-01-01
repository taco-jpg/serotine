import { cn } from "@/lib/utils"

/** The mark and the name. `compact` keeps the name for screen readers only. */
export function AppLogo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("app-logo", className)}>
      <svg className="app-logo-mark" viewBox="0 0 48 48" fill="currentColor" aria-hidden="true" focusable="false">
        <path fillRule="evenodd" d="M7.49 35.613A21 21 0 1 1 27.647 43.316L10.436 46.35A1 1 0 0 1 9.304 45.082A10.5 10.5 0 0 0 7.49 35.613ZM34.38 11.123A15.5 15.5 0 1 1 8.841 25.868A1 1 0 0 1 10.55 24.977A13.157 13.157 0 0 0 32.754 12.158A1 1 0 0 1 34.38 11.123Z" />
      </svg>
      <span className={compact ? "sr-only" : "app-logo-word"}>serotine</span>
    </span>
  )
}
