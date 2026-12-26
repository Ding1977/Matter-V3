// @vitest-environment jsdom
/**
 * Synthetic optional-service lifecycle for the real client entry. The adapter
 * models a service arriving, reloading and leaving a child scope; it is not an
 * installed Cordis instance. All transport replies and records are invented.
 */
import { StrictMode, act } from 'react';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apply, inject, name } from '../src/client';
import { serializeStore, type EventStoreV1 } from '../src/domain/eventStore';
import { EVENT_STORE_KEY } from '../src/domain/types';
import { NATIVE_CHANNEL, NATIVE_ENDPOINT, type NativeRequest } from '../src/native/protocol';
import { dictionaryFor, flattenDictionary, interpolate, type Translate } from '../src/ui/copy';
import { createFakeHostStore } from './support/fakeHostStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Effect = { label?: string; cleanup?: () => void };
type ThemeProp = { useTheme?: (select: (snapshot: unknown) => unknown) => unknown };
type Main = React.ComponentType<{ t: Translate } & ThemeProp>;
type Settings = React.ComponentType<{ t: Translate; view?: 'page' | 'summary' } & ThemeProp>;

/** A dependency change tears down every live child and injects again only while a provider exists. */
function syntheticHost() {
  let service: unknown = null;
  let layoutService: unknown = null;
  let running = true;
  const roots: Effect[] = [];
  const children: Effect[] = [];
  const watchers: Array<(scope: unknown) => void> = [];
  const register = (list: Effect[], fn: () => void | (() => void), label?: string) => {
    const entry: Effect = { label };
    list.push(entry);
    entry.cleanup = fn() ?? undefined;
  };
  const disposeChildren = () => { for (const entry of children.splice(0).reverse()) entry.cleanup?.(); };
  const ctx = {
    inject(deps: string[], callback: (scope: unknown) => void) {
      expect(deps).toEqual(['connection']);
      watchers.push(callback);
    },
    effect(fn: () => void | (() => void), label?: string) { register(roots, fn, label); },
    get(serviceName: string) { return serviceName === 'layout' ? layoutService : undefined; },
  };
  return {
    ctx,
    provideLayout(next: unknown) { layoutService = next; },
    provide(next: unknown) {
      if (Object.is(service, next)) return;
      service = next;
      if (!running) return;
      disposeChildren();
      if (next === null || next === undefined) return;
      for (const callback of watchers) callback({
        get connection() { return service; },
        effect: (fn: () => void | (() => void), label?: string) => { if (running && service != null) register(children, fn, label); },
      });
    },
    dispose() {
      running = false;
      disposeChildren();
      for (const entry of roots.splice(0).reverse()) entry.cleanup?.();
    },
    childEffectCount: () => children.length,
    rootEffectCount: () => roots.length,
  };
}

const defer = () => {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<unknown>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};
const metadata = (title = 'Synthetic calendar') => ({
  scope: 'metadata', calendars: [{ id: 'native-calendar-1', title, writable: true, color: '0,0,0' }], events: [], recurringCount: 0, invalidCount: 0, truncatedCount: 0,
});
const events = (title: string) => ({
  scope: 'calendar', calendars: metadata().calendars,
  events: [{ uid: 'synthetic-uid', calendarIndex: 1, calendarTitle: 'Synthetic calendar', title, start: '2026-06-15T01:00:00.000Z', end: '2026-06-15T02:00:00.000Z', allDay: false, recurring: false }],
  recurringCount: 0, invalidCount: 0, truncatedCount: 0,
});
const envelope = (value: unknown) => ({ ok: true, value });
type Wire = { payload: NativeRequest; signal: AbortSignal; reply: ReturnType<typeof defer> };
function syntheticRpc() {
  const calls: Wire[] = [];
  const store = createFakeHostStore();
  const rawHandle = {
    rpc: {
      call(this: unknown, channel: string, endpoint: string, payload: NativeRequest, signal?: AbortSignal) {
        expect(this).toBe(rawHandle.rpc);
        expect([channel, endpoint]).toEqual([NATIVE_CHANNEL, NATIVE_ENDPOINT]);
        expect(payload.action).toMatch(/^(calendars|events|reminders)$/);
        expect(signal).toBeInstanceOf(AbortSignal);
        const reply = defer();
        calls.push({ payload, signal: signal!, reply });
        return reply.promise;
      },
    },
  };
  return { handle: store.route(rawHandle), rawHandle, calls, store };
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  window.localStorage.clear();
  document.body.innerHTML = '';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '';
  window.localStorage.clear();
});

function localSeed(): string {
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const store: EventStoreV1 = { version: 1, seeded: true, events: [{
    id: 'synthetic-local', title: 'Synthetic local event', start: `${day}T11:00:00`, end: `${day}T12:00:00`,
    allDay: false, color: 'cobalt', createdAt: now.toISOString(), updatedAt: now.toISOString(),
  }] };
  const raw = serializeStore(store);
  window.localStorage.setItem(EVENT_STORE_KEY, raw);
  return raw;
}

async function mountEntry(strict = false) {
  const synthetic = syntheticHost();
  const banks = new Map<string, Record<string, Record<string, string>>>();
  let main: Main | undefined;
  let settings: Settings | undefined;
  let scheme: 'light' | 'dark' = 'light';
  expect(name).toBe('dsh-calendar');
  expect(inject).not.toContain('connection'); // The planner is not gated on the optional transport.
  const ctx = {
    ...synthetic.ctx,
    slots: {
      inject(_key: string, callback: () => (() => void) | void) { return callback() ?? (() => undefined); },
      register(options: Record<string, unknown>, component: (props: unknown) => unknown) {
        if (options.name === 'main') main = component as Main;
        if (options.name === 'plugins.bundle.config') settings = component as Settings;
        return () => {
          if (options.name === 'main') main = undefined;
          if (options.name === 'plugins.bundle.config') settings = undefined;
        };
      },
    },
    locale: {
      register(ns: string, dict: Record<string, Record<string, string>>) { banks.set(ns, dict); return () => { banks.delete(ns); }; },
      bind(ns: string) {
        return (key: string, params?: Record<string, string | number>) =>
          interpolate(banks.get(ns)?.en?.[key] ?? flattenDictionary(dictionaryFor('en'))[key] ?? key, params);
      },
    },
  };
  await act(async () => { apply(ctx as unknown as Parameters<typeof apply>[0]); });
  const useTheme = (select: (snapshot: unknown) => unknown) => select({ active: { colorScheme: scheme } });
  const renderTree = (tree: React.ReactElement) => act(async () => {
    root.render(strict ? React.createElement(StrictMode, null, tree) : tree);
  });
  return {
    ...synthetic,
    render: async () => {
      expect(main).toBeDefined();
      await renderTree(React.createElement(main!, { t: ctx.locale.bind('dsh-calendar'), useTheme }));
    },
    renderSettings: async (view: 'page' | 'summary' = 'page') => {
      expect(settings).toBeDefined();
      await renderTree(React.createElement(settings!, { t: ctx.locale.bind('dsh-calendar'), view, useTheme }));
    },
    dark: async () => { scheme = 'dark'; },
  };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 120 && !check(); i++) await act(async () => { await Promise.resolve(); });
  expect(check()).toBe(true);
}
async function click(selector: string): Promise<void> {
  const element = host.querySelector<HTMLButtonElement>(selector);
  expect(element).not.toBeNull();
  await act(async () => { element!.click(); });
}
const localTitle = () => host.querySelector('.cal-main .cal-event-title')?.textContent;
const wire = (rpc: ReturnType<typeof syntheticRpc>, reply: unknown, index = rpc.calls.length - 1) => act(async () => {
  rpc.calls[index]!.reply.resolve(reply);
  await Promise.resolve();
});
const provide = async (synthetic: Awaited<ReturnType<typeof mountEntry>>, next: unknown) => {
  await act(async () => { synthetic.provide(next); });
};

describe('real client entry with a synthetic optional connection', () => {
  it('shows an explicit unavailable state without a provider, migrates legacy localStorage data once a provider arrives, then reads native data only in plugin settings', async () => {
    const raw = localSeed();
    const remote = syntheticRpc();
    const synthetic = await mountEntry();
    await synthetic.render();
    await until(() => host.querySelector('.cal-page-failure') !== null);
    expect(host.querySelector('.cal-failure')?.textContent).toContain(interpolate('DSH host storage is unavailable. Check the connection, then read again.', {}));
    expect(localTitle()).toBeUndefined();
    expect(remote.calls).toHaveLength(0);
    expect(remote.store.requests).toHaveLength(0);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(raw);
    await synthetic.renderSettings();
    expect(host.querySelector('.cal-plugin-settings-host')).not.toBeNull();
    expect(host.querySelector('.cal-native-unavailable')).not.toBeNull();
    expect(remote.calls).toHaveLength(0);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(raw);
    await synthetic.render();
    await until(() => host.querySelector('.cal-page-failure') !== null);
    await provide(synthetic, remote.handle);
    // The provider arrives: the failed read retries and the legacy localStorage record migrates into Host storage once.
    await until(() => localTitle() === 'Synthetic local event');
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBeNull();
    expect(remote.store.events?.events).toMatchObject([{ id: 'synthetic-local', title: 'Synthetic local event' }]);
    expect(remote.store.requests.map(request => request.op)).toEqual(expect.arrayContaining(['loadEvents', 'saveEvents', 'loadLayout']));
    expect(remote.store.requests).toHaveLength(3);
    // Publishing the optional connection alone does not dispatch a native read.
    expect(remote.calls).toHaveLength(0);
    expect(localTitle()).toBe('Synthetic local event');
    await synthetic.dark();
    await synthetic.render();
    expect(host.querySelector('.dsh-cal-root')?.getAttribute('data-scheme')).toBe('dark');
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBeNull();
    expect(remote.calls).toHaveLength(0);
    await synthetic.renderSettings();
    await until(() => remote.calls.length === 1);
    expect(remote.calls[0]!.payload).toEqual({ action: 'calendars' });
    expect(host.querySelector('.cal-native-calendar')).toBeNull(); // No invented result while waiting.
    await wire(remote, envelope(metadata()));
    await until(() => host.querySelectorAll('.cal-native-calendar').length === 1);
    expect(host.querySelector('.cal-native-calendar-label')?.textContent).toBe('Synthetic calendar');
    expect(remote.calls.map(call => call.payload.action)).toEqual(['calendars']);
    expect(remote.store.events?.events).toMatchObject([{ id: 'synthetic-local', title: 'Synthetic local event' }]);
    await act(async () => { synthetic.dispose(); });
  });

  it('aborts the old read on replacement and ignores both stale and withdrawn replies', async () => {
    const raw = localSeed();
    const first = syntheticRpc();
    const second = syntheticRpc();
    const third = syntheticRpc();
    const synthetic = await mountEntry();
    await synthetic.renderSettings();
    expect(host.querySelector('.cal-native-unavailable')).not.toBeNull();
    await provide(synthetic, first.handle);
    await until(() => first.calls.length === 1);
    expect(first.calls[0]!.signal.aborted).toBe(false);
    await provide(synthetic, second.handle);
    expect(first.calls[0]!.signal.aborted).toBe(true);
    await until(() => second.calls.length === 1);
    expect(second.calls[0]!.payload).toEqual({ action: 'calendars' });
    await wire(first, envelope(metadata('Synthetic stale calendar')));
    await act(async () => { second.calls[0]!.reply.reject(new Error('Synthetic transport loss')); await Promise.resolve(); });
    expect(host.querySelector('.cal-native-calendar-label')).toBeNull();
    // The replacement's failure is shown without reviving the old provider's metadata.
    await until(() => host.querySelector('.cal-native-sidebar .cal-native-inline-state.is-error') !== null);
    expect(host.textContent).not.toContain('Synthetic stale calendar');
    expect(host.querySelector('.cal-native-refresh')).toBeNull(); // A failed first read retries at the failure surface.
    await click('.cal-native-sidebar .cal-native-inline-state.is-error button');
    await until(() => second.calls.length === 2);
    await wire(second, envelope(metadata('Synthetic second provider')));
    await until(() => host.querySelectorAll('.cal-native-calendar').length === 1);
    expect(host.querySelector('.cal-native-calendar-label')?.textContent).toBe('Synthetic second provider');
    await click('.cal-native-calendar');
    await until(() => second.calls.length === 3);
    expect(second.calls[2]!.payload).toEqual({ action: 'events', calendarIndex: 1 });
    expect(second.calls[2]!.signal.aborted).toBe(false);
    // Withdrawal tears down the child and reverts to the explicit unavailable surface.
    await provide(synthetic, null);
    expect(second.calls[2]!.signal.aborted).toBe(true);
    expect(host.querySelector('.cal-native-unavailable')).not.toBeNull();
    await wire(second, envelope(events('Synthetic abandoned event')));
    expect(host.textContent).not.toContain('Synthetic abandoned event');
    await provide(synthetic, third.handle);
    await until(() => third.calls.length === 1);
    expect(first.calls).toHaveLength(1);
    expect(second.calls).toHaveLength(3);
    expect(third.calls[0]!.payload).toEqual({ action: 'calendars' });
    await wire(third, envelope(metadata('Synthetic third provider')));
    await until(() => host.querySelectorAll('.cal-native-calendar').length === 1);
    expect(host.querySelector('.cal-native-calendar-label')?.textContent).toBe('Synthetic third provider');
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(raw);
    await act(async () => { synthetic.dispose(); });
  });

  it('disposes duplicate native setup in StrictMode and aborts a pending read on unmount', async () => {
    localSeed();
    const remote = syntheticRpc();
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const synthetic = await mountEntry(true);
      await provide(synthetic, remote.handle);
      await synthetic.renderSettings();
      await until(() => remote.calls.length === 2);
      expect(remote.calls.map(call => call.payload)).toEqual([{ action: 'calendars' }, { action: 'calendars' }]);
      expect(remote.calls[0]!.signal.aborted).toBe(true);
      expect(remote.calls[1]!.signal.aborted).toBe(false);
      await wire(remote, envelope(metadata('Synthetic discarded setup')), 0);
      // The late reply belongs to the setup React has already disposed.
      expect(host.querySelector('.cal-native-calendar-label')).toBeNull();
      await wire(remote, envelope(metadata('Synthetic surviving setup')), 1);
      await until(() => host.querySelector('.cal-native-calendar-label')?.textContent === 'Synthetic surviving setup');
      await click('.cal-native-calendar');
      await until(() => remote.calls.length === 3);
      expect(remote.calls[2]!.payload).toEqual({ action: 'events', calendarIndex: 1 });
      expect(remote.calls[2]!.signal.aborted).toBe(false);
      await act(async () => { root.unmount(); });
      expect(remote.calls[2]!.signal.aborted).toBe(true);
      await wire(remote, envelope(events('Synthetic after unmount')));
      expect(host.textContent).toBe('');
      expect(synthetic.rootEffectCount()).toBe(4);
      await act(async () => { synthetic.dispose(); });
      expect(synthetic.childEffectCount()).toBe(0);
      expect(errorLog.mock.calls.filter(call => String(call[0]).includes('not wrapped in act'))).toHaveLength(0);
    } finally {
      errorLog.mockRestore();
    }
  });

  it('navigates to the official schedules panel with ctx.layout.selectPanel and shows a non-blocking notice when navigation fails', async () => {
    const remote = syntheticRpc();
    const synthetic = await mountEntry();
    await provide(synthetic, remote.handle);
    await synthetic.render();
    await until(() => host.querySelector('.cal-layout-frame') !== null);
    const selectPanel = vi.fn();
    synthetic.provideLayout({ selectPanel });
    await click('#cal-page-tab-automation');
    expect(selectPanel).toHaveBeenCalledWith('schedules');
    expect(host.querySelector('[data-notice="automation"]')).toBeNull();
    expect(host.querySelector('.cal-layout-frame')).not.toBeNull();

    const failing = vi.fn(() => { throw new Error('main panel "schedules" is not registered'); });
    synthetic.provideLayout({ selectPanel: failing });
    await click('#cal-page-tab-automation');
    expect(failing).toHaveBeenCalledWith('schedules');
    expect(host.querySelector('[data-notice="automation"]')?.textContent).toContain('Automation tasks are unavailable');
    expect(host.querySelector('.cal-layout-frame')).not.toBeNull();
    expect(host.querySelector('.cal-main')).not.toBeNull();

    synthetic.provideLayout(null);
    await click('#cal-page-tab-automation');
    expect(host.querySelector('[data-notice="automation"]')).not.toBeNull();
    await act(async () => { synthetic.dispose(); });
  });
});
