'use client'

import * as React from 'react'
import {
  ThemeProvider as NextThemesProvider,
  type ThemeProviderProps,
  useTheme,
} from 'next-themes'
import {
  DEFAULT_THEME_ID,
  MAX_CUSTOM_THEMES,
  PRESET_THEMES,
  THEME_STORAGE_KEY,
  defaultThemePreferences,
  getColorTheme,
  normalizeCustomTheme,
  parseThemePreferences,
  themeVariables,
  type ColorTheme,
  type ThemePreferences,
} from '@/lib/themes'
import { writeMakingRoom } from '@/lib/profiles'
import { FIRST_PAINT_KEY } from '@/lib/first-paint.mjs'

type PaletteContextValue = {
  preferences: ThemePreferences
  palette: ColorTheme
  ready: boolean
  selectPalette: (id: string) => void
  saveCustomTheme: (theme: ColorTheme) => void
  deleteCustomTheme: (id: string) => void
  resetPalette: () => void
  /** The default palette is showing, but this browser has not kept the change yet. */
  resetUnsaved: boolean
}

const PaletteContext = React.createContext<PaletteContextValue | null>(null)

export function usePalette() {
  const context = React.useContext(PaletteContext)
  if (!context) throw new Error('Palette settings require ThemeProvider.')
  return context
}

function PaletteProvider({ children }: { children: React.ReactNode }) {
  const [preferences, setPreferences] = React.useState<ThemePreferences>(defaultThemePreferences)
  const [ready, setReady] = React.useState(false)
  const [resetUnsaved, setResetUnsaved] = React.useState(false)
  const current = React.useRef(preferences)
  const { resolvedTheme } = useTheme()

  React.useEffect(() => {
    const refresh = () => {
      let next = defaultThemePreferences()
      try { next = parseThemePreferences(window.localStorage.getItem(THEME_STORAGE_KEY)) } catch { /* Use the readable built-in theme when storage is unavailable. */ }
      current.current = next
      setPreferences(next)
      setReady(true)
    }
    const onStorage = (event: StorageEvent) => {
      if ((event.key === THEME_STORAGE_KEY || event.key === null) && event.storageArea === window.localStorage) refresh()
    }
    refresh()
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const palette = getColorTheme(preferences)
  React.useEffect(() => {
    if (!ready) return
    const root = document.documentElement
    // Read the actual class as next-themes changes it, including system and
    // cross-tab updates. Only color properties belong to a palette.
    // The page may have started with the colours from last time; those count as applied.
    let appliedKeys = Object.keys(themeVariables(PRESET_THEMES[0].light))
    const apply = () => {
      for (const key of appliedKeys) root.style.removeProperty(key)
      const mode = root.classList.contains('dark') ? 'dark' : 'light'
      const variables = palette.id === DEFAULT_THEME_ID ? {} : themeVariables(palette[mode])
      for (const [key, value] of Object.entries(variables)) root.style.setProperty(key, value)
      appliedKeys = Object.keys(variables)
      root.dataset.palette = palette.id
    }
    apply()
    try {
      if (palette.id === DEFAULT_THEME_ID) window.localStorage.removeItem(FIRST_PAINT_KEY)
      else window.localStorage.setItem(FIRST_PAINT_KEY, JSON.stringify({ light: themeVariables(palette.light), dark: themeVariables(palette.dark) }))
    } catch { /* Without storage the page starts in the default palette. */ }
    const observer = new MutationObserver(apply)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => {
      observer.disconnect()
      for (const key of appliedKeys) root.style.removeProperty(key)
      delete root.dataset.palette
    }
  }, [palette, ready, resolvedTheme])

  const persist = (next: ThemePreferences) => {
    try { window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(next)) } catch {
      throw new Error('Could not save your theme. Browser storage may be full or disabled.')
    }
    setResetUnsaved(false)
    current.current = next
    setPreferences(next)
  }

  const selectPalette = (id: string) => {
    const next = current.current
    if (!PRESET_THEMES.some(theme => theme.id === id) && !next.customThemes.some(theme => theme.id === id)) {
      throw new Error('This theme is no longer available. Choose another palette.')
    }
    persist({ ...next, selectedId: id })
  }

  const saveCustomTheme = (input: ColorTheme) => {
    const theme = normalizeCustomTheme(input)
    const next = current.current
    const exists = next.customThemes.some(saved => saved.id === theme.id)
    if (!exists && next.customThemes.length >= MAX_CUSTOM_THEMES) {
      throw new Error(`You can save up to ${MAX_CUSTOM_THEMES} custom themes. Delete one before adding another.`)
    }
    const customThemes = exists
      ? next.customThemes.map(saved => saved.id === theme.id ? theme : saved)
      : [...next.customThemes, theme]
    persist({ selectedId: theme.id, customThemes })
  }

  const deleteCustomTheme = (id: string) => {
    const next = current.current
    persist({
      selectedId: next.selectedId === id ? DEFAULT_THEME_ID : next.selectedId,
      customThemes: next.customThemes.filter(theme => theme.id !== id),
    })
  }

  const resetPalette = () => {
    const next = { ...current.current, selectedId: DEFAULT_THEME_ID }
    // Recovery must work for this session even if persistence is blocked.
    current.current = next
    setPreferences(next)
    try { window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(next)) } catch {
      setResetUnsaved(true)
      throw new Error('Default palette restored for this session. Browser storage is unavailable, so the change could not be saved.')
    }
    setResetUnsaved(false)
  }

  return <PaletteContext.Provider value={{ preferences, palette, ready, selectPalette, saveCustomTheme, deleteCustomTheme, resetPalette, resetUnsaved }}>{children}</PaletteContext.Provider>
}

function BrowserThemeColor() {
  React.useEffect(() => {
    const root = document.documentElement
    let frame = 0
    const readChrome = () => {
      frame = 0
      const color = getComputedStyle(root).getPropertyValue('--theme-chrome').trim()
      if (!color) return
      // Both media variants must respect an explicit choice over the OS theme.
      document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
        meta.content = color
      })
    }
    // Reading a colour styles the whole page, so a switch that touches several attributes reads once.
    const updateChrome = () => { frame ||= requestAnimationFrame(readChrome) }

    readChrome()
    // Observe the class to avoid effect-order races with next-themes, and to
    // follow cross-tab and system theme changes as well as explicit choices.
    const observer = new MutationObserver(updateChrome)
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'style'] })
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [])

  return null
}

/** New colours arrive all at once instead of fading in piece by piece. The theme library does this too,
 * but lifts its hold before the first frame, which styles the whole page twice before anything shows. */
function StillColors() {
  React.useEffect(() => {
    const root = document.documentElement
    let hold: HTMLStyleElement | null = null, frame = 0, timer = 0
    const release = () => { hold?.remove(); hold = null }
    const observer = new MutationObserver(() => {
      if (!hold) {
        hold = document.createElement('style')
        hold.textContent = '*,*::before,*::after{transition:none!important}'
        document.head.append(hold)
      }
      cancelAnimationFrame(frame); clearTimeout(timer)
      frame = requestAnimationFrame(() => { timer = window.setTimeout(release) })
    })
    observer.observe(root, { attributes: true, attributeFilter: ['class', 'data-palette'] })
    return () => { observer.disconnect(); cancelAnimationFrame(frame); clearTimeout(timer); release() }
  }, [])
  return null
}

/** The theme library ignores a failed save, so with full storage the old theme came back on reload. */
function SavedTheme() {
  const { theme } = useTheme()
  const shown = React.useRef(theme)
  React.useEffect(() => {
    if (!theme || theme === shown.current) return
    shown.current = theme
    writeMakingRoom(() => { if (window.localStorage.getItem('theme') !== theme) window.localStorage.setItem('theme', theme) })
  }, [theme])
  return null
}

export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  return (
    <NextThemesProvider {...props}>
      <PaletteProvider>
        <SavedTheme />
        <BrowserThemeColor />
        <StillColors />
        {children}
      </PaletteProvider>
    </NextThemesProvider>
  )
}
