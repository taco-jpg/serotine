/** Local, data-only color palettes. Appearance mode and layout stay independent. */
export type ThemeMode = 'light' | 'dark'

export type ThemeColors = {
  background: string
  foreground: string
  surface: string
  sidebar: string
  accent: string
  mutedText: string
  incoming: string
  incomingText: string
  outgoing: string
  outgoingText: string
}

export type ColorTheme = {
  id: string
  name: string
  baseId: string
  light: ThemeColors
  dark: ThemeColors
}

export type ThemePreferences = { selectedId: string; customThemes: ColorTheme[] }

export const DEFAULT_THEME_ID = 'default'
export const THEME_STORAGE_KEY = 'serotine:palettes:v1'
export const MAX_CUSTOM_THEMES = 20
export const MAX_THEME_NAME_LENGTH = 40
export const MAX_THEME_FILE_SIZE = 16_384

export const THEME_COLOR_KEYS: (keyof ThemeColors)[] = [
  'background', 'foreground', 'surface', 'sidebar', 'accent', 'mutedText',
  'incoming', 'incomingText', 'outgoing', 'outgoingText',
]

function palette(values: string[]): ThemeColors {
  return Object.fromEntries(THEME_COLOR_KEYS.map((key, i) => [key, values[i]])) as ThemeColors
}

function preset(id: string, name: string, light: string[], dark: string[]): ColorTheme {
  return { id, name, baseId: id, light: palette(light), dark: palette(dark) }
}

export const PRESET_THEMES: ColorTheme[] = [
  // Every palette is one ink in another hue: a pale field behind everything, white
  // panels on it, and a single deep tone for your own messages, buttons and links.
  // Lightness and strength match step by step, so switching never changes how loud
  // something is. globals.css holds themeVariables() of the default; tests keep them equal.
  preset('default', 'Default',
    ['#c5dcd9', '#0b2734', '#ffffff', '#f9fbfb', '#01627c', '#465f69', '#ffffff', '#0b2734', '#02546d', '#f3fafc'],
    ['#08151b', '#e6eff1', '#1b2e36', '#16272e', '#84cbdb', '#99aeb5', '#223841', '#e6eff1', '#0a5a70', '#f1fafc']),
  preset('forest', 'Forest',
    ['#cddbc9', '#12291c', '#ffffff', '#fafbf9', '#2c6645', '#4c6053', '#ffffff', '#12291c', '#24583a', '#f5faf6'],
    ['#0b160f', '#e8efea', '#202f25', '#1a281f', '#99ccab', '#9eafa4', '#28392e', '#e8efea', '#2b5d40', '#f3faf5']),
  preset('ocean', 'Ocean',
    ['#c5dae6', '#0f253c', '#ffffff', '#f9fbfc', '#245a92', '#495c72', '#ffffff', '#0f253c', '#1d4d80', '#f5f9fe'],
    ['#0a141f', '#e7eef5', '#1e2c3c', '#182534', '#92c2f9', '#9cacbe', '#253649', '#e7eef5', '#245385', '#f4f9fe']),
  preset('lavender', 'Lavender',
    ['#d9d7e9', '#241e3c', '#ffffff', '#fafafc', '#5b4a93', '#5b5673', '#ffffff', '#241e3c', '#4e3f81', '#f8f8fe'],
    ['#13111f', '#edecf6', '#2b273d', '#252134', '#bfb2fa', '#aaa6be', '#353049', '#edecf6', '#534485', '#f8f7fe']),
  preset('rose', 'Rose',
    ['#ebd7d8', '#3a171e', '#ffffff', '#fcfafa', '#8c374c', '#725056', '#ffffff', '#3a171e', '#7a2e41', '#fef6f7'],
    ['#1e0d10', '#f6eaeb', '#3c2327', '#331d21', '#f6a3b2', '#bea1a6', '#482b30', '#f6eaeb', '#7f3546', '#fef6f7']),
  preset('monochrome', 'Monochrome',
    ['#d9dadc', '#222426', '#ffffff', '#fafbfb', '#55595d', '#595b5c', '#ffffff', '#222426', '#494c50', '#f8f8f9'],
    ['#121314', '#ecedee', '#2a2b2c', '#232425', '#babec3', '#a9aaab', '#333536', '#ecedee', '#4e5155', '#f7f8f9']),
]

const hexColor = /^#[\da-f]{6}$/i
const customId = /^custom-[a-zA-Z0-9-]{1,80}$/
const own = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key)

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error(`${label} must be an object.`)
  }
  return value as Record<string, unknown>
}

function allowKeys(value: Record<string, unknown>, keys: readonly string[], label: string) {
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || !keys.includes(key))) {
    throw new Error(`${label} contains an unsupported property.`)
  }
}

/** Something a person can see: spaces and invisible characters alone are not a name. */
export function visibleName(name: string): boolean {
  return /[^\s\p{Cf}\p{Mn}]/u.test(name)
}

function readName(value: unknown): string {
  // Direction overrides can make one name read as another.
  if (typeof value === 'string') value = value.replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
  if (typeof value !== 'string' || !visibleName(value) || value.length > MAX_THEME_NAME_LENGTH
    || [...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    throw new Error(`Theme name must be 1–${MAX_THEME_NAME_LENGTH} characters without control characters.`)
  }
  return value.trim()
}

function readBase(value: unknown): ColorTheme {
  const base = PRESET_THEMES.find(theme => theme.id === value)
  if (!base) throw new Error('Choose a supported built-in base palette.')
  return base
}

function readColors(value: unknown, fallback: ThemeColors, label: string): ThemeColors {
  const input = record(value, label)
  allowKeys(input, THEME_COLOR_KEYS, label)
  const colors = { ...fallback }
  for (const key of THEME_COLOR_KEYS) {
    if (!own(input, key)) continue
    const color = input[key]
    if (typeof color !== 'string' || !hexColor.test(color)) {
      throw new Error(`${label}.${key} must be a six-digit hex color, such as #1d4ed8.`)
    }
    colors[key] = color.toLowerCase()
  }
  return colors
}

export function normalizeCustomTheme(input: ColorTheme): ColorTheme {
  const value = record(input, 'Theme')
  allowKeys(value, ['id', 'name', 'baseId', 'light', 'dark'], 'Theme')
  if (typeof value.id !== 'string' || !customId.test(value.id)) {
    throw new Error('Custom theme has an invalid ID.')
  }
  const base = readBase(value.baseId)
  return {
    id: value.id,
    name: readName(value.name),
    baseId: base.id,
    light: readColors(value.light, base.light, 'Light colors'),
    dark: readColors(value.dark, base.dark, 'Dark colors'),
  }
}

export function defaultThemePreferences(): ThemePreferences {
  return { selectedId: DEFAULT_THEME_ID, customThemes: [] }
}

export function parseThemePreferences(raw: string | null): ThemePreferences {
  if (!raw || raw.length > MAX_CUSTOM_THEMES * MAX_THEME_FILE_SIZE) return defaultThemePreferences()
  try {
    const value = record(JSON.parse(raw), 'Theme preferences')
    allowKeys(value, ['selectedId', 'customThemes'], 'Theme preferences')
    const customs: ColorTheme[] = []
    const seen = new Set<string>()
    if (Array.isArray(value.customThemes)) {
      for (const candidate of value.customThemes.slice(0, MAX_CUSTOM_THEMES)) {
        try {
          const theme = normalizeCustomTheme(candidate)
          if (!seen.has(theme.id)) {
            customs.push(theme)
            seen.add(theme.id)
          }
        } catch {
          // Discard only the damaged custom entry; keep other saved palettes.
        }
      }
    }
    const selectedId = typeof value.selectedId === 'string'
      && (PRESET_THEMES.some(theme => theme.id === value.selectedId) || seen.has(value.selectedId))
      ? value.selectedId : DEFAULT_THEME_ID
    return { selectedId, customThemes: customs }
  } catch {
    return defaultThemePreferences()
  }
}

export function getColorTheme(preferences: ThemePreferences, id = preferences.selectedId): ColorTheme {
  return PRESET_THEMES.find(theme => theme.id === id)
    ?? preferences.customThemes.find(theme => theme.id === id)
    ?? PRESET_THEMES[0]
}

export function parseThemeFile(raw: string): ColorTheme {
  if (raw.length > MAX_THEME_FILE_SIZE) throw new Error('Theme file is too large (maximum 16 KB).')
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { throw new Error('Theme file must contain valid JSON.') }
  const value = record(parsed, 'Theme file')
  allowKeys(value, ['version', 'name', 'baseId', 'light', 'dark'], 'Theme file')
  if (value.version !== 1) throw new Error('Unsupported theme file version. Expected version 1.')
  const base = readBase(value.baseId)
  const name = readName(value.name)
  const light = readColors(value.light, base.light, 'Light colors')
  const dark = readColors(value.dark, base.dark, 'Dark colors')
  return { id: `custom-${crypto.randomUUID()}`, name, baseId: base.id, light, dark }
}

export function serializeThemeFile(theme: ColorTheme): string {
  // Pick explicit fields, never serialize a whole application object.
  const base = readBase(theme.baseId)
  return JSON.stringify({
    version: 1,
    name: readName(theme.name),
    baseId: base.id,
    light: readColors(theme.light, base.light, 'Light colors'),
    dark: readColors(theme.dark, base.dark, 'Dark colors'),
  }, null, 2)
}

function rgb(color: string): number[] {
  return [1, 3, 5].map(index => parseInt(color.slice(index, index + 2), 16))
}

function luminance(color: string): number {
  const [r, g, b] = rgb(color).map(channel => {
    const value = channel / 255
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(first: string, second: string): number {
  const a = luminance(first), b = luminance(second)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function mix(first: string, second: string, amount: number): string {
  const a = rgb(first), b = rgb(second)
  return '#' + a.map((channel, i) => Math.round(channel * (1 - amount) + b[i] * amount)
    .toString(16).padStart(2, '0')).join('')
}

/** The same hue at full strength, as light rather than paint. */
function glow(color: string): string {
  const channels = rgb(color), peak = Math.max(...channels, 1)
  return '#' + channels.map(channel => Math.round(channel * 255 / peak).toString(16).padStart(2, '0')).join('')
}

function readable(background: string, preferred?: string): string {
  if (preferred && contrast(background, preferred) >= 4.5) return preferred
  return contrast(background, '#ffffff') >= contrast(background, '#000000') ? '#ffffff' : '#000000'
}

export function themeVariables(colors: ThemeColors): Record<string, string> {
  const c = readColors(colors, PRESET_THEMES[0].light, 'Colors')
  const dark = luminance(c.background) < 0.3
  // The colour of your own messages also marks buttons, links and focus. A palette
  // whose bubbles are too close to its grounds for that falls back to its accent.
  const own = [c.background, c.surface, c.sidebar].every(ground => contrast(c.outgoing, ground) >= 4.5)
  const primary = own ? c.outgoing : c.accent
  const primaryText = readable(primary, own ? c.outgoingText : undefined)
  const muted = mix(c.surface, c.foreground, 0.07)
  const accent = mix(c.surface, primary, 0.12)
  // By day the open chat takes the colour of the field around the panels, unless the
  // panel is too close to that for the row to stand out. At night it lifts instead.
  const selected = [mix(c.sidebar, c.background, dark ? 0 : 0.64), mix(c.sidebar, c.foreground, 0.09), mix(c.sidebar, primary, 0.14)]
    .find(color => contrast(color, c.sidebar) >= 1.15) ?? mix(c.sidebar, c.foreground, 0.14)
  // Lines are drawn on the background and on surfaces, so they start between the two.
  const ground = mix(c.background, c.surface, 0.5)
  // A quoted message is let into the bubble that quotes it, unless dark words need it lifted.
  const quote = [mix(c.outgoing, dark ? c.background : c.foreground, 0.27), mix(c.outgoing, '#ffffff', 0.3)]
    .find(color => contrast(color, c.outgoingText) >= Math.max(4.5, contrast(c.outgoing, c.outgoingText))) ?? c.outgoing
  // Found words stand out like a highlighter: pale on light pages, lit on dark ones.
  const mark = dark ? c.accent : mix(mix(c.surface, glow(c.accent), 0.34), c.accent, 0.08)
  const destructive = dark ? '#ff8c8f' : '#b3261e'
  // The field behind the panels: the palette's background, lit from the top right and
  // deeper towards the bottom left. Words straight on it stay readable from end to end.
  const ink = luminance(c.outgoing) < luminance(c.accent) ? c.outgoing : c.accent
  const lit = dark ? mix(c.background, ink, luminance(ink) < 0.16 ? 0.26 : 0.08) : mix(c.background, c.surface, 0.6)
  const deep = mix(c.background, c.accent, dark ? 0.05 : 0.22)
  const legible = (color: string) => [lit, c.background, deep].every(ground => contrast(color, ground) >= 4.5)
  const field = legible(c.foreground)
  const onField = [mix(c.foreground, c.background, 0.14)].find(legible) ?? c.foreground
  // Times and file sizes are quieter than the words beside them, but never unreadable,
  // whatever two colours somebody picks for a bubble.
  const quiet = (text: string, ground: string, preferred: string) => [preferred, ...[0.24, 0.18, 0.12, 0.06].map(amount => mix(text, ground, amount))]
    .find(color => contrast(color, ground) >= 4.6) ?? text
  return {
    '--background': c.background,
    '--foreground': c.foreground,
    '--card': c.surface,
    '--card-foreground': c.foreground,
    '--popover': c.surface,
    '--popover-foreground': c.foreground,
    '--primary': primary,
    '--primary-foreground': primaryText,
    '--secondary': muted,
    '--secondary-foreground': readable(muted, c.foreground),
    '--muted': muted,
    '--muted-foreground': c.mutedText,
    '--accent': accent,
    '--accent-foreground': readable(accent, primary),
    '--signal': c.accent,
    '--destructive': destructive,
    '--destructive-foreground': readable(destructive),
    '--border': mix(ground, c.foreground, 0.12),
    '--input': mix(ground, c.foreground, 0.2),
    '--ring': primary,
    '--chart-1': primary,
    '--chart-2': mix(primary, c.foreground, 0.25),
    '--chart-3': mix(primary, c.foreground, 0.5),
    '--chart-4': mix(primary, c.background, 0.25),
    '--chart-5': mix(primary, c.background, 0.5),
    '--sidebar': c.sidebar,
    '--sidebar-foreground': c.foreground,
    '--sidebar-primary': primary,
    '--sidebar-primary-foreground': primaryText,
    '--sidebar-accent': selected,
    '--sidebar-accent-foreground': readable(selected, c.foreground),
    '--sidebar-border': mix(c.sidebar, c.foreground, 0.1),
    '--sidebar-ring': primary,
    '--message-incoming': c.incoming,
    '--message-incoming-foreground': c.incomingText,
    '--message-outgoing': c.outgoing,
    '--message-outgoing-foreground': c.outgoingText,
    '--message-outgoing-quote': quote,
    '--message-incoming-muted': quiet(c.incomingText, c.incoming, c.mutedText),
    '--message-outgoing-muted': quiet(c.outgoingText, c.outgoing, mix(c.outgoingText, c.outgoing, 0.2)),
    '--mark': mark,
    '--mark-foreground': readable(mark, dark ? c.background : c.foreground),
    '--field-lit': field ? lit : c.background,
    '--field-deep': field ? deep : c.background,
    '--field-foreground': onField,
    '--theme-chrome': c.background,
  }
}

export function getContrastWarnings(colors: ThemeColors): Array<{ label: string; ratio: number }> {
  const c = readColors(colors, PRESET_THEMES[0].light, 'Colors')
  const pairs: [string, string, string][] = [
    ['Main text', c.foreground, c.background],
    ['Surface text', c.foreground, c.surface],
    ['Sidebar text', c.foreground, c.sidebar],
    ['Muted text on the background', c.mutedText, c.background],
    ['Muted text on surfaces', c.mutedText, c.surface],
    ['Muted text in the sidebar', c.mutedText, c.sidebar],
    ['Incoming message text', c.incomingText, c.incoming],
    ['Outgoing message text', c.outgoingText, c.outgoing],
    ['Accent links on the background', c.accent, c.background],
    ['Accent links on surfaces', c.accent, c.surface],
    ['Accent links in incoming messages', c.accent, c.incoming],
  ]
  return pairs.map(([label, first, second]) => ({ label, ratio: contrast(first, second) }))
    .filter(warning => warning.ratio < 4.5)
}
