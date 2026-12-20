// @vitest-environment jsdom
/**
 * Synthetic native envelopes through the real browser adapter and view. No host
 * transport, official GUI, native automation or real user data participates.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeCalendarView } from '../src/ui/NativeCalendarView';
import { connectionNativeRpc } from '../src/ui/nativeService';
import { localeBanks, interpolate, type LocaleLang, type Translate } from '../src/ui/copy';
import { NATIVE_CHANNEL, NATIVE_ENDPOINT, type NativeCalendar, type NativeEvent, type NativeRequest } from '../src/native/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const copy = (lang: LocaleLang): Translate => {
  const dictionary = localeBanks[lang];
  return (key, params) => {
    return interpolate(dictionary[key] ?? key, params);
  };
};
const en = copy('en');
const zh = copy('zh');
const calendar = (n: number, writable: boolean = true): NativeCalendar => ({ id: `native-calendar-${n}`, title: `Synthetic calendar ${n}`, writable, color: '0,0,255' });
const event = (overrides: Partial<NativeEvent> = {}): NativeEvent => ({
  uid: 'synthetic-event-1', calendarIndex: 1, calendarTitle: 'Synthetic calendar 1', title: 'Synthetic event',
  start: '2026-06-15T01:00:00.000Z', end: '2026-06-15T02:00:00.000Z', allDay: false, recurring: false, ...overrides,
});
type SyntheticEnvelope = { ok: true; value: { scope: string; calendars: NativeCalendar[]; events: NativeEvent[]; recurringCount: number; invalidCount: number; truncatedCount: number } };
const metadata = (calendars: NativeCalendar[] = [calendar(1)]): SyntheticEnvelope => ({ ok: true, value: { scope: 'metadata', calendars, events: [], recurringCount: 0, invalidCount: 0, truncatedCount: 0 } });
const results = (items: NativeEvent[] = [event()], patch: Partial<SyntheticEnvelope['value']> = {}): SyntheticEnvelope => ({ ok: true, value: {
  scope: 'calendar', calendars: [calendar(1)], events: items, recurringCount: 0, invalidCount: 0, truncatedCount: 0, ...patch,
} });
const failure = (code: string) => ({ ok: false, error: { code, message: 'Synthetic non-localizable failure', details: {} } });
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

/** Responses arrive independently of timing; unresolved requests stay pending until resolved or aborted. */
type Request = { action: NativeRequest['action']; signal: AbortSignal };
function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function connection() {
  const requests: Array<Request & { channel: string; endpoint: string; payload: NativeRequest; self: unknown }> = [];
  const pending: Array<ReturnType<typeof deferred>> = [];
  const rpc = {
    async call(this: unknown, channel: string, endpoint: string, payload: NativeRequest, signal: AbortSignal) {
      const reply = deferred();
      pending.push(reply);
      requests.push({ channel, endpoint, payload, signal, action: payload.action, self: this });
      return reply.promise;
    },
  };
  return { handle: { rpc }, requests, pending };
}

function deferredService() {
  const pending: Array<{ action: NativeRequest['action']; signal: AbortSignal; resolve: (reply: unknown) => void }> = [];
  const rpc = { call: vi.fn((_channel: string, _endpoint: string, payload: NativeRequest, signal: AbortSignal) => new Promise(resolve => {
    pending.push({ action: payload.action, signal, resolve });
  })) };
  return {
    handle: { rpc },
    pending,
    /** Releases the oldest unresolved request using its own independent reply object. */
    async reply(value: unknown) {
      const next = pending.shift();
      expect(next).toBeDefined();
      await act(async () => { next!.resolve(clone(value)); await Promise.resolve(); });
    },
  };
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 120 && !check(); i++) await act(async () => { await Promise.resolve(); });
  expect(check()).toBe(true);
}

let host: HTMLDivElement;
let root: Root;
let leftCount = 0;

beforeEach(() => {
  document.body.innerHTML = '';
  host = document.body.appendChild(document.createElement('div'));
  host.dataset.scheme = 'light';
  const surface = document.createElement('div');
  surface.className = 'dsh-cal-root cal-host';
  host.appendChild(surface);
  root = createRoot(host.querySelector('.dsh-cal-root')!);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '';
  window.localStorage.clear();
  vi.restoreAllMocks();
});

async function render(rpc: ReturnType<typeof connectionNativeRpc>, lang: LocaleLang = 'en', scheme: 'light' | 'dark' = 'light') {
  host.querySelector<HTMLElement>('.dsh-cal-root')!.dataset.scheme = scheme;
  await act(async () => {
    root.render(<NativeCalendarView rpc={rpc} t={copy(lang)} lang={lang} onOpenLocal={() => { leftCount++; }} />);
  });
}

const buttons = (selector = 'button') => Array.from(host.querySelectorAll<HTMLButtonElement>(selector));
const texts = (selector: string) => Array.from(host.querySelectorAll(selector)).map(node => node.textContent?.trim());
const paragraphTexts = (selector: string) => Array.from(host.querySelectorAll(selector)).map(node => Array.from(node.querySelectorAll('p')).map(p => p.textContent));
const click = async (element: Element) => { await act(async () => { (element as HTMLButtonElement).click(); }); };
const calendarButton = (n: number) => buttons('.cal-native-calendar')[n - 1]!;

describe('native connection adapter', () => {
  it('forwards the exact wire request and caller AbortSignal with the rpc instance as receiver', async () => {
    let received: unknown[] = [];
    const rpc = { async call(this: unknown, ...args: unknown[]) { received = [this, ...args]; return { custom: 'raw-response' }; } };
    const adapter = connectionNativeRpc({ rpc });
    const control = new AbortController();
    const request: NativeRequest = { action: 'events', calendarIndex: 2 };
    expect(await adapter!(request, control.signal)).toEqual({ custom: 'raw-response' });
    expect(received).toEqual([rpc, NATIVE_CHANNEL, NATIVE_ENDPOINT, request, control.signal]);
  });

  it('leaves decode/transport failures with the controller instead of coercing them into reads', async () => {
    const transportError = new Error('Synthetic transport failure');
    const rpc = { call: vi.fn(async () => { throw transportError; }) };
    const adapter = connectionNativeRpc({ rpc });
    const signal = new AbortController().signal;
    await expect(adapter!({ action: 'calendars' }, signal)).rejects.toBe(transportError);
    expect(rpc.call).toHaveBeenCalledWith(NATIVE_CHANNEL, NATIVE_ENDPOINT, { action: 'calendars' }, signal);
  });

  it('returns no adapter for missing or malformed handles', () => {
    const getter = vi.fn(() => { throw new Error('Uninitialized connection'); });
    const rpc: unknown = { call: vi.fn() };
    const throwing: { rpc?: unknown } = {};
    Object.defineProperty(throwing, 'rpc', { get: getter });
    const absent: unknown[] = [undefined, null, true, 1, 'connection', {}, { rpc: null }, { rpc: {} }, { rpc: { call: 41 } }];
    for (const handle of absent) expect(connectionNativeRpc(handle)).toBeNull();
    expect(getter).not.toHaveBeenCalled();
    (getter as unknown as { mockImplementation: (fn: () => unknown) => void }).mockImplementation(() => ({ call: vi.fn() }));
    expect(typeof connectionNativeRpc(throwing)).toBe('function');
  });
});

describe('native read-only surface', () => {
  it('shows one loading state, then a single scoped view with a discoverable local exit', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const raw: Request[] = [];
    const rpc = async (payload: NativeRequest, signal: AbortSignal) => {
      raw.push({ action: payload.action, signal });
      await gate;
      return clone(metadata([calendar(1), calendar(2, false)]));
    };
    await render(rpc, 'en', 'dark');
    expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(texts('[role="status"]')).toEqual([en('native.loadingCalendars')]);
    expect(buttons('.cal-native-refresh')).toHaveLength(1);
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    await click(buttons('.cal-native-back')[0]!);
    expect(leftCount).toBe(1);
    expect(raw[0]?.signal.aborted).toBe(false);
    release();
    await until(() => buttons('.cal-native-calendar').length === 2);
    expect(texts('.cal-native-sidehead')).toEqual([en('native.calendars') + interpolate(en('native.calendarCount'), { total: 2, writable: 1 })]);
    expect(texts('.cal-native-calendar-access')).toEqual([en('native.writable'), en('native.locked')]);
    expect(host.querySelector('.cal-native-results h2')?.textContent).toBe(en('native.selectTitle'));
    expect(host.querySelector('[aria-busy="true"]')).toBeNull();
    expect(host.querySelector('.cal-native-results')?.getAttribute('aria-busy')).toBeNull();
    expect(texts('.cal-foot')).toEqual([en('native.noWrites')]);
    expect(buttons('.cal-native-calendar, .cal-native-refresh, .cal-native-back')).toHaveLength(4);
    expect(buttons('.cal-native-tab')).toHaveLength(2);
    expect(texts('.cal-native-tab')).toEqual([en('native.tabCalendars'), en('native.tabReminders')]);
    expect(buttons('.cal-native-tab')[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(buttons('.cal-native-tab')[1]?.getAttribute('aria-pressed')).toBe('false');
    expect(buttons('.cal-main, .cal-new-btn')).toHaveLength(0);
    expect(host.querySelector('.cal-shell.cal-native-shell')).not.toBeNull();
    expect(host.querySelector('.dsh-cal-root')?.className).toBe('dsh-cal-root cal-host');
    expect(host.querySelector<HTMLElement>('.dsh-cal-root')?.dataset.scheme).toBe('dark');
  });

  it('treats a read-only calendar selection as unsearched, never as a confirmed empty result', async () => {
    const rpc = async (request: NativeRequest) => request.action === 'calendars'
      ? metadata([calendar(1), calendar(2, false)])
      : results([], { calendars: [calendar(2, false)] });
    await render(rpc);
    await until(() => buttons('.cal-native-calendar').length === 2);
    await click(calendarButton(2));
    await until(() => buttons('.cal-native-calendar')[1]?.getAttribute('aria-busy') !== 'true');
    expect(texts('.cal-notice strong')).toEqual([en('native.notSearchedTitle')]);
    expect(texts('.cal-notice-body p')).toEqual([en('native.notSearchedHint')]);
    expect(host.querySelector('.cal-native-zero, .cal-native-eventlist')).toBeNull();
    expect(host.querySelector('.cal-stage, [role="alert"]')).toBeNull();
  });

  it('confirms a zero result only after a complete writable read and reports the counters for incomplete reads', async () => {
    for (const [lang, count] of [['en', { shown: 1, recurring: 3, invalid: 2, truncated: 1 }], ['zh', { shown: 1, recurring: 3, invalid: 2, truncated: 1 }]] as const) {
      let answer = metadata();
      await render(async () => clone(answer), lang, 'dark');
      await until(() => buttons('.cal-native-calendar').length === 1);
      answer = results([]);
      await click(calendarButton(1));
      await until(() => host.querySelector('.cal-native-zero') !== null);
      expect(texts('.cal-notice')).toEqual([]);
      expect(host.querySelector('.cal-native-zero h2')?.textContent).toBe(copy(lang)('native.confirmedEmpty'));
      expect(paragraphTexts('.cal-native-zero')).toEqual([[copy(lang)('native.confirmedHint')]]);
      expect(host.querySelector<HTMLElement>('.dsh-cal-root')?.dataset.scheme).toBe('dark');
      answer = results([event()], { recurringCount: 3, invalidCount: 2, truncatedCount: 1 });
      await click(buttons('.cal-native-refresh')[0]!);
      await until(() => host.querySelector('.cal-native-event') !== null);
      expect(host.querySelector('.cal-native-zero')).toBeNull();
      expect(texts('.cal-native-event-title')).toEqual(['Synthetic event']);
      expect(texts('.cal-notice strong')).toEqual([copy(lang)('native.partial')]);
      expect(texts('.cal-notice-body p')).toEqual([interpolate(copy(lang)('native.readSummary'), count)]);
      // Even one invisible unusable record prevents a later zero-event read from being called complete.
      answer = results([], { recurringCount: 3, invalidCount: 2, truncatedCount: 0 });
      await click(buttons('.cal-native-refresh')[0]!);
      await until(() => host.querySelector('.cal-native-progress') === null && host.querySelector('.cal-notice.is-info') !== null);
      expect(host.querySelector('.cal-native-zero')).toBeNull();
      expect(texts('.cal-notice-body p')).toEqual([interpolate(copy(lang)('native.readSummary'), { shown: 0, recurring: 3, invalid: 2, truncated: 0 })]);
      await act(async () => { root.unmount(); });
      root = createRoot(host.querySelector('.dsh-cal-root')!);
    }
  });

  it('renders sanitized plain text, exclusive all-day status and UTC wire times without honoring colors or write commands', async () => {
    const markup = '<img src=x onerror=alert(1)> <b>Synthetic</b>';
    const payload = results([
      event({ title: markup, location: '<script>bad()</script>', notes: 'first\nsecond', end: '2026-06-15T03:00:00.000Z' }),
      event({ uid: 'synthetic-event-2', title: '   ', start: '2026-06-17T00:00:00.000Z', end: '2026-06-18T00:00:00.000Z', allDay: true, recurring: false }),
    ]);
    const rpc = vi.fn(async (request: NativeRequest) => request.action === 'calendars' ? metadata() : payload);
    await render(rpc, 'zh', 'dark');
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(calendarButton(1));
    await until(() => host.querySelectorAll('.cal-native-event').length === 2);
    expect(rpc.mock.calls.map(([request]) => request)).toEqual([{ action: 'calendars' }, { action: 'events', calendarIndex: 1 }]);
    expect(texts('.cal-native-event-title')).toEqual([markup, zh('native.untitled')]);
    expect(host.querySelector('.cal-native-event img, .cal-native-event b, .cal-native-event script')).toBeNull();
    expect(host.querySelectorAll('.cal-native-event')).toHaveLength(2);
    expect(host.querySelector('.cal-native-event')?.getAttribute('style')).toBeNull();
    expect(texts('.cal-native-event-time')).toEqual(['2026-06-15 01:00 UTC→2026-06-15 03:00 UTC', zh('native.allDay')]);
    expect(texts('.cal-native-event-detail .cal-native-event-copy')).toEqual(['<script>bad()</script>', 'first\nsecond']);
    expect(host.querySelector('.cal-native-event-detail')?.textContent).not.toContain('onerror');
    // The system-reported editability badge is metadata, not an edit action. Every
    // other button belongs to the read-only chrome and only refreshes or exits.
    expect(buttons('.cal-native-calendar').map(button => texts('.cal-native-calendar .cal-native-calendar-label')[0])).toEqual(['Synthetic calendar 1']);
    expect(buttons('.cal-native-calendar').map(button => button.textContent)).toEqual([`Synthetic calendar 1${zh('native.writable')}`]);
    expect(buttons().filter(button => !button.classList.contains('cal-native-calendar') && !button.classList.contains('cal-native-tab')).map(button => button.textContent?.trim())).toEqual([zh('native.refresh'), zh('native.backLocal')]);
    expect(texts('.cal-native-tab')).toEqual([zh('native.tabCalendars'), zh('native.tabReminders')]);
    expect(host.querySelector('input, select, textarea, form, a[href], [contenteditable]:not([contenteditable="false"]), .cal-native-event button, .cal-native-eventlist [role="button"]')).toBeNull();
    expect(host.querySelector('.cal-native-event')?.getAttribute('data-color')).toBeNull();
    expect(host.querySelector('.cal-native-eventlist')?.getAttribute('aria-label')).toBe(interpolate(zh('native.eventCount'), { count: 2 }));
    expect(window.localStorage).toHaveLength(0);
  });

  it('keeps confirmed visible content on a same-calendar refresh failure, marks it unconfirmed and retries in place', async () => {
    let reply: unknown = results([event(), event({ uid: 'synthetic-event-2', title: 'Synthetic second event' })]);
    const service = deferredService();
    await render(connectionNativeRpc(service.handle));
    await service.reply(metadata());
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(calendarButton(1));
    await service.reply(reply);
    await until(() => host.querySelectorAll('.cal-native-event').length === 2);
    const title = host.querySelector('.cal-native-event-title');
    reply = failure('native/timeout');
    await click(buttons('.cal-native-refresh')[0]!);
    expect(service.pending).toHaveLength(1);
    await service.reply(reply);
    await until(() => host.querySelector('.cal-notice.is-error') !== null);
    expect(host.querySelector('.cal-native-event-title')).toBe(title);
    expect(host.querySelectorAll('.cal-native-event')).toHaveLength(2);
    expect(texts('.cal-notice.is-error strong')).toEqual([en('native.timeout')]);
    expect(texts('.cal-notice.is-info strong')).toEqual([en('native.stale')]);
    expect(host.querySelector('[role="alert"] .cal-notice-action')).not.toBeNull();
    // Retry keeps the old snapshot visible while reading; success replaces the list without stale warnings.
    reply = results([event({ uid: 'synthetic-event-3', title: 'Synthetic new result' })]);
    await click(buttons('.cal-native-refresh')[0]!);
    expect(host.querySelectorAll('.cal-native-event')).toHaveLength(2);
    expect(buttons('.cal-native-calendar')[0]?.getAttribute('aria-busy')).toBe('true');
    expect(host.querySelector('.cal-native-refresh')?.textContent).toBe(en('native.cancel'));
    expect(service.pending).toHaveLength(1);
    await service.reply(reply);
    await until(() => texts('.cal-native-event-title').join('|') === 'Synthetic new result');
    expect(texts('.cal-notice')).toEqual([]);
    expect(host.querySelector('.cal-native-progress')).toBeNull();
  });

  it('aborts a pending selection when clicking another calendar, then retains only same-calendar data', async () => {
    const rpc = vi.fn(async (request: NativeRequest) => {
      if (request.action === 'calendars') return metadata([calendar(1), calendar(2), calendar(3, false)]);
      if (request.action !== 'events') throw new Error('Unexpected synthetic request');
      if (request.calendarIndex === 1) return results([event()]);
      if (request.calendarIndex === 2) return results([event({ calendarIndex: 2, calendarTitle: 'Synthetic calendar 2', title: 'Synthetic second' })], { calendars: [calendar(2)] });
      return results([], { calendars: [calendar(3, false)] });
    });
    await render(rpc, 'zh');
    await until(() => buttons('.cal-native-calendar').length === 3);
    await click(calendarButton(1));
    await until(() => host.querySelector('.cal-native-event-title') !== null);
    const firstTitle = host.querySelector('.cal-native-event-title')?.textContent;
    await click(calendarButton(2));
    expect(rpc.mock.calls.map(([request]) => request)).toEqual([{ action: 'calendars' }, { action: 'events', calendarIndex: 1 }, { action: 'events', calendarIndex: 2 }]);
    expect(buttons('.cal-native-calendar')[1]?.getAttribute('aria-pressed')).toBe('true');
    // The immediate same-task reply has already replaced the list when the click returns.
    const secondTitle = host.querySelector('.cal-native-event-title')?.textContent;
    expect(secondTitle).not.toBe(firstTitle);
    expect(host.querySelector('.cal-native-event-title')?.textContent).toBe('Synthetic second');
    expect(host.querySelector('.cal-native-progress')).toBeNull();
    expect(buttons('.cal-native-calendar')[1]?.getAttribute('aria-busy')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await click(calendarButton(3));
    expect(host.querySelector('.cal-native-event')).toBeNull();
    expect(host.querySelector('.cal-native-event-title')).toBeNull();
    await until(() => texts('.cal-notice.is-info strong').length === 1);
    expect(texts('.cal-notice.is-info strong')).toEqual([zh('native.notSearchedTitle')]);
    expect(texts('.cal-notice-body p')).toEqual([zh('native.notSearchedHint')]);
    expect(buttons('.cal-native-calendar')[2]?.getAttribute('aria-busy')).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('.cal-native-event-title')?.textContent).not.toBe(firstTitle);
    expect(host.querySelector('.cal-native-event')).toBeNull();
    // Re-selecting the failed read-only calendar while its events request fails must not bring back the first calendar.
    expect(buttons('.cal-native-calendar')[0]?.getAttribute('aria-pressed')).toBe('false');
    expect(buttons('.cal-native-calendar')[2]?.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('.cal-native-event-title')?.textContent).not.toBe(firstTitle);
  });

  it('drops another calendar events immediately on a pending selection, and keeps its own events stale on refresh', async () => {
    const conn = connection();
    await render(connectionNativeRpc(conn.handle));
    await until(() => conn.requests.length === 1);
    await act(async () => { conn.pending[0]!.resolve(metadata([calendar(1), calendar(2)])); await Promise.resolve(); });
    await until(() => buttons('.cal-native-calendar').length === 2);
    await click(calendarButton(1));
    await act(async () => { conn.pending[1]!.resolve(results([event()])); await Promise.resolve(); });
    await until(() => texts('.cal-native-event-title').join('|') === 'Synthetic event');
    await click(calendarButton(2));
    expect(host.querySelector('.cal-native-event, .cal-native-event-title')).toBeNull();
    expect(host.querySelector('.cal-native-progress')).not.toBeNull();
    expect(conn.requests[1]?.signal.aborted).toBe(true);
    expect(conn.requests[2]?.signal.aborted).toBe(false);
    await act(async () => { conn.pending[2]!.resolve(results([event({ calendarIndex: 2, calendarTitle: 'Synthetic calendar 2', uid: 'synthetic-event-2', title: 'Synthetic second' })], { calendars: [calendar(2)] })); await Promise.resolve(); });
    await until(() => texts('.cal-native-event-title').join('|') === 'Synthetic second');
    expect(conn.requests[1]!.signal.aborted).toBe(true);
    // The aborted transport may still reject. That rejection belongs to the old request and is not a visible failure.
    await act(async () => { conn.pending[1]!.reject(new Error('Synthetic obsolete rejection')); await Promise.resolve(); });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(texts('.cal-native-event-title')).toEqual(['Synthetic second']);
    const second = host.querySelector('.cal-native-event-title');
    await click(buttons('.cal-native-refresh')[0]!);
    expect(host.querySelector('.cal-native-event-title')).toBe(second);
    expect(texts('.cal-notice strong')).toEqual([en('native.stale')]);
    expect(conn.requests[3]?.payload).toEqual({ action: 'events', calendarIndex: 2 });
    await act(async () => { conn.pending[3]!.resolve(failure('native/timeout')); await Promise.resolve(); });
    await until(() => host.querySelector('.cal-notice.is-error') !== null);
    expect(host.querySelector('.cal-native-event-title')).toBe(second);
    expect(texts('.cal-notice strong')).toEqual([en('native.timeout'), en('native.stale')]);
  });

  it('aborts a pending read when cancelled, reports the localized cancellation and lets a later retry succeed', async () => {
    const conn = connection();
    const adapter = connectionNativeRpc(conn.handle);
    await render(adapter, 'zh');
    await until(() => conn.requests.length === 1);
    expect(conn.requests[0]).toMatchObject({ channel: NATIVE_CHANNEL, endpoint: NATIVE_ENDPOINT, payload: { action: 'calendars' }, self: conn.handle.rpc });
    expect(conn.requests[0]?.signal.aborted).toBe(false);
    expect(conn.requests[0]?.payload).not.toHaveProperty('signal');
    await click(buttons('.cal-native-refresh')[0]!);
    expect(conn.requests[0]?.signal.aborted).toBe(true);
    expect(texts('.cal-native-inline-state.is-error p')).toEqual([zh('native.cancelled')]);
    expect(host.querySelector('.cal-native-loading')).toBeNull();
    // Resolution after cancellation is ignored, including a metadata response that would otherwise populate the list.
    await act(async () => { conn.pending[0]!.resolve(metadata()); await Promise.resolve(); });
    expect(buttons('.cal-native-calendar')).toHaveLength(0);
    expect(texts('.cal-native-inline-state.is-error p')).toEqual([zh('native.cancelled')]);
    await click(buttons('.cal-native-inline-state .cal-btn')[0]!);
    await until(() => conn.requests.length === 2);
    await act(async () => { conn.pending[1]!.resolve(metadata()); await Promise.resolve(); });
    await until(() => buttons('.cal-native-calendar').length === 1);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('ignores a late failure after a newer selection and cancels outstanding reads on unmount', async () => {
    const conn = connection();
    await render(connectionNativeRpc(conn.handle));
    await until(() => conn.requests.length === 1);
    await act(async () => { conn.pending[0]!.resolve(metadata([calendar(1), calendar(2, false)])); await Promise.resolve(); });
    await until(() => buttons('.cal-native-calendar').length === 2);
    await click(calendarButton(1));
    expect(buttons('.cal-native-calendar')[0]?.getAttribute('aria-busy')).toBe('true');
    await click(calendarButton(2));
    await until(() => conn.requests.length === 3);
    expect(conn.requests[1]?.signal.aborted).toBe(true);
    expect(conn.requests[1]?.payload).toEqual({ action: 'events', calendarIndex: 1 });
    expect(conn.requests[2]?.payload).toEqual({ action: 'events', calendarIndex: 2 });
    await act(async () => { conn.pending[2]!.resolve(results([], { calendars: [calendar(2, false)] })); await Promise.resolve(); });
    await until(() => texts('.cal-notice strong').includes(en('native.notSearchedTitle')));
    await act(async () => { conn.pending[1]!.resolve(failure('native/timeout')); await Promise.resolve(); });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await click(calendarButton(1));
    await until(() => conn.requests.length === 4);
    expect(conn.requests[3]?.signal.aborted).toBe(false);
    await act(async () => { root.unmount(); });
    expect(conn.requests[3]?.signal.aborted).toBe(true);
    // A reply after dispose neither reopens work nor touches a detached DOM.
    await act(async () => { conn.pending[3]!.resolve(results()); await Promise.resolve(); });
    expect(host.querySelector('.cal-native-event')).toBeNull();
    root = createRoot(host.querySelector('.dsh-cal-root')!);
  });

  it('reports invalid metadata and empty metadata honestly, with localized errors and discoverable retry', async () => {
    let reply: unknown = metadata([]);
    const service = deferredService();
    await render(connectionNativeRpc(service.handle));
    await service.reply(metadata([]));
    await until(() => host.querySelector('.cal-native-empty') !== null);
    expect(host.querySelector('.cal-native-empty h2')?.textContent).toBe(en('native.noCalendars'));
    expect(host.querySelector('.cal-native-results, .cal-native-progress')).toBeNull();
    expect(buttons('.cal-native-refresh')).toHaveLength(1);
    reply = { ok: true, value: { scope: 'metadata', calendars: [{ id: 'native-calendar-1', title: 'T', writable: true, color: null, unsafe: true }] } };
    await click(buttons('.cal-native-refresh')[0]!);
    // A malformed response fails honestly; no spinner remains once that response settles.
    await service.reply(reply);
    await until(() => host.querySelector('[role="alert"]') !== null);
    expect(texts('.cal-native-inline-state.is-error p')).toEqual([en('native.invalid')]);
    expect(host.querySelector('.cal-native-inline-state.is-error .cal-btn')).not.toBeNull();
    expect(host.querySelector('.cal-native-loading')).toBeNull();
    reply = failure('native/permission-denied');
    await click(buttons('.cal-native-inline-state .cal-btn')[0]!);
    await service.reply(reply);
    await until(() => host.querySelector('[role="alert"]') !== null);
    expect(texts('.cal-native-inline-state.is-error p')).toEqual([en('native.permission')]);
    expect(texts('.cal-native-calendars, .cal-native-event')).toEqual([]);
  });

  it('reloads with the new locale rather than retaining a disposed controller failure', async () => {
    const rpc = async () => failure('native/transport-failed');
    await render(rpc, 'en');
    await until(() => host.querySelector('[role="alert"]') !== null);
    expect(texts('.cal-native-inline-state.is-error p')).toEqual([en('native.transport')]);
    await render(rpc, 'zh');
    await until(() => host.querySelector('[role="alert"]') !== null);
    // A new translator creates a fresh read; an in-flight or completed error is never kept across controller ownership.
    expect(texts('.cal-native-inline-state.is-error p')).toEqual([zh('native.transport')]);
    expect(buttons('.cal-native-refresh')).toHaveLength(0);
    expect(buttons('.cal-native-inline-state .cal-btn')).toHaveLength(1);
  });
});

describe('native entry without a connection', () => {
  it('renders a localized unavailable state with no retry, no fake empty list and a working way back', async () => {
    let back = 0;
    for (const lang of ['en', 'zh'] as const) {
      await act(async () => { root.render(<NativeCalendarView rpc={connectionNativeRpc(undefined)} t={copy(lang)} lang={lang} onOpenLocal={() => { back++; }} />); });
      expect(host.querySelector('.cal-native-unavailable h2')?.textContent).toBe(copy(lang)('native.unavailable'));
      expect(texts('.cal-native-unavailable p')).toEqual([copy(lang)('native.noWrites')]);
      expect(host.querySelector('.cal-native-unavailable')?.getAttribute('role')).toBe('status');
      expect(buttons('.cal-native-refresh, .cal-native-calendar')).toHaveLength(0);
      expect(texts('.cal-native-back')).toEqual([copy(lang)('native.backLocal')]);
      expect(host.querySelector('main')?.getAttribute('lang')).toBe(lang === 'zh' ? 'zh-CN' : 'en');
      await click(buttons('.cal-native-back')[0]!);
    }
    expect(back).toBe(2);
  });
});
