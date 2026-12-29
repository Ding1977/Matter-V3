import { addCalendarDays, clockTime, eventDateRange, dateKeyToUtcMs, isoWeekNumber, parseWallTime, weekStartKey } from '../domain/localDate';
import type { CalendarEvent, EventColor, EventDraft } from '../domain/types';
import type { LocaleLang, Translate, View } from './copy';

export const HOUR_HEIGHT = 48;

const pad = (value: number) => String(value).padStart(2, '0');
const parts = (dateKey: string) => dateKey.split('-').map(Number) as [number, number, number];
const weekdayIndex = (dateKey: string) => (new Date(dateKeyToUtcMs(dateKey)).getUTCDay() + 6) % 7;

export function monthMeta(anchor: string): { year: number; month: number; first: string; last: string; gridStart: string; days: string[]; leading: number; inMonth: number } {
  const [year, month] = parts(anchor);
  const first = `${String(year).padStart(4, '0')}-${pad(month)}-01`;
  const last = addCalendarDays(`${addCalendarDays(first, 32).slice(0, 8)}01`, -1);
  const gridStart = weekStartKey(first);
  const leading = Math.round((dateKeyToUtcMs(first) - dateKeyToUtcMs(gridStart)) / 86_400_000);
  const inMonth = Math.round((dateKeyToUtcMs(last) - dateKeyToUtcMs(first)) / 86_400_000) + 1;
  // Six rows keep the weekday columns aligned as months advance.
  const days = Array.from({ length: 42 }, (_, i) => addCalendarDays(gridStart, i));
  return { year, month, first, last, gridStart, days, leading, inMonth };
}

/** Apply the half-open all-day rule, and keep timed midnight endpoints off the following day. */
export function eventLastDate(event: CalendarEvent): string {
  const { first, last } = eventDateRange(event);
  if (event.allDay) return last;
  const end = event.end.slice(0, 10);
  if (end > first && clockTime(event.end) === '00:00') return addCalendarDays(end, -1);
  return last;
}

export function occursOn(event: CalendarEvent, date: string): boolean {
  return event.start.slice(0, 10) <= date && date <= eventLastDate(event);
}

export function eventsOn(events: readonly CalendarEvent[], date: string): CalendarEvent[] {
  return events.filter(event => occursOn(event, date));
}

export function eventsInRange(events: readonly CalendarEvent[], first: string, last: string): CalendarEvent[] {
  // Half-open intervals intersect when each starts on or before the other's last occupied day.
  return events.filter(event => event.start.slice(0, 10) <= last && eventLastDate(event) >= first);
}

/** Color visibility is a local view preference: hidden events stay saved and searchable. */
export function visibleEvents(events: readonly CalendarEvent[], hiddenColors: readonly EventColor[]): readonly CalendarEvent[] {
  return hiddenColors.length === 0 ? events : events.filter(event => !hiddenColors.includes(event.color));
}

/** Local full-text lookup over saved event content. Every whitespace-separated term must match; results stay chronological. */
export function searchEvents(events: readonly CalendarEvent[], query: string): CalendarEvent[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  return events
    .filter(event => {
      const haystack = `${event.title}\n${event.location ?? ''}\n${event.notes ?? ''}`.toLowerCase();
      return terms.every(term => haystack.includes(term));
    })
    .slice()
    .sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export interface ViewRange {
  title: string;
  first: string;
  last: string;
  dates: string[];
  viewEvents: CalendarEvent[];
}

export function viewRange(view: View, anchor: string, events: readonly CalendarEvent[], t: Translate, lang: LocaleLang): ViewRange {
  let first: string;
  let last: string;
  let title: string;
  if (view === 'month') {
    const m = monthMeta(anchor);
    first = m.first;
    last = m.last;
    title = t('monthTitle', { month: lang === 'zh' ? m.month : t(`months.${m.month - 1}`), year: m.year });
  } else if (view === 'week') {
    first = weekStartKey(anchor);
    last = addCalendarDays(first, 6);
    title = t('weekLabel', { week: isoWeekNumber(anchor) });
  } else if (view === 'day') {
    first = anchor;
    last = anchor;
    title = formatLongDate(anchor, t, lang);
  } else if (view === 'year') {
    const year = Number(anchor.slice(0, 4));
    first = `${String(year).padStart(4, '0')}-01-01`;
    last = `${String(year).padStart(4, '0')}-12-31`;
    title = t('yearTitle', { year });
  } else {
    first = anchor;
    last = addCalendarDays(anchor, 13);
    title = t('upcoming');
  }
  const dates: string[] = [];
  for (let date = first; date <= last && dates.length < 370; date = addCalendarDays(date, 1)) dates.push(date);
  return { title, first, last, dates, viewEvents: eventsInRange(events, first, last) };
}

export function monthLabel(month: number, t: Translate, lang: LocaleLang): string {
  return lang === 'zh' ? t('monthNumber', { month }) : t(`months.${month - 1}`);
}

export function formatLongDate(dateKey: string, t: Translate, lang: LocaleLang): string {
  const [year, month, day] = parts(dateKey);
  const weekday = t(`weekdayLong.${weekdayIndex(dateKey)}`);
  return t('longDate', { year, month: monthLabel(month, t, lang), day, weekday });
}

export function formatMediumDate(dateKey: string, t: Translate, lang: LocaleLang): string {
  const [year, month, day] = parts(dateKey);
  return t('mediumDate', { year, month: monthLabel(month, t, lang), day });
}

export function formatEventRange(event: CalendarEvent, t: Translate, lang: LocaleLang): string {
  const first = event.start.slice(0, 10);
  const last = eventLastDate(event);
  if (event.allDay) {
    return last === first ? t('allDay') : t('allDayRange', { date: formatMediumDate(last, t, lang) });
  }
  const startTime = clockTime(event.start);
  const endFirst = event.end.slice(0, 10);
  if (last === first) return `${startTime} – ${endFirst === first ? clockTime(event.end) : '24:00'}`;
  return `${formatMediumDate(first, t, lang)} ${startTime} – ${formatMediumDate(last, t, lang)} ${clockTime(event.end) === '00:00' ? '24:00' : clockTime(event.end)}`;
}

export interface TimedPlacement {
  event: CalendarEvent;
  top: number;
  height: number;
  lane: number;
  lanes: number;
  minuteStart: number;
  minuteEnd: number;
}

/** Greedy lane layout per overlap cluster. Short events reserve a 30-minute visual slot. */
export function layoutTimed(events: readonly CalendarEvent[], date: string): TimedPlacement[] {
  type Item = { event: CalendarEvent; minuteStart: number; minuteEnd: number; occupancyEnd: number; lane: number; lanes: number };
  const items: Item[] = [];
  for (const event of events) {
    if (event.allDay || !occursOn(event, date)) continue;
    if (date > event.start.slice(0, 10) && event.end.slice(0, 10) === date && clockTime(event.end) === '00:00') continue;
    const start = parseWallTime(event.start);
    const end = parseWallTime(event.end);
    if (!start || !end) continue;
    const startMin = event.start.slice(0, 10) < date ? 0 : Number(start.time.slice(0, 2)) * 60 + Number(start.time.slice(3, 5));
    const endMin = event.end.slice(0, 10) > date ? 1440 : Number(end.time.slice(0, 2)) * 60 + Number(end.time.slice(3, 5)) + (clockTime(event.end) === '00:00' ? 1440 : 0);
    const minuteStart = Math.max(0, Math.min(1440, startMin));
    const minuteEnd = Math.max(minuteStart + 15, Math.min(1440, endMin));
    items.push({ event, minuteStart, minuteEnd, occupancyEnd: Math.max(minuteEnd, minuteStart + 30), lane: 0, lanes: 1 });
  }
  items.sort((a, b) => a.minuteStart - b.minuteStart || a.minuteEnd - b.minuteEnd);
  const placed: Item[] = [];
  let cluster: Item[] = [];
  let clusterEnd = -1;
  const commit = () => {
    const laneEnds: number[] = [];
    for (const item of cluster) {
      let lane = laneEnds.findIndex(end => end <= item.minuteStart);
      if (lane < 0) { lane = laneEnds.length; laneEnds.push(item.occupancyEnd); }
      else laneEnds[lane] = item.occupancyEnd;
      item.lane = lane;
    }
    for (const item of cluster) { item.lanes = Math.max(1, laneEnds.length); placed.push(item); }
    cluster = [];
    clusterEnd = -1;
  };
  for (const item of items) {
    if (cluster.length > 0 && item.minuteStart >= clusterEnd) commit();
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.occupancyEnd);
  }
  if (cluster.length > 0) commit();
  return placed.map(item => ({
    event: item.event,
    lane: item.lane,
    lanes: item.lanes,
    minuteStart: item.minuteStart,
    minuteEnd: item.minuteEnd,
    top: (item.minuteStart / 60) * HOUR_HEIGHT + 2,
    height: Math.max(22, ((item.minuteEnd - item.minuteStart) / 60) * HOUR_HEIGHT - 4),
  }));
}

/** Minutes between two local wall times; null when either value is invalid. */
export function wallDurationMinutes(start: string, end: string): number | null {
  const a = parseWallTime(start);
  const b = parseWallTime(end);
  if (!a || !b) return null;
  const ms = (s: { dateKey: string; time: string }) => dateKeyToUtcMs(s.dateKey) + (Number(s.time.slice(0, 2)) * 60 + Number(s.time.slice(3, 5))) * 60_000;
  return Math.round((ms(b) - ms(a)) / 60_000);
}

/** Add minutes to a local wall time, rolling over into the next day when needed. */
export function addWallMinutes(start: string, minutes: number): string | null {
  const parsed = parseWallTime(start);
  if (!parsed) return null;
  const total = dateKeyToUtcMs(parsed.dateKey) / 60_000 + Number(parsed.time.slice(0, 2)) * 60 + Number(parsed.time.slice(3, 5)) + minutes;
  const date = new Date(total * 60_000);
  const pad2 = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}T${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:00`;
}

/** Duration label such as `1 小时 30 分钟` / `1 hr 30 min`; empty when not a positive duration. */
export function formatDuration(minutes: number, t: Translate): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return t('form.durationMinutes', { minutes: rest });
  if (rest === 0) return t('form.durationHours', { hours });
  return t('form.durationHoursMinutes', { hours, minutes: rest });
}

export function compactDraft(draft: EventDraft, t: Translate, lang: LocaleLang): string {
  const start = parseWallTime(draft.start);
  const end = parseWallTime(draft.end);
  if (!start || !end) return '';
  if (draft.allDay) return t('compactAllDay', { date: start.dateKey });
  return start.dateKey === end.dateKey ? `${start.dateKey} ${start.time.slice(0, 5)} – ${end.time.slice(0, 5)}` : `${start.dateKey} ${start.time.slice(0, 5)} → ${end.dateKey} ${end.time.slice(0, 5)}`;
}
