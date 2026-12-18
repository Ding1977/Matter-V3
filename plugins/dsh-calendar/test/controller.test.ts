import { describe, expect, it, vi } from 'vitest';
import { CalendarController } from '../src/ui/calendarController';
import { createWelcomeStore, parseStore, serializeStore, type EventStoreV1 } from '../src/domain/eventStore';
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
  const ctrl = new CalendarController(fixed, welcome);
  // Use default browser repository through a saved window shape, mirroring the client.
  (globalThis as { window?: unknown }).window = { localStorage: storage };
  return { ctrl, storage };
}

describe('CalendarController', () => {
  it('seeds first load, reports persistence failure, and keeps in-memory changes on retry', () => {
    const { ctrl, storage } = setup();
    ctrl.load();
    expect(ctrl.getSnapshot()).toMatchObject({ status: 'ready', seeded: true, storageError: false, seedNotSaved: false });
    expect(ctrl.getSnapshot().events).toHaveLength(3);
    const second = new CalendarController(fixed, welcome); second.load();
    expect(second.getSnapshot().seeded).toBe(false);
    storage.failSet = true;
    storage.data.clear();
    const failing = new CalendarController(fixed, welcome); failing.load();
    expect(failing.getSnapshot()).toMatchObject({ status: 'ready', seeded: true, storageError: true, seedNotSaved: true });
    failing.openCreate({ date: NOW.toISOString().slice(0, 10), hour: 11 });
    failing.updateDraft({ title: 'Not persisted' });
    expect(failing.saveDraft()).toBe(true);
    expect(failing.getSnapshot()).toMatchObject({ storageError: true, seedNotSaved: false, seeded: false, toast: null });
    expect(failing.getSnapshot().events.find(e => e.title === 'Not persisted')).toBeTruthy();
    storage.failSet = false;
    failing.retry();
    expect(failing.getSnapshot().storageError).toBe(false);
    expect(parseStore(storage.data.get('matter.dsh-calendar:events:v1')!)?.ok).toBe(true);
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
    expect(ctrl.getSnapshot()).toMatchObject({ status: 'ready', modal: null, anchor: '2026-03-12', selectedDate: '2026-03-12', toast: { kind: 'saved', title: 'Dentist' }, storageError: false });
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
    expect(ctrl.getSnapshot().modal).toMatchObject({ draft: { allDay: false, start: '2026-03-12T09:00:00', end: '2026-03-12T10:00:00' } });
    ctrl.updateDraft({ start: '2026-03-12T10:00:00' }, 'start');
    expect(ctrl.getSnapshot().modal).toMatchObject({ draft: { start: '2026-03-12T10:00:00', end: '2026-03-12T11:00:00' } });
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
});
