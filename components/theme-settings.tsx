"use client"

import * as React from "react"
import { useTheme } from "next-themes"

import { usePalette } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ArrowUp, Check, Download, Pencil, Plus, Ticks, Trash2 } from "@/components/ui/icons"
import { Input } from "@/components/ui/input"
import {
  DEFAULT_THEME_ID,
  MAX_CUSTOM_THEMES,
  MAX_THEME_NAME_LENGTH,
  MAX_THEME_FILE_SIZE,
  PRESET_THEMES,
  getContrastWarnings,
  parseThemeFile,
  serializeThemeFile,
  themeVariables,
  type ColorTheme,
  type ThemeColors,
  type ThemeMode,
  visibleName,
} from "@/lib/themes"

const colorFields: { key: keyof ThemeColors; label: string }[] = [
  { key: "background", label: "Main background" },
  { key: "foreground", label: "Main text" },
  { key: "surface", label: "Panels & controls" },
  { key: "sidebar", label: "Sidebar" },
  { key: "accent", label: "Accent" },
  { key: "mutedText", label: "Secondary text" },
  { key: "incoming", label: "Incoming bubble" },
  { key: "incomingText", label: "Incoming text" },
  { key: "outgoing", label: "Outgoing bubble" },
  { key: "outgoingText", label: "Outgoing text" },
]

// Settings and recovery always use readable built-in colors. Draft variables
// belong only to the sample conversation, never to the editor or document root.
export function safeThemeStyle(mode: ThemeMode): React.CSSProperties {
  const colors = PRESET_THEMES.find((preset) => preset.id === DEFAULT_THEME_ID)![mode]
  return {
    ...themeVariables(colors),
    colorScheme: mode,
    backgroundColor: colors.surface,
    color: colors.foreground,
  } as React.CSSProperties
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unable to update themes. Please try again."
}

function copyTheme(theme: ColorTheme): ColorTheme {
  return { ...theme, light: { ...theme.light }, dark: { ...theme.dark } }
}

function ThemeSwatches({ theme, mode }: { theme: ColorTheme; mode: ThemeMode }) {
  return (
    <span className="scene" style={themeVariables(theme[mode]) as React.CSSProperties} aria-hidden="true">
      <span className="scene-panel"><i><b /><b /></i><i data-on=""><b /><b /></i><i><b /><b /></i><i><b /><b /></i></span>
      <span className="scene-in" />
      <span className="scene-out" />
    </span>
  )
}

function ThemePreview({ colors }: { colors: ThemeColors }) {
  return (
    <div role="group" aria-label="Theme conversation preview" className="scene preview" style={themeVariables(colors) as React.CSSProperties}>
      <div className="preview-list">
        <p>serotine</p>
        <p data-on=""><b>Ridge walk<Ticks double aria-hidden="true" /></b><small>You: See you at nine</small></p>
        <p><b>Dad</b><small>Soup is on</small></p>
      </div>
      <p className="preview-head"><b>Ridge walk</b></p>
      <div className="preview-talk">
        <p data-out="">Which way tomorrow?</p>
        <p data-in="">The <mark>ridge</mark>, if it stays dry. Map is in the <a href="#" onClick={(event) => event.preventDefault()}>shared notes</a></p>
        <p data-out="">See you at nine</p>
      </div>
      <div className="preview-write">
        <span>Write a message…</span>
        <button type="button" aria-label="Preview send button"><ArrowUp aria-hidden="true" /></button>
      </div>
    </div>
  )
}

function ThemeSettingsContent({ onClose, initialError }: { onClose: () => void; initialError: string }) {
  const { preferences, palette, ready, selectPalette, saveCustomTheme, deleteCustomTheme, resetPalette } = usePalette()
  const { resolvedTheme } = useTheme()
  const appearance: ThemeMode = resolvedTheme === "dark" ? "dark" : "light"
  const [draft, setDraft] = React.useState<ColorTheme | null>(null)
  const [previewMode, setPreviewMode] = React.useState<ThemeMode>(appearance)
  const [error, setError] = React.useState(initialError)
  const [notice, setNotice] = React.useState("")
  const [pendingDelete, setPendingDelete] = React.useState<string | null>(null)
  const [importing, setImporting] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement>(null)
  const importGeneration = React.useRef(0)
  const id = React.useId()

  React.useEffect(() => () => { importGeneration.current += 1 }, [])

  const runAction = (action: () => void, success?: string) => {
    setError("")
    setNotice("")
    try {
      action()
      if (success) setNotice(success)
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  const startDraft = (source: ColorTheme, editing = false) => {
    const next = copyTheme(source)
    if (!editing) {
      next.id = `custom-${crypto.randomUUID()}`
      const end = " custom"
      next.name = `${source.name.slice(0, MAX_THEME_NAME_LENGTH - end.length).replace(/[\uD800-\uDBFF]$/, "").trimEnd()}${end}`
    }
    setDraft(next)
    setPreviewMode(appearance)
    setError("")
    setNotice("")
    setPendingDelete(null)
  }

  const importFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ""
    if (!file) return
    const generation = ++importGeneration.current
    setError("")
    setNotice("")
    if (file.size > MAX_THEME_FILE_SIZE) {
      setError(`Theme files must be ${MAX_THEME_FILE_SIZE / 1024} KB or smaller.`)
      return
    }
    setImporting(true)
    try {
      const raw = await file.text()
      if (generation !== importGeneration.current) return
      const imported = parseThemeFile(raw)
      setDraft({ ...imported, id: `custom-${crypto.randomUUID()}` })
      setPreviewMode(appearance)
      setNotice(preferences.customThemes.length < MAX_CUSTOM_THEMES ? "Theme imported for preview. Save & apply when you are ready." : "Theme imported for preview only.")
    } catch (cause) {
      if (generation === importGeneration.current) setError(errorMessage(cause))
    } finally {
      if (generation === importGeneration.current) setImporting(false)
    }
  }

  const exportTheme = (theme: ColorTheme) => runAction(() => {
    const url = URL.createObjectURL(new Blob([serializeThemeFile(theme)], { type: "application/json" }))
    const link = document.createElement("a")
    link.href = url
    link.download = `${theme.name.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 60) || "serotine"}.serotine-theme.json`
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })

  const restoreDefault = () => {
    setDraft(null)
    setPendingDelete(null)
    runAction(resetPalette, "Default palette restored.")
  }

  const warnings = draft ? (["light", "dark"] as const).flatMap((mode) =>
    getContrastWarnings(draft[mode]).map((warning) => ({ ...warning, mode }))
  ) : []
  const basePreset = draft ? PRESET_THEMES.find((preset) => preset.id === draft.baseId) ?? PRESET_THEMES[0] : null
  const isSavedDraft = draft ? preferences.customThemes.some((theme) => theme.id === draft.id) : false

  return (
    <DialogContent className="dialog-wide grid-cols-[minmax(0,1fr)] sm:max-w-3xl" style={safeThemeStyle(appearance)}>
      <DialogHeader>
        <DialogTitle>{draft ? "Edit custom theme" : "Palettes & custom themes"}</DialogTitle>
        <DialogDescription>{draft ? "Set the light and the dark variant, then save." : "Every palette has a light and a dark variant."}</DialogDescription>
      </DialogHeader>

      {error && <p role="alert">{error}</p>}
      {notice && <p role="status" className={draft ? "help" : "sr-only"}>{notice}</p>}

      {draft ? (
        <form onSubmit={(event) => {
          event.preventDefault()
          runAction(() => {
            saveCustomTheme({ ...draft, name: draft.name.trim() })
            setDraft(null)
          }, "Custom theme saved and applied.")
        }} className="stack">
          <div className="editor">
            <div className="stack content-start">
              <div className="field">
                <label htmlFor={`${id}-name`} className="text-xs font-medium">Theme name</label>
                <Input id={`${id}-name`} autoFocus required maxLength={MAX_THEME_NAME_LENGTH} value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </div>
              <fieldset>
                <legend className="sr-only">Variant to edit and preview</legend>
                <div className="segmented">
                  {(["light", "dark"] as const).map((mode) => (
                    <label key={mode}>
                      <input type="radio" name={`${id}-variant`} value={mode} checked={previewMode === mode} onChange={() => setPreviewMode(mode)} className="sr-only" />
                      <span>{mode === "light" ? "Light variant" : "Dark variant"}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="colors">
                {colorFields.map(({ key, label }) => (
                  <div key={key}>
                    <input type="color" id={`${id}-${key}`} aria-label={`${label} color`} value={draft[previewMode][key]}
                      onChange={(event) => setDraft({ ...draft, [previewMode]: { ...draft[previewMode], [key]: event.target.value } })} />
                    <label htmlFor={`${id}-${key}`}>{label}<span>{draft[previewMode][key]}</span></label>
                  </div>
                ))}
              </div>
            </div>
            <div className="set content-start">
              <ThemePreview colors={draft[previewMode]} />
              {warnings.length > 0 ? (
                <details className="more">
                  <summary>{warnings.length} readability {warnings.length === 1 ? "warning" : "warnings"}</summary>
                  <div>
                    <p>Some text may be hard to read. You can still save these colors.</p>
                    <ul className="mt-1.5 space-y-0.5">
                      {warnings.map((warning) => <li key={`${warning.mode}-${warning.label}`}><span className="capitalize">{warning.mode}</span>: {warning.label} ({warning.ratio.toFixed(2)}:1)</li>)}
                    </ul>
                  </div>
                </details>
              ) : <p className="help flex items-center gap-1.5"><Check className="size-4 shrink-0" aria-hidden="true" />Both variants pass the text contrast checks.</p>}
              <div className="-ml-3 flex flex-wrap">
                <Button type="button" variant="ghost" size="sm" onClick={() => {
                  if (basePreset) setDraft({ ...draft, light: { ...basePreset.light }, dark: { ...basePreset.dark } })
                  setError("")
                }}>Reset colors to {basePreset?.name}</Button>
              </div>
            </div>
          </div>
          {!isSavedDraft && preferences.customThemes.length >= MAX_CUSTOM_THEMES && <p className="help">You have {MAX_CUSTOM_THEMES} custom themes. Delete one to save another.</p>}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => { setDraft(null); setError(""); setNotice("") }}>Cancel</Button>
            <Button type="submit" disabled={!ready || !visibleName(draft.name) || (!isSavedDraft && preferences.customThemes.length >= MAX_CUSTOM_THEMES)}>Save & apply</Button>
          </DialogFooter>
        </form>
      ) : (
        <>
          <section aria-labelledby={`${id}-presets`} className="min-w-0">
            <h3 id={`${id}-presets`} className="sr-only">Presets, {appearance} appearance</h3>
            <div className="palettes">
              {PRESET_THEMES.map((preset) => (
                <button key={preset.id} type="button" className="palette" aria-label={preset.name} aria-pressed={palette.id === preset.id} disabled={!ready || importing}
                  onClick={() => runAction(() => selectPalette(preset.id), `${preset.name} palette applied.`)}>
                  <ThemeSwatches theme={preset} mode={appearance} />
                  <span>{preset.name}{palette.id === preset.id && <Check aria-hidden="true" />}</span>
                </button>
              ))}
            </div>
          </section>
          <section aria-labelledby={`${id}-custom`} className="rule min-w-0">
            <div className="setting wrap">
              <div>
                <h3 id={`${id}-custom`}>Your themes{preferences.customThemes.length > 0 && <span className="font-normal text-muted-foreground"> {preferences.customThemes.length}/{MAX_CUSTOM_THEMES}</span>}</h3>
                <p className="help">{preferences.customThemes.length ? "Saved in this browser. Theme files share colors only." : `Start with ${palette.name} and make it yours.`}</p>
              </div>
              <div className="flex gap-2">
                <input ref={inputRef} type="file" accept=".json,application/json" aria-label="Import theme file" className="sr-only" tabIndex={-1} onChange={importFile} />
                <Button variant="ghost" disabled={!ready || importing} onClick={() => inputRef.current?.click()}>{importing ? "Importing…" : "Import"}</Button>
                <Button variant="secondary" disabled={!ready || importing || preferences.customThemes.length >= MAX_CUSTOM_THEMES} onClick={() => runAction(() => startDraft(palette))}><Plus aria-hidden="true" />New theme</Button>
              </div>
            </div>
            {preferences.customThemes.length > 0 && (
              <div className="-mx-2 mt-2 max-h-56 overflow-y-auto px-2">
                {preferences.customThemes.map((custom) => (
                  <div key={custom.id}>
                    <div className="setting !gap-1">
                      <button type="button" className="theme-pick" aria-pressed={palette.id === custom.id} disabled={!ready || importing} onClick={() => runAction(() => selectPalette(custom.id), `${custom.name} palette applied.`)}>
                        <span className="theme-chip" aria-hidden="true"><span style={{ backgroundColor: custom[appearance].background }} /><span style={{ backgroundColor: custom[appearance].outgoing }} /></span><span>{custom.name}</span>{palette.id === custom.id && <Check aria-hidden="true" />}
                      </button>
                      <button type="button" className="round" disabled={importing} aria-label={`Edit ${custom.name}`} title="Edit theme" onClick={() => startDraft(custom, true)}><Pencil aria-hidden="true" /></button>
                      <button type="button" className="round" disabled={importing} aria-label={`Export ${custom.name}`} title="Export theme" onClick={() => exportTheme(custom)}><Download aria-hidden="true" /></button>
                      <button type="button" className="round" disabled={importing} aria-label={`Delete ${custom.name}`} title="Delete theme" onClick={() => setPendingDelete(custom.id)}><Trash2 aria-hidden="true" /></button>
                    </div>
                    {pendingDelete === custom.id && (
                      <div className="well my-1 flex flex-wrap items-center justify-end gap-2 text-sm">
                        <span className="mr-auto w-full min-w-0 break-words sm:w-auto sm:flex-1">Delete “{custom.name}”?</span>
                        <Button variant="secondary" size="sm" onClick={() => setPendingDelete(null)}>Keep</Button>
                        <Button variant="destructive" size="sm" onClick={() => runAction(() => { deleteCustomTheme(custom.id); setPendingDelete(null) }, "Custom theme deleted.")}>Delete theme</Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>
          <DialogFooter>
            <Button variant="ghost" className="sm:mr-auto sm:-ml-[18px]" onClick={restoreDefault}>Restore default palette</Button>
            <Button onClick={onClose}>Done</Button>
          </DialogFooter>
        </>
      )}
    </DialogContent>
  )
}

export function ThemeSettings({ open, onOpenChange, initialError = "" }: { open: boolean; onOpenChange: (open: boolean) => void; initialError?: string }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <ThemeSettingsContent onClose={() => onOpenChange(false)} initialError={initialError} />}
    </Dialog>
  )
}
