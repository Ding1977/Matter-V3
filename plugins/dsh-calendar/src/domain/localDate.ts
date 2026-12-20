import type { CalendarEvent } from './types';

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const WALL_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function isValidDateParts(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return probe.getUTCFullYear() === year && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
}

export function isValidDateKey(value: string): boolean {
  const match = DATE_KEY.exec(value);
  return !!match && isValidDateParts(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** Strict local wall-clock parser. Offsets, `Z`, rollover dates and missing seconds are rejected. */
export function parseWallTime(value: string): { dateKey: string; time: string } | null {
  const match = WALL_TIME.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  if (!isValidDateParts(year as number, month as number, day as number)) return null;
  if ((hour as number) > 23 || (minute as number) > 59 || (second as number) > 59) return null;
  return { dateKey: `${match[1]}-${match[2]}-${match[3]}`, time: `${match[4]}:${match[5]}:${match[6]}` };
}

export function toDateKey(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function toWallTime(date: Date): string {
  return `${toDateKey(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function dateKeyToUtcMs(dateKey: string): number {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Date.UTC(y as number, (m as number) - 1, d as number);
}

/** Calendar arithmetic in UTC avoids daylight-saving shifts on date-only values. */
export function addCalendarDays(dateKey: string, days: number): string {
  const date = new Date(dateKeyToUtcMs(dateKey) + days * 86_400_000);
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function addCalendarMonths(dateKey: string, months: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const firstOfTarget = new Date(Date.UTC((y as number) + Math.floor(((m as number) - 1 + months) / 12), (((m as number) - 1 + months) % 12 + 12) % 12, 1));
  const lastDay = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)).getUTCDate();
  return `${String(firstOfTarget.getUTCFullYear()).padStart(4, '0')}-${pad(firstOfTarget.getUTCMonth() + 1)}-${pad(Math.min(d as number, lastDay))}`;
}

/** A visual week is Monday–Sunday, independent of the display locale. */
export function weekStartKey(dateKey: string): string {
  const weekday = new Date(dateKeyToUtcMs(dateKey)).getUTCDay();
  return addCalendarDays(dateKey, -((weekday + 6) % 7));
}

export function isoWeekNumber(dateKey: string): number {
  const date = new Date(dateKeyToUtcMs(dateKey));
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(date.getUTCFullYear(), 0, 1);
  return Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

export function eventDateRange(event: CalendarEvent): { first: string; last: string } {
  const first = event.start.slice(0, 10);
  const last = event.allDay ? addCalendarDays(event.end.slice(0, 10), -1) : event.end.slice(0, 10);
  return { first, last: last < first ? first : last };
}

export function compareWallTimes(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function clockTime(value: string): string {
  return value.slice(11, 16);
}
