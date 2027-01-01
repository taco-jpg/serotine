"use client"

import * as React from "react"
import { Monitor, Moon, Palette, RotateCcw, Sun } from "@/components/ui/icons"
import { useTheme } from "next-themes"

import { usePalette } from "@/components/theme-provider"
import { safeThemeStyle, ThemeSettings } from "@/components/theme-settings"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { DEFAULT_THEME_ID } from "@/lib/themes"

const themeOptions = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
]

/** The appearance controls, for any menu. `recoveryStyle` keeps that menu readable while a
 * custom palette is not, and `dialog` has to be rendered outside it. */
export function useAppearance(trigger: React.RefObject<HTMLButtonElement | null>) {
  const { theme, setTheme, resolvedTheme } = useTheme()
  const { palette, resetPalette, resetUnsaved } = usePalette()
  const [mounted, setMounted] = React.useState(false)
  const [picked, setPicked] = React.useState<string>()
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsError, setSettingsError] = React.useState("")
  React.useEffect(() => setMounted(true), [])

  // New colours restyle the whole page, so the choice itself shows first and they follow a frame later.
  const pick = (value: string) => {
    setPicked(value)
    requestAnimationFrame(() => setTimeout(() => { setTheme(value); setPicked(undefined) }))
  }
  const handleSettingsOpenChange = (open: boolean) => {
    setSettingsOpen(open)
    if (!open) requestAnimationFrame(() => trigger.current?.focus())
  }
  const selection = mounted ? themeOptions.find(option => option.value === theme) : undefined
  return {
    mounted,
    label: selection ? `Theme: ${selection.label}` : "Choose theme",
    Icon: selection?.icon ?? Monitor,
    recoveryStyle: mounted ? safeThemeStyle(resolvedTheme === "dark" ? "dark" : "light") : undefined,
    items: <>
      <DropdownMenuRadioGroup value={mounted ? picked ?? theme : undefined} onValueChange={pick} aria-label="Theme" className="segmented">
        {themeOptions.map(({ value, label, icon: Icon }) => <DropdownMenuRadioItem key={value} value={value} onSelect={event => event.preventDefault()}><Icon />{label}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
      <DropdownMenuItem onSelect={() => { setSettingsError(""); setSettingsOpen(true) }}><Palette />Palettes & custom themes</DropdownMenuItem>
      {(palette.id !== DEFAULT_THEME_ID || resetUnsaved) && <DropdownMenuItem onSelect={() => {
        try {
          resetPalette()
        } catch (error) {
          setSettingsError(error instanceof Error ? error.message : "Default palette restored, but could not be saved.")
          setSettingsOpen(true)
        }
      }}><RotateCcw />Restore default palette</DropdownMenuItem>}
    </>,
    dialog: <ThemeSettings open={settingsOpen} onOpenChange={handleSettingsOpenChange} initialError={settingsError} />,
  }
}

export function ModeToggle() {
  const trigger = React.useRef<HTMLButtonElement>(null)
  const { mounted, label, Icon, recoveryStyle, items, dialog } = useAppearance(trigger)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" size="icon-sm" aria-label={label} title={label} disabled={!mounted} style={recoveryStyle} className="shrink-0 text-muted-foreground hover:text-foreground">
            <Icon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" style={recoveryStyle} className="w-64">
          <DropdownMenuLabel>Appearance</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {items}
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog}
    </>
  )
}
