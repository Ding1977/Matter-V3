import { describe, expect, it, vi } from 'vitest';
import * as protocol from '../src/native/protocol';
import { NativeCalendarController, decodeNative, isConfirmedNativeRead, type NativeRpc } from '../src/ui/nativeCalendar';
import type { NativeCalendar, NativeEvent } from '../src/native/protocol';

// Fully synthetic values only. No native calls or timers: all concurrency is controlled by hand.
const DAY = '2026-06-15';
const calendar = (n: number, writable = true): NativeCalendar => ({ id: `native-calendar-${n}`, title: `Fixture ${n}`, writable, color: '0,0,255' });
const metadata = (calendars: NativeCalendar[] = [calendar(1), calendar(2, false)]) => ({ scope: 'metadata', calendars, events: [], recurringCount: 0, invalidCount: 0, truncatedCount: 0 });
const event = (uid = 'fixture-record'): NativeEvent => ({ uid, calendarIndex: 1, calendarTitle: 'Fixture 1', title: 'Fixture title', start: `${DAY}T01:00:00.000Z`, end: `${DAY}T02:00:00.000Z`, allDay: false, recurring: false });
const events = (items: NativeEvent[] = [event()], patch: Record<string, unknown> = {}) => ({ scope: 'calendar', calendars: patch.calendars ?? (items[0] ? [{ ...calendar(items[0].calendarIndex), title: items[0].calendarTitle }] : [calendar(1)]), events: items, recurringCount: 0, invalidCount: 0, truncatedCount: 0, ...patch });

function harness(fakeCall: NativeRpc) {
  const call = vi.fn((payload: protocol.NativeRequest, signal: AbortSignal) => fakeCall(payload, signal).then(reply => fresh(reply)));
  const controller = new NativeCalendarController(call, ((key: string) => key) as never);
  return { call, controller };
}
function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
// Fresh response objects mirror independently decoded wire replies.
const fresh = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

describe('native wire decoding', () => {
  it('accepts only own success value and complete error envelopes', () => {
    expect(decodeNative({ ok: true, value: 3 })).toEqual({ ok: true, value: 3 });
    expect(decodeNative({ ok: false, error: { code: 'native/timeout', message: 'Fixture failure', details: {} } })).toEqual({ ok: false, code: 'native/timeout' });
    for (const bad of [null, [], {}, Object.create({ ok: true, value: 1 }), { ok: 1, value: 0 }, { ok: true }, { ok: false }, { ok: false, error: null }, { ok: false, error: { code: 3, message: 'x' } }, { ok: false, error: { code: 'x', message: 'x', details: [] } }]) {
      expect(decodeNative(bad)).toEqual({ ok: false, code: 'invalid-response' });
    }
  });
});

describe('native controller metadata lifecycle', () => {
  it('renders loading without confirmed empty and reads only calendars first', async () => {
    const pending = deferred(); const { controller, call } = harness(() => pending.promise);
    const listener = vi.fn(); const stop = controller.subscribe(listener);
    expect(controller.getSnapshot()).toMatchObject({ phase: 'loading', calendars: [], events: [], stale: true, reading: false, failure: null });
    const load = controller.load();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'loading', reading: true, stale: true });
    expect(call).toHaveBeenCalledWith({ action: 'calendars' }, expect.any(AbortSignal));
    pending.resolve({ ok: true, value: fresh(metadata()) });
    await load;
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', selected: null, events: [], stale: true, reading: false, failure: null });
    expect(listener).toHaveBeenCalledTimes(2);
    stop(); controller.dispose();
  });
  it('keeps a metadata-only read-only calendar unsearched and never confirms its zero counters as empty', async () => {
    const { controller, call } = harness(async payload => payload.action === 'calendars' ? { ok: true, value: fresh(metadata()) } : { ok: true, value: fresh(events([], { calendars: [calendar(2, false)] })) });
    await controller.load();
    await controller.select('native-calendar-2');
    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenLastCalledWith({ action: 'events', calendarIndex: 2 }, expect.any(AbortSignal));
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-2', reading: false, unsearched: true, stale: true, events: [], partial: null, failure: null });
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(false);
    controller.dispose();
  });
  it('does not convert timeout, permission, not found, unsupported or malformed metadata into an empty success', async () => {
    for (const code of ['native/timeout', 'native/permission-denied', 'native/not-found', 'native/unsupported-platform', 'native/invalid-response', 'native/transport-failed', 'native/write-disabled', 'native/unknown-outcome', 'native/not-this-contract']) {
      const { controller } = harness(async () => ({ ok: false, error: { code, message: 'fixture', details: {} } }));
      await controller.load();
      expect(controller.getSnapshot()).toMatchObject({ phase: 'failed', calendars: [], events: [], stale: true, reading: false });
      expect(controller.getSnapshot().failure).toBe({ 'native/not-found': 'native.notFound', 'native/invalid-response': 'native.invalid', 'native/timeout': 'native.timeout', 'native/permission-denied': 'native.permission', 'native/unsupported-platform': 'native.unavailable', 'native/transport-failed': 'native.transport' }[code] ?? 'native.failed');
      controller.dispose();
    }
  });
  it('rejects nonmetadata, inherited values, invalid counters, and thrown transport errors', async () => {
    for (const reply of [{ ok: true, value: events() }, { ok: true, value: metadata([{ ...calendar(1), extra: true } as unknown as NativeCalendar]) }, { ok: true, value: { ...metadata(), invalidCount: 1 } }, { value: fresh(metadata()) }, undefined]) {
      const { controller } = harness(async () => reply);
      await controller.load();
      expect(controller.getSnapshot()).toMatchObject({ phase: 'failed', stale: true, events: [], reading: false });
      controller.dispose();
    }
    const { controller } = harness(async () => { throw new Error('fixture socket loss'); });
    await controller.load();
    expect(controller.getSnapshot().failure).toBe('native.transport');
    expect(controller.getSnapshot().calendars).toEqual([]);
    controller.dispose();
  });
  it('marks retained metadata stale when a later refresh fails or returns invalid data', async () => {
    const pending = deferred<unknown>(); let reads = 0;
    const { controller } = harness(() => ++reads === 1 ? Promise.resolve({ ok: true, value: fresh(metadata()) }) : pending.promise);
    await controller.load();
    const refresh = controller.load();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', reading: true, stale: true });
    pending.resolve({ ok: false, error: { code: 'native/timeout', message: 'fixture', details: {} } });
    await refresh;
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', reading: false, stale: true, failure: 'native.timeout' });
    expect(controller.getSnapshot().calendars).toHaveLength(2);
    controller.dispose();
  });
});

describe('native controller calendar reads, invalidation and races', () => {
  async function ready(call: (payload: protocol.NativeRequest, signal: AbortSignal) => Promise<unknown>) {
    const h = harness(call);
    await h.controller.load();
    expect(h.controller.getSnapshot().phase).toBe('ready');
    return h;
  }
  it('reports counts for partial reads and never adds unrequested data', async () => {
    const { controller } = await ready(async payload => payload.action === 'calendars' ? { ok: true, value: fresh(metadata([calendar(1)])) } : { ok: true, value: events([event()], { recurringCount: 4, invalidCount: 2, truncatedCount: 1 }) });
    await controller.select('native-calendar-1');
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-1', reading: false, stale: false, failure: null, partial: { recurringCount: 4, invalidCount: 2, truncatedCount: 1 } });
    expect(controller.getSnapshot().events).toEqual([event()]);
    controller.dispose();
  });
  it('keeps a previous same-calendar snapshot only as stale when refresh fails; retry is explicit', async () => {
    let fail = false; const pending = deferred<unknown>();
    const { controller, call } = await ready(async payload => {
      if (payload.action === 'calendars') return { ok: true, value: fresh(metadata([calendar(1)])) };
      if (fail) return await pending.promise;
      return { ok: true, value: events() };
    });
    await controller.select('native-calendar-1');
    expect(controller.getSnapshot()).toMatchObject({ events: [event()], stale: false });
    fail = true;
    const retry = controller.select('native-calendar-1');
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-1', reading: true, stale: true, events: [event()] });
    pending.resolve({ ok: false, error: { code: 'native/timeout', message: 'fixture', details: {} } });
    await retry;
    expect(controller.getSnapshot()).toMatchObject({ reading: false, stale: true, failure: 'native.timeout', events: [event()] });
    expect(call).toHaveBeenCalledTimes(3);
    controller.retry();
    expect(call).toHaveBeenCalledTimes(4);
    controller.dispose();
  });
  it('does not relabel old events when another calendar starts loading or fails', async () => {
    const second = deferred<unknown>();
    const { controller } = await ready(async payload => payload.action === 'calendars' ? { ok: true, value: fresh(metadata()) } : payload.action === 'events' && payload.calendarIndex === 1 ? { ok: true, value: events() } : second.promise);
    await controller.select('native-calendar-1');
    const loading = controller.select('native-calendar-2');
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-2', reading: true, stale: true, events: [], partial: null });
    second.resolve({ ok: false, error: { code: 'native/not-found', message: 'fixture', details: {} } });
    await loading;
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-2', reading: false, stale: true, failure: 'native.notFound', events: [], partial: null });
    controller.dispose();
  });
  it('rejects a wrong calendar, altered metadata, duplicate identities, partial metadata and invalid counter payloads', async () => {
    for (const value of [events([], { calendars: [calendar(2, false)] }), events([], { calendars: [calendar(1), calendar(2, false)] }), events([event(), event()]), events([event()], { invalidCount: 20001 }),
      events([event()], { calendars: [{ ...calendar(1), writable: false }] }), metadata(), { scope: 'calendar', calendars: [], events: [], recurringCount: 0, invalidCount: 0, truncatedCount: 0 }]) {
      const { controller } = await ready(async payload => payload.action === 'calendars' ? { ok: true, value: fresh(metadata([calendar(1)])) } : { ok: true, value: value });
      await controller.select('native-calendar-1');
      expect(controller.getSnapshot()).toMatchObject({ reading: false, stale: true, failure: 'native.invalid', events: [], partial: null });
      controller.dispose();
    }
  });
  it('ignores obsolete success and failure after a newer selection starts', async () => {
    const first = deferred<unknown>(); const second = deferred<unknown>();
    const { controller } = await ready(async payload => payload.action === 'calendars' ? { ok: true, value: fresh(metadata()) } : payload.action === 'events' && payload.calendarIndex === 1 ? first.promise : second.promise);
    const one = controller.select('native-calendar-1');
    const two = controller.select('native-calendar-2');
    expect(first.promise).toBeDefined();
    second.resolve({ ok: true, value: fresh(events([], { calendars: [calendar(2, false)] })) });
    await two;
    first.resolve({ ok: true, value: events() });
    await one;
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-2', stale: true, unsearched: true, failure: null, reading: false, events: [], partial: null });
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(false);
    controller.dispose();
  });
  it('does not allow a stale failure to overwrite the current confirmed selection', async () => {
    const first = deferred<unknown>();
    const { controller } = await ready(async payload => payload.action === 'calendars' ? { ok: true, value: fresh(metadata([calendar(1), calendar(2)])) } : payload.action === 'events' && payload.calendarIndex === 1 ? first.promise : { ok: true, value: fresh(events([], { calendars: [calendar(2)] })) });
    const one = controller.select('native-calendar-1');
    await controller.select('native-calendar-2');
    first.reject(new Error('fixture late failure'));
    await one;
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-2', stale: false, unsearched: false, reading: false, failure: null, events: [] });
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(true);
    controller.dispose();
  });
  it('confirms only a complete snapshot for the current writable selection and rejects unsearched, partial or retained reads', async () => {
    const { controller } = await ready(async payload => payload.action === 'calendars' ? { ok: true, value: fresh(metadata()) } : { ok: true, value: fresh(events()) });
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(false);
    await controller.select('native-calendar-1');
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(true);
    expect(isConfirmedNativeRead({ ...controller.getSnapshot(), reading: true })).toBe(false);
    expect(isConfirmedNativeRead({ ...controller.getSnapshot(), selected: 'native-calendar-2' })).toBe(false);
    await controller.select('native-calendar-2');
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(false);
    await controller.select('native-calendar-1');
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(true);
    controller.dispose();
  });
  it('cancel aborts the signal and ignores a later resolution; retrying reads again in full', async () => {
    const pending = deferred<unknown>(); let signal: AbortSignal | null = null;
    const { controller, call } = await ready(async (payload, s) => {
      if (payload.action === 'calendars') return { ok: true, value: fresh(metadata([calendar(1)])) };
      if (!signal) { signal = s; return pending.promise; }
      return { ok: true, value: events([], { invalidCount: 1 }) };
    });
    const read = controller.select('native-calendar-1');
    controller.cancel();
    expect(signal!.aborted).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-1', reading: false, stale: true, failure: 'native.cancelled', events: [] });
    const count = call.mock.calls.length;
    pending.resolve({ ok: true, value: events() });
    await read;
    expect(controller.getSnapshot()).toMatchObject({ reading: false, stale: true, failure: 'native.cancelled', events: [] });
    expect(call).toHaveBeenCalledTimes(count);
    controller.cancel(); // no-op once not reading
    controller.retry();
    await flush();
    expect(call).toHaveBeenCalledTimes(count + 1);
    expect(controller.getSnapshot()).toMatchObject({ reading: false, stale: false, failure: null, partial: { invalidCount: 1 } });
    controller.dispose();
  });
  it('distinguishes caller abort from a transport rejection that did not follow abort', async () => {
    const pending = deferred<unknown>(); let signal!: AbortSignal;
    const { controller } = await ready(async (payload, s) => { if (payload.action === 'calendars') return { ok: true, value: fresh(metadata([calendar(1)])) }; signal = s; return pending.promise; });
    const first = controller.select('native-calendar-1');
    controller.cancel();
    pending.reject(new Error('fixture aborted socket'));
    await first;
    expect(controller.getSnapshot().failure).toBe('native.cancelled');
    const rejected = harness(async (p) => p.action === 'calendars' ? { ok: true, value: fresh(metadata([calendar(1)])) } : Promise.reject(new Error('fixture offline')));
    await rejected.controller.load();
    await rejected.controller.select('native-calendar-1');
    expect(rejected.controller.getSnapshot()).toMatchObject({ reading: false, stale: true, failure: 'native.transport' });
    expect(signal.aborted).toBe(true);
    rejected.controller.dispose(); controller.dispose();
  });
  it('disposal aborts active work and emits no subsequent state to listeners', async () => {
    const pending = deferred<unknown>(); let signal!: AbortSignal;
    const { controller, call } = await ready(async (payload, s) => { if (payload.action === 'calendars') return { ok: true, value: fresh(metadata([calendar(1)])) }; signal = s; return pending.promise; });
    const listener = vi.fn(); controller.subscribe(listener);
    const read = controller.select('native-calendar-1'); listener.mockClear();
    const before = controller.getSnapshot();
    controller.dispose();
    expect(signal.aborted).toBe(true);
    pending.resolve({ ok: true, value: events() });
    await read;
    expect(listener).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toBe(before);
    await controller.load(); controller.cancel(); controller.retry(); await controller.select('native-calendar-1');
    expect(call).toHaveBeenCalledTimes(2);
    expect(listener).not.toHaveBeenCalled();
  });
  it('ignores unknown calendar ids and keeps metadata when selecting with no prior read', async () => {
    const { controller, call } = harness(async () => ({ ok: true, value: fresh(metadata()) }));
    await controller.select('not-a-native-id');
    expect(call).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'loading', reading: false, events: [], stale: true });
    controller.dispose();
  });
});

describe('native controller non-first calendar lifecycle', () => {
  it.each([[2, true], [3, true], [2, false], [3, false]] as const)('reads original calendar %i (writable=%s) using its canonical identity, no synthetic reindexing', async (ordinal, writable) => {
    const offered = [calendar(1, true), calendar(2, true), calendar(3, true)].map((item, i) => ({ ...item, writable: i === ordinal - 1 ? writable : i !== ordinal - 1 }));
    const chosen = { ...calendar(ordinal, writable), title: `Fixture ${ordinal}` };
    const row: NativeEvent = { ...event(`fixture-record-${ordinal}`), calendarIndex: ordinal, calendarTitle: chosen.title, title: `Fixture event ${ordinal}` };
    const { controller, call } = harness(async payload => ({ ok: true, value: fresh(payload.action === 'calendars' ? metadata(offered) : events(writable ? [row] : [], { calendars: [chosen] })) }));
    await controller.load();
    await controller.select(chosen.id);
    const expected = { selected: chosen.id, events: writable ? [row] : [], reading: false, stale: !writable, failure: null };
    expect(controller.getSnapshot()).toMatchObject(expected);
    expect(controller.getSnapshot().calendars).toEqual(offered);
    expect(call).toHaveBeenCalledTimes(2);
    expect(call).toHaveBeenLastCalledWith({ action: 'events', calendarIndex: ordinal }, expect.any(AbortSignal));
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(writable);
    controller.dispose();
  });
  it.each(['wrong-index', 'wrong-title', 'wrong-id', 'extra-calendar', 'mismatched-writable'] as const)('rejects %s replies without relabelling retained data', async (reason) => {
    const offered = [calendar(1, true), calendar(2, true), calendar(3, true)];
    const first = events([event()], { calendars: [offered[0]!] });
    const chosen = { ...calendar(2, true), title: 'Fixture 2' };
    const valid = events([{ ...event('fixture-record-2'), calendarIndex: 2, calendarTitle: chosen.title, title: 'Fixture event 2' }], { calendars: [chosen] });
    const bad = reason === 'wrong-index' ? events([{ ...valid.events[0]!, calendarIndex: 3 }], { calendars: [chosen] })
      : reason === 'wrong-title' ? events([{ ...valid.events[0]!, calendarTitle: 'Fixture 1' }], { calendars: [chosen] })
        : reason === 'wrong-id' ? events(valid.events, { calendars: [{ ...chosen, id: 'native-calendar-1' }] })
          : reason === 'extra-calendar' ? events(valid.events, { calendars: [chosen, offered[0]!] })
            : events([], { calendars: [{ ...chosen, writable: false }] });
    const { controller, call } = harness(async payload => ({ ok: true, value: fresh(payload.action === 'calendars' ? metadata(offered) : payload.action === 'events' && payload.calendarIndex === 1 ? first : bad) }));
    await controller.load();
    await controller.select('native-calendar-1');
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-1', stale: false, failure: null });
    const retained = controller.getSnapshot().events;
    await controller.select('native-calendar-2');
    expect(controller.getSnapshot()).toMatchObject({ selected: 'native-calendar-2', events: [], failure: 'native.invalid', reading: false, stale: true, unsearched: false });
    expect(isConfirmedNativeRead(controller.getSnapshot())).toBe(false);
    expect(call).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().events).not.toBe(retained);
    controller.dispose();
  });
});
