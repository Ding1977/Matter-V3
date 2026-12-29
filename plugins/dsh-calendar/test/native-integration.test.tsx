// @vitest-environment jsdom
/**
 * Synthetic host wiring only: the real client entry, React planner and native
 * view run against jsdom storage and an in-memory connection. Nothing here
 * contacts a host installation, the official GUI, native services or real data.
 */
import { act } from 'react';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apply, inject, name } from '../src/client';
import { EVENT_STORE_KEY } from '../src/domain/types';
import { serializeStore, type EventStoreV1 } from '../src/domain/eventStore';
import { NATIVE_CHANNEL, NATIVE_ENDPOINT, type NativeRequest } from '../src/native/protocol';
import { dictionaryFor, flattenDictionary, interpolate, type Translate } from '../src/ui/copy';
import { createFakeHostStore } from './support/fakeHostStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Active = 'zh' | 'en';
type ThemeProp = { useTheme?: (select: (snapshot: unknown) => unknown) => unknown };
type Main = React.ComponentType<{ t: Translate } & ThemeProp>;
type Settings = React.ComponentType<{ t: Translate; view?: 'page' | 'summary' } & ThemeProp>;
const fresh = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const copy = (lang: Active): Translate => {
  const dict = flattenDictionary(dictionaryFor(lang));
  return (key, params) => interpolate(dict[key] ?? key, params);
};
const calendar = (n: number, writable = true) => ({ id: `native-calendar-${n}`, title: `Synthetic list ${n}`, writable, color: '0,0,0' });
const metadata = (calendars: unknown[] = [calendar(1), calendar(2, false)]) => ({ scope: 'metadata', calendars, events: [], recurringCount: 0, invalidCount: 0, truncatedCount: 0 });
const result = (overrides: Record<string, unknown> = {}) => ({
  scope: 'calendar', calendars: [calendar(1)], recurringCount: 0, invalidCount: 0, truncatedCount: 0,
  events: [{ uid: 'synthetic-integration-event', calendarIndex: 1, calendarTitle: 'Synthetic list 1', title: 'Synthetic native event', start: '2026-06-15T01:00:00.000Z', end: '2026-06-15T02:00:00.000Z', allDay: false, recurring: false }], ...overrides,
});
const failure = (code: string) => ({ ok: false, error: { code, message: 'Synthetic failure', details: {} } });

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

function syntheticSeed(): string {
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const store: EventStoreV1 = { version: 1, seeded: true, events: [{
    id: 'synthetic-local-record', title: 'Synthetic local event', start: `${day}T11:00:00`, end: `${day}T12:00:00`,
    allDay: false, color: 'cobalt', location: 'Synthetic local place', notes: 'Synthetic local note', createdAt: now.toISOString(), updatedAt: now.toISOString(),
  }] };
  const raw = serializeStore(store);
  window.localStorage.setItem(EVENT_STORE_KEY, raw);
  return raw;
}

/** Deliberately supplies only the slot/locale API consumed by the exported entry. */
function assembly(options: { connection?: unknown; lang?: Active; scheme?: 'light' | 'dark' } = {}) {
  let lang = options.lang ?? 'en';
  let scheme = options.scheme ?? 'light';
  const store = createFakeHostStore();
  let connection: unknown = options.connection;
  const candidate = options.connection as { rpc?: { call?: unknown } } | null | undefined;
  if (candidate !== null && typeof candidate === 'object' && typeof candidate.rpc?.call === 'function') {
    connection = store.route(options.connection as { rpc?: { call?: (...args: unknown[]) => Promise<unknown> } });
  }
  const slots = new Map<string, { options: Record<string, unknown>; component: Main | Settings | ((props: unknown) => unknown) }>();
  const disposers: Array<() => void> = [];
  const dictionary = new Map<string, Record<string, Record<string, string>>>();
  const ctx = {
    effect(fn: () => void | (() => void)) { const cleanup = fn(); if (typeof cleanup === 'function') disposers.push(cleanup); },
    slots: {
      inject(name: string, callback: () => () => void) { if (name === 'sidebar.rail.list') return () => {}; return callback(); },
      register(opts: Record<string, unknown>, component: never) { slots.set(String(opts.name), { options: opts, component }); return () => { slots.delete(String(opts.name)); }; },
    },
    locale: {
      bind(ns: string) { return (key: string, params?: Record<string, string | number>) => interpolate(dictionary.get(ns)?.[lang]?.[key] ?? key, params); },
      register(ns: string, banks: Record<string, Record<string, string>>) { dictionary.set(ns, banks); return () => { dictionary.delete(ns); }; },
    },
    ...(connection === undefined ? {} : { get: (service: string) => service === 'connection' ? connection : undefined }),
  };
  expect(name).toBe('dsh-calendar');
  expect(inject).toEqual(['slots', 'locale', 'theme']);
  apply(ctx);
  const main = slots.get('main')!.component as Main;
  const settings = slots.get('plugins.bundle.config')!.component as Settings;
  const sidebar = slots.get('sidebar.panellist')!.component as unknown as (props: { t: Translate }) => React.ReactNode;
  const useTheme = (select: (snapshot: unknown) => unknown) => select({ active: { colorScheme: scheme } });
  const render = async (props: ThemeProp = {}) => {
    const t = copy(lang);
    await act(async () => { root.render(React.createElement(main, { t, ...props })); });
  };
  const renderSettings = async (view: 'page' | 'summary' = 'page', props: ThemeProp = {}) => {
    const t = copy(lang);
    await act(async () => { root.render(React.createElement(settings, { t, view, ...props })); });
  };
  return {
    render, renderSettings, useTheme, main, settings, store,
    copy: (active: Active) => copy(active),
    sidebar: (t = copy(lang)) => sidebar({ t }),
    label: () => (slots.get('sidebar.panellist')?.options.label as () => string)(),
    title: () => (slots.get('main')?.options.key),
    settingsKey: () => slots.get('plugins.bundle.config')?.options.key,
    switchLanguage(next: Active) { lang = next; },
    switchScheme(next: 'light' | 'dark') { scheme = next; },
    dispose() { for (const dispose of disposers.reverse()) dispose(); slots.clear(); },
  };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 120 && !check(); i++) await act(async () => { await Promise.resolve(); });
  expect(check()).toBe(true);
}
async function click(element: Element | null): Promise<void> {
  expect(element).not.toBeNull();
  await act(async () => { (element as HTMLElement).click(); });
}
const buttons = (selector: string) => [...host.querySelectorAll<HTMLButtonElement>(selector)];
const localTitle = () => host.querySelector('.cal-main .cal-event-title')?.textContent;
const nativeTitles = () => [...host.querySelectorAll('.cal-native-event-title')].map(item => item.textContent);
const nativeButton = (n: number) => buttons('.cal-native-calendar')[n - 1] ?? null;
const calls = () => nativeCalls.map(item => item.payload);
let nativeCalls: Array<{ channel: string; endpoint: string; payload: NativeRequest; signal: AbortSignal | undefined }> = [];

describe('synthetic assembled client: local planner and plugin-settings native readings', () => {
  it('keeps native reads off the main calendar and starts them only when the plugin settings page opens', async () => {
    const raw = syntheticSeed();
    nativeCalls = [];
    const wire = vi.fn(async (payload: NativeRequest, _signal?: AbortSignal) => ({
      ok: true,
      value: fresh(payload.action === 'calendars' ? metadata() : result()),
    }));
    const handle = { rpc: { call: vi.fn(async function (this: unknown, ...args: [string, string, NativeRequest, AbortSignal?]) {
      expect(this).toBe(handle.rpc);
      const [, , payload, signal] = args;
      expect(signal).toBeInstanceOf(AbortSignal);
      return wire(payload, signal);
    }) } };
    const ui = assembly({ connection: handle });
    expect(ui.label()).toBe('Calendar');
    expect(ui.title()).toBe('dsh-calendar');
    expect(ui.settingsKey()).toBe('@matter/dsh-calendar');
    expect(ui.sidebar()).toBeTruthy();
    await ui.render({ useTheme: ui.useTheme });
    await until(() => localTitle() === 'Synthetic local event');
    expect(host.querySelector('.cal-native-entry')).toBeNull();
    expect(host.querySelector('.cal-native-embedded')).toBeNull();
    expect(wire).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBeNull();
    expect(ui.store.events?.events).toMatchObject([{ id: 'synthetic-local-record', title: 'Synthetic local event' }]);

    await ui.renderSettings('page', { useTheme: ui.useTheme });
    await until(() => nativeButton(1) !== null);
    expect(host.querySelector('.cal-plugin-settings-host')).not.toBeNull();
    expect(host.querySelector('.cal-native-embedded')).not.toBeNull();
    expect(wire).toHaveBeenCalledTimes(1);
    expect(wire.mock.calls[0]?.[0]).toEqual({ action: 'calendars' });
    ui.dispose();
  });

  it.each([['absent', undefined], ['null', null], ['missing rpc', {}], ['partial rpc', { rpc: { call: 'not callable' } }]] as const)('shows an explicit Host-storage unavailable state and leaves legacy localStorage untouched when the connection service is %s', async (_name, candidate) => {
    const raw = syntheticSeed();
    let ui = assembly({ connection: candidate ?? undefined, lang: 'zh' });
    await ui.render({ useTheme: ui.useTheme });
    await until(() => host.querySelector('.cal-page-failure') !== null);
    expect(host.querySelector('.cal-failure')?.textContent).toContain(ui.copy('zh')('loadUnavailable'));
    expect(localTitle()).toBeUndefined();
    expect(host.querySelector('.cal-native-entry')).toBeNull();
    await ui.renderSettings('page', { useTheme: ui.useTheme });
    expect(host.querySelector('.cal-native-embedded')).not.toBeNull();
    expect(host.querySelector('.cal-plugin-local h3')?.textContent).toBe(ui.copy('zh')('settings.localTitle'));
    expect(host.querySelector('.cal-native-unavailable')).not.toBeNull();
    expect(host.querySelector('.cal-native-calendar')).toBeNull();
    await ui.render({ useTheme: ui.useTheme });
    await until(() => host.querySelector('.cal-page-failure') !== null);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(raw);
    expect(ui.store.events).toBeNull();
    ui.dispose();
  });

  it('reads the selected calendar through the plugin settings page, follows theme and language, and releases it on leaving', async () => {
    const raw = syntheticSeed();
    nativeCalls = [];
    const handle = {
      rpc: {
        async call(this: unknown, channel: string, endpoint: string, payload: NativeRequest, signal?: AbortSignal) {
          expect(this).toBe(handle.rpc);
          nativeCalls.push({ channel, endpoint, payload, signal });
          await Promise.resolve();
          const value = payload.action === 'calendars' ? metadata() : payload.action === 'events' && payload.calendarIndex === 2 ? result({ calendars: [calendar(2, false)], events: [] }) : result();
          return { ok: true, value: fresh(value) };
        },
      },
    };
    const ui = assembly({ connection: handle, lang: 'en', scheme: 'dark' });
    await ui.render({ useTheme: ui.useTheme });
    await until(() => localTitle() === 'Synthetic local event');
    expect(host.querySelector('.dsh-cal-root')?.getAttribute('data-scheme')).toBe('dark');
    expect(nativeCalls).toEqual([]);

    await ui.renderSettings('page', { useTheme: ui.useTheme });
    await until(() => nativeButton(1) !== null);
    expect(host.querySelector('.cal-plugin-settings-host')?.getAttribute('data-scheme')).toBe('dark');
    await click(nativeButton(1));
    await until(() => nativeTitles().join('|') === 'Synthetic native event');
    expect(nativeCalls.map(call => [call.channel, call.endpoint, call.payload])).toEqual([
      [NATIVE_CHANNEL, NATIVE_ENDPOINT, { action: 'calendars' }],
      [NATIVE_CHANNEL, NATIVE_ENDPOINT, { action: 'events', calendarIndex: 1 }],
    ]);
    expect(nativeCalls.every(call => call.signal instanceof AbortSignal)).toBe(true);
    // The first metadata request is intentionally replaced by the later selection; completed reads are not aborted.
    expect(nativeCalls.map(call => call.signal?.aborted)).toEqual([true, false]);
    expect(host.querySelector('.cal-main')).toBeNull();
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBeNull();
    expect(ui.store.events?.events).toMatchObject([{ id: 'synthetic-local-record' }]);
    await click(nativeButton(2));
    await until(() => host.querySelector('.cal-notice.is-info strong') !== null);
    expect(nativeTitles()).toEqual([]);
    expect(host.querySelector('.cal-notice.is-info strong')?.textContent).toBe(copy('en')('native.notSearchedTitle'));
    expect(nativeCalls.map(call => call.payload)).toEqual([{ action: 'calendars' }, { action: 'events', calendarIndex: 1 }, { action: 'events', calendarIndex: 2 }]);
    ui.switchScheme('light');
    await ui.renderSettings('page', { useTheme: ui.useTheme });
    expect(host.querySelector('.cal-plugin-settings-host')?.getAttribute('data-scheme')).toBe('light');
    expect(host.querySelector('.cal-native-calendar')).not.toBeNull();
    ui.switchLanguage('zh');
    await ui.renderSettings('page', { useTheme: ui.useTheme });
    expect(host.querySelector('.cal-plugin-local h3')?.textContent).toBe(copy('zh')('settings.localTitle'));
    expect(host.querySelector('.cal-native-back')).toBeNull();
    await ui.render({ useTheme: ui.useTheme });
    await until(() => localTitle() === 'Synthetic local event');
    expect(host.querySelector('.cal-native-calendar')).toBeNull();
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBeNull();
    expect(ui.store.events?.events).toMatchObject([{ id: 'synthetic-local-record' }]);
    expect(copy('zh')('panel')).not.toBe(copy('en')('panel'));
    ui.dispose();
  });

  it('reads reminders only on explicit request through the plugin settings page, preserves local data and releases pending reads on exit', async () => {
    const raw = syntheticSeed();
    const pending: Array<{ payload: NativeRequest; signal?: AbortSignal; resolve: (value: unknown) => void }> = [];
    nativeCalls = [];
    let reminderSnapshot = {
      lists: [{ id: 'synthetic-reminder-list', title: 'Synthetic reminders list', writable: true }],
      reminders: [{ id: 'synthetic-reminder-1', listId: 'synthetic-reminder-list', title: 'Synthetic first reminder', completed: false, notes: 'first line\nsecond line' }, { id: 'synthetic-reminder-2', listId: 'synthetic-reminder-list', title: 'Synthetic second reminder', completed: true }],
    };
    const handle = {
      rpc: {
        async call(this: unknown, channel: string, endpoint: string, payload: NativeRequest, signal?: AbortSignal) {
          expect(this).toBe(handle.rpc);
          nativeCalls.push({ channel, endpoint, payload, signal });
          await Promise.resolve();
          if (payload.action === 'calendars') return { ok: true, value: fresh(metadata()) };
          if (payload.action === 'events') return { ok: true, value: fresh(result()) };
          if (payload.action === 'reminders') return new Promise(resolve => { pending.push({ payload, signal, resolve }); });
          throw new Error('Unexpected non-read synthetic action');
        },
      },
    };
    const ui = assembly({ connection: handle });
    await ui.render({ useTheme: ui.useTheme });
    await until(() => localTitle() === 'Synthetic local event');
    await ui.renderSettings('page', { useTheme: ui.useTheme });
    await until(() => nativeButton(1) !== null);
    await click(nativeButton(1));
    await until(() => nativeTitles().join('|') === 'Synthetic native event');
    expect(calls()).toEqual([{ action: 'calendars' }, { action: 'events', calendarIndex: 1 }]);
    await click(buttons('.cal-native-tab')[1]!);
    expect(calls()).toEqual([{ action: 'calendars' }, { action: 'events', calendarIndex: 1 }]);
    expect(host.querySelector('.cal-reminders-start')).not.toBeNull();
    // The first reminder request is sent with the exact read-only payload and a live AbortSignal.
    await click(host.querySelector('.cal-reminders-read'));
    await until(() => pending.length === 1);
    expect(pending[0]!.payload).toEqual({ action: 'reminders' });
    expect(pending[0]!.signal?.aborted).toBe(false);
    expect(nativeCalls.map(call => [call.channel, call.endpoint])).toEqual([[NATIVE_CHANNEL, NATIVE_ENDPOINT], [NATIVE_CHANNEL, NATIVE_ENDPOINT], [NATIVE_CHANNEL, NATIVE_ENDPOINT]]);
    expect(host.querySelector('[role="status"]')?.textContent).toBe(copy('en')('native.loadingReminders'));
    await act(async () => { pending[0]!.resolve({ ok: true, value: fresh(reminderSnapshot) }); await Promise.resolve(); });
    await until(() => host.querySelectorAll('.cal-reminder').length === 2);
    expect([...host.querySelectorAll('.cal-reminder-title')].map(item => item.textContent)).toEqual(['Synthetic first reminder', 'Synthetic second reminder']);
    expect(host.querySelector('.cal-reminders-list input, .cal-reminders-list button, .cal-reminder input, .cal-reminder button')).toBeNull();
    expect(host.querySelector('.cal-reminder-notes')?.textContent).toBe('first line\nsecond line');
    expect(host.querySelector('.cal-reminder-notes')?.querySelector('svg + .cal-native-event-copy')?.textContent).toBe('first line\nsecond line');
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBeNull();
    expect(calls()).toEqual([{ action: 'calendars' }, { action: 'events', calendarIndex: 1 }, { action: 'reminders' }]);
    // The local list/status controls do not write or request native mutations.
    await click(buttons('.cal-reminder-status')[2]!);
    expect([...host.querySelectorAll('.cal-reminder-title')].map(item => item.textContent)).toEqual(['Synthetic second reminder']);
    expect(calls()).toEqual([{ action: 'calendars' }, { action: 'events', calendarIndex: 1 }, { action: 'reminders' }]);
    await click(buttons('.cal-reminder-status')[1]!);
    await click(buttons('.cal-reminder-status')[0]!);
    expect(host.querySelectorAll('.cal-reminder')).toHaveLength(2);
    // A refresh is sent explicitly and is aborted when the plugin settings page unmounts.
    await click(buttons('.cal-native-refresh')[0]!);
    await until(() => pending.length === 2);
    expect(pending[1]!.signal?.aborted).toBe(false);
    await ui.render({ useTheme: ui.useTheme });
    await until(() => localTitle() === 'Synthetic local event');
    expect(pending[1]!.signal?.aborted).toBe(true);
    expect(host.querySelector('.cal-reminder, .cal-reminders')).toBeNull();
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBeNull();
    // A late reply from the abandoned surface is ignored; the local planner and its storage remain intact.
    reminderSnapshot = { lists: [], reminders: [] };
    await act(async () => { pending[1]!.resolve({ ok: true, value: fresh(reminderSnapshot) }); await Promise.resolve(); });
    expect(localTitle()).toBe('Synthetic local event');
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBeNull();
    expect(ui.store.events?.events).toMatchObject([{ id: 'synthetic-local-record' }]);
    expect(nativeCalls.map(call => call.payload.action).filter(action => action !== 'calendars' && action !== 'events' && action !== 'reminders')).toEqual([]);
    ui.dispose();
  });
});
