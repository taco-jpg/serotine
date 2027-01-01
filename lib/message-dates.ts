/** One set of date words for the inbox and the conversation, in the reader's own locale. */
const DAY = 86_400_000
const midnight = (value: number) => { const date = new Date(value); date.setHours(0, 0, 0, 0); return date.getTime() }
/** Whole calendar days between two moments, unaffected by daylight-saving changes. */
const daysBefore = (timestamp: number, now: number) => Math.round((midnight(now) - midnight(timestamp)) / DAY)
const capitalise = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1)

let clock: Intl.DateTimeFormat | undefined, clockZone: number | undefined
/** 09:52 where the day has 24 hours, 9:52 AM where it has twice twelve. */
export function clockTime(timestamp: number): string {
  // A formatter keeps the time zone it was made in, even after the device has travelled.
  const zone = new Date().getTimezoneOffset()
  if (!clock || zone !== clockZone) {
    clockZone = zone
    const twelve = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12
    clock = new Intl.DateTimeFormat(undefined, { hour: twelve ? "numeric" : "2-digit", minute: "2-digit" })
  }
  return clock.format(timestamp)
}

export type MessageTime = { time: string; full: string; iso: string; dayKey: string }
let times = new Map<number, MessageTime>(), timesZone: number | undefined, fullTime: Intl.DateTimeFormat | undefined
/** When one message was sent, in words. Worked out once, as conversations are drawn again on every change. */
export function messageTime(timestamp: number): MessageTime {
  const zone = new Date().getTimezoneOffset()
  if (!fullTime || zone !== timesZone || times.size > 20_000) {
    timesZone = zone; times = new Map()
    fullTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
  }
  const known = times.get(timestamp)
  if (known) return known
  const date = new Date(timestamp)
  const value = { time: clockTime(timestamp), full: fullTime.format(timestamp), iso: date.toISOString(), dayKey: date.toDateString() }
  times.set(timestamp, value)
  return value
}

/** Heading above a day of messages: Today, Yesterday, Monday, then the date. */
export function dayLabel(timestamp: number, now = Date.now()): string {
  const days = daysBefore(timestamp, now)
  if (days === 0 || days === 1) return capitalise(new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-days, "day"))
  if (days > 1 && days < 7) return capitalise(new Date(timestamp).toLocaleDateString(undefined, { weekday: "long" }))
  const sameYear = new Date(timestamp).getFullYear() === new Date(now).getFullYear()
  return new Date(timestamp).toLocaleDateString(undefined, { weekday: sameYear ? "short" : undefined, day: "numeric", month: "long", year: sameYear ? undefined : "numeric" })
}

/** Compact stamp for an inbox row: a time today, a word or weekday this week, then a date. */
export function listTime(timestamp: number, now = Date.now()): string {
  const days = daysBefore(timestamp, now)
  if (days <= 0) return clockTime(timestamp)
  if (days === 1) return dayLabel(timestamp, now)
  if (days < 7) return capitalise(new Date(timestamp).toLocaleDateString(undefined, { weekday: "short" }))
  const sameYear = new Date(timestamp).getFullYear() === new Date(now).getFullYear()
  return new Date(timestamp).toLocaleDateString(undefined, sameYear ? { day: "numeric", month: "short" } : { day: "2-digit", month: "2-digit", year: "2-digit" })
}
