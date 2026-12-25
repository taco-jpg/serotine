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
  // Every palette is the same evening in another colour: a tinted sky behind the
  // conversation, the other person's words on a plain surface, your own in the one
  // deep tone (pale at night) that also marks buttons, and a warm accent kept for
  // small signals. globals.css holds themeVariables() of the default; tests keep
  // them equal.
  preset('default', 'Default',
    ['#d5e3ee', '#19273a', '#ffffff', '#f7f9fb', '#8f511c', '#56606f', '#ffffff', '#19273a', '#304969', '#ffffff'],
    ['#121f2f', '#f0eae6', '#263549', '#0b1523', '#f3b793', '#99a6b8', '#263549', '#eef1f5', '#e9c5b7', '#142030']),
  preset('forest', 'Forest',
    ['#d9e6d9', '#1a2a20', '#ffffff', '#f7faf6', '#7a5510', '#536257', '#ffffff', '#1a2a20', '#2b5a40', '#ffffff'],
    ['#13211a', '#ebeee6', '#26392f', '#0c1711', '#e8c37c', '#9aab9f', '#26392f', '#eef2ec', '#c4dcb9', '#14231a']),
  preset('ocean', 'Ocean',
    ['#cfe4e5', '#122c31', '#ffffff', '#f5faf9', '#95472a', '#4c6166', '#ffffff', '#122c31', '#0e5361', '#ffffff'],
    ['#0e2227', '#e8eeec', '#1f3a40', '#08181c', '#f0b79c', '#93abaf', '#1f3a40', '#ebf1f0', '#a9dad6', '#0d2226']),
  preset('lavender', 'Lavender',
    ['#e2def0', '#272238', '#ffffff', '#faf9fc', '#9b4568', '#5f5972', '#ffffff', '#272238', '#50407e', '#ffffff'],
    ['#1d1930', '#eeeaf2', '#332d4b', '#131022', '#f0aebf', '#a9a2bd', '#332d4b', '#f0edf6', '#d5c6ee', '#211a38']),
  preset('rose', 'Rose',
    ['#f0dcde', '#3a1f26', '#ffffff', '#fdf9f9', '#8a5414', '#70555a', '#ffffff', '#3a1f26', '#8a2f47', '#ffffff'],
    ['#27151a', '#f3e9ea', '#41272e', '#1a0d11', '#efbe8e', '#b89fa4', '#41272e', '#f5eeef', '#f1bfc6', '#31131b']),
  preset('monochrome', 'Monochrome',
    ['#e4e5e7', '#1a1b1d', '#ffffff', '#f8f8f9', '#3c3e42', '#5a5c61', '#ffffff', '#1a1b1d', '#2c2d30', '#ffffff'],
    ['#151618', '#ededee', '#2a2b2e', '#0d0e0f', '#d8d9db', '#a0a2a6', '#2a2b2e', '#f1f1f2', '#e6e7e8', '#18191b']),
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

function readName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_THEME_NAME_LENGTH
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
  // The open chat takes the colour of the conversation beside it, unless this
  // palette's sidebar is too close to that for the row to stand out.
  const selected = [mix(c.sidebar, c.surface, 0.7), mix(c.sidebar, c.background, 0.95), mix(c.sidebar, primary, 0.14)]
    .find(color => contrast(color, c.sidebar) >= 1.15) ?? mix(c.sidebar, c.foreground, 0.12)
  // Lines are drawn on the background and on surfaces, so they start between the two.
  const ground = mix(c.background, c.surface, 0.5)
  // A quoted message sits on a lighter patch of the bubble that quotes it.
  const lifted = mix(c.outgoing, '#ffffff', luminance(c.outgoingText) > luminance(c.outgoing) ? 0.14 : 0.36)
  const quote = contrast(lifted, c.outgoingText) >= 4.5 ? lifted : c.outgoing
  // Found words stand out like a highlighter: pale on light pages, lit on dark ones.
  const mark = dark ? c.accent : mix(c.surface, glow(c.accent), 0.42)
  const destructive = dark ? '#ff8c8f' : '#b3261e'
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
    // Behind a conversation, from top to bottom: the last of the light by day,
    // a sky that lifts a little towards the horizon by night.
    '--mark': mark,
    '--mark-foreground': readable(mark, dark ? c.background : c.foreground),
    '--canvas-high': dark ? mix(c.background, c.sidebar, 0.45) : c.background,
    '--canvas-mid': dark ? c.background : mix(c.background, c.surface, 0.42),
    '--canvas-low': dark ? mix(c.background, c.surface, 0.4) : mix(c.surface, glow(c.accent), 0.17),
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
