import { cn } from "@/lib/utils"

/** The mark and the name. `compact` keeps the name for screen readers only. */
export function AppLogo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("app-logo", className)}>
      <svg className="app-logo-mark" viewBox="0 0 48 48" fill="currentColor" aria-hidden="true" focusable="false">
        <path fillRule="evenodd" d="M4.7341 31.3274A21 21 0 1 1 20.1861 44.2931L18.47 43.9503A21 21 0 0 0 7.275 44.7732A0.5833 0.5833 0 0 1 6.5033 44.1257A21 21 0 0 0 5.3698 32.9579L4.7341 31.3274ZM37.5439 15.1758A15.75 15.75 0 1 1 8.55 23.7004A0.5833 0.5833 0 0 1 9.6808 23.4989A14 14 0 0 0 36.484 15.6184A0.5833 0.5833 0 0 1 37.5439 15.1758Z" />
      </svg>
      <span className={compact ? "sr-only" : "app-logo-word"}>serotine</span>
    </span>
  )
}
