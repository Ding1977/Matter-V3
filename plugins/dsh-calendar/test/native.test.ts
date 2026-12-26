import { describe, expect, it, vi } from 'vitest';
import { NativeBridge, assertNativePlatform, errorEnvelope, minimalOsascriptEnv, nativeRpcHandler, registerNativeRpc } from '../src/native/bridge';
import { EVENT_SOURCE_LIMITS, NATIVE_CHANNEL, NativeBridgeError, parseEventsResult, parseRequest, parseRemindersResult, type NativeCalendar, type NativeEvent, type NativeEventsResult } from '../src/native/protocol';
import { EVENTS_SCRIPT, REMINDERS_SCRIPT } from '../src/native/scripts';

// Synthetic fixtures only: no macOS Calendar/Reminders process is contacted by these tests.
const DAY = '2026-06-15';
const calendar: NativeCalendar = { id: 'native-calendar-1', title: 'Fixture list', writable: true, color: '0,0,255' };
const other = { id: 'native-calendar-2', title: 'Other fixture list', writable: false, color: '0,0,255' };
const eventRow = (overrides: Record<string, unknown> = {}) => ({
  uid: 'fixture-record', calendarIndex: 1, calendarTitle: calendar.title,
  title: 'Fixture event', start: `${DAY}T01:00:00.000Z`, end: `${DAY}T02:00:00.000Z`,
  allDay: false, recurring: false, ...overrides,
});
const eventResult = (events: unknown[] = [eventRow()], overrides: Record<string, unknown> = {}): NativeEventsResult => ({
  scope: 'calendar', calendars: [calendar], events, recurringCount: 0, invalidCount: 0, truncatedCount: 0, ...overrides,
} as unknown as NativeEventsResult);
const metadata = (calendars: unknown[] = [calendar, other]) => ({
  scope: 'metadata', calendars, events: [], recurringCount: 0, invalidCount: 0, truncatedCount: 0,
});
const rejects = (fn: () => unknown) => expect(fn).toThrowError(expect.objectContaining({ name: 'NativeBridgeError', code: 'native/invalid-response' }));
const reminder = { id: 'fixture-reminder', listId: 'fixture-list', title: 'Fixture reminder', completed: false };
const lists = [{ id: 'fixture-list', title: 'Fixture list', writable: true }];

/** Execute the exact JXA text against in-memory Calendar/Foundation fixture proxies, never osascript. */
function calendarFixture(rows: Record<string, unknown>[], input: { argv: readonly string[]; mismatched?: string; notDates?: boolean; title?: string; writable?: boolean }) {
  const proxy = {
    name: () => input.title ?? 'Fixture title',
    color: () => '0,0,255',
    writable: () => input.writable ?? true,
  };
  const names = ['uid', 'summary', 'startDate', 'endDate', 'alldayEvent', 'recurrence', 'location', 'description'] as const;
  const keys: Record<string, string> = { uid: 'uid', summary: 'title', startDate: 'start', endDate: 'end', alldayEvent: 'allDay', recurrence: 'repeat', location: 'loc', description: 'body' };
  const proxyEvents: Record<string, () => unknown> = {};
  for (const name of names) {
    proxyEvents[name] = () => rows.map((row, i) => {
      const v = row[keys[name]!];
      if (name === 'startDate' || name === 'endDate') return input.notDates ? v : new Date(String(v));
      if (name === 'recurrence') return v ?? [];
      return v ?? null;
    }).slice(0, input.mismatched === name ? rows.length - 1 : rows.length);
  }
  return proxyEvents;
}

type ScopedFixture = { title: string; writable?: boolean; rows?: Record<string, unknown>[] };
const validRow = { uid: 'fixture-record', title: 'Fixture title', start: `${DAY}T01:00:00.000Z`, end: `${DAY}T02:00:00.000Z`, allDay: false, repeat: [] };

describe('read-only native bridge with a fake runner', () => {
  it('maps only the requested read action to its bounded script and returns validated synthetic data', async () => {
    const runner = vi.fn(async (_script: string, args: readonly string[] = [], _options?: unknown) => JSON.stringify(args[0] === 'metadata' ? metadata() : eventResult()));
    const bridge = new NativeBridge(runner);
    expect(await bridge.executePayload({ action: 'calendars' })).toEqual(metadata());
    expect(runner.mock.calls[0]![0]).toBe(EVENTS_SCRIPT);
    expect(runner.mock.calls[0]![1]).toEqual(['metadata']);
    expect(await bridge.executePayload({ action: 'events', calendarIndex: 1 })).toEqual(eventResult());
    expect(runner.mock.calls[1]![1]).toEqual(['1']);
    runner.mockResolvedValueOnce(JSON.stringify({ lists, reminders: [reminder] }));
    expect(await bridge.executePayload({ action: 'reminders' })).toEqual({ lists, reminders: [reminder] });
    expect(runner.mock.calls[2]![0]).toBe(REMINDERS_SCRIPT);
    expect(runner.mock.calls[2]![1]).toEqual(['9000']);
    const signal = new AbortController().signal;
    await bridge.executePayload({ action: 'events', calendarIndex: 1 }, { signal });
    expect(runner.mock.calls[3]![2]).toEqual({ signal });
  });
  it('rejects non-request values before the runner and returns structured refusal for every write action', async () => {
    const runner = vi.fn(async () => JSON.stringify(eventResult()));
    const bridge = new NativeBridge(runner);
    const invalid = [{ action: 'events', calendarIndex: 0 }, { action: 'events', calendarIndex: 1.5 }, { action: 'events', calendarIndex: 1, extra: true },
      { action: 'events', calendarIndex: 10001 }, { action: 'completeReminder', id: 'fixture', completed: 'yes' }, { action: 'delete' },
      { action: 'createEvent', calendarIndex: 1, title: ' ', start: `${DAY}T01:00:00`, end: `${DAY}T02:00:00`, allDay: false },
      { action: 'updateEvent', uid: 'fixture', title: 'Fixture', start: `${DAY}T01:00:00Z`, end: `${DAY}T02:00:00Z`, allDay: false },
      { action: 'updateEvent', uid: 'fixture', title: 'Fixture', start: `${DAY}T01:00:00`, end: `${DAY}T01:00:00`, allDay: false }];
    for (const payload of invalid) {
      await expect(bridge.executePayload(payload)).rejects.toMatchObject({ name: 'NativeBridgeError', code: 'native/invalid-payload' });
    }
    const writes = [{ action: 'createEvent', calendarIndex: 1, title: 'Fixture', start: `${DAY}T01:00:00`, end: `${DAY}T02:00:00`, allDay: false },
      { action: 'updateEvent', uid: 'fixture', title: 'Fixture', start: `${DAY}T01:00:00`, end: `${DAY}T02:00:00`, allDay: false },
      { action: 'deleteEvent', uid: 'fixture' }, { action: 'completeReminder', id: 'fixture', completed: true }];
    for (const payload of writes) {
      await expect(bridge.executePayload(payload)).rejects.toMatchObject({ name: 'NativeBridgeError', code: 'native/write-disabled' });
      expect(errorEnvelope(await bridge.executePayload(payload).catch(e => e))).toMatchObject({ ok: false, error: { code: 'native/write-disabled', details: {} } });
    }
    expect(runner).not.toHaveBeenCalled();
    await expect(bridge.completeReminder('fixture', false)).rejects.toMatchObject({ code: 'native/write-disabled' });
  });
  it('rejects wrong scopes, foreign calendars, bad metadata, and empty/non-JSON or over-quota runner results', async () => {
    const runner = vi.fn(async (_script: string, _args?: readonly string[], _options?: unknown) => JSON.stringify(metadata()));
    const bridge = new NativeBridge(runner);
    await expect(bridge.readEvents(1)).rejects.toMatchObject({ code: 'native/invalid-response' });
    await expect(bridge.readEvents(0)).rejects.toMatchObject({ code: 'native/invalid-payload' });
    await expect(bridge.readEvents(Number.MAX_SAFE_INTEGER + 1)).rejects.toMatchObject({ code: 'native/invalid-payload' });
    for (const override of [{ calendars: [calendar, other] }, { calendars: [] }, { calendars: [{ ...other, id: 'native-calendar-1' }] }, { calendars: [other], events: [eventRow({ calendarIndex: 2, calendarTitle: other.title })] }]) {
      runner.mockResolvedValueOnce(JSON.stringify({ ...eventResult('events' in override && override.events ? override.events : [eventRow()], override), events: 'events' in override ? override.events : [eventRow()] }));
      await expect(bridge.readEvents(1)).rejects.toMatchObject({ code: 'native/invalid-response' });
    }
    runner.mockResolvedValueOnce(JSON.stringify(eventResult([eventRow({ calendarIndex: 2, calendarTitle: other.title })], { calendars: [calendar, other] })));
    await expect(bridge.readEvents(1)).rejects.toMatchObject({ code: 'native/invalid-response' });
    runner.mockResolvedValueOnce('');
    await expect(bridge.readCalendars()).rejects.toMatchObject({ code: 'native/invalid-response' });
    runner.mockResolvedValueOnce('{broken');
    await expect(bridge.readReminders()).rejects.toMatchObject({ code: 'native/invalid-response' });
    const failure = Object.assign(new Error('fixture process diagnostic'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' });
    runner.mockRejectedValueOnce(failure);
    try {
      await bridge.readCalendars();
      expect.unreachable('expected bounded read failure');
    } catch (error) {
      expect(error).toMatchObject({ name: 'NativeBridgeError', code: 'native/unavailable' });
      expect((error as { cause?: unknown }).cause).toBe(failure);
    }
    for (const [error, code] of [
      [{ code: 'ENOENT' }, 'native/runner-missing'], [{ code: 'ETIMEDOUT' }, 'native/timeout'], [{ killed: true }, 'native/timeout'],
      [{ stderr: 'DSH_NATIVE_TIMEOUT' }, 'native/timeout'], [{ stderr: 'DSH_CALENDAR_NOT_FOUND' }, 'native/not-found'],
      [{ stderr: 'DSH_CALENDAR_INVALID_RESPONSE' }, 'native/invalid-response'], [{ stderr: 'not authorized to send Apple events' }, 'native/permission-denied'],
      [{ stderr: 'fixture unexpected failure' }, 'native/operation-failed'],
    ] as const) {
      runner.mockRejectedValueOnce(error);
      await expect(bridge.readCalendars()).rejects.toMatchObject({ name: 'NativeBridgeError', code });
    }
  });
  it('preserves unexpected errors as unknown outcomes, never as a guessed operation code or a success', () => {
    const unexpected = new Error('fixture unexpected defect');
    const result = errorEnvelope(unexpected);
    expect(result).toMatchObject({ ok: false, error: { code: 'native/unknown-outcome', details: {} } });
    expect(result.error.message).not.toBe(unexpected.message);
    expect(errorEnvelope(new TypeError('fixture defect'))).toMatchObject({ ok: false, error: { code: 'native/unknown-outcome' } });
    expect(new NativeBridgeError('native/write-disabled', 'fixture')).toBeInstanceOf(Error);
  });
});

describe('real RPC handler contract, with an in-memory bridge', () => {
  it('registers on the official generic channel and forwards endpoint, payload and abort signal', async () => {
    type Handler = Parameters<typeof nativeRpcHandler>[0];
    let handler: ReturnType<typeof nativeRpcHandler> | undefined;
    const dispose = vi.fn(async () => {});
    const handle = vi.fn((_channel: string, h: ReturnType<typeof nativeRpcHandler>) => { handler = h; return dispose; });
    const executePayload = vi.fn(async () => metadata());
    const bridge = { executePayload };
    expect(registerNativeRpc({ connection: { rpc: { handle } } }, bridge, { minIntervalMs: 0, maxConcurrent: 4, maxConcurrentPerPeer: 2 })).toBe(dispose);
    expect(handle).toHaveBeenCalledWith(NATIVE_CHANNEL, expect.any(Function));
    const signal = new AbortController().signal;
    const payload = { action: 'calendars' };
    const owner = { id: 'owner-peer', principal: { kind: 'owner' } };
    expect(await handler!('native', payload, signal, owner)).toEqual({ ok: true, value: metadata() });
    expect(executePayload).toHaveBeenCalledWith(payload, { signal });
    expect(await handler!('unknown', payload, signal, owner)).toMatchObject({ ok: false, error: { code: 'native/not-found', details: {} } });
    expect(executePayload).toHaveBeenCalledTimes(1);
    executePayload.mockRejectedValueOnce(new NativeBridgeError('native/write-disabled', 'Fixture only'));
    expect(await handler!('native', payload, signal, owner)).toMatchObject({ ok: false, error: { code: 'native/write-disabled' } });
    await dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(handler).toBeTypeOf('function');
    void ({} as Handler);
  });

  it('rejects every action for non-owner Peers and enforces per-peer concurrency, global concurrency and rate limits', async () => {
    const signal = new AbortController().signal;
    const owner = { id: 'owner-peer', principal: { kind: 'owner' } };
    const guest = { id: 'guest-peer', principal: { kind: 'guest' } };
    const createPayload = { action: 'createEvent', calendarIndex: 1, title: 'Fixture', start: `${DAY}T01:00:00`, end: `${DAY}T02:00:00`, allDay: false };
    const executePayload = vi.fn(async () => metadata());
    const handler = nativeRpcHandler({ executePayload }, { minIntervalMs: 0, maxConcurrent: 2, maxConcurrentPerPeer: 1 });
    for (const payload of [{ action: 'calendars' }, { action: 'events', calendarIndex: 1 }, { action: 'reminders' }, createPayload]) {
      expect(await handler('native', payload, signal, guest)).toMatchObject({ ok: false, error: { code: 'native/forbidden', details: {} } });
      expect(await handler('native', payload, signal)).toMatchObject({ ok: false, error: { code: 'native/forbidden' } });
    }
    expect(executePayload).not.toHaveBeenCalled();
    let release!: () => void;
    executePayload.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(metadata()); }));
    const first = handler('native', { action: 'calendars' }, signal, owner);
    expect(await handler('native', { action: 'calendars' }, signal, owner)).toMatchObject({ ok: false, error: { code: 'native/busy' } });
    release();
    expect(await first).toMatchObject({ ok: true });
    // A per-peer rate limit rejects a second immediate request from the same owner.
    let calls = 0;
    const paced = nativeRpcHandler({ executePayload: async () => { calls++; return metadata(); } }, { minIntervalMs: 1000, maxConcurrent: 4, maxConcurrentPerPeer: 2 });
    expect(await paced('native', { action: 'calendars' }, signal, owner)).toMatchObject({ ok: true });
    expect(await paced('native', { action: 'calendars' }, signal, owner)).toMatchObject({ ok: false, error: { code: 'native/rate-limited' } });
    expect(calls).toBe(1);
  });
});

describe('normalized events contract', () => {
  it.each([[2, true], [3, true], [2, false], [3, false], [10000, true]] as const)('retains the global ordinal for a canonical scoped response at index %i (writable=%s)', (ordinal, writable) => {
    const scoped = { ...calendar, id: `native-calendar-${ordinal}`, title: `Scoped fixture ${ordinal}`, writable };
    const items = writable ? [eventRow({ calendarIndex: ordinal, calendarTitle: scoped.title })] : [];
    const value = eventResult(items, { calendars: [scoped] });
    const parsed = parseEventsResult(value) as { calendars: NativeCalendar[]; events: NativeEvent[] };
    expect(parsed).toEqual(value);
    expect(parsed.calendars[0]!.id).toBe(`native-calendar-${ordinal}`);
    expect(parsed.events.map(event => [event.calendarIndex, event.calendarTitle])).toEqual(writable ? [[ordinal, scoped.title]] : []);
    rejects(() => parseEventsResult({ ...value, scope: 'metadata', calendars: [scoped] }));
  });
  it.each([[0], [1.5], [10001], ['2'], [null], [-2], [2.1]] as const)('rejects an event with invalid or noninteger global ordinal %s in a scoped response', ordinal => {
    rejects(() => parseEventsResult(eventResult([eventRow({ calendarIndex: ordinal })], { calendars: [{ ...calendar, id: 'native-calendar-2', writable: true }] })));
    rejects(() => parseEventsResult(eventResult([eventRow({ calendarIndex: ordinal, calendarTitle: other.title })], { calendars: [other] })));
  });
  it('rejects cross-calendar events, mismatched titles, ambiguous lists and noncanonical scoped ids', () => {
    const scoped = { ...other, id: 'native-calendar-3', title: 'Scoped fixture 3', writable: true };
    const row = eventRow({ calendarIndex: 3, calendarTitle: scoped.title });
    for (const value of [eventResult([row], { calendars: [scoped, calendar] }), eventResult([], { calendars: [scoped, calendar] }),
      eventResult([row], { calendars: [scoped], extra: true }), eventResult([{ ...row, calendarIndex: 1, calendarTitle: calendar.title }], { calendars: [scoped] }),
      eventResult([{ ...row, calendarTitle: calendar.title }], { calendars: [scoped] }), [{ ...row, calendarTitle: calendar.title }],
      eventResult([], { calendars: [{ ...scoped, writable: false }], truncatedCount: 1 }), eventResult([row], { calendars: [{ ...scoped, writable: false }] }),
      ...[undefined, '', 'native-calendar-0', 'native-calendar-02', 'native-calendar-+2', 'native-calendar-2.0', 'native-calendar-x', 'native-calendar-10001', 'native-calendar-9007199254740992', 'native-calendar--2'].map(id => eventResult([], { calendars: [{ ...scoped, id }] })),
    ].filter(v => v !== undefined)) rejects(() => parseEventsResult(value));
  });
  it('accepts metadata without event payload and a read-only calendar without treating zero as empty proof', () => {
    expect(parseEventsResult(metadata())).toEqual(metadata());
    const readOnly = eventResult([], { calendars: [other] });
    expect(parseEventsResult(readOnly)).toEqual(readOnly);
    expect(parseEventsResult(eventResult()).events[0]).not.toHaveProperty('calendarTitle', other.title);
  });
  it('rejects event data attributed to an unwritable calendar, foreign or missing scope, and broken metadata invariants', () => {
    rejects(() => parseEventsResult(eventResult([eventRow()], { calendars: [other] })));
    rejects(() => parseEventsResult(eventResult([], { calendars: [other], recurringCount: 1 })));
    rejects(() => parseEventsResult(eventResult([], { calendars: [other], invalidCount: 1 })));
    rejects(() => parseEventsResult(eventResult([], { calendars: [other], truncatedCount: 1 })));
    rejects(() => parseEventsResult(eventResult([], { calendars: [] })));
    const wrongScope = eventResult([], { calendars: [other] });
    (wrongScope as { scope: string }).scope = 'metadata';
    rejects(() => parseEventsResult(wrongScope));
    rejects(() => parseEventsResult({ ...metadata(), events: [eventRow()] }));
    rejects(() => parseEventsResult({ ...metadata(), additional: true }));
    // A scoped response cannot contain the metadata for two calendars, even when the event belongs to the second.
    rejects(() => parseEventsResult(eventResult([eventRow({ calendarIndex: 2, calendarTitle: other.title })], { calendars: [calendar, other] })));
  });
  it('rejects malformed entries, unsafe counts, duplicate identity, extra fields and text past limits', () => {
    rejects(() => parseEventsResult(null));
    rejects(() => parseEventsResult([]));
    rejects(() => parseEventsResult(eventResult([eventRow(), eventRow()])));
    rejects(() => parseEventsResult(eventResult([eventRow({ uid: '' })])));
    rejects(() => parseEventsResult(eventResult([eventRow({ title: 'x'.repeat(EVENT_SOURCE_LIMITS.title + 1) })])));
    rejects(() => parseEventsResult(eventResult([eventRow({ notes: 'x'.repeat(EVENT_SOURCE_LIMITS.notes + 1) })])));
    rejects(() => parseEventsResult(eventResult([eventRow({ location: 'x'.repeat(EVENT_SOURCE_LIMITS.location + 1) })])));
    for (const override of [{ allDay: 'false' }, { recurring: 'false' }, { recurring: true }, { start: `${DAY} 01:00:00Z` }, { end: `${DAY}T02:00:00.000+00:00` },
      { end: `${DAY}T01:00:00.000Z` }, { title: 42 }, { start: '2026-02-31T01:00:00.000Z' }, { extraField: 'fixture' },
      { recurringCount: -1 }, { invalidCount: 1.5 }, { truncatedCount: 2 }, { truncatedCount: '0' }, { recurringCount: 20001 },
    ]) rejects(() => parseEventsResult(eventResult([eventRow(override)])));
    rejects(() => parseEventsResult(eventResult([Object.assign(Object.create({ inherited: true }), eventRow())])));
    rejects(() => parseEventsResult(eventResult([Object.assign(Object.create({ uid: 'fixture' }), { calendarIndex: 1 })])));
    expect(parseEventsResult(eventResult([eventRow({ title: 'x'.repeat(EVENT_SOURCE_LIMITS.title), notes: '', location: '' })])).events).toEqual([expect.not.objectContaining({ notes: expect.anything() })]);
  });
});

describe('normalized reminders contract', () => {
  it('accepts complete reminders without confusing optional fields with invalid ones', () => {
    const value = { lists, reminders: [reminder, { ...reminder, id: 'fixture-other', notes: 'Fixture note', due: `${DAY}T01:00:00.000Z`, completed: true, completedAt: `${DAY}T02:00:00.000Z`, priority: 5 }] };
    expect(parseRemindersResult(value)).toEqual(value);
    expect(parseRemindersResult({ lists: [], reminders: [] })).toEqual({ lists: [], reminders: [] });
  });
  it('rejects any invalid native reminder instead of returning partial silently', () => {
    for (const bad of [null, {}, { ...reminder, title: 42 }, { ...reminder, completed: 'false' }, { ...reminder, completedAt: 'not-a-time' }, { ...reminder, priority: -1 },
      { ...reminder, due: `${DAY}T01:00:00.000Z` }, { ...reminder, completed: true, completedAt: `${DAY}T02:00:00.000Z` }, { ...reminder, notes: 123 },
      { ...reminder, listId: 'unknown' }, { ...reminder, listId: '' }, { ...reminder, notes: 'x'.repeat(EVENT_SOURCE_LIMITS.notes + 1) }, { ...reminder, unexpected: true },
    ]) rejects(() => parseRemindersResult({ lists, reminders: [reminder, bad] }));
    rejects(() => parseRemindersResult({ lists, reminders: [reminder, reminder] }));
    rejects(() => parseRemindersResult({ lists: [{ ...lists[0], color: 1 }], reminders: [] }));
    rejects(() => parseRemindersResult({ lists: [lists[0], lists[0]], reminders: [] }));
    rejects(() => parseRemindersResult({ lists, reminders: [reminder], extra: true }));
  });
});

describe('request schema for disabled writes', () => {
  it('trims only valid write text and refuses malformed requests before any script is reached', () => {
    expect(parseRequest({ action: 'createEvent', calendarIndex: 1, title: ' Fixture ', start: `${DAY}T00:00:00`, end: '2026-06-16T00:00:00', allDay: true }))
      .toMatchObject({ title: 'Fixture', allDay: true });
    for (const value of [{ action: 'deleteEvent', uid: 'x'.repeat(513) }, { action: 'deleteEvent', uid: 'fixture', extra: 1 },
      { action: 'createEvent', calendarIndex: 1, title: 'Fixture', start: '2026-06-15', end: '2026-06-16', allDay: true },
      { action: 'updateEvent', uid: 'fixture', title: 'Fixture', start: `${DAY}T01:00:00`, end: `${DAY}T02:00:00`, allDay: 'false' },
      { action: 'calendars', extra: true }, { action: 'reminders', signal: {} },
    ]) expect(() => parseRequest(value)).toThrowError(expect.objectContaining({ code: 'native/invalid-payload' }));
  });
});

// This executes the real script only in a VM with spy fakes; it never contacts an app.
// It tests the JXA logic independently of osascript; actual AppleEvent/EventKit behavior
// requires a separately consented native probe and is not claimed by this suite.
describe('calendar JXA logic in an isolated synthetic VM', () => {
  const execute = async (calendars: ScopedFixture[], argv: readonly string[], options: { mismatched?: string; notDates?: boolean } = {}) => {
    const { runInNewContext } = await import('node:vm');
    const proxies = calendars.map(item => {
      const { title, writable, rows = [] } = item;
      return { name: () => title, color: () => '0,0,255', writable: () => writable ?? true, events: calendarFixture(rows, { argv, ...options, title, writable }) };
    });
    // The real script is evaluated against proxies returning only the synthetic values above.
    const result = runInNewContext(`${EVENTS_SCRIPT} run(JSON.parse(argv)[0])`, { ObjC: { import: () => {} }, Application: () => ({ calendars: () => proxies }), argv: JSON.stringify([argv]), Date, Number, String, Boolean, JSON, isFinite, Array, Error, RegExp }, { timeout: 1000 });
    if (typeof result !== 'string') throw new Error('Synthetic script must produce JSON text');
    return result;
  };
  const rowsFor = (ordinal: number) => [{ ...validRow, uid: `fixture-record-${ordinal}`, title: `Fixture title ${ordinal}` }];
  const vm = async () => {
    const run = (rows: Record<string, unknown>[], input: { calendars?: unknown[]; argv: readonly string[]; mismatched?: string; notDates?: boolean }): string => {
      // The fixture executes synchronously in the VM; avoid promising the result of execute.
      const { runInNewContext } = require('node:vm') as typeof import('node:vm');
      const proxy = { name: () => 'Fixture title', color: () => '0,0,255', writable: () => true, events: calendarFixture(rows, input) };
      if (Array.isArray(input.calendars)) throw new Error('Use execute for multiple explicit fixture calendars');
      const result = runInNewContext(`${EVENTS_SCRIPT} run(JSON.parse(argv)[0])`, { ObjC: { import: () => {} }, Application: () => ({ calendars: () => [proxy] }), argv: JSON.stringify([input.argv]), Date, Number, String, Boolean, JSON, isFinite, Array, Error, RegExp }, { timeout: 1000 });
      if (typeof result !== 'string') throw new Error('Synthetic script must produce JSON text');
      return result;
    };
    return { run };
  };
  const valid = { uid: 'fixture-record', title: 'Fixture title', start: `${DAY}T01:00:00.000Z`, end: `${DAY}T02:00:00.000Z`, allDay: false, repeat: [] };
  it('returns metadata only where requested, and emits normalized valid rows with counts', async () => {
    const { run } = await vm();
    expect(JSON.parse(run([valid], { argv: ['metadata'] }))).toMatchObject({ scope: 'metadata', events: [], invalidCount: 0 });
    const result = parseEventsResult(JSON.parse(run([valid], { argv: ['1'] })));
    expect(result).toMatchObject({ scope: 'calendar', recurringCount: 0, invalidCount: 0, truncatedCount: 0 });
    expect(result.events).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ calendarIndex: 1, calendarTitle: 'Fixture title', allDay: false, recurring: false });
  });
  it('rejects absent event arrays rather than turning an ambiguous native response into an empty calendar', async () => {
    const { run } = await vm();
    for (const which of ['uid', 'summary', 'startDate', 'endDate', 'alldayEvent', 'recurrence', 'location', 'description']) {
      expect(() => run([valid], { argv: ['1'], mismatched: which }), `mismatched ${which}`).toThrowError('DSH_CALENDAR_INVALID_RESPONSE');
    }
  });
  it('omits invalid dates and nonpositive intervals but counts every row; rejects invalid boolean markers', async () => {
    const { run } = await vm();
    const rows = [valid, { ...valid, uid: 'fixture-bad-start', start: 'invalid' }, { ...valid, uid: 'fixture-bad-end', end: 'invalid' },
      { ...valid, uid: 'fixture-equal', end: valid.start }, { ...valid, uid: 'fixture-backwards', end: '2026-06-15T00:00:00.000Z' }, { ...valid, uid: 'fixture-bool', allDay: 'false' }];
    const result = parseEventsResult(JSON.parse(run(rows, { argv: ['1'] })));
    expect(result.events).toHaveLength(1);
    expect(result.events[0]!.allDay).toBe(false);
    expect(result.invalidCount).toBe(5);
    expect(JSON.parse(run([{ ...valid, uid: '' }], { argv: ['1'] })).invalidCount).toBe(1);
  });
  it('counts repeating rows without returning them and truncates only long content of otherwise valid rows', async () => {
    const { run } = await vm();
    for (const repeat of [['RRULE:FIXTURE'], {}, 'daily']) {
      const result = parseEventsResult(JSON.parse(run([valid, { ...valid, uid: 'fixture-repeat', repeat }], { argv: ['1'] })));
      expect(result.recurringCount).toBe(1);
      expect(result.events).toHaveLength(1);
    }
    expect(parseEventsResult(JSON.parse(run([{ ...valid, repeat: undefined }], { argv: ['1'] }))).events).toHaveLength(1);
    const long = JSON.parse(run([{ ...valid, title: 'x'.repeat(1001) }, { ...valid, uid: 'fixture-long', loc: 'x'.repeat(10003), body: 'x'.repeat(200004) }, { ...valid, uid: 'fixture-exact', loc: 'x'.repeat(10000), body: 'x'.repeat(200000) }], { argv: ['1'] }));
    expect(long.events).toHaveLength(2);
    expect(long.invalidCount).toBe(1);
    expect(long.truncatedCount).toBe(1);
    expect(long.events.find((e: { uid: string }) => e.uid === 'fixture-long')).toMatchObject({ location: 'x'.repeat(10000), notes: 'x'.repeat(200000) });
    expect(long.recurringCount).toBe(0);
  });
  it('reports missing indices explicitly and treats unwritable calendars as metadata-only', async () => {
    const { run } = await vm();
    for (const argv of [['0'], ['2'], ['x']]) expect(() => run([valid], { argv })).toThrowError('DSH_CALENDAR_NOT_FOUND');
    const result = JSON.parse(await execute([{ title: 'Fixture title', writable: false, rows: [valid] }], ['1']));
    expect(result).toMatchObject({ scope: 'calendar', calendars: [{ writable: false }], events: [], recurringCount: 0, invalidCount: 0 });
    expect(parseEventsResult(result)).toMatchObject({ events: [] });
  });
  it.each([[2, true], [3, true], [2, false], [3, false]] as const)('scopes the producer and parser to original calendar %i with writable=%s, retaining its global identity', async (ordinal: number, writable: boolean) => {
    const all = [1, 2, 3].map(n => ({ title: `Fixture list ${n}`, writable: n === ordinal ? writable : n !== ordinal, rows: rowsFor(n) }));
    const raw = await execute(all, ['metadata']);
    const offered = parseEventsResult(JSON.parse(raw)) as { calendars: NativeCalendar[] };
    expect(offered.calendars.map(item => [item.id, item.title, item.writable])).toEqual(all.map((item, i) => [`native-calendar-${i + 1}`, item.title, item.writable]));
    const target = offered.calendars[ordinal - 1]!;
    const bridge = new NativeBridge(async (_script: string, args: readonly string[] = []) => {
      expect(args).toEqual([String(ordinal)]);
      return execute(all, args);
    });
    const scoped = await bridge.readEvents(ordinal);
    expect(scoped).toEqual({ scope: 'calendar', calendars: [target], events: writable ? [{ uid: `fixture-record-${ordinal}`, calendarIndex: ordinal, calendarTitle: target.title, title: `Fixture title ${ordinal}`, start: validRow.start, end: validRow.end, allDay: false, recurring: false }] : [], recurringCount: 0, invalidCount: 0, truncatedCount: 0 });
    expect(JSON.parse(raw)).toMatchObject({ scope: 'metadata', events: [] });
  });
  it('preserves original identity through bridge requests from one metadata snapshot even if later metadata enumeration changes', async () => {
    const before = [1, 2, 3].map(n => ({ title: `Fixture list ${n}`, writable: true, rows: rowsFor(n) }));
    const after = [before[2]!, before[0]!, before[1]!];
    const bridge = new NativeBridge(async (_script: string, args: readonly string[] = []) => execute(args[0] === 'metadata' ? before : after, args));
    const metadataNow = await bridge.readCalendars();
    expect(metadataNow.calendars.map(item => item.id)).toEqual(['native-calendar-1', 'native-calendar-2', 'native-calendar-3']);
    const selected = metadataNow.calendars[1]!;
    const scoped = await bridge.readEvents(2);
    // The script re-derives ordinals for each invocation; only matching metadata can prove this response belongs to the selection.
    expect(scoped.calendars[0]).not.toEqual(selected);
    expect(scoped.calendars[0]!.id).toBe('native-calendar-2');
  });
});

describe('reminder JXA normalization in an isolated synthetic VM', () => {
  type ReminderFixtureStore = {
    calendarsForEntityType: (type: number) => unknown;
    predicateForRemindersInCalendars: (cals: unknown) => unknown;
    fetchRemindersMatchingPredicateCompletion: (predicate: unknown, done: (items: unknown) => void) => void;
  };
  const fixtureLists = [
    { calendarIdentifier: 'fixture-list-1', title: 'Fixture list one', allowsContentModifications: true },
    { calendarIdentifier: 'fixture-list-2', title: 'Fixture list two', allowsContentModifications: false },
  ];
  /** Runs the actual script text in an in-memory VM. These proxies are not EventKit objects or live data. */
  const runReminderLogic = async (fetched: unknown, options: { lists?: unknown; deliver?: boolean; onStore?: (store: ReminderFixtureStore, predicate: unknown) => void; spinLimit?: number; status?: number; requestResult?: boolean | 'timeout'; fetchError?: unknown; argv?: readonly string[] } = {}) => {
    const { runInNewContext } = await import('node:vm');
    let reads = 0;
    const imported: string[] = [];
    const lists = 'lists' in options ? options.lists : fixtureLists;
    const store: ReminderFixtureStore & { authorizationStatusForEntityType?: (type: number) => unknown; requestFullAccessToRemindersWithCompletionHandler?: (done: (ok: unknown, err: unknown) => void) => void } = {
      calendarsForEntityType: (type: number) => {
        expect(type).toBe(1);
        return lists;
      },
      predicateForRemindersInCalendars: () => ({ fixturePredicate: true }),
      fetchRemindersMatchingPredicateCompletion: (_predicate: unknown, done: (items: unknown, err?: unknown) => void) => {
        if (options.deliver !== false) done(fetched, options.fetchError ?? null);
      },
    };
    if (options.status !== undefined) store.authorizationStatusForEntityType = () => options.status;
    if (options.requestResult !== undefined) {
      store.requestFullAccessToRemindersWithCompletionHandler = (done) => {
        if (options.requestResult !== 'timeout') done(options.requestResult, null);
      };
    }
    const spin = { currentRunLoop: { runUntilDate: () => { reads++; if (reads > (options.spinLimit ?? 1000)) throw new Error('FIXTURE_SPIN_LIMIT'); } } };
    const $ = { EKEventStore: { alloc: { init: store } }, NSDate: { dateWithTimeIntervalSinceNow: () => 0 }, NSRunLoop: spin };
    try {
      const value = runInNewContext(`${REMINDERS_SCRIPT}; run(JSON.parse(argv))`, { $, ObjC: { import: (name: string) => { imported.push(name); }, unwrap: (v: unknown) => v }, argv: JSON.stringify(options.argv ?? []), Date, String, Number, Boolean, Array, JSON }, { timeout: 1000 });
      expect(typeof value).toBe('string');
      expect(new Set(imported)).toEqual(new Set(['Foundation', 'EventKit']));
      return { ok: true as const, value: JSON.parse(value as string) as unknown, reads };
    } catch (error) { return { ok: false as const, error: (error as Error).message, reads }; }
  };

  it('preserves identity, reported completion and only the optional values the store returns', async () => {
    const rows = [
      { calendarItemIdentifier: 'fixture-reminder-1', calendar: fixtureLists[0], title: 'Fixture first', completed: false, notes: '', dueDate: null, completionDate: null, priority: 0 },
      { calendarItemIdentifier: 'fixture-reminder-2', calendar: fixtureLists[1], title: 'Fixture completed', completed: true, notes: 'Fixture note', dueDate: new Date(`${DAY}T01:00:00.000Z`), completionDate: new Date(`${DAY}T02:00:00.000Z`), priority: 5 },
      { calendarItemIdentifier: 'fixture-reminder-3', calendar: fixtureLists[0], title: '', completed: false },
    ];
    const result = await runReminderLogic(rows);
    expect(result).toEqual({ ok: true, reads: 0, value: {
      lists: fixtureLists.map(list => ({ id: list.calendarIdentifier, title: list.title, writable: list.allowsContentModifications })),
      reminders: [
        { id: 'fixture-reminder-1', listId: 'fixture-list-1', title: 'Fixture first', completed: false, priority: 0 },
        { id: 'fixture-reminder-2', listId: 'fixture-list-2', title: 'Fixture completed', completed: true, notes: 'Fixture note', due: `${DAY}T01:00:00.000Z`, completedAt: `${DAY}T02:00:00.000Z`, priority: 5 },
        { id: 'fixture-reminder-3', listId: 'fixture-list-1', title: '', completed: false },
      ],
    } });
    // The normalized output is exactly what the bridge's wire parser accepts.
    expect(parseRemindersResult(result.ok ? result.value : null)).toMatchObject({ lists: [{ id: 'fixture-list-1', writable: true }, { id: 'fixture-list-2', writable: false }] });
  });

  it('distinguishes a delivered empty reminder collection from a timeout', async () => {
    const empty = await runReminderLogic([]);
    expect(empty).toEqual({ ok: true, reads: 0, value: { lists: fixtureLists.map(list => ({ id: list.calendarIdentifier, title: list.title, writable: list.allowsContentModifications })), reminders: [] } });
    expect(await runReminderLogic([], { lists: [] })).toEqual({ ok: true, reads: 0, value: { lists: [], reminders: [] } });
    expect(await runReminderLogic([], { deliver: false })).toEqual({ ok: false, reads: 360, error: 'DSH_NATIVE_TIMEOUT' });
  });

  it('does not turn an absent or unusable fetched collection or list into empty success', async () => {
    for (const fetched of [null, undefined, {}, 'unexpected', false, 0]) {
      expect(await runReminderLogic(fetched)).toEqual({ ok: false, reads: 0, error: 'DSH_CALENDAR_INVALID_RESPONSE' });
    }
    for (const lists of [null, undefined, {}, 'unexpected', [null], [{ calendarIdentifier: '', title: 'Fixture', allowsContentModifications: true }], [{ calendarIdentifier: 'fixture-list-1', title: 42, allowsContentModifications: true }], [{ calendarIdentifier: 'fixture-list-1', title: 'Fixture', allowsContentModifications: 'yes' }]]) {
      expect(await runReminderLogic([], { lists })).toEqual({ ok: false, reads: 0, error: 'DSH_CALENDAR_INVALID_RESPONSE' });
    }
  });

  it('rejects any malformed fetched reminder instead of dropping it or guessing its fields', async () => {
    const valid = { calendarItemIdentifier: 'fixture-reminder-1', calendar: fixtureLists[0], title: 'Fixture first', completed: false };
    const badRows: unknown[] = [
      null, {}, { ...valid, calendar: null }, { ...valid, calendar: {} },
      { ...valid, calendarItemIdentifier: '' }, { ...valid, calendarItemIdentifier: 42 },
      { ...valid, title: 42 }, { ...valid, completed: 'false' }, { ...valid, completed: 0 },
      { ...valid, notes: 42 }, { ...valid, notes: 'x'.repeat(EVENT_SOURCE_LIMITS.notes + 1) },
      { ...valid, dueDate: { getTime: () => Number.NaN } }, { ...valid, completionDate: { getTime: () => Number.NaN } },
      { ...valid, priority: 'high' }, { ...valid, priority: {} },
    ];
    for (const bad of badRows) {
      expect(await runReminderLogic([valid, bad])).toEqual({ ok: false, reads: 0, error: 'DSH_CALENDAR_INVALID_RESPONSE' });
    }
    // A valid record remains visible to the script; the later wire parser, not the script, enforces duplicate identities.
    expect(await runReminderLogic([valid, { ...valid }])).toMatchObject({ ok: true });
  });

  it('requests reminder access only when authorization is undetermined and maps denied/error callbacks to permission errors', async () => {
    const valid = [{ calendarItemIdentifier: 'fixture-reminder-1', calendar: fixtureLists[0], title: 'Fixture first', completed: false }];
    expect(await runReminderLogic(valid, { status: 2 })).toEqual({ ok: false, reads: 0, error: 'DSH_NATIVE_PERMISSION_DENIED' });
    expect(await runReminderLogic(valid, { status: 0, requestResult: false })).toEqual({ ok: false, reads: 0, error: 'DSH_NATIVE_PERMISSION_DENIED' });
    const granted = await runReminderLogic(valid, { status: 0, requestResult: true });
    expect(granted).toMatchObject({ ok: true, reads: 0, value: { reminders: [{ id: 'fixture-reminder-1', completed: false }] } });
    expect(await runReminderLogic(valid, { status: 0, requestResult: 'timeout' })).toEqual({ ok: false, reads: 360, error: 'DSH_NATIVE_TIMEOUT' });
    expect(await runReminderLogic(valid, { status: 4 })).toMatchObject({ ok: true });
    expect(await runReminderLogic(null, { fetchError: new Error('not authorized to access reminders') })).toEqual({ ok: false, reads: 0, error: 'DSH_NATIVE_PERMISSION_DENIED' });
    expect(await runReminderLogic(null, { fetchError: new Error('fixture store failure') })).toEqual({ ok: false, reads: 0, error: 'DSH_CALENDAR_INVALID_RESPONSE' });
    // The subprocess deadline is passed as argv; polling stops at that bounded deadline.
    expect(await runReminderLogic([], { deliver: false, argv: ['1000'] })).toEqual({ ok: false, reads: 40, error: 'DSH_NATIVE_TIMEOUT' });
  });
});

describe('native platform, environment and bridge config boundaries', () => {
  it('leaves only the minimal osascript environment and rejects unsupported platforms with a stable code', async () => {
    const env = minimalOsascriptEnv({ PATH: '/custom/bin', HOME: '/home/fixture', USER: 'fixture', SECRET_TOKEN: 'hidden', LC_ALL: 'zh_CN', TMPDIR: '/tmp/fixture' });
    expect(env).toEqual({ PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: '/home/fixture', USER: 'fixture', TMPDIR: '/tmp/fixture', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' });
    expect(env).not.toHaveProperty('SECRET_TOKEN');
    await expect(assertNativePlatform('linux')).rejects.toMatchObject({ code: 'native/unsupported-platform' });
  });

  it('keeps the reminder spin window below the configured subprocess deadline and maps permission diagnostics', async () => {
    const runner = vi.fn(async (_script: string, _args?: readonly string[]) => JSON.stringify({ lists, reminders: [] }));
    const bridge = new NativeBridge(runner, { readTimeoutMs: 5000, reminderSpinMs: 9000, maxOutputBytes: 128 * 1024 });
    await bridge.readReminders();
    expect(runner.mock.calls[0]![1]).toEqual(['4500']);
    const tight = new NativeBridge(runner, { readTimeoutMs: 1200, reminderSpinMs: 900 });
    await tight.readReminders();
    expect(runner.mock.calls[1]![1]).toEqual(['700']);
    runner.mockRejectedValueOnce(Object.assign(new Error('fixture'), { stderr: 'DSH_NATIVE_PERMISSION_DENIED' }));
    await expect(tight.readCalendars()).rejects.toMatchObject({ code: 'native/permission-denied' });
  });
});
