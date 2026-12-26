import { addCalendarDays, compareWallTimes, isValidDateKey, isValidDateParts, parseWallTime, toDateKey, toWallTime } from './localDate';
import {
  EVENT_COLORS,
  EVENT_STORE_KEY,
  EVENT_STORE_VERSION,
  isEventColor,
  LOCATION_MAX,
  NOTES_MAX,
  TITLE_MAX,
  type CalendarEvent,
  type EventDraft,
} from './types';

/** Localized copy for the editable welcome events. Callers supply it from the active locale. */
export interface WelcomeCopy {
  readonly focusTitle: string;
  readonly focusNotes: string;
  readonly reviewTitle: string;
  readonly reviewLocation: string;
  readonly reviewNotes: string;
  readonly breakTitle: string;
}

export type DraftField = 'title' | 'start' | 'end' | 'allDay' | 'color' | 'location' | 'notes';
export type DraftErrors = Partial<Record<DraftField, 'title-required' | 'title-too-long' | 'invalid-date' | 'invalid-time' | 'end-before-start' | 'all-day-format' | 'invalid-color' | 'location-too-long' | 'notes-too-long'>>;
export type DraftResult = { ok: true; value: EventDraft } | { ok: false; errors: DraftErrors };

/**
 * Normalizes untrusted form input and validates it. The UI permits end equal to start only
 * transiently; persisted timed events must have a positive duration.
 */
export function normalizeDraft(input: Record<string, unknown>, requirePositiveDuration = true): DraftResult {
  const errors: DraftErrors = {};
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title) errors.title = 'title-required';
  else if (title.length > TITLE_MAX) errors.title = 'title-too-long';
  const allDay = input.allDay === true;
  const start = typeof input.start === 'string' ? input.start : '';
  const end = typeof input.end === 'string' ? input.end : '';
  const parsedStart = parseWallTime(start);
  const parsedEnd = parseWallTime(end);
  if (!parsedStart) errors.start = allDay ? 'all-day-format' : 'invalid-date';
  if (!parsedEnd) errors.end = allDay ? 'all-day-format' : 'invalid-date';
  if (allDay) {
    if (parsedStart && parsedStart.time !== '00:00:00') errors.start = 'all-day-format';
    if (parsedEnd && parsedEnd.time !== '00:00:00') errors.end = 'all-day-format';
  }
  if (parsedStart && parsedEnd) {
    const order = compareWallTimes(start, end);
    if (order > 0 || (order === 0 && requirePositiveDuration)) {
      if (!errors.start) errors.start = 'end-before-start';
      if (!errors.end) errors.end = 'end-before-start';
    }
  }
  const color = input.color;
  if (!isEventColor(color)) errors.color = 'invalid-color';
  const location = typeof input.location === 'string' ? input.location.trim() : '';
  if (location.length > LOCATION_MAX) errors.location = 'location-too-long';
  const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
  if (notes.length > NOTES_MAX) errors.notes = 'notes-too-long';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      title,
      start,
      end,
      allDay,
      color: color as EventDraft['color'],
      ...(location ? { location } : {}),
      ...(notes ? { notes } : {}),
    },
  };
}

export function validateStoredEvent(value: unknown): value is CalendarEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  const allowed = ['id', 'title', 'start', 'end', 'allDay', 'color', 'location', 'notes', 'createdAt', 'updatedAt'];
  if (Object.keys(event).some((key) => !allowed.includes(key))) return false;
  if (typeof event.id !== 'string' || event.id.length === 0 || event.id.length > 128) return false;
  if (typeof event.allDay !== 'boolean') return false;
  if (typeof event.createdAt !== 'string' || typeof event.updatedAt !== 'string') return false;
  // Only canonical UTC timestamps are accepted, and the calendar must be representable in JS dates.
  const stamp = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{3})?Z$/;
  for (const value of [event.createdAt, event.updatedAt]) {
    const match = stamp.exec(value);
    if (!match || !isValidDateParts(Number(match[1]), Number(match[2]), Number(match[3]))) return false;
    if (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59 || Number.isNaN(Date.parse(value))) return false;
    if (new Date(value).toISOString() !== value && new Date(value).toISOString().replace('.000Z', 'Z') !== value) return false;
  }
  for (const key of ['location', 'notes'] as const) {
    if (event[key] !== undefined && typeof event[key] !== 'string') return false;
  }
  if (event.location === '' || event.notes === '') return false;
  if (typeof event.start !== 'string' || typeof event.end !== 'string') return false;
  const draft = normalizeDraft(event);
  if (!draft.ok) return false;
  if (event.allDay) {
    if (!draft.value.start.endsWith('T00:00:00') || !draft.value.end.endsWith('T00:00:00')) return false;
  }
  return true;
}

export function sortEvents(events: readonly CalendarEvent[]): CalendarEvent[] {
  return [...events].sort((a, b) => {
    // All-day events lead the day in calendar views, then chronological start/end/title.
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return compareWallTimes(a.start, b.start) || compareWallTimes(a.end, b.end) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id);
  });
}

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `event-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export function createEvent(event: CalendarEvent): CalendarEvent {
  if (!validateStoredEvent(event)) throw new Error('Invalid calendar event');
  return { ...event };
}

export function updateEvent(events: readonly CalendarEvent[], id: string, draft: EventDraft): CalendarEvent[] {
  if (!events.some((event) => event.id === id)) throw new Error('Calendar event not found');
  const checked = normalizeDraft(draft);
  if (!checked.ok) throw new Error('Invalid calendar event');
  return sortEvents(events.map((event) => (event.id === id ? { ...event, ...checked.value, id: event.id, createdAt: event.createdAt, updatedAt: new Date().toISOString() } : event)));
}

export function deleteEvent(events: readonly CalendarEvent[], id: string): CalendarEvent[] {
  return events.filter((event) => event.id !== id);
}

export function draftFromEvent(event: CalendarEvent): EventDraft {
  return { title: event.title, start: event.start, end: event.end, allDay: event.allDay, color: event.color, location: event.location ?? '', notes: event.notes ?? '' };
}

export function eventFromDraft(draft: EventDraft, now = new Date(), id = newId()): CalendarEvent {
  const checked = normalizeDraft(draft);
  if (!checked.ok) throw new Error('Invalid calendar event');
  const stamp = now.toISOString();
  return { ...checked.value, id, createdAt: stamp, updatedAt: stamp };
}

/** Opaque storage payload. Only this schema is accepted at this version. */
export interface EventStoreV1 {
  version: typeof EVENT_STORE_VERSION;
  seeded: boolean;
  events: CalendarEvent[];
}

export type StoreRead = { ok: true; value: EventStoreV1 | null } | { ok: false; reason: 'corrupt' | 'unsupported' };

/** Validate an already decoded store object (used by the Host storage domain and the legacy reader). */
export function parseStoreValue(candidate: unknown): StoreRead {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return { ok: false, reason: 'corrupt' };
  const store = candidate as Record<string, unknown>;
  if (store.version !== EVENT_STORE_VERSION) return { ok: false, reason: 'unsupported' };
  // Only the opaque version-1 envelope is accepted; unexpected envelope fields are corruption.
  if (Object.keys(store).some((key) => key !== 'version' && key !== 'seeded' && key !== 'events')) return { ok: false, reason: 'corrupt' };
  if (typeof store.seeded !== 'boolean' || !Array.isArray(store.events)) return { ok: false, reason: 'corrupt' };
  const ids = new Set<string>();
  for (const item of store.events) {
    if (!validateStoredEvent(item) || ids.has(item.id)) return { ok: false, reason: 'corrupt' };
    ids.add(item.id);
  }
  return { ok: true, value: { version: 1, seeded: store.seeded, events: sortEvents(store.events) } };
}

export function parseStore(raw: string | null): StoreRead {
  if (raw === null) return { ok: true, value: null };
  let candidate: unknown;
  try {
    candidate = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'corrupt' };
  }
  return parseStoreValue(candidate);
}

export function hasWelcomeEvents(events: readonly CalendarEvent[]): boolean {
  return events.some((event) => event.id.startsWith('welcome-'));
}

export function emptyStore(): EventStoreV1 {
  return { version: EVENT_STORE_VERSION, seeded: false, events: [] };
}

export function serializeStore(store: EventStoreV1): string {
  return JSON.stringify({ version: 1, seeded: true, events: sortEvents(store.events) });
}

/** Local, single-occurrence demo data. An existing empty store is never reseeded. */
export function createWelcomeStore(now: Date, copy: WelcomeCopy): EventStoreV1 {
  const today = toDateKey(now);
  const at = (dateKey: string, hour: number, minute = 0) => `${dateKey}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
  const next = addCalendarDays(today, 1);
  const later = addCalendarDays(today, 2);
  const events: CalendarEvent[] = [
    { id: 'welcome-focus', title: copy.focusTitle, start: at(today, 9, 30), end: at(today, 10, 15), allDay: false, color: 'cobalt', notes: copy.focusNotes, createdAt: now.toISOString(), updatedAt: now.toISOString() },
    { id: 'welcome-review', title: copy.reviewTitle, start: at(next, 14), end: at(next, 15), allDay: false, color: 'sage', location: copy.reviewLocation, notes: copy.reviewNotes, createdAt: now.toISOString(), updatedAt: now.toISOString() },
    { id: 'welcome-break', title: copy.breakTitle, start: at(later, 0), end: at(addCalendarDays(later, 1), 0), allDay: true, color: 'amber', createdAt: now.toISOString(), updatedAt: now.toISOString() },
  ];
  return { version: 1, seeded: true, events: sortEvents(events) };
}

export interface CalendarStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LocalStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type RepositoryLoad =
  | { ok: true; store: EventStoreV1; seededNow: boolean; persistent: boolean }
  | { ok: false; reason: 'corrupt' | 'unsupported' | 'unavailable' };

export class CalendarRepository {
  constructor(
    private readonly readStorage: () => CalendarStorage,
    private readonly key = EVENT_STORE_KEY,
    private readonly clock: () => Date = () => new Date(),
    private readonly welcomeCopy?: WelcomeCopy,
  ) {}

  load(): RepositoryLoad {
    let raw: string | null;
    try {
      raw = this.readStorage().getItem(this.key);
    } catch {
      return { ok: false, reason: 'unavailable' };
    }
    const parsed = parseStore(raw);
    if (!parsed.ok) return parsed;
    if (parsed.value !== null) return { ok: true, store: parsed.value, seededNow: false, persistent: true };
    const copy = this.welcomeCopy;
    if (copy === undefined) return { ok: false, reason: 'unavailable' };
    const welcome = createWelcomeStore(this.clock(), copy);
    try {
      this.readStorage().setItem(this.key, serializeStore(welcome));
      return { ok: true, store: welcome, seededNow: true, persistent: true };
    } catch {
      // Keep the welcome events available, but never claim they were saved.
      return { ok: true, store: welcome, seededNow: true, persistent: false };
    }
  }

  save(store: EventStoreV1): { ok: true } | { ok: false; reason: 'storage' } {
    try {
      this.readStorage().setItem(this.key, serializeStore(store));
      return { ok: true };
    } catch {
      return { ok: false, reason: 'storage' };
    }
  }
}

export function colorOf(color: unknown): (typeof EVENT_COLORS)[number] {
  return isEventColor(color) ? color : 'cobalt';
}
