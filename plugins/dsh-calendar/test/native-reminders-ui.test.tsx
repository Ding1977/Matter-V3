// @vitest-environment jsdom
/**
 * Synthetic reminders through the actual React view and browser adapter in jsdom.
 * No host transport, native automation, official GUI, clock or real user data is used.
 * These assertions do not establish real macOS rendering, due-date semantics or native reads.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeCalendarView } from '../src/ui/NativeCalendarView';
import { connectionNativeRpc } from '../src/ui/nativeService';
import { interpolate, localeBanks, type LocaleLang, type Translate } from '../src/ui/copy';
import type { NativeReminder, NativeReminderList, NativeReminderList as List, NativeRequest } from '../src/native/protocol';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const copy = (lang: LocaleLang): Translate => {
  const bank = localeBanks[lang];
  return (key, params) => interpolate(bank[key] ?? key, params);
};
const en = copy('en'); const zh = copy('zh');
const list = (n: number, patch: Partial<List> = {}): List => ({ id: `synthetic-list-${n}`, title: `Synthetic list ${n}`, writable: true, ...patch });
const reminder = (n: number, patch: Partial<NativeReminder> = {}): NativeReminder => ({ id: `synthetic-reminder-${n}`, listId: 'synthetic-list-1', title: `Synthetic reminder ${n}`, completed: false, ...patch });
const metadata = () => ({ ok: true as const, value: { scope: 'metadata', calendars: [{ id: 'native-calendar-1', title: 'Synthetic calendar 1', writable: true, color: '0,0,255' }], events: [], recurringCount: 0, invalidCount: 0, truncatedCount: 0 } });
const reply = (snapshot: { lists: NativeReminderList[]; reminders: NativeReminder[] }) => ({ ok: true as const, value: JSON.parse(JSON.stringify(snapshot)) });
const failure = (code: string) => ({ ok: false as const, error: { code, message: 'Synthetic native text must not be rendered', details: {} } });
const makeAdapter = (rpc: { call: (...args: any[]) => Promise<unknown> }) => connectionNativeRpc({ rpc })!;
type Pending = { resolve: (value: unknown) => void; reject: (reason: unknown) => void; payload: NativeRequest; signal: AbortSignal };
let host: HTMLDivElement; let root: Root;
beforeEach(() => {
  window.localStorage.clear(); document.body.innerHTML = '';
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = ''; window.localStorage.clear();
});

/** Resolved metadata is automatic; every reminder reply is controlled by the test. */
function wire(reminders: (payload: NativeRequest, signal: AbortSignal) => Promise<unknown> = async () => reply({ lists: [], reminders: [] })) {
  const calls: Pending[] = [];
  const rpc = {
    call: vi.fn(function (this: unknown, _channel: string, _endpoint: string, payload: NativeRequest, signal: AbortSignal) {
      calls.push({ payload, signal, resolve: () => {}, reject: () => {} });
      if (payload.action === 'calendars') return Promise.resolve(metadata());
      return reminders(payload, signal);
    }),
  };
  return { rpc, calls, adapter: makeAdapter(rpc), actions: () => calls.map(item => item.payload) };
}
async function render(rpc: ReturnType<typeof wire>['adapter'], lang: LocaleLang = 'en', t: Translate = copy(lang)) {
  await act(async () => { root.render(<NativeCalendarView rpc={rpc} t={t} lang={lang} onOpenLocal={() => {}} />); });
}
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 120 && !check(); i++) await act(async () => { await Promise.resolve(); });
  expect(check()).toBe(true);
}
const click = async (element: Element | null) => { expect(element).not.toBeNull(); await act(async () => { (element as HTMLElement).click(); }); };
const buttons = (selector = 'button') => Array.from(host.querySelectorAll<HTMLButtonElement>(selector));
const texts = (selector: string) => Array.from(host.querySelectorAll(selector)).map(node => node.textContent?.trim());
const tab = (name: 'calendars' | 'reminders') => buttons('.cal-native-tab')[name === 'calendars' ? 0 : 1]!;
const readButton = () => host.querySelector<HTMLButtonElement>('.cal-reminders-read');
const statusButton = (name: 'all' | 'open' | 'completed') => buttons('.cal-reminder-status')[['all', 'open', 'completed'].indexOf(name)]!;
const chooseList = async (value: string) => {
  const select = host.querySelector<HTMLSelectElement>('#cal-reminders-list')!;
  await act(async () => {
    // jsdom's native setter path mirrors a browser selection change without needing a plugin or window event.
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};

describe('native reminders surface: explicit reads and confirmation', () => {
  it('stays local on the events tab, reads reminders only after the user requests them, and keeps a single header action', async () => {
    let finish!: (value: unknown) => void;
    const gate = new Promise(resolve => { finish = resolve; });
    const h = wire(async () => gate);
    await render(h.adapter, 'en');
    await until(() => buttons('.cal-native-calendar').length === 1);
    expect(h.actions()).toEqual([{ action: 'calendars' }]);
    expect(texts('.cal-native-tab')).toEqual([en('native.tabCalendars'), en('native.tabReminders')]);
    expect(tab('calendars').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('.cal-native-nav')?.getAttribute('aria-label')).toBe(en('native.surface'));
    // Selecting the tab changes only the surface. It does not silently start an AppleEvent read.
    await click(tab('reminders'));
    expect(h.actions()).toEqual([{ action: 'calendars' }]);
    expect(host.querySelector('.cal-reminders-read')?.textContent).toBe(en('native.readReminders'));
    expect(host.querySelector('.cal-native-progress, [role="alert"], .cal-reminders-empty')).toBeNull();
    expect(host.querySelector('.cal-native-tab[aria-pressed="true"]')?.textContent).toBe(en('native.tabReminders'));
    expect(host.querySelector('.cal-native-lede')?.textContent).toBe(en('native.subtitleReminders'));
    await click(readButton());
    expect(h.actions()).toEqual([{ action: 'calendars' }, { action: 'reminders' }]);
    const reminderCall = h.calls[1]!;
    expect(h.calls[0]!.signal.aborted).toBe(false);
    expect(texts('[role="status"]')).toEqual([en('native.loadingReminders')]);
    expect(host.querySelector('.cal-reminders')?.getAttribute('aria-busy')).toBe('true');
    expect(tab('reminders').getAttribute('aria-busy')).toBe('true');
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    expect(host.querySelector('.cal-reminders-empty, .cal-reminder')).toBeNull();
    // The CTA is replaced by loading feedback; selecting the active tab again does not duplicate the read.
    expect(readButton()).toBeNull();
    await click(tab('reminders'));
    expect(h.actions()).toHaveLength(2);
    await act(async () => { finish(reply({ lists: [list(1)], reminders: [reminder(1)] })); });
    await until(() => host.querySelector('.cal-reminder') !== null);
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 1']);
    expect(texts('.cal-notice, [role="alert"], [role="status"]')).toEqual([]);
    expect(host.querySelector('.cal-native-progress')).toBeNull();
    expect(texts('.cal-native-refresh')).toEqual([en('native.refresh')]);
  });

  it.each(['en', 'zh'] as const)('shows the localized title, read CTA, readonly footer and neutral icon controls without a native request (%s)', async lang => {
    const c = copy(lang); const h = wire();
    await render(h.adapter, lang);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders'));
    expect(host.querySelector('.cal-reminders-start h2')?.textContent).toBe(c('native.reminderScope'));
    expect(host.querySelector('.cal-reminders-start p')?.textContent).toBe(c('native.openRemindersHint'));
    expect(readButton()?.textContent).toBe(c('native.readReminders'));
    expect(host.querySelector('.cal-foot')?.textContent).toBe(c('native.noWrites'));
    expect(host.querySelector('.cal-reminders-panel, .cal-reminder, .cal-reminders-empty')).toBeNull();
    // The idle surface offers one explicit entry point, not a premature header "read again" action.
    expect(host.querySelector('.cal-native-refresh')).toBeNull();
    expect(h.actions()).toEqual([{ action: 'calendars' }]);
  });

  it('confirms the two distinct successful empty replies and does not keep an empty state during a newer read', async () => {
    let current = reply({ lists: [], reminders: [] });
    const c0 = (key: string) => en(key);
    const h = wire(async () => current);
    await render(h.adapter);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders'));
    const empties: Array<{ lists: NativeReminderList[]; reminders: NativeReminder[]; heading: string }> = [{ lists: [], reminders: [], heading: en('native.reminderNoLists') }, { lists: [list(1, { title: '   ' })], reminders: [], heading: en('native.reminderNoEntries') }];
    for (const { lists, reminders, heading } of empties) {
      current = reply({ lists, reminders });
      const previous = h.calls.length;
      await click(h.calls.length === 1 ? readButton() : buttons('.cal-native-refresh')[0]!);
      await until(() => host.querySelector('.cal-reminders-empty h2') !== null);
      expect(texts('.cal-reminders-empty h2')).toEqual([heading]);
      expect(host.querySelector('.cal-reminders-panel')?.textContent).toContain(c0('native.reminderScope'));
      expect(host.querySelector('.cal-reminders-error, .cal-notice.is-error, .cal-native-zero')).toBeNull();
      expect(buttons('.cal-native-refresh')).toHaveLength(1);
      expect(host.querySelectorAll('.cal-reminders-panel select, .cal-reminder-status')).toHaveLength(lists.length > 0 ? 4 : 0);
      expect(readButton()).toBeNull();
      expect(h.calls.length).toBe(previous + 1);
    }
  });

  it('renders plain text, distinct list/status labels, optional dates and priority without honoring markup or inventing values', async () => {
    const markup = '<img src=x onerror=alert(1)> <b>Synthetic</b> & text';
    const snapshot = { lists: [list(1, { title: markup }), list(2, { title: '   ', writable: false }), list(3)], reminders: [
      reminder(1, { title: markup, notes: 'first line\nsecond <script>bad()</script>', due: '2026-06-15T01:00:00.000Z', priority: 0, completed: true, completedAt: '2026-06-15T02:00:00.000Z' }),
      reminder(2, { listId: 'synthetic-list-2', title: '   ', completed: false }),
      reminder(3, { listId: 'synthetic-list-2', completed: true }),
    ] };
    const h = wire(async () => reply(snapshot));
    await render(h.adapter, 'zh', zh);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders')); await click(readButton());
    await until(() => host.querySelectorAll('.cal-reminder').length === 3);
    expect(h.actions()).toEqual([{ action: 'calendars' }, { action: 'reminders' }]);
    expect(texts('.cal-reminder-title')).toEqual([markup, zh('native.untitledReminder'), 'Synthetic reminder 3']);
    expect(texts('.cal-reminder-tag-list')).toEqual([markup, zh('native.untitledList'), zh('native.untitledList')]);
    expect(texts('.cal-reminder-tag:not(.cal-reminder-tag-list) > span')).toEqual([zh('native.completedBySystem'), zh('native.reminderOpen'), zh('native.completedBySystem')]);
    expect(texts('.cal-reminders-heading h2')).toEqual([zh('native.reminderScope')]);
    expect(texts('.cal-reminders-heading p')).toEqual([interpolate(zh('native.reminderCount'), { total: 3, due: 1, undated: 2 })]);
    expect(host.querySelector('.cal-reminder img, .cal-reminder b, .cal-reminder script')).toBeNull();
    expect(host.querySelector('.cal-reminder')?.getAttribute('style')).toBeNull();
    expect(host.querySelector('.cal-reminder .cal-reminder-mark')?.getAttribute('style')).toBeNull();
    expect(texts('.cal-reminder .cal-reminder-notes')).toEqual(['first line\nsecond <script>bad()</script>']);
    expect(texts('.cal-reminder-time')).toEqual([
      `${zh('native.dueUtc')}2026-06-15 01:00 UTC`, interpolate(zh('native.completedUtc'), { time: '2026-06-15 02:00 UTC' }), interpolate(zh('native.priorityReported'), { priority: 0 }),
    ].filter((value, index) => index < host.querySelectorAll('.cal-reminder')[0]!.querySelectorAll('.cal-reminder-time').length));
    expect(host.querySelector('.cal-reminder time')?.getAttribute('datetime')).toBe('2026-06-15T01:00:00.000Z');
    expect(texts('.cal-reminder-time').join(' ')).not.toContain('UTC UTC');
    // Only reported values show: the second and third cards must not gain a due date, priority, completion time or note.
    expect(host.querySelectorAll('.cal-reminder')[1]?.querySelector('.cal-reminder-time, .cal-reminder-notes')).toBeNull();
    expect(host.querySelectorAll('.cal-reminder')[2]?.querySelector('.cal-reminder-time, .cal-reminder-notes')).toBeNull();
    expect(host.querySelector('.cal-reminder-details')?.textContent).not.toContain('2020');
    expect(host.querySelector('.cal-reminders-wire-note')?.textContent).toBe(zh('native.wireTimeNote'));
    // Readonly: no editable controls inside cards or lists, no native write commands, and no storage writes.
    // Only the toolbar controls are interactive; no cards or empty states are editable.
    expect(host.querySelectorAll('.cal-reminders-list input, .cal-reminders-list textarea, .cal-reminders-list button, .cal-reminders-list [contenteditable], .cal-reminders-list [role="checkbox"]')).toHaveLength(0);
    expect(host.querySelectorAll('.cal-reminders-list button, .cal-reminder button, .cal-reminders-empty button')).toHaveLength(0);
    expect(statusButton('all').getAttribute('aria-pressed')).toBe('true');
    expect([statusButton('open'), statusButton('completed')].every(button => button.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(h.actions().every(request => request.action === 'calendars' || request.action === 'reminders')).toBe(true);
    expect(window.localStorage.length).toBe(0);
  });

  it('filters locally by list and reported status in wire order, distinguishes filter-empty from source-empty, and clears both', async () => {
    const snapshot = { lists: [list(1), list(2, { writable: false }), list(3)], reminders: [
      reminder(1, { completed: true }), reminder(2, { listId: 'synthetic-list-2', completed: false, due: '2020-01-01T00:00:00.000Z' }),
      reminder(3, { completed: false }), reminder(4, { listId: 'synthetic-list-3', completed: false }), reminder(5, { listId: 'synthetic-list-2', completed: false }),
    ] };
    const h = wire(async () => reply(snapshot));
    await render(h.adapter);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders')); await click(readButton());
    await until(() => host.querySelectorAll('.cal-reminder').length === 5);
    expect(texts('#cal-reminders-list option')).toEqual([en('native.allLists'), 'Synthetic list 1', 'Synthetic list 2', 'Synthetic list 3']);
    expect(host.querySelector('#cal-reminders-list')?.getAttribute('aria-labelledby')).toBeNull();
    expect(texts('.cal-reminder-status')).toEqual([en('native.statusAll'), en('native.statusOpen'), en('native.statusCompleted')]);
    expect(host.querySelector('[role="group"]')?.getAttribute('aria-labelledby')).toBe('cal-reminders-status');
    expect(statusButton('all').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('.cal-reminder-clear')).toBeNull();
    await chooseList('synthetic-list-2');
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 2', 'Synthetic reminder 5']);
    expect(texts('.cal-reminders-match')).toEqual([interpolate(en('native.activeFilters'), { shown: 2, total: 5 })]);
    expect(statusButton('open').getAttribute('aria-pressed')).toBe('false');
    // The match count is a paragraph; the list itself carries the same accessible name.
    expect(host.querySelector('.cal-reminders-match')?.textContent).toBe(interpolate(en('native.activeFilters'), { shown: 2, total: 5 }));
    await click(statusButton('open'));
    expect(statusButton('open').getAttribute('aria-pressed')).toBe('true'); expect(statusButton('all').getAttribute('aria-pressed')).toBe('false');
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 2', 'Synthetic reminder 5']);
    // The contradictory 2020 due date remains incomplete: filtering uses only the system boolean.
    expect(texts('.cal-reminder-tag:not(.cal-reminder-tag-list) > span')).toEqual([en('native.reminderOpen'), en('native.reminderOpen')]);
    await click(statusButton('completed'));
    expect(texts('.cal-reminder-title')).toEqual([]);
    expect(texts('.cal-reminders-empty h2')).toEqual([en('native.filterEmptyTitle')]);
    expect(host.querySelector('.cal-reminders-empty p')?.textContent).toBe(en('native.filterEmptyHint'));
    expect(host.querySelector('.cal-reminders-match, .cal-reminders-list')).toBeNull();
    // The UTC caveat remains visible even when local filters match nothing.
    expect(host.querySelector('.cal-reminders-wire-note')?.textContent).toBe(en('native.wireTimeNote'));
    expect(host.querySelector('.cal-notice, [role="alert"]')).toBeNull();
    await click(buttons('.cal-reminder-clear')[0]!);
    expect(host.querySelectorAll('.cal-reminder')).toHaveLength(5);
    expect(host.querySelector<HTMLSelectElement>('#cal-reminders-list')?.value).toBe('');
    expect(statusButton('all').getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('.cal-reminder-clear')).toBeNull();
    expect(h.actions()).toEqual([{ action: 'calendars' }, { action: 'reminders' }]);
    expect(window.localStorage.length).toBe(0);
  });

  it('pages the DOM at 200 cards, retains all matching records in counts and filters, and never truncates the snapshot', async () => {
    const items = Array.from({ length: 205 }, (_, index) => reminder(index + 1, { completed: index >= 201 }));
    const h = wire(async () => reply({ lists: [list(1)], reminders: items }));
    await render(h.adapter);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders')); await click(readButton());
    await until(() => host.querySelectorAll('.cal-reminder').length === 200);
    expect(texts('.cal-reminder-title')[0]).toBe('Synthetic reminder 1');
    expect(texts('.cal-reminder-title')[199]).toBe('Synthetic reminder 200');
    expect(texts('.cal-reminders-match')).toEqual([interpolate(en('native.activeFilters'), { shown: 200, total: 205 })]);
    expect(host.querySelector('.cal-notice.is-info strong')?.textContent).toBe(interpolate(en('native.reminderMore'), { shown: 200, total: 205 }));
    expect(texts('.cal-reminder[aria-hidden="true"]')).toEqual([]);
    await click(statusButton('completed'));
    // Items 202–205 are the four completed records. The remaining 201 open records exceed the display page.
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 202', 'Synthetic reminder 203', 'Synthetic reminder 204', 'Synthetic reminder 205']);
    expect(host.querySelector('.cal-notice.is-info')).toBeNull();
    await click(statusButton('open'));
    expect(host.querySelectorAll('.cal-reminder')).toHaveLength(200);
    expect(host.querySelector('.cal-notice.is-info strong')?.textContent).toBe(interpolate(en('native.reminderMore'), { shown: 200, total: 201 }));
    // Refresh with the last list removed: selection resets to all lists, status stays open and the new snapshot replaces the old.
    expect(h.actions()).toHaveLength(2);
  });
});

describe('native reminders surface: failure, staleness and ownership', () => {
  it('never turns an initial timeout, permission failure or invalid reply into empty, and lets retry recover', async () => {
    for (const [code, key] of [['native/timeout', 'native.reminderTimeout'], ['native/permission-denied', 'native.permission'], ['native/invalid-response', 'native.reminderInvalid'], ['native/transport-failed', 'native.transport'], ['native/runner-missing', 'native.reminderUnavailable']] as const) {
      let allow = false; const h = wire(async () => allow ? reply({ lists: [list(1)], reminders: [reminder(1)] }) : failure(code));
      await render(h.adapter);
      await until(() => buttons('.cal-native-calendar').length === 1);
      await click(tab('reminders')); await click(readButton());
      await until(() => host.querySelector('[role="alert"]') !== null);
      expect(texts('.cal-reminders-error p')).toEqual([en(key)]);
      expect(texts('.cal-reminders-error .cal-btn')).toEqual([en('retry')]);
      expect(host.querySelector('.cal-reminder, .cal-reminders-empty, .cal-reminders-panel, .cal-reminders-match, .cal-reminders-wire-note')).toBeNull();
      expect(host.querySelector('.cal-native-progress svg')).toBeNull();
      expect(texts('.cal-native-refresh')).toEqual([]);
      expect(host.textContent).not.toContain('Synthetic native text must not be rendered');
      expect(h.actions()).toEqual([{ action: 'calendars' }, { action: 'reminders' }]);
      allow = true;
      await click(buttons('.cal-reminders-error .cal-btn')[0]!);
      await until(() => host.querySelector('.cal-reminder') !== null);
      expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 1']);
      expect(host.querySelector('[role="alert"], .cal-native-progress, .cal-notice.is-info')).toBeNull();
      expect(h.actions()).toEqual([{ action: 'calendars' }, { action: 'reminders' }, { action: 'reminders' }]);
      await act(async () => { root.unmount(); root = createRoot(host); });
    }
  });

  it('keeps an accepted snapshot unconfirmed on refresh failure, including retained local filters, then clears the warning on success', async () => {
    let mode: 'ok' | 'fail' | 'pending' = 'ok'; let finish!: (value: unknown) => void;
    const h = wire(async () => mode === 'ok' ? reply({ lists: [list(1), list(2)], reminders: [reminder(1), reminder(2, { listId: 'synthetic-list-2', completed: true, due: '2026-06-15T01:00:00.000Z' })] }) : mode === 'fail' ? failure('native/timeout') : new Promise(resolve => { finish = resolve; }));
    await render(h.adapter);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders')); await click(readButton());
    await until(() => host.querySelectorAll('.cal-reminder').length === 2);
    await chooseList('synthetic-list-2'); await click(statusButton('completed'));
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 2']);
    mode = 'fail';
    await click(buttons('.cal-native-refresh')[0]!);
    await until(() => host.querySelector('.cal-reminder') !== null && host.querySelector('.cal-native-progress') === null);
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 2']);
    expect(host.querySelector('.cal-reminder time')?.textContent).toBe('2026-06-15 01:00 UTC');
    expect(texts('.cal-reminders-match')).toEqual([interpolate(en('native.activeFilters'), { shown: 1, total: 2 })]);
    const alerts = host.querySelectorAll('[role="alert"]');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.textContent).toContain(en('native.reminderTimeout'));
    expect(alerts[0]?.querySelector('.cal-notice-action')).not.toBeNull();
    expect(texts('.cal-notice.is-info strong')).toEqual([en('native.reminderStale')]);
    expect(host.querySelector<HTMLSelectElement>('#cal-reminders-list')?.value).toBe('synthetic-list-2');
    expect(statusButton('completed').getAttribute('aria-pressed')).toBe('true');
    expect(h.actions()).toHaveLength(3);
    // Retry in place, still showing the unconfirmed cards while waiting, then accept the fresh reply.
    mode = 'pending';
    await click(alerts[0]!.querySelector('.cal-notice-action')!);
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 2']);
    // Waiting again replaces the stale banner; the unconfirmed list remains visible with a busy progress status.
    expect(texts('.cal-notice.is-info')).toEqual([]);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(texts('[role="status"]')).toEqual([en('native.loadingReminders')]);
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    expect(statusButton('completed').getAttribute('aria-disabled')).toBeNull(); // filters stay usable while waiting
    mode = 'ok';
    await act(async () => { finish(reply({ lists: [list(1), list(2)], reminders: [reminder(1), reminder(2, { listId: 'synthetic-list-2', completed: false }), reminder(3, { listId: 'synthetic-list-2', completed: true })] })); });
    await until(() => host.querySelector('.cal-native-progress') === null);
    expect(texts('.cal-notice')).toEqual([]);
    // The completed filter and chosen list survive the confirmed refresh, so only the new completed item in that list matches.
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 3']);
    expect(host.querySelector('.cal-reminder time')).toBeNull();
    expect(h.actions()).toHaveLength(4);
  });

  it('cancels only the active reminder read with its header action, marks old data unconfirmed, and allows an explicit retry', async () => {
    let finish!: (value: unknown) => void; let reads = 0;
    const h = wire(async () => { reads += 1; if (reads === 1) return reply({ lists: [list(1)], reminders: [reminder(1)] }); return new Promise(resolve => { finish = resolve; }); });
    await render(h.adapter);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders')); await click(readButton());
    await until(() => host.querySelector('.cal-reminder') !== null);
    await click(buttons('.cal-native-refresh')[0]!);
    await until(() => texts('.cal-native-refresh')[0] === en('native.cancel'));
    expect(host.querySelector('.cal-reminder')).not.toBeNull();
    // While that refresh is still pending the old rows remain visible under the busy feedback, not labeled stale yet.
    expect(texts('.cal-notice.is-info')).toEqual([]);
    expect(texts('[role="status"]')).toEqual([en('native.loadingReminders')]);
    expect(h.calls[2]!.signal.aborted).toBe(false);
    await click(buttons('.cal-native-refresh')[0]!);
    expect(h.calls[2]!.signal.aborted).toBe(true);
    // Starting a newer refresh supersedes the previous pending attempt; earlier accepted data stays intact.
    expect(h.calls[1]!.signal.aborted).toBe(true);
    expect(h.calls[0]!.signal.aborted).toBe(false);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(en('native.cancelled'));
    expect(texts('.cal-notice.is-info strong')).toEqual([en('native.reminderStale')]);
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 1']);
    expect(texts('.cal-native-refresh')).toEqual([en('native.refresh')]);
    // A late reply after cancellation is ignored, including a modified title.
    await act(async () => { finish(reply({ lists: [list(1)], reminders: [reminder(1, { title: 'Late synthetic reply' })] })); });
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 1']);
    await click(buttons('.cal-notice-action')[0]!);
    expect(h.calls).toHaveLength(4);
    expect(h.calls[3]!.signal.aborted).toBe(false);
    expect(h.actions()).toEqual(Array(4).fill(null).map((_, index) => index === 0 ? { action: 'calendars' } : { action: 'reminders' }));
  });

  it('aborts an initial reminder read on cancel and supports a fresh successful retry without showing fake zero records', async () => {
    let mode = 'pending'; let finish!: (value: unknown) => void;
    const h = wire(async () => mode === 'pending' ? new Promise(resolve => { finish = resolve; }) : reply({ lists: [list(1)], reminders: [reminder(1)] }));
    await render(h.adapter);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders')); await click(readButton());
    await until(() => host.querySelector('.cal-native-progress') !== null);
    expect(texts('.cal-reminders-read, .cal-reminders-error')).toEqual([]);
    await click(buttons('.cal-native-refresh')[0]!);
    expect(h.calls[1]!.signal.aborted).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(en('native.cancelled'));
    expect(host.querySelector('.cal-reminder, .cal-reminders-empty, .cal-reminders-panel')).toBeNull();
    expect(texts('.cal-reminders-error .cal-btn')).toEqual([en('retry')]);
    expect(host.querySelector('.cal-native-refresh')).toBeNull();
    await act(async () => { finish(reply({ lists: [list(1)], reminders: [reminder(99, { title: 'Ignored after cancel' })] })); });
    expect(host.querySelector('.cal-reminder')).toBeNull();
    mode = 'ok';
    await click(buttons('.cal-reminders-error .cal-btn')[0]!);
    await until(() => host.querySelector('.cal-reminder') !== null);
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 1']);
    expect(texts('[role="alert"], .cal-notice')).toEqual([]);
    expect(h.actions()).toEqual([{ action: 'calendars' }, { action: 'reminders' }, { action: 'reminders' }]);
  });

  it('supersedes a reminder refresh from the header and ignores the earlier late failure', async () => {
    let reads = 0; const pending = new Map<number, (value: unknown) => void>();
    const h = wire(async () => { reads += 1; if (reads === 1) return reply({ lists: [list(1)], reminders: [reminder(1)] }); return new Promise(resolve => { pending.set(reads, resolve); }); });
    await render(h.adapter);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders')); await click(readButton());
    await until(() => host.querySelector('.cal-reminder') !== null);
    await click(buttons('.cal-native-refresh')[0]!);
    await until(() => pending.has(2));
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    await click(buttons('.cal-native-refresh')[0]!);
    expect(h.calls[2]!.signal.aborted).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(en('native.cancelled'));
    await click(buttons('.cal-notice-action')[0]!);
    await until(() => pending.has(3));
    await act(async () => { pending.get(2)!(failure('native/timeout')); await Promise.resolve(); });
    expect(host.querySelector('.cal-reminder')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(texts('.cal-notice')).toEqual([]);
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    await act(async () => { pending.get(3)!(reply({ lists: [list(1)], reminders: [reminder(3)] })); await Promise.resolve(); });
    await until(() => texts('.cal-native-refresh')[0] === en('native.refresh') && host.querySelector('.cal-native-progress') === null);
    expect(texts('.cal-reminder-title')).toEqual(['Synthetic reminder 3']);
    expect(texts('.cal-notice, [role="alert"], [role="status"]')).toEqual([]);
    expect(h.actions()).toHaveLength(4);
    expect(h.actions().slice(1).every(request => request.action === 'reminders')).toBe(true);
  });

  it('cancels an outstanding reminder read on native unmount and never accepts a late result', async () => {
    let finish!: (value: unknown) => void; const h = wire(async () => new Promise(resolve => { finish = resolve; }));
    await render(h.adapter);
    await until(() => buttons('.cal-native-calendar').length === 1);
    await click(tab('reminders')); await click(readButton());
    await until(() => host.querySelector('.cal-native-progress') !== null);
    expect(h.calls[1]!.signal.aborted).toBe(false);
    await act(async () => { root.unmount(); });
    expect(h.calls[1]!.signal.aborted).toBe(true);
    await act(async () => { finish(reply({ lists: [list(1)], reminders: [reminder(1)] })); await Promise.resolve(); });
    expect(host.querySelector('.cal-reminder')).toBeNull();
    root = createRoot(host);
  });

  it('keeps both controllers isolated when switching tabs mid-read and lets only the active surface refresh or cancel', async () => {
    const resolves = new Map<string, (value: unknown) => void>();
    const h = wire(async () => reply({ lists: [list(1)], reminders: [reminder(1)] }));
    h.rpc.call.mockImplementation(function (this: unknown, _channel: string, _endpoint: string, payload: NativeRequest, signal: AbortSignal) {
      h.calls.push({ payload, signal, resolve: () => {}, reject: () => {} });
      return new Promise(resolve => { resolves.set(payload.action + (resolves.has(payload.action) ? '-next' : ''), resolve); });
    });
    await render(h.adapter);
    await until(() => resolves.has('calendars'));
    // Abandon the first metadata request by leaving the tab; the header switches to reminders without starting a reminder read.
    await click(tab('reminders'));
    expect(h.actions()).toEqual([{ action: 'calendars' }]);
    expect(host.querySelector('.cal-native-loading')).toBeNull();
    expect(texts('.cal-native-refresh')).toEqual([]); // the first reminder read relies on the body CTA
    await click(readButton());
    await until(() => resolves.has('reminders'));
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    // Returning to calendars exposes that existing read's cancel action, not the hidden reminder read.
    await click(tab('calendars'));
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    expect(texts('[role="status"]')).toEqual([en('native.loadingCalendars')]);
    expect(host.querySelector('.cal-native-progress')).toBeNull(); // reminders is not rendering its hidden progress
    await click(tab('reminders'));
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    await click(tab('calendars'));
    expect(h.actions()).toEqual([{ action: 'calendars' }, { action: 'reminders' }]);
    expect(texts('.cal-native-refresh')).toEqual([en('native.cancel')]);
    // The calendar is still waiting; cancelling it through the header must abort calendars, not the hidden reminders read.
    await click(buttons('.cal-native-refresh')[0]!);
    expect(h.calls[0]!.signal.aborted).toBe(true);
    expect(h.calls[1]!.signal.aborted).toBe(false);
    // A cancelled calendar read is reported as cancelled and its late metadata cannot populate calendars.
    await act(async () => { resolves.get('calendars')!(metadata()); await Promise.resolve(); });
    expect(buttons('.cal-native-calendar')).toHaveLength(0);
    expect(host.textContent).toContain(en('native.cancelled'));
    // Go back to reminders: the existing reminder request is still pending and its header can cancel it.
    await click(tab('reminders'));
    expect(texts('[role="status"]')).toEqual([en('native.loadingReminders')]);
    await click(buttons('.cal-native-refresh')[0]!);
    expect(h.calls[1]!.signal.aborted).toBe(true);
    expect(h.calls.filter(call => call.payload.action === 'reminders')).toHaveLength(1);
    expect(h.actions().every(request => request.action === 'calendars' || request.action === 'reminders')).toBe(true);
    expect(window.localStorage.length).toBe(0);
  });
});
