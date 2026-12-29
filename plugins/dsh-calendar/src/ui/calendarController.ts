import {
  deleteEvent,
  draftFromEvent,
  eventFromDraft,
  hasWelcomeEvents,
  normalizeDraft,
  sortEvents,
  updateEvent,
  type DraftErrors,
  type DraftField,
  type RepositoryLoad,
  type WelcomeCopy,
} from '../domain/eventStore';
import {
  addCalendarDays,
  addCalendarMonths,
  dateKeyToUtcMs,
  isValidDateKey,
  parseWallTime,
  toDateKey,
} from '../domain/localDate';
import { EVENT_STORE_KEY, type CalendarEvent, type EventColor, type EventDraft } from '../domain/types';
import type { EventStoreV1 } from '../domain/eventStore';
import { COLORS, draftFor, type View } from './copy';

export type ErrorCode = 'corrupt' | 'unsupported' | 'unavailable' | 'storage';
export type LoadFailure = Exclude<ErrorCode, 'storage'>;
export type Toast = { kind: 'created' | 'saved' | 'deleted'; title: string };

export type FormModal = {
  kind: 'form';
  draft: EventDraft;
  errors?: DraftErrors;
  attempted?: boolean;
  editingId?: string;
  dirty?: boolean;
  /** Immutable baseline for the dirty check; reverting a field clears the warning. */
  initial?: EventDraft;
  /** Timed wall times captured when all-day was switched on, restored when it is switched off. */
  beforeAllDay?: { start: string; end: string };
};
export type DeleteModal = { kind: 'delete'; id: string };
export type CalendarModal = FormModal | DeleteModal | null;

export type CalendarState = {
  status: 'loading' | 'ready' | 'failure';
  failure: LoadFailure | null;
  view: View;
  anchor: string;
  selectedDate: string | null;
  events: readonly CalendarEvent[];
  /** Event hues hidden from the local views only; saved events and search are never changed. */
  hiddenColors: readonly EventColor[];
  modal: CalendarModal;
  expandedDays: readonly string[];
  storageError: boolean;
  protectedData: boolean;
  seeded: boolean;
  seedNotSaved: boolean;
  /** Welcome sample events are still present (saved or only in memory). */
  samples: boolean;
  toast: Toast | null;
};

export type CalendarSaveResult = { ok: true } | { ok: false; reason: 'storage' };
export interface CalendarRepositoryLike {
  load(): RepositoryLoad | Promise<RepositoryLoad>;
  save(store: EventStoreV1): CalendarSaveResult | Promise<CalendarSaveResult>;
}

function isThenable<T>(value: T | Promise<T>): value is Promise<T> {
  return typeof value === 'object' && value !== null && typeof (value as { then?: unknown }).then === 'function';
}

/** No Host storage service: report an explicit read failure, never fall back to browser localStorage. */
const UNAVAILABLE_REPO: CalendarRepositoryLike = {
  load: () => ({ ok: false, reason: 'unavailable' }),
  save: () => ({ ok: false, reason: 'storage' }),
};

function wallFromUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19);
}

function wallMs(value: string): number | null {
  const parsed = parseWallTime(value);
  if (!parsed) return null;
  return dateKeyToUtcMs(parsed.dateKey) + (Number(parsed.time.slice(0, 2)) * 60 + Number(parsed.time.slice(3, 5))) * 60_000 + Number(parsed.time.slice(6, 8)) * 1000;
}

function allDayEndDate(previous: { start: string; end: string }): { startDate: string; endDate: string } {
  const start = parseWallTime(previous.start)?.dateKey ?? toDateKey(new Date());
  const end = parseWallTime(previous.end)?.dateKey ?? start;
  return { startDate: start, endDate: end <= start ? addCalendarDays(start, 1) : end > addCalendarDays(start, 1) ? addCalendarDays(end, 1) : end };
}

/**
 * UI-independent state machine. Read failures never overwrite protected data; write failures
 * keep the new in-memory state and surface a warning. No browser globals are read at import time.
 */
function dirtyAgainst(a: EventDraft, b: EventDraft): boolean {
  return a.title !== b.title || a.start !== b.start || a.end !== b.end || a.allDay !== b.allDay || a.color !== b.color || (a.location ?? '') !== (b.location ?? '') || (a.notes ?? '') !== (b.notes ?? '');
}
export class CalendarController {
  private snapshot: CalendarState;
  private listeners = new Set<() => void>();
  private disposed = false;
  private readonly clock: () => Date;
  private readonly repo: CalendarRepositoryLike;
  private anchorClock: () => Date;
  private loadToken = 0;

  constructor(clock: () => Date, welcomeCopy: WelcomeCopy, repo?: CalendarRepositoryLike) {
    this.clock = clock;
    this.repo = repo ?? UNAVAILABLE_REPO;
    this.anchorClock = clock;
    this.snapshot = {
      status: 'loading', failure: null, view: 'month', anchor: toDateKey(clock()), selectedDate: null,
      events: [], hiddenColors: [], modal: null, expandedDays: [], storageError: false, protectedData: false, seeded: false, seedNotSaved: false, samples: false, toast: null,
    };
  }

  getSnapshot = (): CalendarState => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => {};
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  dispose(): void {
    this.disposed = true;
    this.loadToken++;
    this.listeners.clear();
  }
  private set(next: Partial<CalendarState>): void {
    if (this.disposed) return;
    this.snapshot = Object.freeze({ ...this.snapshot, ...next });
    for (const listener of [...this.listeners]) listener();
  }
  private storeFor(events: readonly CalendarEvent[]): EventStoreV1 {
    return { version: 1, seeded: true, events: sortEvents(events) };
  }
  private persistOutcome(store: EventStoreV1, done: (saved: boolean) => void): void {
    let result: CalendarSaveResult | Promise<CalendarSaveResult>;
    try {
      result = this.repo.save(store);
    } catch {
      done(false);
      return;
    }
    if (isThenable(result)) {
      result.then(outcome => done(outcome.ok === true), () => done(false));
    } else {
      done(result.ok === true);
    }
  }
  private applyLoadResult(result: RepositoryLoad, token: number): void {
    if (this.disposed || token !== this.loadToken) return;
    const today = toDateKey(this.clock());
    if (!result.ok) {
      this.set({ status: 'failure', failure: result.reason, events: [], storageError: false, modal: null, protectedData: true, seeded: false, seedNotSaved: false, samples: false });
      return;
    }
    this.set({
      status: 'ready', failure: null, events: result.store.events, hiddenColors: [], storageError: result.seededNow && !result.persistent, protectedData: false,
      seeded: result.seededNow, seedNotSaved: result.seededNow && !result.persistent, samples: hasWelcomeEvents(result.store.events), modal: null, selectedDate: null,
      anchor: this.anchorClock === this.clock ? today : this.snapshot.anchor, toast: null,
    });
  }
  load(): void {
    // Loading is an explicit attachment point; React StrictMode may replay mount effects.
    this.disposed = false;
    const token = ++this.loadToken;
    let result: RepositoryLoad | Promise<RepositoryLoad>;
    try {
      result = this.repo.load();
    } catch {
      // A broken storage adapter is a read failure, never a reason to replace saved events.
      this.set({ status: 'failure', failure: 'unavailable', events: [], storageError: false, modal: null, protectedData: true, seeded: false, seedNotSaved: false, samples: false });
      return;
    }
    if (isThenable(result)) {
      this.set({ status: 'loading', failure: null, modal: null });
      result.then((loaded) => { this.applyLoadResult(loaded, token); }, () => {
        if (this.disposed || token !== this.loadToken) return;
        this.set({ status: 'failure', failure: 'unavailable', events: [], storageError: false, modal: null, protectedData: true, seeded: false, seedNotSaved: false, samples: false });
      });
    } else {
      this.applyLoadResult(result, token);
    }
  }
  /** Retry a failed read, or retry saving the latest in-memory events without discarding them. */
  retry(): void {
    if (this.disposed || this.snapshot.status === 'loading') return;
    if (this.snapshot.status === 'failure') { this.load(); return; }
    if (!this.snapshot.storageError) return;
    const wasSeedNotSaved = this.snapshot.seedNotSaved;
    const store = this.storeFor(this.snapshot.events);
    this.persistOutcome(store, (saved) => {
      this.set({ storageError: !saved, seedNotSaved: saved ? false : wasSeedNotSaved });
    });
  }
  setView(view: View): void { this.set({ view, selectedDate: null, expandedDays: [] }); }
  /** Toggle one color category in the local views. This is presentational: no request, write or toast is involved. */
  toggleColorFilter(color: EventColor): void {
    if (!COLORS.includes(color)) return;
    const hidden = this.snapshot.hiddenColors;
    this.set({ hiddenColors: hidden.includes(color) ? hidden.filter(item => item !== color) : [...hidden, color], expandedDays: [] });
  }
  clearColorFilters(): void {
    if (this.snapshot.hiddenColors.length === 0) return;
    this.set({ hiddenColors: [], expandedDays: [] });
  }
  setDate(date: string | null): void { this.set({ selectedDate: date ? (isValidDateKey(date) ? date : null) : null }); }
  goToday(): void { const date = toDateKey(this.clock()); this.set({ anchor: date, selectedDate: date, expandedDays: [] }); }
  go(date: string): void { if (isValidDateKey(date)) this.set({ anchor: date, selectedDate: date, expandedDays: [] }); }
  nav(delta: number): void {
    const { anchor, view } = this.snapshot;
    if (view === 'week') this.set({ anchor: addCalendarDays(anchor, delta * 7), selectedDate: null, expandedDays: [] });
    else if (view === 'day' || view === 'agenda') this.set({ anchor: addCalendarDays(anchor, delta), selectedDate: null, expandedDays: [] });
    else if (view === 'month') this.set({ anchor: addCalendarMonths(anchor, delta), selectedDate: null, expandedDays: [] });
    else this.set({ anchor: addCalendarMonths(anchor, delta * 12), selectedDate: null, expandedDays: [] });
  }
  toggleDay(date: string): void {
    const expandedDays = this.snapshot.expandedDays.includes(date) ? this.snapshot.expandedDays.filter(d => d !== date) : [...this.snapshot.expandedDays, date];
    this.set({ expandedDays });
  }
  openCreate(opts: { date?: string; allDay?: boolean; hour?: number } = {}): void {
    if (this.snapshot.status !== 'ready') return;
    const valid = opts.date && isValidDateKey(opts.date) ? opts.date : this.snapshot.selectedDate ?? this.snapshot.anchor;
    const draft = draftFor({ date: valid, allDay: opts.allDay === true, hour: opts.hour, now: this.clock() });
    this.set({ modal: { kind: 'form', draft, initial: draft, dirty: false }, toast: null });
  }
  openEdit(id: string): void {
    const event = this.snapshot.events.find(e => e.id === id);
    if (!event || this.snapshot.status !== 'ready') return;
    const draft = draftFromEvent(event);
    this.set({ modal: { kind: 'form', draft, initial: draft, editingId: id, dirty: false }, toast: null });
  }
  closeModal(): void { this.set({ modal: null }); }
  requestDelete(id: string): void {
    const event = this.snapshot.events.find(e => e.id === id);
    if (!event || this.snapshot.status !== 'ready') return;
    this.set({ modal: { kind: 'delete', id }, toast: null });
  }
  /** Cancel deletion by reopening the saved event in a fresh, unmodified editor; close if it no longer exists. */
  cancelDelete(): void {
    const modal = this.snapshot.modal;
    if (!modal || modal.kind !== 'delete') return;
    const event = this.snapshot.events.find(e => e.id === modal.id);
    if (!event) { this.set({ modal: null }); return; }
    const draft = draftFromEvent(event);
    this.set({ modal: { kind: 'form', draft, initial: draft, editingId: modal.id, dirty: false } });
  }
  updateDraft(patch: Partial<EventDraft>, field?: DraftField): void {
    const modal = this.snapshot.modal;
    if (!modal || modal.kind !== 'form') return;
    const previous = modal.draft;
    const next: EventDraft = { ...previous, ...patch };
    let beforeAllDay = modal.beforeAllDay;
    if (field === 'allDay' && typeof patch.allDay === 'boolean') {
      if (patch.allDay) {
        const { startDate, endDate } = allDayEndDate(previous);
        if (!previous.allDay) beforeAllDay = { start: previous.start, end: previous.end };
        // All-day intervals are half-open and always start at midnight.
        next.start = `${startDate}T00:00:00`;
        next.end = `${endDate}T00:00:00`;
      } else {
        const start = parseWallTime(previous.start)?.dateKey ?? this.snapshot.anchor;
        const backup = beforeAllDay;
        const backupStart = backup ? parseWallTime(backup.start) : null;
        const backupEnd = backup ? parseWallTime(backup.end) : null;
        if (backup && backupStart && backupEnd) {
          const expected = allDayEndDate(backup);
          if (previous.start.slice(0, 10) === expected.startDate && previous.end.slice(0, 10) === expected.endDate) {
            // Dates were not changed while all-day: restore the exact timed interval.
            next.start = backup.start;
            next.end = backup.end;
          } else {
            // Dates were edited while all-day: keep the chosen dates, recover the remembered clock times.
            const endDate = parseWallTime(previous.end)?.dateKey ?? start;
            next.start = `${start}T${backupStart.time}`;
            next.end = `${endDate > start ? endDate : start}T${backupEnd.time}`;
            if (next.end <= next.start) {
              next.start = `${start}T09:00:00`;
              next.end = `${start}T10:00:00`;
            }
          }
        } else {
          next.start = `${start}T09:00:00`;
          next.end = `${start}T10:00:00`;
        }
      }
    } else if (field === 'start' && typeof patch.start === 'string' && !next.allDay) {
      const oldStart = wallMs(previous.start);
      const oldEnd = wallMs(previous.end);
      const newStart = wallMs(patch.start);
      if (oldStart !== null && oldEnd !== null && newStart !== null && oldEnd > oldStart) {
        next.end = wallFromUtcMs(newStart + (oldEnd - oldStart));
      }
    } else if (field === 'start' && typeof patch.start === 'string' && next.allDay) {
      const start = parseWallTime(patch.start)?.dateKey;
      const oldEnd = parseWallTime(previous.end)?.dateKey;
      const oldStart = parseWallTime(previous.start)?.dateKey;
      if (start && oldStart && oldEnd) next.end = `${addCalendarDays(start, Math.max(1, Math.round((dateKeyToUtcMs(oldEnd) - dateKeyToUtcMs(oldStart)) / 86_400_000)))}T00:00:00`;
    } else if (field === 'end' && typeof patch.end === 'string' && next.allDay) {
      const start = parseWallTime(next.start)?.dateKey;
      const end = parseWallTime(patch.end)?.dateKey;
      if (start && end) next.end = `${(end <= start ? addCalendarDays(start, 1) : end)}T00:00:00`;
    }
    const fieldErrors = modal.errors ? { ...modal.errors } : {};
    if (field && field in fieldErrors) delete fieldErrors[field];
    this.set({ modal: { ...modal, draft: next, errors: fieldErrors, dirty: dirtyAgainst(next, modal.initial ?? previous), ...(beforeAllDay === undefined ? {} : { beforeAllDay }) } });
  }
  saveDraft(): boolean {
    const modal = this.snapshot.modal;
    if (!modal || modal.kind !== 'form' || this.snapshot.status !== 'ready') return false;
    const checked = normalizeDraft(modal.draft);
    if (!checked.ok) {
      this.set({ modal: { ...modal, errors: checked.errors, attempted: true } });
      return false;
    }
    const now = this.clock();
    let events: CalendarEvent[];
    if (modal.editingId) {
      events = updateEvent(this.snapshot.events, modal.editingId, checked.value);
    } else {
      // Saving a user-created event replaces the welcome samples, matching the README promise.
      const base = hasWelcomeEvents(this.snapshot.events) ? this.snapshot.events.filter(event => !event.id.startsWith('welcome-')) : this.snapshot.events;
      events = sortEvents([...base, eventFromDraft(checked.value, now)]);
    }
    const store = this.storeFor(events);
    const selected = parseWallTime(checked.value.start)?.dateKey ?? this.snapshot.anchor;
    const title = checked.value.title;
    // Saving must show the saved event, so reveal its color if that category happened to be hidden.
    // A failed write keeps the in-memory state for Retry, but never reports a successful save.
    this.set({
      events, hiddenColors: this.snapshot.hiddenColors.filter(color => color !== checked.value.color), storageError: false, protectedData: false,
      seeded: false, seedNotSaved: false, samples: hasWelcomeEvents(events), modal: null, anchor: selected, selectedDate: selected, toast: null,
    });
    const kind = modal.editingId ? 'saved' as const : 'created' as const;
    this.persistOutcome(store, (saved) => {
      this.set(saved ? { storageError: false, toast: { kind, title } } : { storageError: true, toast: null });
    });
    return true;
  }
  confirmDelete(): boolean {
    const modal = this.snapshot.modal;
    if (!modal || modal.kind !== 'delete' || this.snapshot.status !== 'ready') return false;
    const event = this.snapshot.events.find(e => e.id === modal.id);
    if (!event) { this.set({ modal: null }); return false; }
    const events = deleteEvent(this.snapshot.events, modal.id);
    const store = this.storeFor(events);
    const title = event.title;
    this.set({
      events, storageError: false, protectedData: false, seeded: false, seedNotSaved: false,
      samples: hasWelcomeEvents(events), modal: null, toast: null,
    });
    this.persistOutcome(store, (saved) => {
      this.set(saved ? { storageError: false, toast: { kind: 'deleted', title } } : { storageError: true, toast: null });
    });
    return true;
  }
  dismissToast(): void { this.set({ toast: null }); }
  /** Remove welcome samples on the user's explicit request, keeping any event the user created. */
  clearAll(): boolean {
    if (this.snapshot.status !== 'ready' || !this.snapshot.samples) return false;
    const events = this.snapshot.events.filter(event => !event.id.startsWith('welcome-'));
    const store = this.storeFor(events);
    this.set({ events, hiddenColors: [], seeded: false, seedNotSaved: false, samples: false, storageError: false, modal: null, toast: null, expandedDays: [] });
    this.persistOutcome(store, (saved) => {
      this.set({ storageError: !saved });
    });
    return true;
  }
}
