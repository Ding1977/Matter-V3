import { describe, expect, it, vi } from 'vitest';
import type * as protocol from '../src/native/protocol';
import { NativeRemindersController, filterNativeReminders, reminderFailureKey } from '../src/ui/nativeReminders';
import type { NativeReminder, NativeReminderList, NativeRemindersResult } from '../src/native/protocol';
import type { NativeRpc } from '../src/ui/nativeCalendar';

// Entirely synthetic replies controlled by hand. No native runner, timer, storage or real identifiers participate.
const list = (n: number, patch: Partial<NativeReminderList> = {}): NativeReminderList => ({ id: `fixture-list-${n}`, title: `Fixture list ${n}`, writable: true, ...patch });
const reminder = (n: number, patch: Partial<NativeReminder> = {}): NativeReminder => ({ id: `fixture-reminder-${n}`, listId: 'fixture-list-1', title: `Fixture reminder ${n}`, completed: false, ...patch });
const reminders = (lists: NativeReminderList[], items: NativeReminder[]): NativeRemindersResult => ({ lists, reminders: items });
const fresh = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const ok = (value: unknown) => ({ ok: true, value: fresh(value) });
const fail = (code: string) => ({ ok: false, error: { code, message: 'Synthetic failure with private text', details: {} } });
function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function harness(fakeCall: (payload: protocol.NativeRequest, signal: AbortSignal) => Promise<unknown>) {
  const call = vi.fn((payload: protocol.NativeRequest, signal: AbortSignal) => fakeCall(payload, signal).then(reply => typeof reply === 'object' && reply !== null ? fresh(reply) : reply));
  const controller = new NativeRemindersController(call as unknown as NativeRpc);
  return { call, controller };
}

describe('native reminders: explicit reads and local filters', () => {
  it('starts idle, makes no call on construction, and sends only the read action on an explicit load', async () => {
    const pending = deferred(); const { call, controller } = harness(() => pending.promise);
    expect(controller.getSnapshot()).toEqual({ phase: 'idle', reading: false, stale: true, failure: null, snapshot: null, filter: { listId: null, status: 'all' } });
    expect(call).not.toHaveBeenCalled();
    const listener = vi.fn(); const stop = controller.subscribe(listener);
    const reading = controller.load();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'loading', reading: true, stale: true, failure: null, snapshot: null });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenLastCalledWith({ action: 'reminders' }, expect.any(AbortSignal));
    pending.resolve(ok(reminders([list(1)], [reminder(1)])));
    await reading;
    expect(controller.getSnapshot()).toEqual({ phase: 'ready', reading: false, stale: false, failure: null, snapshot: reminders([list(1)], [reminder(1)]), filter: { listId: null, status: 'all' } });
    expect(listener).toHaveBeenCalledTimes(2);
    stop(); controller.dispose();
  });

  it('accepts a real zero record reply as an empty snapshot only from a successful read', async () => {
    const { controller } = harness(async () => ok(reminders([], [])));
    expect(controller.getSnapshot().phase).toBe('idle');
    await controller.load();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', stale: false, failure: null, snapshot: { lists: [], reminders: [] } });
    controller.dispose();
  });

  it('filters by reported list and completed boolean in wire order without inferring or modifying records', async () => {
    // Deliberately contradictory dates show filtering does not compute overdue/open from them.
    const snapshot = reminders([list(1), list(2, { writable: false }), list(3, { title: '  ' })], [
      reminder(1, { completed: true }), reminder(2, { listId: 'fixture-list-2', completed: false, due: '2020-01-01T00:00:00.000Z' }),
      reminder(3, { completed: false }), reminder(4, { listId: 'fixture-list-3', completed: true, completedAt: '2025-01-01T00:00:00.000Z' }),
    ]);
    const frozen = JSON.stringify(snapshot);
    expect(filterNativeReminders(snapshot, { listId: null, status: 'all' })).toEqual(snapshot.reminders);
    expect(filterNativeReminders(snapshot, { listId: null, status: 'completed' }).map(item => item.id)).toEqual(['fixture-reminder-1', 'fixture-reminder-4']);
    expect(filterNativeReminders(snapshot, { listId: null, status: 'open' }).map(item => item.id)).toEqual(['fixture-reminder-2', 'fixture-reminder-3']);
    expect(filterNativeReminders(snapshot, { listId: 'fixture-list-2', status: 'open' }).map(item => item.id)).toEqual(['fixture-reminder-2']);
    expect(filterNativeReminders(snapshot, { listId: 'fixture-list-2', status: 'completed' })).toEqual([]);
    expect(filterNativeReminders(snapshot, { listId: 'not-in-snapshot', status: 'all' })).toEqual([]);
    expect(filterNativeReminders(snapshot, { listId: 'constructor', status: 'all' })).toEqual([]);
    expect(JSON.stringify(snapshot)).toBe(frozen);
  });

  it('retains optional wire fields verbatim, never invents absent due/completion dates or priority', async () => {
    const first = reminder(1); const second = reminder(2, { title: '  ', notes: 'first line\nsecond line', due: '2026-06-15T01:00:00.000Z', completed: true, completedAt: '2026-06-15T02:00:00.000Z', priority: 0 });
    const { controller } = harness(async () => ok(reminders([list(1)], [first, second])));
    await controller.load();
    const items = controller.getSnapshot().snapshot!.reminders;
    expect(items).toEqual([{ id: 'fixture-reminder-1', listId: 'fixture-list-1', title: 'Fixture reminder 1', completed: false }, second]);
    expect(items[0]).not.toHaveProperty('due'); expect(items[0]).not.toHaveProperty('completedAt'); expect(items[0]).not.toHaveProperty('priority'); expect(items[0]).not.toHaveProperty('notes');
    controller.dispose();
  });

  it('sets valid list and status filters locally without requests and clears both together', async () => {
    const { controller, call } = harness(async () => ok(reminders([list(1), list(2)], [reminder(1)])));
    await controller.load();
    const listener = vi.fn(); controller.subscribe(listener);
    controller.setListFilter('fixture-list-2'); controller.setStatusFilter('completed');
    expect(controller.getSnapshot().filter).toEqual({ listId: 'fixture-list-2', status: 'completed' });
    controller.clearFilters();
    expect(controller.getSnapshot().filter).toEqual({ listId: null, status: 'all' });
    listener.mockClear(); call.mockClear();
    controller.setListFilter('fixture-list-2');
    expect(controller.getSnapshot().filter).toEqual({ listId: 'fixture-list-2', status: 'all' });
    controller.setStatusFilter('open');
    expect(controller.getSnapshot().filter).toEqual({ listId: 'fixture-list-2', status: 'open' });
    expect(filterNativeReminders(controller.getSnapshot().snapshot!, controller.getSnapshot().filter)).toEqual([]);
    const calls = listener.mock.calls.length;
    controller.setStatusFilter('open'); controller.setListFilter('unknown'); controller.setStatusFilter('bogus' as never);
    expect(listener).toHaveBeenCalledTimes(calls);
    controller.clearFilters();
    expect(controller.getSnapshot().filter).toEqual({ listId: null, status: 'all' });
    expect(call).not.toHaveBeenCalled();
    expect(controller.getSnapshot().snapshot?.reminders).toHaveLength(1);
    controller.dispose();
  });
});

describe('native reminders: failed, stale and cancelled reads', () => {
  it.each([
    ['native/timeout', 'native.reminderTimeout'], ['native/permission-denied', 'native.permission'],
    ['native/unsupported-platform', 'native.reminderUnavailable'],
    ['native/not-found', 'native.failed'], ['native/invalid-response', 'native.reminderInvalid'], ['native/transport-failed', 'native.transport'],
    ['native/cancelled', 'native.cancelled'], ['native/unknown-outcome', 'native.failed'], ['native/custom-failure', 'native.failed'],
  ])('maps %s to a localized reminder-safe failure, never a zero result', async (code, key) => {
    const { controller } = harness(async () => fail(code));
    await controller.load();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'failed', reading: false, stale: true, snapshot: null, failure: key });
    expect(reminderFailureKey(code)).toBe(key);
    controller.dispose();
  });

  it('maps thrown transport, malformed envelopes and parser failures without native data in failure text', async () => {
    const malformed: unknown[] = [undefined, null, {}, { ok: 'true' }, { ok: false }, { ok: false, error: { code: 7, message: 'fixture' } }, { ok: true, value: { lists: [], reminders: [{ id: 'fixture', title: 'x' }] } },];
    for (const reply of malformed) {
      const { controller } = harness(async () => reply);
      await controller.load();
      // A hand-built {ok:true} wrapper is still not the public call contract; direct decoder tests cover that shape.
      // Malformed raw envelopes are invalid responses, not native failures whose text can reach the UI.
      expect(controller.getSnapshot()).toMatchObject({ phase: 'failed', snapshot: null, stale: true, reading: false, failure: 'native.reminderInvalid' });
      controller.dispose();
    }
    const { controller } = harness(async () => { throw new Error('Synthetic private transport detail'); });
    await controller.load();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'failed', snapshot: null, stale: true, reading: false, failure: 'native.transport' });
    expect(JSON.stringify(controller.getSnapshot())).not.toContain('Synthetic private transport detail');
    controller.dispose(); controller.dispose();
    await expect(controller.load()).resolves.toBeUndefined();
  });

  it('keeps an accepted snapshot only as unconfirmed when refresh fails, and clears the failure on retry', async () => {
    let reads = 0; const pending = deferred(); const { controller, call } = harness(() => ++reads === 1 ? Promise.resolve(ok(reminders([list(1)], [reminder(1)]))) : pending.promise);
    await controller.load();
    controller.setListFilter('fixture-list-1');
    const refresh = controller.load();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', reading: true, stale: true, failure: null, snapshot: { lists: [list(1)], reminders: [reminder(1)] } });
    pending.resolve(fail('native/timeout')); await refresh;
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', reading: false, stale: true, failure: 'native.reminderTimeout', snapshot: { lists: [list(1)], reminders: [reminder(1)] }, filter: { listId: 'fixture-list-1', status: 'all' } });
    call.mockClear(); controller.retry();
    expect(controller.getSnapshot()).toMatchObject({ reading: true, stale: true, failure: null });
    expect(call).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().snapshot?.reminders).toEqual([reminder(1)]);
    controller.dispose();
  });

  it('clears a selected list missing from a newly accepted reply while keeping the status filter', async () => {
    let reads = 0;
    const { controller } = harness(async () => ++reads === 1 ? ok(reminders([list(1), list(2)], [reminder(2)])) : ok(reminders([list(1)], [reminder(1)])));
    await controller.load(); controller.setListFilter('fixture-list-2'); controller.setStatusFilter('open');
    await controller.load();
    expect(controller.getSnapshot().filter).toEqual({ listId: null, status: 'open' });
    expect(controller.getSnapshot().snapshot).toEqual(reminders([list(1)], [reminder(1)]));
    controller.dispose();
  });

  it('keeps an earlier snapshot unconfirmed if a later invalid reply arrives, never using it as success', async () => {
    let reads = 0;
    const { controller } = harness(async () => ++reads === 1 ? ok(reminders([list(1)], [reminder(1)])) : { ok: true, value: { lists: 'bad' } });
    await controller.load();
    await controller.load();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', stale: true, failure: 'native.reminderInvalid', snapshot: { reminders: [reminder(1)] } });
    controller.dispose();
  });
});

describe('native reminders: ownership and cleanup', () => {
  it('supersedes an older read, aborts its signal, and accepts only the latest valid reply', async () => {
    const one = deferred(); const two = deferred(); const signals: AbortSignal[] = [];
    const { controller, call } = harness((_payload, signal) => { signals.push(signal); return signals.length === 1 ? one.promise : two.promise; });
    const first = controller.load(); const second = controller.load();
    expect(signals).toHaveLength(2);
    expect(signals[0]!.aborted).toBe(true); expect(signals[1]!.aborted).toBe(false);
    expect(call.mock.calls.map(([payload]) => payload)).toEqual([{ action: 'reminders' }, { action: 'reminders' }]);
    two.resolve(ok(reminders([list(2)], [reminder(2, { listId: 'fixture-list-2' })]))); await second;
    expect(controller.getSnapshot().snapshot?.reminders).toEqual([reminder(2, { listId: 'fixture-list-2' })]);
    expect(controller.getSnapshot().stale).toBe(false);
    one.resolve(ok(reminders([list(1)], [reminder(1)]))); await first;
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', stale: false, reading: false, failure: null, snapshot: { reminders: [reminder(2, { listId: 'fixture-list-2' })] } });
    controller.dispose();
  });

  it('lets filters be chosen while reading and keeps a cancelled first read unconfirmed without later acceptance', async () => {
    const first = deferred(); let reads = 0;
    const { controller, call } = harness(() => ++reads === 1 ? first.promise : Promise.resolve(ok(reminders([list(1), list(2)], [reminder(1)]))));
    const reading = controller.load();
    controller.setStatusFilter('open'); controller.setListFilter('fixture-list-1');
    expect(controller.getSnapshot()).toMatchObject({ reading: true, stale: true, filter: { listId: null, status: 'open' } });
    controller.cancel();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'failed', reading: false, stale: true, snapshot: null, failure: 'native.cancelled', filter: { listId: null, status: 'open' } });
    first.resolve(ok(reminders([list(1)], [reminder(1)]))); await reading;
    expect(controller.getSnapshot().snapshot).toBeNull();
    call.mockClear(); controller.retry(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(call).toHaveBeenCalledWith({ action: 'reminders' }, expect.any(AbortSignal));
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', stale: false, failure: null, filter: { listId: null, status: 'open' } });
    controller.dispose();
  });

  it('keeps an accepted snapshot visible as unconfirmed after cancelling a refresh and ignores its late success', async () => {
    const pending = deferred(); let reads = 0;
    const { controller } = harness(() => ++reads === 1 ? Promise.resolve(ok(reminders([list(1)], [reminder(1)]))) : pending.promise);
    await controller.load();
    const refresh = controller.load();
    controller.cancel(); controller.cancel();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'ready', reading: false, stale: true, failure: 'native.cancelled', snapshot: { reminders: [reminder(1)] } });
    pending.resolve(ok(reminders([], []))); await refresh;
    expect(controller.getSnapshot().snapshot?.reminders).toEqual([reminder(1)]);
    controller.dispose();
  });

  it('ignores delayed success, failure and transport rejection after dispose and aborts the outstanding read', async () => {
    for (const outcome of ['success', 'error', 'throw'] as const) {
      const pending = deferred(); const { controller, call } = harness(() => pending.promise);
      const listener = vi.fn(); controller.subscribe(listener);
      const reading = controller.load(); listener.mockClear();
      const signal = call.mock.calls[0]![1] as AbortSignal;
      controller.dispose();
      expect(signal.aborted).toBe(true);
      if (outcome === 'throw') pending.resolve(Promise.reject(new Error('Synthetic late rejection')) as never);
      else pending.resolve(outcome === 'success' ? ok(reminders([list(1)], [reminder(1)])) : fail('native/timeout'));
      await expect(reading).resolves.toBeUndefined();
      expect(listener).not.toHaveBeenCalled();
      expect(controller.getSnapshot()).toMatchObject({ phase: 'loading', reading: true, snapshot: null });
        controller.cancel(); controller.retry();
      expect(call).toHaveBeenCalledTimes(1);
      expect(controller.getSnapshot().filter).toEqual({ listId: null, status: 'all' });
    }
  });

  it('unsubscribes without cancelling and turns a dropped signal into cancellation even if the promise resolves', async () => {
    const pending = deferred(); const { controller } = harness(() => pending.promise);
    const listener = vi.fn(); const stop = controller.subscribe(listener);
    const reading = controller.load(); stop(); listener.mockClear();
    controller.cancel(); pending.resolve(ok(reminders([list(1)], [reminder(1)]))); await reading;
    expect(listener).not.toHaveBeenCalled();
    expect(controller.getSnapshot()).toMatchObject({ phase: 'failed', snapshot: null, stale: true, reading: false, failure: 'native.cancelled' });
    controller.dispose();
  });
});
