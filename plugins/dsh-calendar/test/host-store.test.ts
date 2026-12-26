import { describe, expect, it, vi } from 'vitest';
import { serializeStore, type EventStoreV1 } from '../src/domain/eventStore';
import { LAYOUT_STORAGE_KEY } from '../src/domain/layoutStore';
import { EVENT_STORE_KEY } from '../src/domain/types';
import {
  connectionStoreRpc, decodeStoreResponse, loadHostLayout, RemoteCalendarRepository, saveHostLayout,
  type LegacyStorage,
} from '../src/ui/hostStore';
import { createFakeHostStore } from './support/fakeHostStore';
import { STORE_CHANNEL, STORE_ENDPOINT } from '../src/domain/storageProtocol';

const NOW = new Date(2026, 11, 25, 10, 0, 0);
const clock = () => new Date(NOW);
const welcome = { focusTitle: 'Focus', focusNotes: 'Sample', reviewTitle: 'Review', reviewLocation: 'Room', reviewNotes: 'Notes', breakTitle: 'Clear day' };
const legacyEvents: EventStoreV1 = { version: 1, seeded: true, events: [{
  id: 'legacy-event', title: 'Legacy event', start: '2026-12-25T11:00:00', end: '2026-12-25T12:00:00', allDay: false, color: 'cobalt',
  createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
}] };
const legacyLayout = { leftOpen: false, rightOpen: true, rightWidth: 480, activeTabId: 'agenda', split: false, splitRatio: 0.5, fullscreen: false };

function legacy(initial: Record<string, string>) {
  const map = new Map(Object.entries(initial));
  const removed: string[] = [];
  const storage: LegacyStorage = {
    getItem: (key) => map.get(key) ?? null,
    removeItem: (key) => { removed.push(key); map.delete(key); },
  };
  return { storage, map, removed };
}

function fakeRpc(store = createFakeHostStore()) {
  const handle = store.route();
  return { store, rpc: () => connectionStoreRpc(handle) };
}

describe('browser Host-storage adapter', () => {
  it('decodes only the bounded envelope shapes and preserves the rpc receiver', async () => {
    expect(decodeStoreResponse(null)).toBeNull();
    expect(decodeStoreResponse({ ok: true, value: { kind: 'unknown' } })).toBeNull();
    expect(decodeStoreResponse({ ok: false, error: { code: 'store/invalid' } })).toBeNull();
    let received: unknown[] = [];
    const handle = { rpc: { async call(this: unknown, ...args: unknown[]) { received = [this, ...args]; return { ok: true, value: { kind: 'saved' } }; } } };
    const rpc = connectionStoreRpc(handle)!;
    const control = new AbortController();
    expect(await rpc({ op: 'saveEvents', store: legacyEvents }, control.signal)).toEqual({ ok: true, value: { kind: 'saved' } });
    expect(received).toEqual([handle.rpc, STORE_CHANNEL, STORE_ENDPOINT, { op: 'saveEvents', store: legacyEvents }, control.signal]);
    for (const bad of [undefined, null, {}, { rpc: {} }, { rpc: { call: 1 } }]) expect(connectionStoreRpc(bad)).toBeNull();
  });

  it('reports unavailable without a connection, validates Host replies and protects returned data', async () => {
    const repo = new RemoteCalendarRepository(() => null, { legacy: null, clock, welcome });
    expect(await repo.load()).toEqual({ ok: false, reason: 'unavailable' });
    expect(await repo.save(legacyEvents)).toEqual({ ok: false, reason: 'storage' });

    const corruptReply = new RemoteCalendarRepository(() => async () => ({ ok: true, value: { kind: 'events', result: { status: 'ok', store: { version: 1, seeded: true, events: [{ bad: true }] } } } }), { legacy: null });
    expect(await corruptReply.load()).toEqual({ ok: false, reason: 'corrupt' });
    const transport = new RemoteCalendarRepository(() => async () => { throw new Error('fixture transport'); }, { legacy: null });
    expect(await transport.load()).toEqual({ ok: false, reason: 'unavailable' });
    const forbidden = new RemoteCalendarRepository(() => async () => ({ ok: false, error: { code: 'store/forbidden', message: 'fixture', details: {} } }), { legacy: null });
    expect(await forbidden.load()).toEqual({ ok: false, reason: 'unavailable' });
    const corrupt = new RemoteCalendarRepository(() => async () => ({ ok: true, value: { kind: 'events', result: { status: 'corrupt' } } }), { legacy: null });
    expect(await corrupt.load()).toEqual({ ok: false, reason: 'corrupt' });
    const unsupported = new RemoteCalendarRepository(() => async () => ({ ok: true, value: { kind: 'events', result: { status: 'unsupported' } } }), { legacy: null });
    expect(await unsupported.load()).toEqual({ ok: false, reason: 'unsupported' });
    const badSave = new RemoteCalendarRepository(() => async () => ({ ok: true, value: { kind: 'events', result: { status: 'missing' } } }), { legacy: null });
    expect(await badSave.save(legacyEvents)).toEqual({ ok: false, reason: 'storage' });
    // A timeout aborts the transport rather than hanging the calendar.
    vi.useFakeTimers();
    try {
      const hanging = new RemoteCalendarRepository((() => (_payload: unknown, signal?: AbortSignal) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as never, { legacy: null, timeoutMs: 50 });
      const pending = hanging.load();
      await vi.advanceTimersByTimeAsync(60);
      expect(await pending).toEqual({ ok: false, reason: 'unavailable' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('migrates legacy localStorage events and layout once, then reads and writes through Host storage', async () => {
    const { store, rpc } = fakeRpc();
    const oldData = legacy({ [EVENT_STORE_KEY]: serializeStore(legacyEvents), [LAYOUT_STORAGE_KEY]: JSON.stringify(legacyLayout) });
    const repo = new RemoteCalendarRepository(rpc, { legacy: oldData.storage, clock, welcome });
    const loaded = await repo.load();
    expect(loaded).toEqual({ ok: true, store: legacyEvents, seededNow: false, persistent: true });
    expect(oldData.removed).toEqual([EVENT_STORE_KEY]);
    expect(store.events).toEqual(legacyEvents);
    expect(await repo.save({ version: 1, seeded: true, events: [] })).toEqual({ ok: true });
    expect(store.events).toEqual({ version: 1, seeded: true, events: [] });
    expect(await repo.load()).toEqual({ ok: true, store: { version: 1, seeded: true, events: [] }, seededNow: false, persistent: true });

    const layoutLoad = await loadHostLayout(rpc, oldData.storage, 2000);
    expect(layoutLoad).toEqual({ state: { ...legacyLayout, leftWidth: 240, secondaryActiveTabId: null, splitRestoreWidth: null }, issue: null });
    expect(oldData.removed).toEqual([EVENT_STORE_KEY, LAYOUT_STORAGE_KEY]);
    expect(store.layout).toMatchObject({ rightWidth: 480, activeTabId: 'agenda' });
    expect(await saveHostLayout(rpc, { ...legacyLayout, leftWidth: 260, secondaryActiveTabId: null, splitRestoreWidth: null }, 2000)).toBe(true);
    expect((await loadHostLayout(rpc, null, 2000)).state).toMatchObject({ leftWidth: 260, activeTabId: 'agenda' });
  });

  it('seeds welcome events when Host storage is empty and reports non-persistence when the first write fails', async () => {
    const { store, rpc } = fakeRpc();
    const repo = new RemoteCalendarRepository(rpc, { legacy: null, clock, welcome });
    const seeded = await repo.load();
    expect(seeded).toMatchObject({ ok: true, seededNow: true, persistent: true });
    expect(seeded.ok && seeded.store.events.map(event => event.id)).toEqual(expect.arrayContaining(['welcome-focus', 'welcome-review', 'welcome-break']));
    expect(seeded.ok && seeded.store.events).toHaveLength(3);
    expect(store.events?.events).toHaveLength(3);

    const failing = new RemoteCalendarRepository(() => async (payload) => payload.op === 'loadEvents'
      ? { ok: true, value: { kind: 'events', result: { status: 'missing' } } }
      : { ok: false, error: { code: 'store/write-failed', message: 'fixture', details: {} } }, { legacy: null, clock, welcome });
    const seedFailure = await failing.load();
    expect(seedFailure).toMatchObject({ ok: true, seededNow: true, persistent: false });
    expect(seedFailure.ok && seedFailure.store.events).toHaveLength(3);
    expect(await failing.save(legacyEvents)).toEqual({ ok: false, reason: 'storage' });
  });

  it('never overwrites corrupt legacy localStorage data and keeps its original key', async () => {
    const { store, rpc } = fakeRpc();
    const old = legacy({ [EVENT_STORE_KEY]: '{bad json', [LAYOUT_STORAGE_KEY]: '{also bad' });
    const repo = new RemoteCalendarRepository(rpc, { legacy: old.storage, clock, welcome });
    expect(await repo.load()).toEqual({ ok: false, reason: 'corrupt' });
    expect(old.map.get(EVENT_STORE_KEY)).toBe('{bad json');
    expect(old.removed).toEqual([]);
    expect(store.events).toBeNull();
    expect(await loadHostLayout(rpc, old.storage, 2000)).toEqual({ state: null, issue: 'corrupt' });
    expect(old.map.get(LAYOUT_STORAGE_KEY)).toBe('{also bad');
    expect(old.removed).toEqual([]);
    expect(store.layout).toBeNull();
    // A legacy unsupported version is distinct from corruption.
    const unsupportedLegacy = legacy({ [EVENT_STORE_KEY]: JSON.stringify({ version: 9, seeded: true, events: [] }) });
    expect(await new RemoteCalendarRepository(rpc, { legacy: unsupportedLegacy.storage, clock, welcome }).load()).toEqual({ ok: false, reason: 'unsupported' });
    expect(unsupportedLegacy.removed).toEqual([]);
  });

  it('reports layout issues from Host replies and save failures', async () => {
    const ok = fakeRpc();
    const wrap = (fn: unknown) => () => fn as never;
    expect(await loadHostLayout(() => null, null)).toEqual({ state: null, issue: 'unavailable' });
    expect(await loadHostLayout(ok.rpc, null)).toEqual({ state: null, issue: null });
    const corrupt = async () => ({ ok: true, value: { kind: 'layout', result: { status: 'corrupt' } } });
    expect(await loadHostLayout(wrap(corrupt), null)).toEqual({ state: null, issue: 'corrupt' });
    const unsupported = async () => ({ ok: true, value: { kind: 'layout', result: { status: 'unsupported' } } });
    expect(await loadHostLayout(wrap(unsupported), null)).toEqual({ state: null, issue: 'unsupported' });
    const invalidState = async () => ({ ok: true, value: { kind: 'layout', result: { status: 'ok', state: { bad: true } } } });
    expect(await loadHostLayout(wrap(invalidState), null)).toEqual({ state: null, issue: 'corrupt' });
    const unavailable = async () => { throw new Error('fixture'); };
    expect(await loadHostLayout(wrap(unavailable), null)).toEqual({ state: null, issue: 'unavailable' });
    const saveRejected = async () => ({ ok: false, error: { code: 'store/write-failed', message: 'fixture', details: {} } });
    expect(await saveHostLayout(wrap(saveRejected), legacyLayout as never)).toBe(false);
    expect(await saveHostLayout(() => null, legacyLayout as never)).toBe(false);
    // A stored record that is valid JSON but not a valid calendar layout is protected, not replaced.
    const badRecord = { version: 1, state: { ...legacyLayout, extra: true } };
    ok.store.setLayoutRaw(badRecord);
    expect(await loadHostLayout(ok.rpc, null)).toEqual({ state: null, issue: 'corrupt' });
    expect(ok.store.layout).toBeNull();
    const fresh = fakeRpc();
    const oldLayout = legacy({ [LAYOUT_STORAGE_KEY]: JSON.stringify(legacyLayout) });
    expect(await loadHostLayout(fresh.rpc, oldLayout.storage)).toMatchObject({ state: { rightWidth: 480 }, issue: null });
    expect(oldLayout.removed).toEqual([LAYOUT_STORAGE_KEY]);
  });
});
