import { describe, expect, it, vi } from 'vitest';
import { Config, DEFAULT_HOST_CONFIG, normalizeHostConfig } from '../src/host/config';
import { apply } from '../src/index';
import { attachCalendarStore } from '../src/host/storage';
import { STORE_CHANNEL, type StoreRequest } from '../src/domain/storageProtocol';
import { eventFromDraft, type EventStoreV1 } from '../src/domain/eventStore';

const owner = { id: 'owner-1', principal: { kind: 'owner' } };
const guest = { id: 'guest-1', principal: { kind: 'guest' } };
const baseDraft = { title: 'Fixture event', start: '2026-12-25T09:00:00', end: '2026-12-25T10:00:00', allDay: false, color: 'cobalt' as const };
const sampleStore = (): EventStoreV1 => ({ version: 1, seeded: true, events: [eventFromDraft(baseDraft, new Date('2026-12-25T00:00:00.000Z'), 'fixture-event')] });
const layout = { leftOpen: true, leftWidth: 220, rightOpen: true, rightWidth: 420, activeTabId: 'day', secondaryActiveTabId: null, split: false, splitRatio: 0.5, splitRestoreWidth: null, fullscreen: false };

function fakeScope(options: { openError?: { code: string }; failPut?: boolean } = {}) {
  const records = new Map<string, unknown>();
  const close = vi.fn(async () => {});
  const open = vi.fn(async (spec: unknown) => {
    if (options.openError) throw Object.assign(new Error('fixture'), options.openError);
    void spec;
    return {
      table: (name: string) => {
        expect(name).toBe('records');
        return {
          get: (key: string) => records.get(key),
          put: async (key: string, value: unknown) => {
            if (options.failPut) throw new Error('fixture write failure');
            records.set(key, value);
          },
        };
      },
      close,
    };
  });
  let handler: ((endpoint: string, payload: unknown, signal: AbortSignal, peer?: unknown) => Promise<unknown>) | undefined;
  const effects: Array<() => void> = [];
  const scope = {
    connection: { rpc: { handle: vi.fn((channel: string, h: typeof handler) => { expect(channel).toBe(STORE_CHANNEL); handler = h; return async () => {}; }) } },
    storageDomain: { open },
    effect: (fn: () => (() => void) | void) => { const cleanup = fn(); if (typeof cleanup === 'function') effects.push(cleanup); },
  };
  return {
    scope, records, open, close,
    handler: (endpoint: string, payload: unknown, peer: unknown = owner) => handler!(endpoint, payload, new AbortController().signal, peer),
    rawHandler: (endpoint: string, payload: unknown, peer?: unknown) => handler!(endpoint, payload, new AbortController().signal, peer),
    dispose: () => { for (const effect of effects) effect(); },
  };
}

describe('Host config (Standard Schema) and tunables', () => {
  it('defaults missing config, normalises values and rejects malformed entries', () => {
    expect(normalizeHostConfig(undefined)).toEqual(DEFAULT_HOST_CONFIG);
    const valid = Config['~standard'].validate({
      nativeReadTimeoutMs: 20_000,
      nativeReminderSpinMs: 19_000,
      nativeMaxOutputBytes: 128 * 1024,
      nativeMinIntervalMs: 0,
      nativeMaxConcurrent: 8,
      nativeMaxConcurrentPerPeer: 8,
      storeMaxRecordBytes: 8192,
    });
    expect('value' in valid && valid.value).toMatchObject({ nativeReadTimeoutMs: 20_000, nativeMinIntervalMs: 0, nativeMaxConcurrent: 8, nativeMaxConcurrentPerPeer: 8, storeMaxRecordBytes: 8192, nativeReminderSpinMs: 19_000 });
    const slowSpin = normalizeHostConfig({ nativeReadTimeoutMs: 5_000, nativeReminderSpinMs: 9_000 });
    expect(slowSpin.nativeReminderSpinMs).toBe(4_500);
    for (const bad of [{ nativeReadTimeoutMs: 'slow' }, { nativeMaxConcurrent: 0 }, { nativeMaxOutputBytes: -1 }, { nativeReminderSpinMs: 1.5 }, 'not-an-object']) {
      const result = Config['~standard'].validate(bad);
      expect('issues' in result && result.issues.length).toBeGreaterThan(0);
    }
  });
  it('host entry exposes only the Loader contract (name, inject, Config, apply)', async () => {
    // @ts-expect-error -- built artifacts are generated without declaration files.
    const mod = await import('../lib/index.js') as { name: string; inject: string[]; apply: (...args: unknown[]) => void; Config: { '~standard': { validate(value: unknown): unknown } } };
    expect(Object.keys(mod).sort()).toEqual(['Config', 'apply', 'inject', 'name']);
    expect(mod.name).toBe('dsh-calendar');
    expect(mod.inject).toEqual([]);
    expect(typeof mod.apply).toBe('function');
    expect(mod.Config['~standard'].validate(undefined)).toMatchObject({ value: expect.objectContaining({ nativeReadTimeoutMs: 12_000 }) });
  });

  it('reserves the optional Host services through ctx.inject without hard-gating the plugin', () => {
    const seen: Array<{ deps: string[]; callback: unknown }> = [];
    const ctx = {
      inject(deps: string[], callback: unknown) { seen.push({ deps, callback }); return undefined; },
    };
    apply(ctx as never, { nativeMinIntervalMs: 0, nativeMaxConcurrent: 2, nativeMaxConcurrentPerPeer: 1 });
    expect(seen.map(entry => entry.deps)).toEqual([
      ['connection', 'webServer'],
      ['connection', 'webServer', 'storageDomain'],
    ]);
    expect(seen.every(entry => typeof entry.callback === 'function')).toBe(true);
  });
});

describe('Host storage domain bridge', () => {
  it('opens the dsh_calendar domain and serves owner-only load/save with versioned corruption protection', async () => {
    const host = fakeScope();
    attachCalendarStore(host.scope as never, 4096);
    expect(host.open).toHaveBeenCalledWith(expect.objectContaining({ name: 'dsh_calendar', version: 1, tables: expect.objectContaining({ records: expect.any(Object) }) }));
    const call = (request: StoreRequest, peer: unknown = owner) => host.handler('store', request, peer);

    for (const payload of [{ op: 'loadEvents' }, { op: 'loadLayout' }, { op: 'saveEvents', store: sampleStore() }, { op: 'saveLayout', layout }]) {
      expect(await host.handler('store', payload, guest)).toMatchObject({ ok: false, error: { code: 'store/forbidden', details: {} } });
      expect(await host.rawHandler('store', payload)).toMatchObject({ ok: false, error: { code: 'store/forbidden' } });
    }
    expect(await call({ op: 'loadEvents' })).toEqual({ ok: true, value: { kind: 'events', result: { status: 'missing' } } });
    expect(await call({ op: 'loadLayout' })).toEqual({ ok: true, value: { kind: 'layout', result: { status: 'missing' } } });
    expect(await call({ op: 'saveEvents', store: sampleStore() })).toEqual({ ok: true, value: { kind: 'saved' } });
    expect(await call({ op: 'loadEvents' })).toEqual({ ok: true, value: { kind: 'events', result: { status: 'ok', store: sampleStore() } } });
    expect(await call({ op: 'saveLayout', layout })).toEqual({ ok: true, value: { kind: 'saved' } });
    expect(await call({ op: 'loadLayout' })).toEqual({ ok: true, value: { kind: 'layout', result: { status: 'ok', state: layout } } });

    // Invalid payloads never overwrite valid records.
    expect(await call({ op: 'saveEvents', store: { version: 1, seeded: true, events: [{ id: 'bad' }] } } as never)).toMatchObject({ ok: false, error: { code: 'store/invalid' } });
    expect(await call({ op: 'saveLayout', layout: { ...layout, rightWidth: 'wide' } } as never)).toMatchObject({ ok: false, error: { code: 'store/invalid' } });
    expect(await call({ op: 'saveEvents', store: { ...sampleStore(), extra: true } } as never)).toMatchObject({ ok: false, error: { code: 'store/invalid' } });
    expect(await call({ op: 'saveEvents', store: { ...sampleStore(), events: [{ ...sampleStore().events[0]!, title: 'x'.repeat(5000) }] } } as never)).toMatchObject({ ok: false, error: { code: 'store/invalid' } });
    expect(await call({ op: 'loadEvents', extra: true } as never)).toMatchObject({ ok: false, error: { code: 'store/invalid' } });
    expect(await call({ op: 'unknown' } as never)).toMatchObject({ ok: false, error: { code: 'store/invalid' } });
    expect(await call({ op: 'loadEvents' })).toEqual({ ok: true, value: { kind: 'events', result: { status: 'ok', store: sampleStore() } } });
    expect(await host.handler('unknown', { op: 'loadEvents' })).toMatchObject({ ok: false, error: { code: 'store/invalid' } });

    // Corrupt and unsupported stored records stay visible as protected failures, never overwritten.
    host.records.set('events', '{bad');
    expect(await call({ op: 'loadEvents' })).toEqual({ ok: true, value: { kind: 'events', result: { status: 'corrupt' } } });
    host.records.set('events', { version: 99, seeded: true, events: [] });
    expect(await call({ op: 'loadEvents' })).toEqual({ ok: true, value: { kind: 'events', result: { status: 'unsupported' } } });
    host.records.set('layout', { version: 2, state: layout });
    expect(await call({ op: 'loadLayout' })).toEqual({ ok: true, value: { kind: 'layout', result: { status: 'unsupported' } } });
    host.records.set('layout', { version: 1, state: { ...layout, split: 'yes' } });
    expect(await call({ op: 'loadLayout' })).toEqual({ ok: true, value: { kind: 'layout', result: { status: 'corrupt' } } });
    host.dispose();
    expect(host.close).toHaveBeenCalledTimes(1);
  });

  it('maps domain open failures and write failures to stable errors without crashing', async () => {
    const version = fakeScope({ openError: { code: 'version-mismatch' } });
    attachCalendarStore(version.scope as never, 4096);
    expect(await version.handler('store', { op: 'loadEvents' })).toEqual({ ok: true, value: { kind: 'events', result: { status: 'unsupported' } } });
    expect(await version.handler('store', { op: 'loadLayout' })).toEqual({ ok: true, value: { kind: 'layout', result: { status: 'unsupported' } } });
    expect(await version.handler('store', { op: 'saveEvents', store: sampleStore() })).toMatchObject({ ok: false, error: { code: 'store/unavailable' } });

    const malformed = fakeScope({ openError: { code: 'malformed-medium' } });
    attachCalendarStore(malformed.scope as never, 4096);
    expect(await malformed.handler('store', { op: 'loadEvents' })).toEqual({ ok: true, value: { kind: 'events', result: { status: 'corrupt' } } });

    const unavailable = fakeScope({ openError: { code: 'backend-not-found' } });
    attachCalendarStore(unavailable.scope as never, 4096);
    expect(await unavailable.handler('store', { op: 'loadEvents' })).toMatchObject({ ok: false, error: { code: 'store/unavailable' } });

    const failing = fakeScope({ failPut: true });
    attachCalendarStore(failing.scope as never, 4096);
    expect(await failing.handler('store', { op: 'saveEvents', store: sampleStore() })).toMatchObject({ ok: false, error: { code: 'store/write-failed' } });
    expect(await failing.handler('store', { op: 'saveLayout', layout })).toMatchObject({ ok: false, error: { code: 'store/write-failed' } });
  });
});
