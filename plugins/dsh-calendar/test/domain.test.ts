import { afterEach, describe, expect, it, vi } from 'vitest';
import { CalendarRepository, createWelcomeStore, emptyStore, eventFromDraft, normalizeDraft, parseStore, serializeStore, sortEvents, updateEvent, validateStoredEvent } from '../src/domain/eventStore';
import { EVENT_STORE_KEY, type CalendarEvent, type EventDraft } from '../src/domain/types';

const clock = new Date('2026-03-08T12:00:00Z');
const welcome = { focusTitle: 'Focus block', focusNotes: 'Local sample', reviewTitle: 'Weekly review', reviewLocation: 'Room A', reviewNotes: 'Next steps', breakTitle: 'Clear day' };
const draft: EventDraft = { title: '  Plan sprints  ', start: '2026-03-08T09:30:00', end: '2026-03-08T10:15:00', allDay: false, color: 'cobalt', location: '', notes: '' };
const dayDraft: EventDraft = { title: 'A day', start: '2026-03-08T00:00:00', end: '2026-03-09T00:00:00', allDay: true, color: 'sage' };
class MemoryStorage {
  data = new Map<string, string>();
  failGet = false; failSet = false;
  getItem(key: string): string | null { if (this.failGet) throw new Error('denied'); return this.data.get(key) ?? null; }
  setItem(key: string, value: string): void { if (this.failSet) throw new Error('quota'); this.data.set(key, value); }
}

describe('event validation and storage', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('normalizes untrusted drafts and reports field errors', () => {
    expect(normalizeDraft(draft)).toEqual({ ok: true, value: { title: 'Plan sprints', start: draft.start, end: draft.end, allDay: false, color: 'cobalt' } });
    expect(normalizeDraft({ ...draft, title: '', end: '2026-03-08T09:30:00', color: 'pink', notes: 'x'.repeat(2001) })).toEqual({ ok: false, errors: { title: 'title-required', start: 'end-before-start', end: 'end-before-start', color: 'invalid-color', notes: 'notes-too-long' } });
    expect(normalizeDraft({ ...draft, title: 'x'.repeat(121), location: 'x'.repeat(161) })).toEqual({ ok: false, errors: { title: 'title-too-long', location: 'location-too-long' } });
    expect(normalizeDraft({ ...draft, end: '2026-02-30T10:00:00' })).toEqual({ ok: false, errors: { end: 'invalid-date' } });
    expect(normalizeDraft({ ...draft, color: 'constructor' as never }).ok).toBe(false);
    expect(normalizeDraft({ ...draft, color: '__proto__' as never }).ok).toBe(false);
    expect(normalizeDraft({ ...draft, allDay: true, end: '2026-03-09T01:00:00' }).ok).toBe(false);
    expect(normalizeDraft(dayDraft).ok).toBe(true);
    expect(normalizeDraft(dayDraft, false)).toEqual({ ok: true, value: dayDraft });
    const round = normalizeDraft({ ...draft, title: 'x'.repeat(120), location: 'y'.repeat(160), notes: 'z'.repeat(2000) });
    expect(round.ok).toBe(true);
  });

  it('rejects malformed and extra stored properties', () => {
    const event = eventFromDraft(draft, clock, 'id-1');
    expect(validateStoredEvent(event)).toBe(true);
    expect(validateStoredEvent({ ...event, extra: true })).toBe(false);
    expect(validateStoredEvent({ ...event, location: '' })).toBe(false);
    expect(validateStoredEvent({ ...event, notes: null })).toBe(false);
    expect(validateStoredEvent({ ...event, createdAt: '2026-02-30T00:00:00Z' })).toBe(false);
    expect(validateStoredEvent({ ...event, createdAt: '2026-03-08T12:00:00.123Z' })).toBe(true);
    expect(validateStoredEvent({ ...event, allDay: true })).toBe(false);
    expect(validateStoredEvent({ ...event, title: 'a'.repeat(121) })).toBe(false);
    expect(validateStoredEvent(null)).toBe(false);
  });

  it('keeps corrupt and unknown-version payloads distinct', () => {
    expect(parseStore(null)).toEqual({ ok: true, value: null });
    expect(parseStore('{broken')).toEqual({ ok: false, reason: 'corrupt' });
    expect(parseStore('null')).toEqual({ ok: false, reason: 'corrupt' });
    expect(parseStore('[]')).toEqual({ ok: false, reason: 'corrupt' });
    expect(parseStore('{"version":2,"events":[]}')).toEqual({ ok: false, reason: 'unsupported' });
    expect(parseStore('{"version":1,"seeded":true,"events":"x"}')).toEqual({ ok: false, reason: 'corrupt' });
    const event = eventFromDraft(draft, clock, 'same');
    expect(parseStore(JSON.stringify({ version: 1, seeded: true, events: [event, event] }))).toEqual({ ok: false, reason: 'corrupt' });
    expect(parseStore(serializeStore(emptyStore()))).toEqual({ ok: true, value: { version: 1, seeded: true, events: [] } });
  });

  it('sorts all-day first and updates events without allowing duplicate ids', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-03-09T00:00:00Z'));
    const timed = eventFromDraft(draft, clock, 'timed');
    const other = eventFromDraft({ ...draft, title: 'Later', start: '2026-03-08T10:00:00', end: '2026-03-08T11:00:00', color: 'rose' }, clock, 'other');
    const allDay = eventFromDraft(dayDraft, clock, 'all');
    expect(sortEvents([other, timed, allDay]).map(e => e.id)).toEqual(['all', 'timed', 'other']);
    const updated = updateEvent([timed], 'timed', { ...draft, title: 'Changed' })[0]!;
    expect(updated.title).toBe('Changed'); expect(updated.createdAt).toBe(timed.createdAt); expect(updated.updatedAt).toBe('2026-03-09T00:00:00.000Z');
    expect(() => updateEvent([timed], 'missing', draft)).toThrow();
  });

  it('seeds three editable samples once, leaves existing empty stores alone, and never overwrites bad data', () => {
    vi.useFakeTimers(); vi.setSystemTime(clock);
    expect(createWelcomeStore(clock, welcome).events).toHaveLength(3);
    const memory = new MemoryStorage();
    const repo = new CalendarRepository(() => memory, EVENT_STORE_KEY, () => clock, welcome);
    const seeded = repo.load();
    expect(seeded.ok && seeded.seededNow && seeded.persistent).toBe(true);
    expect(repo.load()).toMatchObject({ ok: true, seededNow: false, store: { seeded: true } });
    memory.data.clear();
    memory.data.set(EVENT_STORE_KEY, serializeStore(emptyStore()));
    const existing = repo.load();
    expect(existing).toMatchObject({ ok: true, seededNow: false, store: { seeded: true, events: [] } });
    expect(memory.data.get(EVENT_STORE_KEY)).toBeDefined();
    memory.data.set(EVENT_STORE_KEY, 'CORRUPT');
    expect(repo.load()).toEqual({ ok: false, reason: 'corrupt' });
    expect(memory.data.get(EVENT_STORE_KEY)).toBe('CORRUPT');
    memory.data.set(EVENT_STORE_KEY, '{"version":9}');
    expect(repo.load()).toEqual({ ok: false, reason: 'unsupported' });
    memory.data.set(EVENT_STORE_KEY, '{"version":9}'); // still untouched
  });

  it('returns explicit failures when storage throws or rejects writes', () => {
    const memory = new MemoryStorage(); memory.failGet = true;
    const repo = new CalendarRepository(() => memory, EVENT_STORE_KEY, () => clock, welcome);
    expect(repo.load()).toEqual({ ok: false, reason: 'unavailable' });
    memory.failGet = false; memory.failSet = true;
    const first = repo.load();
    expect(first.ok && first.seededNow && !first.persistent).toBe(true);
    memory.data.clear(); memory.failSet = false;
    expect(repo.save(createWelcomeStore(clock, welcome))).toEqual({ ok: true });
    memory.failSet = true;
    expect(repo.save({ version: 1, seeded: true, events: [] })).toEqual({ ok: false, reason: 'storage' });
  });

  it('constructs a draft-derived event with a stable id and timestamp', () => {
    expect(eventFromDraft(draft, clock, 'fixed')).toEqual(expect.objectContaining({ id: 'fixed', title: 'Plan sprints', createdAt: clock.toISOString() }));
    expect(() => eventFromDraft({ ...draft, title: '' }, clock)).toThrow('Invalid calendar event');
  });
});
