import { describe, expect, it } from 'vitest';
import { HOUR_HEIGHT, eventLastDate, eventsInRange, eventsOn, formatEventRange, layoutTimed, monthMeta, occursOn, viewRange } from '../src/ui/calendarModel';
import { localeBanks, uiError } from '../src/ui/copy';
import type { CalendarEvent } from '../src/domain/types';

const en = (key: string, params?: Record<string, number | string>) => {
  let value = localeBanks.en[key] ?? key;
  for (const [k, v] of Object.entries(params ?? {})) value = value.replaceAll(`{${k}}`, String(v));
  return value;
};
const stub = (overrides: Partial<CalendarEvent>): CalendarEvent => ({
  id: 'e', title: 'Event', start: '2026-03-08T09:00:00', end: '2026-03-08T10:00:00', allDay: false, color: 'cobalt',
  createdAt: '2026-03-01T00:00:00Z', updatedAt: '2026-03-01T00:00:00Z', ...overrides,
});
const input = (id: string, start: string, end: string, extra: Partial<CalendarEvent> = {}) => stub({ id, start: `2026-03-08T${start}:00`, end: `2026-03-08T${end}:00`, ...extra });

describe('month calendar model', () => {
  it('always renders six Monday-first weeks with stable in-month counts', () => {
    const feb = monthMeta('2024-02-15'); expect(feb.days).toHaveLength(42); expect(feb.days[0]).toBe('2024-01-29'); expect(feb.days[41]).toBe('2024-03-10'); expect(feb.inMonth).toBe(29);
    const march = monthMeta('2026-03-15'); expect(march.days).toHaveLength(42); expect(march.leading).toBe(6); expect(march.inMonth).toBe(31);
    expect(monthMeta('2026-11-05').inMonth).toBe(30);
    expect(monthMeta('2028-02-10').inMonth).toBe(29);
    expect(monthMeta('2026-01-01').first).toBe('2026-01-01');
  });

  it('uses half-open all-day windows and inclusive timed days', () => {
    const day = stub({ id: 'day', allDay: true, start: '2026-03-08T00:00:00', end: '2026-03-10T00:00:00' });
    expect(occursOn(day, '2026-03-07')).toBe(false); expect(occursOn(day, '2026-03-08')).toBe(true); expect(occursOn(day, '2026-03-09')).toBe(true); expect(occursOn(day, '2026-03-10')).toBe(false);
    expect(eventLastDate(day)).toBe('2026-03-09');
    const midnight = stub({ start: '2026-03-08T22:00:00', end: '2026-03-09T00:00:00' });
    expect(occursOn(midnight, '2026-03-08')).toBe(true); expect(occursOn(midnight, '2026-03-09')).toBe(false);
    expect(occursOn({ ...midnight, end: '2026-03-09T01:00:00' }, '2026-03-09')).toBe(true);
    expect(eventsOn([day, midnight], '2026-03-08').map(e => e.id)).toEqual(['day', 'e']);
    expect(eventsInRange([day, midnight], '2026-03-09', '2026-03-09').map(e => e.id)).toEqual(['day']);
    expect(eventsInRange([{ ...midnight, end: '2026-03-09T01:00:00' }], '2026-03-09', '2026-03-09')).toHaveLength(1);
    const long = stub({ id: 'long', start: '2026-03-01T09:00:00', end: '2026-03-20T10:00:00' });
    expect(eventsInRange([long], '2026-03-09', '2026-03-09').map(e => e.id)).toEqual(['long']);
  });

  it('computes month, ISO week, day, year, and 14-day agenda ranges', () => {
    const events = [stub({ id: 'a', start: '2026-01-01T00:00:00', end: '2026-01-01T01:00:00' }), stub({ id: 'b', start: '2026-12-31T23:00:00', end: '2027-01-01T00:00:00' }), stub({ id: 'c', start: '2027-01-01T09:00:00', end: '2027-01-01T10:00:00' })];
    const month = viewRange('month', '2026-03-08', events, en, 'en');
    expect([month.first, month.last, month.viewEvents.length, month.dates.length]).toEqual(['2026-03-01', '2026-03-31', 0, 31]);
    const week = viewRange('week', '2026-03-08', events, en, 'en'); expect([week.first, week.last, week.dates.length]).toEqual(['2026-03-02', '2026-03-08', 7]);
    const day = viewRange('day', '2026-03-08', events, en, 'en'); expect([day.first, day.last, day.dates]).toEqual(['2026-03-08', '2026-03-08', ['2026-03-08']]);
    const year = viewRange('year', '2026-03-08', events, en, 'en'); expect([year.first, year.last, year.dates.length, year.viewEvents.map(e => e.id)]).toEqual(['2026-01-01', '2026-12-31', 365, ['a', 'b']]);
    const leap = viewRange('year', '2024-03-08', [], en, 'en'); expect(leap.dates.length).toBe(366);
    const agenda = viewRange('agenda', '2026-12-25', events, en, 'en'); expect([agenda.first, agenda.last, agenda.dates.length, agenda.viewEvents.map(e => e.id)]).toEqual(['2026-12-25', '2027-01-07', 14, ['b', 'c']]);
  });

  it('shows event time ranges for all-day, same-day, overnight and multi-day events', () => {
    const allDay = stub({ allDay: true, start: '2026-03-08T00:00:00', end: '2026-03-10T00:00:00' });
    expect(formatEventRange(allDay, en, 'en')).toBe('All day · until March 9, 2026');
    expect(formatEventRange(stub({}), en, 'en')).toMatch(/09:00.*10:00/);
    expect(formatEventRange(stub({ end: '2026-03-09T01:00:00' }), en, 'en')).toMatch(/Mar.*09/);
    expect(formatEventRange({ ...allDay, allDay: false, start: '2026-03-08T09:00:00', end: '2026-03-08T22:00:00' }, en, 'en')).toMatch(/09:00.*22:00/);
    expect(formatEventRange(stub({ start: '2026-03-09T00:00:00', end: '2026-03-09T00:00:00', allDay: false }), en, 'en')).toBeDefined();
  });
});

describe('time-grid event layout', () => {
  it('excludes invalid, all-day and other-day events', () => {
    const events = [input('ok', '09:00', '10:00'), input('allday', '00:00', '00:00', { allDay: true }), input('bad', '25:00', '26:00'), stub({ id: 'other', start: '2026-03-09T09:00:00', end: '2026-03-09T10:00:00' })];
    expect(layoutTimed(events, '2026-03-08').map(p => p.event.id)).toEqual(['ok']);
  });

  it('places overlapping intervals side by side and reuses a freed lane', () => {
    const p = layoutTimed([input('a', '09:00', '10:00'), input('b', '09:30', '10:30'), input('c', '10:00', '11:00'), input('d', '10:15', '10:45')], '2026-03-08');
    // Greedy per-cluster lanes keep a stable column for the whole cluster. A freed lane is reused
    // only by events that do not collide with an earlier free-lane candidate.
    expect(p.map(e => [e.event.id, e.lane, e.lanes])).toEqual([['a', 0, 3], ['b', 1, 3], ['c', 0, 3], ['d', 2, 3]]);
    const three = layoutTimed([input('a', '09:00', '12:00'), input('b', '09:30', '12:30'), input('c', '10:00', '11:00'), input('d', '13:00', '14:00')], '2026-03-08');
    expect(three.map(e => [e.event.id, e.lane, e.lanes])).toEqual([['a', 0, 3], ['b', 1, 3], ['c', 2, 3], ['d', 0, 1]]);
  });

  it('reserves a minimum visual slot for short events, separating visually overlapping items', () => {
    const p = layoutTimed([input('a', '09:00', '09:05'), input('b', '09:10', '09:25'), input('c', '09:20', '09:40')], '2026-03-08');
    expect(p.map(e => e.event.id)).toEqual(['a', 'b', 'c']);
    expect(p.map(e => [e.lane, e.lanes])).toEqual([[0, 3], [1, 3], [2, 3]]);
    expect(p[0]!.top).toBe((9 * 60 / 60) * HOUR_HEIGHT + 2);
    expect(p[0]!.height).toBe(22);
    expect(p[1]!.height).toBeGreaterThanOrEqual(22);
  });

  it('treats timed end at midnight as the end of the start day, not a forever event', () => {
    const event = stub({ id: 'night', start: '2026-03-08T23:00:00', end: '2026-03-09T00:00:00' });
    const p = layoutTimed([event], '2026-03-08');
    expect(p).toHaveLength(1); expect(p[0]!.minuteStart).toBe(1380); expect(p[0]!.minuteEnd).toBe(1440);
    expect(layoutTimed([event], '2026-03-09')).toHaveLength(0);
  });
});

describe('locale banks', () => {
  it('flatten nested canonical banks and preserve params in both languages', () => {
    expect(localeBanks.en['form.colors.cobalt']).toBe('Cobalt');
    expect(localeBanks.zh['weekdayLong.0']).toBeTypeOf('string');
    expect(localeBanks.en['panel']).not.toBe(localeBanks.zh['panel']);
    expect(Object.keys(localeBanks.en).sort()).toEqual(Object.keys(localeBanks.zh).sort());
    const t = (key: string) => en(key);
    expect(uiError(t, 'invalid-color')).toBe(localeBanks.en.invalidColor);
    expect(uiError(t, 'end-before-start')).toBe(localeBanks.en.endBeforeStart);
  });
});
