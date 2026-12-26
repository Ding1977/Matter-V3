import { parseWallTime } from '../domain/localDate.js';
import { LOCATION_MAX, NOTES_MAX, TITLE_MAX } from '../domain/types.js';

export type NativeCalendar = {
  id: string;
  title: string;
  writable: boolean;
  color: string;
};

export type NativeEvent = {
  uid: string;
  calendarIndex: number;
  calendarTitle: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  recurring: boolean;
  location?: string;
  notes?: string;
};

export type NativeEventsResult = {
  scope: 'metadata' | 'calendar';
  calendars: NativeCalendar[];
  events: NativeEvent[];
  /** Repeating records are counted but not expanded or returned as single events. */
  recurringCount: number;
  /** Native records omitted because a required field or interval was unusable. */
  invalidCount: number;
  /** Returned records with a value longer than the transport limit. */
  truncatedCount: number;
};

export type NativeReminderList = {
  id: string;
  title: string;
  writable: boolean;
  color?: string;
};

export type NativeReminder = {
  id: string;
  listId: string;
  title: string;
  notes?: string;
  due?: string;
  completed: boolean;
  completedAt?: string;
  priority?: number;
};

export type NativeRemindersResult = {
  lists: NativeReminderList[];
  reminders: NativeReminder[];
};

/** Absolute generic Connection RPC channel; the host owns both authentication and dispatch. */
export const NATIVE_CHANNEL = '/dsh-calendar';
export const NATIVE_ENDPOINT = 'native';
export const EVENT_SOURCE_LIMITS = { title: 1000, location: 10000, notes: 200000 } as const;
export const EVENT_READ_LIMITS = { events: 20000, lists: 10000, reminders: 100000 } as const;

export type NativeErrorCode =
  | 'native/unsupported-platform' | 'native/runner-missing' | 'native/permission-denied'
  | 'native/not-found' | 'native/timeout' | 'native/cancelled' | 'native/unavailable'
  | 'native/invalid-payload' | 'native/invalid-response' | 'native/not-verified' | 'native/operation-failed'
  | 'native/forbidden' | 'native/rate-limited' | 'native/busy'
  | 'native/write-disabled' | 'native/unknown-outcome';

export class NativeBridgeError extends Error {
  override readonly name = 'NativeBridgeError';
  constructor(readonly code: NativeErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

function invalidResponse(message: string, cause?: unknown): never {
  throw new NativeBridgeError('native/invalid-response', message, cause === undefined ? undefined : { cause });
}

function own(value: object, key: string): boolean { return Object.prototype.hasOwnProperty.call(value, key); }
const allowedFields = (value: Record<string, unknown>, names: readonly string[]): void => {
  for (const key of Object.keys(value)) if (!names.includes(key)) throw new TypeError('Native object has an unsupported field');
};

export function invalidNativePayload(message = 'Native request did not match the expected format'): never {
  throw new NativeBridgeError('native/invalid-payload', message);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(value).some(key => !allowed.includes(key))) invalidNativePayload('Unexpected request field');
}

const str = (value: unknown): string => typeof value === 'string' ? value : invalidResponse('Native text field is invalid');
const bool = (value: unknown): boolean => typeof value === 'boolean' ? value : invalidResponse('Native boolean field is invalid');
const count = (value: unknown, max = Number.MAX_SAFE_INTEGER): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : invalidResponse('Native count is invalid');
const optionalStr = (value: unknown): string | undefined => value === undefined ? undefined : str(value);
const iso = (value: unknown): string => {
  const text = str(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(text) || Number.isNaN(Date.parse(text)) || new Date(text).toISOString() !== text) {
    invalidResponse('Native date is invalid');
  }
  return text;
};
const optionalIso = (value: unknown): string | undefined => value === undefined ? undefined : iso(value);

export function parseEventsResult(value: unknown): NativeEventsResult {
  if (!isRecord(value) || (value.scope !== 'metadata' && value.scope !== 'calendar') || !Array.isArray(value.calendars) || !Array.isArray(value.events)) {
    invalidResponse('Native calendar data did not match the expected format');
  }
  try { allowedFields(value, ['scope', 'calendars', 'events', 'recurringCount', 'invalidCount', 'truncatedCount']); } catch (error) { invalidResponse('Native calendar fields are invalid', error); }
  const scope = value.scope;
  if (value.calendars.length > EVENT_READ_LIMITS.lists) invalidResponse('Native calendar count exceeds the transport limit');
  // A scoped response carries only the requested calendar's metadata. Its canonical
  // id still records the original position in the complete metadata enumeration.
  if (scope === 'calendar' && value.calendars.length !== 1) invalidResponse('A calendar selection must include exactly one calendar metadata');
  const ids = new Set<string>();
  const calendars: NativeCalendar[] = value.calendars.map((item, index) => {
    if (!isRecord(item)) invalidResponse('Native calendar entry is invalid');
    try { allowedFields(item, ['id', 'title', 'writable', 'color']); } catch (error) { invalidResponse('Native calendar fields are invalid', error); }
    const id = str(item.id);
    if (scope === 'metadata') {
      // Metadata enumerates every calendar with sequential ids, so its position is its identity.
      if (!id || id !== `native-calendar-${index + 1}`) invalidResponse('Native calendar identity is inconsistent');
    } else {
      const digits = /^native-calendar-([1-9]\d*)$/.exec(id)?.[1];
      const originalIndex = digits === undefined ? NaN : Number(digits);
      if (!Number.isSafeInteger(originalIndex) || originalIndex < 1 || originalIndex > EVENT_READ_LIMITS.lists || id !== `native-calendar-${originalIndex}`) {
        invalidResponse('Native calendar identity is inconsistent');
      }
    }
    ids.add(id);
    return { id, title: str(item.title), writable: bool(item.writable), color: str(item.color) };
  });
  const selectedOrdinal = scope === 'calendar' ? Number(calendars[0]!.id.slice('native-calendar-'.length)) : null;
  const uids = new Set<string>();
  if (value.events.length > EVENT_READ_LIMITS.events) invalidResponse('Native event count exceeds the transport limit');
  const events: NativeEvent[] = value.events.map(item => {
    if (!isRecord(item)) invalidResponse('Native event entry is invalid');
    try { allowedFields(item, ['uid', 'calendarIndex', 'calendarTitle', 'title', 'start', 'end', 'allDay', 'recurring', 'location', 'notes']); } catch (error) { invalidResponse('Native event fields are invalid', error); }
    const uid = str(item.uid);
    if (!uid || uids.has(uid)) invalidResponse('Native event identity is invalid');
    uids.add(uid);
    const calendarIndex = item.calendarIndex;
    if (scope !== 'calendar') invalidResponse('Native event scope is invalid');
    const calendar = calendars[0]!;
    // A scoped event keeps its global ordinal, which must identify the sole returned calendar.
    if (typeof calendarIndex !== 'number' || calendarIndex !== selectedOrdinal || calendar.id !== `native-calendar-${calendarIndex}`) {
      invalidResponse('Native event calendar is invalid');
    }
    if (str(item.calendarTitle) !== calendar.title) invalidResponse('Native event calendar title is inconsistent');
    const start = iso(item.start), end = iso(item.end);
    if (end <= start) invalidResponse('Native event dates are inconsistent');
    const allDay = bool(item.allDay), recurring = bool(item.recurring);
    if (recurring) invalidResponse('A repeating native event was returned as a single event');
    const notes = optionalStr(item.notes), location = optionalStr(item.location);
    if ((notes?.length ?? 0) > EVENT_SOURCE_LIMITS.notes || (location?.length ?? 0) > EVENT_SOURCE_LIMITS.location || str(item.title).length > EVENT_SOURCE_LIMITS.title) invalidResponse('Native text exceeds the transport limit');
    return {
      uid, calendarIndex, calendarTitle: calendar.title, title: str(item.title), start, end, allDay, recurring,
      ...(location ? { location } : {}), ...(notes ? { notes } : {}),
    };
  });
  const recurringCount = count(value.recurringCount, EVENT_READ_LIMITS.events), invalidCount = count(value.invalidCount, EVENT_READ_LIMITS.events), truncatedCount = count(value.truncatedCount);
  if (truncatedCount > events.length) invalidResponse('Native event counts are inconsistent');
  if (scope === 'metadata' && (events.length !== 0 || recurringCount !== 0 || invalidCount !== 0 || truncatedCount !== 0)) {
    invalidResponse('Metadata must not contain event data');
  }
  if (scope === 'calendar') {
    // The script intentionally returns metadata only for a calendar the system marks
    // unwritable. Keep that honest result (zero events does not mean empty). Any event
    // or non-zero event counter for it cannot have come from a permitted read.
    if (calendars[0]!.writable !== true && (events.length > 0 || recurringCount !== 0 || invalidCount !== 0 || truncatedCount !== 0)) {
      invalidResponse('An unwritable calendar cannot return event data');
    }
  }
  return { scope, calendars, events, recurringCount, invalidCount, truncatedCount };
}

export function parseRemindersResult(value: unknown): NativeRemindersResult {
  if (!isRecord(value) || !Array.isArray(value.lists) || !Array.isArray(value.reminders)) invalidResponse('Native reminder data did not match the expected format');
  try { allowedFields(value, ['lists', 'reminders']); } catch (error) { invalidResponse('Native reminder fields are invalid', error); }
  if (value.lists.length > EVENT_READ_LIMITS.lists || value.reminders.length > EVENT_READ_LIMITS.reminders) invalidResponse('Native reminder count exceeds the transport limit');
  const ids = new Set<string>();
  const lists: NativeReminderList[] = value.lists.map(item => {
    if (!isRecord(item)) invalidResponse('Native reminder list is invalid');
    try { allowedFields(item, ['id', 'title', 'writable', 'color']); } catch (error) { invalidResponse('Native reminder list fields are invalid', error); }
    const id = str(item.id);
    if (!id || ids.has(id)) invalidResponse('Native reminder list identity is invalid');
    ids.add(id);
    const color = optionalStr(item.color);
    return { id, title: str(item.title), writable: bool(item.writable), ...(color ? { color } : {}) };
  });
  const reminderIds = new Set<string>();
  const reminders: NativeReminder[] = value.reminders.map(item => {
    if (!isRecord(item)) invalidResponse('Native reminder entry is invalid');
    try { allowedFields(item, ['id', 'listId', 'title', 'notes', 'due', 'completed', 'completedAt', 'priority']); } catch (error) { invalidResponse('Native reminder fields are invalid', error); }
    const id = str(item.id), listId = str(item.listId);
    if (!id || reminderIds.has(id) || !ids.has(listId)) invalidResponse('Native reminder identity is invalid');
    reminderIds.add(id);
    const notes = optionalStr(item.notes), due = optionalIso(item.due), completedAt = optionalIso(item.completedAt);
    const priority = item.priority;
    if (priority !== undefined && (typeof priority !== 'number' || !Number.isInteger(priority) || priority < 0 || priority > 9)) invalidResponse('Native reminder priority is invalid');
    if ((notes?.length ?? 0) > EVENT_SOURCE_LIMITS.notes) invalidResponse('Native reminder text exceeds the transport limit');
    return {
      id, listId, title: str(item.title), completed: bool(item.completed),
      ...(notes ? { notes } : {}), ...(due ? { due } : {}), ...(completedAt ? { completedAt } : {}),
      ...(priority !== undefined ? { priority } : {}),
    };
  });
  return { lists, reminders };
}

/** The only operations the browser can request. */
export type NativeRequest =
  | { action: 'calendars' }
  | { action: 'events'; calendarIndex: number }
  | { action: 'reminders' }
  | { action: 'completeReminder'; id: string; completed: boolean }
  | { action: 'createEvent'; calendarIndex: number; title: string; start: string; end: string; allDay: boolean; location?: string; notes?: string }
  | { action: 'updateEvent'; uid: string; title: string; start: string; end: string; allDay: boolean; location?: string; notes?: string }
  | { action: 'deleteEvent'; uid: string };

function requestText(value: Record<string, unknown>, key: string, max: number): string {
  const item = value[key];
  if (typeof item !== 'string' || item.length > max) invalidNativePayload();
  return item;
}

function writeText(value: Record<string, unknown>, key: 'title' | 'location' | 'notes'): string | undefined {
  const max = key === 'title' ? TITLE_MAX : key === 'location' ? LOCATION_MAX : NOTES_MAX;
  const item = value[key];
  if (item === undefined && key !== 'title') return undefined;
  if (typeof item !== 'string') invalidNativePayload();
  const trimmed = item.trim();
  if (trimmed.length > max || (key === 'title' && trimmed.length === 0)) invalidNativePayload();
  return trimmed;
}

function nativeWall(value: string): string {
  if (!parseWallTime(value)) invalidNativePayload('Native dates must be local wall-clock times without an offset');
  return value;
}

export function parseRequest(value: unknown): NativeRequest {
  if (!isRecord(value) || typeof value.action !== 'string') invalidNativePayload();
  const action = value.action;
  if (action === 'calendars' || action === 'reminders') {
    onlyKeys(value, ['action']);
    return { action };
  }
  if (action === 'events') {
    onlyKeys(value, ['action', 'calendarIndex']);
    const calendarIndex = value.calendarIndex;
    if (typeof calendarIndex !== 'number' || !Number.isInteger(calendarIndex) || calendarIndex < 1 || calendarIndex > 10_000) invalidNativePayload();
    return { action, calendarIndex };
  }
  if (action === 'completeReminder') {
    onlyKeys(value, ['action', 'id', 'completed']);
    if (typeof value.completed !== 'boolean') invalidNativePayload();
    return { action, id: requestText(value, 'id', 512), completed: value.completed };
  }
  if (action === 'deleteEvent') {
    onlyKeys(value, ['action', 'uid']);
    return { action, uid: requestText(value, 'uid', 512) };
  }
  if (action === 'createEvent' || action === 'updateEvent') {
    onlyKeys(value, ['action', ...(action === 'createEvent' ? ['calendarIndex'] : ['uid']), 'title', 'start', 'end', 'allDay', 'location', 'notes']);
    if (typeof value.allDay !== 'boolean') invalidNativePayload();
    const allDay = value.allDay;
    const start = nativeWall(requestText(value, 'start', 19));
    const end = nativeWall(requestText(value, 'end', 19));
    if ((allDay && (!start.endsWith('T00:00:00') || !end.endsWith('T00:00:00'))) || end <= start) invalidNativePayload('Native event dates are inconsistent');
    const title = writeText(value, 'title')!, location = writeText(value, 'location'), notes = writeText(value, 'notes');
    const event = { title, start, end, allDay, ...(location ? { location } : {}), ...(notes ? { notes } : {}) };
    if (action === 'createEvent') {
      const calendarIndex = value.calendarIndex;
      if (typeof calendarIndex !== 'number' || !Number.isInteger(calendarIndex) || calendarIndex < 1 || calendarIndex > 10_000) invalidNativePayload();
      return { action, calendarIndex, ...event };
    }
    return { action, uid: requestText(value, 'uid', 512), ...event };
  }
  return invalidNativePayload();
}

/** Wire response stays JSON-serialisable; callers route by stable codes, never by message text. */
/** Logical RPC result. Transport errors may reject before such a result is received. */
export type NativeResponse<T = unknown> =
  | { ok: true; value: T }
  | { ok: false; error: { code: string; message: string; details: object } };
