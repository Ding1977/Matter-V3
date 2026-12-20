import { describe, expect, it } from 'vitest';
import {
  addCalendarDays, addCalendarMonths, clockTime, compareWallTimes, dateKeyToUtcMs, eventDateRange,
  isValidDateKey, isoWeekNumber, parseWallTime, toDateKey, toWallTime, weekStartKey,
} from '../src/domain/localDate';
import type { CalendarEvent } from '../src/domain/types';

describe('local wall-clock dates', () => {
  it('rejects rollover dates, invalid times and implicit offsets', () => {
    expect(isValidDateKey('2024-02-29')).toBe(true);
    expect(isValidDateKey('2023-02-29')).toBe(false);
    expect(isValidDateKey('2026-13-01')).toBe(false);
    expect(isValidDateKey('0999-01-01')).toBe(false);
    expect(parseWallTime('2026-04-01T24:00:00')).toBeNull();
    expect(parseWallTime('2026-04-01T12:60:00')).toBeNull();
    expect(parseWallTime('2026-04-01T12:00:60')).toBeNull();
    expect(parseWallTime('2026-04-01T12:00:00Z')).toBeNull();
    expect(parseWallTime('2026-04-01T12:00')).toBeNull();
    expect(parseWallTime('2026-04-01T12:34:56')).toEqual({ dateKey: '2026-04-01', time: '12:34:56' });
  });

  it('keeps date-only arithmetic stable across leap years and year boundaries', () => {
    expect(addCalendarDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addCalendarDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(addCalendarDays('2025-12-31', 1)).toBe('2026-01-01');
    expect(addCalendarMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addCalendarMonths('2025-01-31', 1)).toBe('2025-02-28');
    expect(addCalendarMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(addCalendarMonths('2025-12-15', 1)).toBe('2026-01-15');
    expect(addCalendarMonths('2026-01-15', -1)).toBe('2025-12-15');
    expect(addCalendarMonths('2024-02-29', 12)).toBe('2025-02-28');
    expect(dateKeyToUtcMs('1970-01-01')).toBe(0);
    const local = new Date(2026, 2, 8, 1, 30, 5); // DST transition in some zones; wall clock still round-trips.
    expect(parseWallTime(toWallTime(local))).not.toBeNull();
    expect(toDateKey(local)).toBe('2026-03-08');
  });

  it('starts weeks on Monday and computes ISO week numbers near New Year', () => {
    expect(weekStartKey('2026-03-08')).toBe('2026-03-02');
    expect(weekStartKey('2026-03-02')).toBe('2026-03-02');
    expect(isoWeekNumber('2024-12-30')).toBe(1);
    expect(isoWeekNumber('2025-01-01')).toBe(1);
    expect(isoWeekNumber('2026-01-04')).toBe(1);
    expect(compareWallTimes('2026-01-01T00:00:00', '2026-01-01T00:00:00')).toBe(0);
    expect(compareWallTimes('2026-01-01T00:59:59', '2026-01-01T01:00:00')).toBe(-1);
    expect(clockTime('2026-01-01T09:05:00')).toBe('09:05');
  });

  it('uses half-open all-day intervals and respects timed midnight end dates', () => {
    const base: CalendarEvent = { id: '1', title: 'x', start: '2026-03-08T00:00:00', end: '2026-03-10T00:00:00', allDay: true, color: 'cobalt', createdAt: '2026-03-01T00:00:00Z', updatedAt: '2026-03-01T00:00:00Z' };
    expect(eventDateRange(base)).toEqual({ first: '2026-03-08', last: '2026-03-09' });
    expect(eventDateRange({ ...base, allDay: false, start: '2026-03-08T22:00:00', end: '2026-03-09T00:00:00' })).toEqual({ first: '2026-03-08', last: '2026-03-09' });
  });
});
