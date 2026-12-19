import { cn } from "@/lib/utils"

export function AppLogo({ className, compact = false }: { className?: string; compact?: boolean }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-2", className)}>
      <svg className="w-9 shrink-0 text-primary" viewBox="0 0 48 32" fill="currentColor" aria-hidden="true" focusable="false">
        <path d="M1 2c8 1 15 4 20 10l.5-5 2.5 2 2.5-2 .5 5C32 6 39 3 47 2c-4 4-6 9-6 15-5-2-9 0-10 5-3-1-5 2-7 7-2-5-4-8-7-7-1-5-5-7-10-5C7 11 5 6 1 2Z" />
      </svg>
      <span className={compact ? "sr-only" : "text-[24px] font-bold leading-none tracking-[-0.055em] text-foreground"}>serotine</span>
    </span>
  )
}
