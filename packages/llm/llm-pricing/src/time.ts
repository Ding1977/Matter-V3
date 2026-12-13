/**
 * IANA time-zone helpers for peak/off-peak windows. Windows are interpreted in
 * the provider's wall clock, never in the browser's.
 *
 * @module @matter/llm-pricing/time
 */

import type { PriceWindow } from "./types.ts"

const WEEKDAY_BY_NAME: Readonly<Record<string, number>> = {
  Sun: 7,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

const formatters = new Map<string, Intl.DateTimeFormat>()

/** Build and cache one formatter for a time zone. */
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone)
  if (cached !== undefined) return cached
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  })
  formatters.set(timeZone, formatter)
  return formatter
}

/** Local wall-clock parts for one instant in one time zone. */
export interface ZonedParts {
  /** Local year. */
  readonly year: number
  /** Local month, 1-based. */
  readonly month: number
  /** Local day of month. */
  readonly day: number
  /** Local hour, 0–23. */
  readonly hour: number
  /** Local minute, 0–59. */
  readonly minute: number
  /** Local second, 0–59. */
  readonly second: number
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  readonly weekday: number
}

/** Read the wall-clock parts of one instant in one time zone. */
export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = formatterFor(timeZone).formatToParts(date)
  const read = (type: string): string => parts.find((part) => part.type === type)?.value ?? ""
  const year = Number(read("year"))
  const month = Number(read("month"))
  const day = Number(read("day"))
  const hour = Number(read("hour"))
  const minute = Number(read("minute"))
  const second = Number(read("second"))
  const weekday = WEEKDAY_BY_NAME[read("weekday")]
  if (!Number.isInteger(year)
    || !Number.isInteger(month)
    || !Number.isInteger(day)
    || !Number.isInteger(hour)
    || !Number.isInteger(minute)
    || !Number.isInteger(second)
    || weekday === undefined) {
    throw new Error(`could not read ${timeZone} time parts`)
  }
  return { year, month, day, hour, minute, second, weekday }
}

/** Convert one local wall time to the matching UTC instant. */
export function zonedWallTimeToUtc(
  wall: Pick<ZonedParts, "year" | "month" | "day" | "hour" | "minute">,
  timeZone: string,
): Date {
  const target = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, 0, 0)
  let instant = target
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const actual = zonedParts(new Date(instant), timeZone)
    const actualWall = Date.UTC(
      actual.year,
      actual.month - 1,
      actual.day,
      actual.hour,
      actual.minute,
      actual.second,
      0,
    )
    const offset = actualWall - instant
    const next = target - offset
    if (next === instant) return new Date(instant)
    instant = next
  }
  return new Date(instant)
}

/** Add whole local days to a calendar date, keeping the ISO weekday. */
function addLocalDays(
  parts: Pick<ZonedParts, "year" | "month" | "day">,
  days: number,
): { year: number; month: number; day: number; weekday: number } {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days))
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    weekday: ((date.getUTCDay() + 6) % 7) + 1,
  }
}

/** Whether one instant falls inside a window, honoring its local weekday. */
export function windowMatches(window: PriceWindow, at: Date): boolean {
  const parts = zonedParts(at, window.timezone)
  const minute = parts.hour * 60 + parts.minute
  if (window.startMinute <= window.endMinute) {
    if (minute < window.startMinute || minute >= window.endMinute) return false
    return window.daysOfWeek === undefined || window.daysOfWeek.includes(parts.weekday)
  }
  if (minute >= window.startMinute) {
    return window.daysOfWeek === undefined || window.daysOfWeek.includes(parts.weekday)
  }
  if (minute < window.endMinute) {
    const previous = parts.weekday === 1 ? 7 : parts.weekday - 1
    return window.daysOfWeek === undefined || window.daysOfWeek.includes(previous)
  }
  return false
}

/** The next start or end of a window after one instant, or `undefined`. */
export function nextWindowBoundary(window: PriceWindow, at: Date): Date | undefined {
  const atParts = zonedParts(at, window.timezone)
  let best: Date | undefined
  for (let offset = 0; offset <= 8; offset += 1) {
    const day = addLocalDays(atParts, offset)
    if (window.daysOfWeek !== undefined && !window.daysOfWeek.includes(day.weekday)) continue
    const start = zonedWallTimeToUtc(
      {
        year: day.year,
        month: day.month,
        day: day.day,
        hour: Math.floor(window.startMinute / 60),
        minute: window.startMinute % 60,
      },
      window.timezone,
    )
    const endDay = window.endMinute > window.startMinute ? day : addLocalDays(day, 1)
    const end = zonedWallTimeToUtc(
      {
        year: endDay.year,
        month: endDay.month,
        day: endDay.day,
        hour: Math.floor(window.endMinute / 60),
        minute: window.endMinute % 60,
      },
      window.timezone,
    )
    for (const candidate of [start, end]) {
      if (candidate.getTime() > at.getTime() && (best === undefined || candidate.getTime() < best.getTime())) {
        best = candidate
      }
    }
  }
  return best
}
