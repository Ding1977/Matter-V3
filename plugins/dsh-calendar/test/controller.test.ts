import { describe, expect, it, vi } from 'vitest';
import { CalendarController } from '../src/ui/calendarController';
import { CalendarRepository, createWelcomeStore, parseStore, serializeStore, type EventStoreV1 } from '../src/domain/eventStore';
import type { CalendarEvent } from '../src/domain/types';

// CalendarStorage type is not exported from types; repository accepts structural values.
const NOW = new Date(2026, 2, 8, 10, 0, 0);
const fixed = () => new Date(NOW);
const welcome = { focusTitle: 'Focus block', focusNotes: 'Local sample', reviewTitle: 'Weekly review', reviewLocation: 'Room A', reviewNotes: 'Next steps', breakTitle: 'Clear day' };
class Storage {
  data = new Map<string, string>(); failGet = false; failSet = false; writes = 0;
  getItem(key: string): string | null { if (this.failGet) throw new Error('denied'); return this.data.get(key) ?? null; }
  setItem(key: string, value: string): void { if (this.failSet) throw new Error('quota'); this.writes++; this.data.set(key, value); }
}
function setup(initial?: EventStoreV1 | 'corrupt' | 'unsupported') {
  const storage = new Storage();
  if (initial === 'corrupt') storage.data.set('matter.dsh-calendar:events:v1', '{bad');
  else if (initial === 'unsupported') storage.data.set('matter.dsh-calendar:events:v1', '{"version":99,"events":[]}');
  else if (initial) storage.data.set('matter.dsh-calendar:events:v1', serializeStore(initial));
  const repo = new CalendarRepository(() => storage, 'matter.dsh-calendar:events:v1', fixed, welcome);
  const ctrl = new CalendarController(fixed, welcome, repo);
  return { ctrl, storage };
}

describe('CalendarController', () => {
  it('seeds first load, reports persistence failure, and keeps in-memory changes on retry', () => {
    const { ctrl, storage } = setup();
    ctrl.load();
    expect(ctrl.getSnapshot()).toMatchObject({ status: 'ready', seeded: true, storageError: false, seedNotSaved: false });
    expect(ctrl.getSnapshot().events).toHaveLength(3);
    const secondStorage = new Storage();
    secondStorage.data.set('matter.dsh-calendar:events:v1', storage.data.get('matter.dsh-calendar:events:v1')!);
    const second = new CalendarController(fixed, welcome, new CalendarRepository(() => secondStorage, 'matter.dsh-calendar:events:v1', fixed, welcome)); second.load();
    expect(second.getSnapshot().seeded).toBe(false);
    const failStorage = new Storage(); failStorage.failSet = true;
    const failing = new CalendarController(fixed, welcome, new CalendarRepository(() => failStorage, 'matter.dsh-calendar:events:v1', fixed, welcome)); failing.load();
    expect(failing.getSnapshot()).toMatchObject({ status: 'ready', seeded: true, storageError: true, seedNotSaved: true });
    failing.openCreate({ date: NOW.toISOString().slice(0, 10), hour: 11 });
    failing.updateDraft({ title: 'Not persisted' });
    expect(failing.saveDraft()).toBe(true);
    expect(failing.getSnapshot()).toMatchObject({ storageError: true, seedNotSaved: false, seeded: false, toast: null });
    expect(failing.getSnapshot().events.find(e => e.title === 'Not persisted')).toBeTruthy();
    failStorage.failSet = false;
    failing.retry();
    expect(failing.getSnapshot().storageError).toBe(false);
    expect(parseStore(failStorage.data.get('matter.dsh-calendar:events:v1')!)?.ok).toBe(true);
  });

  it('never overwrites corrupt or future-version data and retries reads', () => {
    for (const state of ['corrupt', 'unsupported'] as const) {
      const { ctrl, storage } = setup(state);
      const raw = storage.data.get('matter.dsh-calendar:events:v1');
      ctrl.load();
      expect(ctrl.getSnapshot()).toMatchObject({ status: 'failure', failure: state, events: [], protectedData: true, storageError: false });
      ctrl.retry();
      expect(storage.data.get('matter.dsh-calendar:events:v1')).toBe(raw);
      expect(storage.writes).toBe(0);
      expect(ctrl.getSnapshot().protectedData).toBe(true);
    }
  });

  it('loads an explicitly empty saved store without reseeding it', () => {
    const { ctrl, storage } = setup({ version: 1, seeded: true, events: [] });
    const before = storage.data.get('matter.dsh-calendar:events:v1');
    ctrl.load();
    expect(ctrl.getSnapshot()).toMatchObject({ status: 'ready', seeded: false, events: [] });
    expect(storage.writes).toBe(0);
    expect(storage.data.get('matter.dsh-calendar:events:v1')).toBe(before);
  });

  it('supports create/edit/delete and exposes dirty confirmation state', () => {
    const { ctrl, storage } = setup({ version: 1, seeded: true, events: [] });
    ctrl.load();
    ctrl.openCreate({ date: '2026-03-12', hour: 14 });
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { title: '', start: '2026-03-12T14:00:00', end: '2026-03-12T15:00:00', allDay: false } });
    expect(ctrl.saveDraft()).toBe(false);
    expect(ctrl.getSnapshot().modal).toMatchObject({ errors: { title: 'title-required' }, attempted: true });
    ctrl.updateDraft({ title: 'Dentist' }, 'title');
    expect(ctrl.getSnapshot().modal).toMatchObject({ dirty: true, errors: {} });
    expect(ctrl.saveDraft()).toBe(true);
    expect(ctrl.getSnapshot()).toMatchObject({ status: 'ready', modal: null, anchor: '2026-03-12', selectedDate: '2026-03-12', toast: { kind: 'created', title: 'Dentist' }, storageError: false });
    const saved = ctrl.getSnapshot().events[0]!;
    expect(saved.id).toBeTruthy();
    expect(parseStore(storage.data.get('matter.dsh-calendar:events:v1')!)).toMatchObject({ ok: true });
    ctrl.openEdit(saved.id);
    ctrl.updateDraft({ title: 'Dentist moved' }, 'title');
    ctrl.closeModal();
    expect(ctrl.getSnapshot().events).toHaveLength(1);
    ctrl.openEdit(saved.id);
    ctrl.requestDelete(saved.id);
    ctrl.cancelDelete();
    expect(ctrl.getSnapshot()).toMatchObject({ events: [saved], modal: { kind: 'form', editingId: saved.id, dirty: false, draft: { title: 'Dentist' } } });
    ctrl.requestDelete(saved.id);
    expect(ctrl.confirmDelete()).toBe(true);
    expect(ctrl.getSnapshot()).toMatchObject({ events: [], modal: null, toast: { kind: 'deleted', title: 'Dentist' } });
    ctrl.dismissToast(); expect(ctrl.getSnapshot().toast).toBeNull();
  });

  it('announces deletion only after the local write succeeds', () => {
    const initial: EventStoreV1 = { version: 1, seeded: true, events: [{ id: 'delete-me', title: 'Delete me', start: '2026-03-08T09:00:00', end: '2026-03-08T10:00:00', allDay: false, color: 'cobalt', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() }] };
    const { ctrl, storage } = setup(initial);
    ctrl.load();
    storage.failSet = true;
    ctrl.requestDelete('delete-me');
    expect(ctrl.confirmDelete()).toBe(true);
    expect(ctrl.getSnapshot()).toMatchObject({ events: [], storageError: true, toast: null });
    storage.failSet = false;
    ctrl.retry();
    expect(ctrl.getSnapshot().storageError).toBe(false);
    expect(parseStore(storage.data.get('matter.dsh-calendar:events:v1')!)?.ok && parseStore(storage.data.get('matter.dsh-calendar:events:v1')!).ok === true).toBe(true);
  });

  it('switches all-day forms and timed durations without changing saved state', () => {
    const { ctrl, storage } = setup({ version: 1, seeded: true, events: [] });
    ctrl.load();
    const before = storage.data.get('matter.dsh-calendar:events:v1');
    ctrl.openCreate({ date: '2026-03-12', hour: 9 });
    ctrl.updateDraft({ end: '2026-03-12T11:30:00' }, 'end');
    ctrl.updateDraft({ allDay: true }, 'allDay');
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { allDay: true, start: '2026-03-12T00:00:00', end: '2026-03-13T00:00:00' } });
    ctrl.updateDraft({ allDay: false }, 'allDay');
    expect(ctrl.getSnapshot().modal).toMatchObject({ draft: { allDay: false, start: '2026-03-12T09:00:00', end: '2026-03-12T11:30:00' } });
    ctrl.updateDraft({ start: '2026-03-12T10:00:00' }, 'start');
    expect(ctrl.getSnapshot().modal).toMatchObject({ draft: { start: '2026-03-12T10:00:00', end: '2026-03-12T12:30:00' } });
    expect(storage.data.get('matter.dsh-calendar:events:v1')).toBe(before);
  });

  it('navigates periods, selects dates, toggles days, and clears sample data', () => {
    const { ctrl } = setup();
    ctrl.load();
    expect(ctrl.getSnapshot()).toMatchObject({ view: 'month', anchor: '2026-03-08' });
    ctrl.nav(1); expect(ctrl.getSnapshot().anchor).toBe('2026-04-08');
    ctrl.nav(-1); expect(ctrl.getSnapshot().anchor).toBe('2026-03-08');
    ctrl.setView('week'); ctrl.nav(1); expect(ctrl.getSnapshot().anchor).toBe('2026-03-15');
    ctrl.setView('day'); ctrl.nav(-1); expect(ctrl.getSnapshot().anchor).toBe('2026-03-14');
    ctrl.setView('year'); ctrl.nav(1); expect(ctrl.getSnapshot().anchor).toBe('2027-03-14');
    ctrl.setDate('2026-13-01'); expect(ctrl.getSnapshot().selectedDate).toBeNull();
    ctrl.setDate('2026-04-01'); expect(ctrl.getSnapshot().selectedDate).toBe('2026-04-01');
    ctrl.toggleDay('2026-04-01'); ctrl.toggleDay('2026-04-02');
    expect(ctrl.getSnapshot().expandedDays).toEqual(['2026-04-01', '2026-04-02']);
    ctrl.toggleDay('2026-04-01'); expect(ctrl.getSnapshot().expandedDays).toEqual(['2026-04-02']);
    ctrl.goToday(); expect(ctrl.getSnapshot()).toMatchObject({ anchor: '2026-03-08', selectedDate: '2026-03-08', expandedDays: [] });
    ctrl.setView('month'); ctrl.go('2026-05-04');
    expect(ctrl.getSnapshot()).toMatchObject({ anchor: '2026-05-04', selectedDate: '2026-05-04' });
    expect(ctrl.clearAll()).toBe(true);
    expect(ctrl.getSnapshot()).toMatchObject({ events: [], seeded: false, seedNotSaved: false });
    expect(ctrl.clearAll()).toBe(false);
  });

  it('removes welcome samples on the first saved user event, keeps them available for explicit clearing, and keeps user events when clearing samples', () => {
    const { ctrl, storage } = setup();
    ctrl.load();
    expect(ctrl.getSnapshot()).toMatchObject({ samples: true, seeded: true });
    ctrl.openCreate({ date: '2026-03-08', hour: 12 });
    ctrl.updateDraft({ title: 'My own event' }, 'title');
    expect(ctrl.saveDraft()).toBe(true);
    expect(ctrl.getSnapshot()).toMatchObject({ samples: false, seeded: false, toast: { kind: 'created', title: 'My own event' } });
    expect(ctrl.getSnapshot().events.map(event => event.title)).toEqual(['My own event']);
    const stored = parseStore(storage.data.get('matter.dsh-calendar:events:v1')!);
    expect(stored.ok && stored.value?.events.map(event => event.title)).toEqual(['My own event']);

    // Clearing samples after editing one of them keeps the user's own events intact.
    const mixed = setup({ version: 1, seeded: true, events: [
      { id: 'welcome-focus', title: 'Sample', start: '2026-03-08T09:00:00', end: '2026-03-08T10:00:00', allDay: false, color: 'cobalt', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() },
      { id: 'own-event', title: 'Own', start: '2026-03-08T11:00:00', end: '2026-03-08T12:00:00', allDay: false, color: 'rose', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() },
    ] });
    mixed.ctrl.load();
    expect(mixed.ctrl.getSnapshot().samples).toBe(true);
    expect(mixed.ctrl.clearAll()).toBe(true);
    expect(mixed.ctrl.getSnapshot()).toMatchObject({ samples: false, seeded: false });
    expect(mixed.ctrl.getSnapshot().events.map(event => event.id)).toEqual(['own-event']);
    expect(mixed.ctrl.clearAll()).toBe(false);
  });

  it('removes samples when a new event is saved even if that write fails, then retries the same snapshot', () => {
    const storage = new Storage();
    const repo = new CalendarRepository(() => storage, 'matter.dsh-calendar:events:v1', fixed, welcome);
    const ctrl = new CalendarController(fixed, welcome, repo);
    ctrl.load();
    storage.failSet = true;
    ctrl.openCreate({ date: '2026-03-08', hour: 12 });
    ctrl.updateDraft({ title: 'Failing own event' }, 'title');
    expect(ctrl.saveDraft()).toBe(true);
    expect(ctrl.getSnapshot()).toMatchObject({ storageError: true, toast: null, samples: false });
    expect(ctrl.getSnapshot().events.map(event => event.title)).toEqual(['Failing own event']);
    storage.failSet = false;
    ctrl.retry();
    expect(ctrl.getSnapshot().storageError).toBe(false);
    const stored = parseStore(storage.data.get('matter.dsh-calendar:events:v1')!);
    expect(stored.ok && stored.value?.events.map(event => event.title)).toEqual(['Failing own event']);
  });

  it('restores the timed interval when switching all-day back off, preserving and editing dates deliberately', () => {
    const { ctrl } = setup({ version: 1, seeded: true, events: [] });
    ctrl.load();
    ctrl.openCreate({ date: '2026-03-12', hour: 11 });
    ctrl.updateDraft({ end: '2026-03-12T12:30:00' }, 'end');
    ctrl.updateDraft({ allDay: true }, 'allDay');
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { allDay: true, start: '2026-03-12T00:00:00', end: '2026-03-13T00:00:00' } });
    ctrl.updateDraft({ allDay: false }, 'allDay');
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { allDay: false, start: '2026-03-12T11:00:00', end: '2026-03-12T12:30:00' } });

    // Changing the all-day dates keeps those dates and restores the remembered clock times.
    ctrl.updateDraft({ allDay: true }, 'allDay');
    ctrl.updateDraft({ start: '2026-03-14T00:00:00' }, 'start');
    ctrl.updateDraft({ end: '2026-03-16T00:00:00' }, 'end');
    ctrl.updateDraft({ allDay: false }, 'allDay');
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { allDay: false, start: '2026-03-14T11:00:00', end: '2026-03-16T12:30:00' } });
  });
});
