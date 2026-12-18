import {
  CalendarRepository,
  deleteEvent,
  draftFromEvent,
  eventFromDraft,
  normalizeDraft,
  sortEvents,
  updateEvent,
  type DraftErrors,
  type DraftField,
  type LocalStorageLike,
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
export type Toast = { kind: 'saved' | 'deleted'; title: string };

export type FormModal = {
  kind: 'form';
  draft: EventDraft;
  errors?: DraftErrors;
  attempted?: boolean;
  editingId?: string;
  dirty?: boolean;
  /** Immutable baseline for the dirty check; reverting a field clears the warning. */
  initial?: EventDraft;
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
  toast: Toast | null;
};

type CalendarRepo = Pick<CalendarRepository, 'load' | 'save'>;

function browserStorage(): LocalStorageLike {
  if (typeof window === 'undefined') throw new Error('Local storage requires a browser window');
  return window.localStorage;
}

function wallFromUtcMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19);
}

function wallMs(value: string): number | null {
  const parsed = parseWallTime(value);
  if (!parsed) return null;
  return dateKeyToUtcMs(parsed.dateKey) + (Number(parsed.time.slice(0, 2)) * 60 + Number(parsed.time.slice(3, 5))) * 60_000 + Number(parsed.time.slice(6, 8)) * 1000;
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
  private readonly repo: CalendarRepo;
  private anchorClock: () => Date;

  constructor(clock: () => Date, welcomeCopy: WelcomeCopy, repo?: CalendarRepo) {
    this.clock = clock;
    this.repo = repo ?? new CalendarRepository(browserStorage, EVENT_STORE_KEY, clock, welcomeCopy);
    this.anchorClock = clock;
    this.snapshot = {
      status: 'loading', failure: null, view: 'month', anchor: toDateKey(clock()), selectedDate: null,
      events: [], hiddenColors: [], modal: null, expandedDays: [], storageError: false, protectedData: false, seeded: false, seedNotSaved: false, toast: null,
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
    this.listeners.clear();
  }
  private set(next: Partial<CalendarState>): void {
    if (this.disposed) return;
    this.snapshot = Object.freeze({ ...this.snapshot, ...next });
    for (const listener of [...this.listeners]) listener();
  }
  private persist(store: EventStoreV1): boolean {
    try {
      return this.repo.save(store).ok === true;
    } catch {
      return false;
    }
  }
  load(): void {
    // Loading is an explicit attachment point; React StrictMode may replay mount effects.
    this.disposed = false;
    const today = toDateKey(this.clock());
    let result: ReturnType<CalendarRepo['load']>;
    try {
      result = this.repo.load();
    } catch {
      // A broken storage adapter is a read failure, never a reason to replace saved events.
      this.set({ status: 'failure', failure: 'unavailable', events: [], storageError: false, modal: null, protectedData: true, seeded: false, seedNotSaved: false });
      return;
    }
    if (!result.ok) {
      this.set({ status: 'failure', failure: result.reason, events: [], storageError: false, modal: null, protectedData: true, seeded: false, seedNotSaved: false });
      return;
    }
    this.set({
      status: 'ready', failure: null, events: result.store.events, hiddenColors: [], storageError: result.seededNow && !result.persistent, protectedData: false,
      seeded: result.seededNow, seedNotSaved: result.seededNow && !result.persistent, modal: null, selectedDate: null,
      anchor: this.anchorClock === this.clock ? today : this.snapshot.anchor, toast: null,
    });
  }
  /** Retry a failed read, or retry saving the latest in-memory events without discarding them. */
  retry(): void {
    if (this.disposed || this.snapshot.status === 'loading') return;
    if (this.snapshot.status === 'failure') { this.load(); return; }
    if (!this.snapshot.storageError) return;
    const store: EventStoreV1 = { version: 1, seeded: true, events: sortEvents(this.snapshot.events) };
    const saved = this.persist(store);
    this.set({ storageError: !saved, seedNotSaved: this.snapshot.seedNotSaved && !saved });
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
    const draft = draftFor({ date: valid, allDay: opts.allDay === true, hour: opts.hour });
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
    if (field === 'allDay' && typeof patch.allDay === 'boolean') {
      const start = parseWallTime(previous.start)?.dateKey ?? this.snapshot.anchor;
      const end = parseWallTime(previous.end)?.dateKey ?? start;
      if (patch.allDay) {
        // All-day intervals are half-open and always start at midnight.
        next.start = `${start}T00:00:00`;
        next.end = `${(end <= start ? addCalendarDays(start, 1) : end > addCalendarDays(start, 1) ? addCalendarDays(end, 1) : end)}T00:00:00`;
      } else {
        next.start = `${start}T09:00:00`;
        next.end = `${start}T10:00:00`;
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
    this.set({ modal: { ...modal, draft: next, errors: fieldErrors, dirty: dirtyAgainst(next, modal.initial ?? previous) } });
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
      events = sortEvents([...this.snapshot.events, eventFromDraft(checked.value, now)]);
    }
    const store: EventStoreV1 = { version: 1, seeded: true, events };
    const saved = this.persist(store);
    const selected = parseWallTime(checked.value.start)?.dateKey ?? this.snapshot.anchor;
    // Saving must show the saved event, so reveal its color if that category happened to be hidden.
    // A failed write keeps the in-memory state for Retry, but never reports a successful save.
    this.set({ events, hiddenColors: this.snapshot.hiddenColors.filter(color => color !== checked.value.color), storageError: !saved, protectedData: false, seeded: false, seedNotSaved: false, modal: null, anchor: selected, selectedDate: selected, toast: saved ? { kind: 'saved', title: checked.value.title } : null });
    return true;
  }
  confirmDelete(): boolean {
    const modal = this.snapshot.modal;
    if (!modal || modal.kind !== 'delete' || this.snapshot.status !== 'ready') return false;
    const event = this.snapshot.events.find(e => e.id === modal.id);
    if (!event) { this.set({ modal: null }); return false; }
    const events = deleteEvent(this.snapshot.events, modal.id);
    const saved = this.persist({ version: 1, seeded: true, events });
    this.set({ events, storageError: !saved, protectedData: false, seeded: false, seedNotSaved: false, modal: null, toast: saved ? { kind: 'deleted', title: event.title } : null });
    return true;
  }
  dismissToast(): void { this.set({ toast: null }); }
  /** Replace welcome content with an empty store only at the user's explicit request. */
  clearAll(): boolean {
    if (this.snapshot.status !== 'ready' || !this.snapshot.seeded) return false;
    const saved = this.persist({ version: 1, seeded: true, events: [] });
    this.set({ events: [], hiddenColors: [], seeded: false, seedNotSaved: false, storageError: !saved, modal: null, toast: null, expandedDays: [] });
    return true;
  }
}
