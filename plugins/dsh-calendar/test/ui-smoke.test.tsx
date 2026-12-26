// @vitest-environment jsdom
/**
 * Isolated DOM smoke checks for the calendar surface. These run the real React
 * components against a real controller and jsdom localStorage; no host, network
 * or production installation is involved.
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { act } from 'react';
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as JsxRuntime from 'react/jsx-runtime';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CalendarView from '../src/ui/Calendar';
import { CalendarController } from '../src/ui/calendarController';
import { dictionaryFor, interpolate, localeBanks, lookup, NS, PANEL_ID, welcomeCopyFor, type LocaleLang, type Translate } from '../src/ui/copy';
import { CalendarRepository, parseStore, serializeStore, type EventStoreV1 } from '../src/domain/eventStore';
import { createFakeHostStore } from './support/fakeHostStore';
import { EVENT_STORE_KEY, type CalendarEvent } from '../src/domain/types';
import { apply as applySource, inject as sourceInject, name as sourceName } from '../src/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Mid-June 2026, local wall-clock (the runtime timezone is Asia/Shanghai). */
const NOW = new Date(2026, 5, 15, 10, 0, 0);
const fixedClock = () => new Date(NOW);

function translator(lang: LocaleLang): Translate {
  const dict = dictionaryFor(lang);
  return (key, params) => {
    const value = lookup(dict, key);
    return interpolate(typeof value === 'string' ? value : key, params);
  };
}

const zh = translator('zh');
const en = translator('en');
const zhWelcome = welcomeCopyFor(zh);

function makeController(clock = fixedClock, welcome = zhWelcome): CalendarController {
  const repo = new CalendarRepository(() => window.localStorage, EVENT_STORE_KEY, clock, welcome);
  return new CalendarController(clock, welcome, repo);
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  window.localStorage.clear();
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  document.body.innerHTML = '';
  window.localStorage.clear();
});

function seedStore(events: CalendarEvent[]): string {
  const store: EventStoreV1 = { version: 1, seeded: true, events };
  const raw = serializeStore(store);
  window.localStorage.setItem(EVENT_STORE_KEY, raw);
  return raw;
}

function fixtureEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'evt-fixture',
    title: '现有日程标题',
    start: '2026-06-15T11:00:00',
    end: '2026-06-15T12:00:00',
    allDay: false,
    color: 'cobalt',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

async function renderView(ctrl: CalendarController, lang: LocaleLang = 'zh'): Promise<void> {
  const t = translator(lang);
  function Harness() {
    const state = React.useSyncExternalStore(ctrl.subscribe, ctrl.getSnapshot, ctrl.getSnapshot);
    return <CalendarView ctrl={ctrl} state={state} t={t} lang={lang} scheme="light" />;
  }
  await act(async () => {
    root.render(<Harness />);
  });
}

/** Render with a controller already loaded, as ConnectedCalendar does after its mount effect. */
async function renderLoaded(ctrl: CalendarController, lang: LocaleLang = 'zh'): Promise<void> {
  await act(async () => { ctrl.load(); });
  await renderView(ctrl, lang);
}

function dialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function alertDialog(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="alertdialog"]');
}

function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  const matches = Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).filter(button => button.textContent?.trim() === text);
  expect(matches, `button labelled ${JSON.stringify(text)}`).toHaveLength(1);
  return matches[0]!;
}

function fieldByLabel(scope: ParentNode, labelText: string): HTMLInputElement | HTMLTextAreaElement {
  const labels = Array.from(scope.querySelectorAll<HTMLLabelElement>('label')).filter(label => label.textContent?.trim() === labelText);
  expect(labels, `label ${JSON.stringify(labelText)}`).toHaveLength(1);
  const id = labels[0]!.htmlFor;
  expect(id).toBeTruthy();
  const field = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
  expect(field, `control for ${JSON.stringify(labelText)}`).not.toBeNull();
  return field!;
}

/** Change a controlled React field through the same native event path as a browser edit. */
async function editValue(field: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = field instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  expect(typeof setter).toBe('function');
  await act(async () => {
    setter!.call(field, value);
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

async function click(element: Element): Promise<void> {
  await act(async () => { (element as HTMLElement).click(); });
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 160 && !check(); i++) await act(async () => { await Promise.resolve(); });
  expect(check()).toBe(true);
}

async function pressKey(target: Element, key: string, init: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    target.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  });
}

function gridEventButtons(title: string): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.cal-main .cal-month-grid .cal-event')).filter(button => button.querySelector('.cal-event-title')?.textContent?.trim() === title);
}

/** The right rail's primary create action; the header only carries layout toggles. */
function toolbarNewButton(): HTMLButtonElement {
  const button = container.querySelector<HTMLButtonElement>('.cal-rail-new');
  expect(button, 'right rail new-event button').not.toBeNull();
  return button!;
}

/** Minimal host services matching the surface client.tsx consumes. */
function createHost(options: { storage?: boolean } = {}) {
  let activeLang: LocaleLang = 'zh';
  const effects: Array<{ label: string | undefined; cleanup: unknown }> = [];
  const calls: string[] = [];
  const slots = new Map<string, { options: Record<string, unknown>; component: (props: Record<string, unknown>) => unknown }>();
  let banks: Record<string, Readonly<Record<string, string>>> | null = null;
  const store = createFakeHostStore();
  const connection = options.storage === true ? store.route() : undefined;
  const ctx = {
    effect(fn: () => unknown, label?: string) {
      calls.push(`effect:${label ?? ''}`);
      effects.push({ label, cleanup: fn() });
    },
    get(service: string) {
      return service === 'connection' ? connection : undefined;
    },
    slots: {
      inject(name: string, callback: () => unknown) {
        calls.push(`inject:${name}`);
        const registeredCleanup = callback();
        return () => {
          calls.push(`dispose:inject:${name}`);
          if (typeof registeredCleanup === 'function') registeredCleanup();
        };
      },
      register(options: Record<string, unknown>, component: (props: Record<string, unknown>) => unknown) {
        const name = String(options.name);
        calls.push(`register:${name}`);
        slots.set(name, { options, component });
        return () => { calls.push(`dispose:register:${name}`); };
      },
    },
    locale: {
      getSnapshot: () => ({ active: activeLang }),
      bind(namespace: string) {
        calls.push(`bind:${namespace}`);
        return (key: string, params?: Record<string, string | number>) => translator(activeLang)(key, params);
      },
      register(namespace: string, dictionaries: Record<string, Readonly<Record<string, string>>>) {
        calls.push(`locale.register:${namespace}`);
        banks = dictionaries;
        return () => { calls.push(`dispose:locale.register:${namespace}`); };
      },
    },
  };
  return {
    ctx,
    effects,
    calls,
    slots,
    store,
    banks: () => banks,
    active: () => activeLang,
    setActive(lang: LocaleLang) { activeLang = lang; },
  };
}

type Host = ReturnType<typeof createHost>;
type MainComponent = (props: { t: Translate; useTheme?: unknown }) => React.ReactNode;

describe('CalendarView smoke', () => {
  it('renders the month view with seeded data and opens the create dialog from the toolbar', async () => {
    const ctrl = makeController();
    expect(ctrl.getSnapshot()).toMatchObject({ status: 'loading', view: 'month', anchor: '2026-06-15' });
    await renderView(ctrl);
    expect(container.querySelector('main.cal-page')?.getAttribute('role')).toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent).toContain(zh('loading'));

    await act(async () => { ctrl.load(); });
    await renderView(ctrl);
    expect(ctrl.getSnapshot()).toMatchObject({ status: 'ready', seeded: true, storageError: false });
    expect(ctrl.getSnapshot().events).toHaveLength(3);
    expect(parseStore(window.localStorage.getItem(EVENT_STORE_KEY)).ok).toBe(true);

    expect(container.querySelector('.cal-main')?.getAttribute('data-view')).toBe('month');
    const month = container.querySelector<HTMLElement>('section.cal-month');
    expect(month?.getAttribute('aria-label')).toBe('2026年6月');
    expect(container.querySelector('.cal-period-title')?.textContent).toBe('2026年6月');
    const grid = container.querySelector<HTMLElement>('.cal-main [role="grid"]');
    expect(grid?.getAttribute('aria-readonly')).toBe('true');
    expect(grid?.querySelectorAll('[role="row"]')).toHaveLength(6);
    expect(grid?.querySelectorAll('[role="gridcell"]')).toHaveLength(42);
    expect(grid?.querySelector('[data-date="2026-06-15"]')).not.toBeNull();

    // The three seeded welcome events are rendered as actionable buttons in the month.
    const seeded = gridEventButtons('专注时段 · 整理本周重点');
    expect(seeded).toHaveLength(1);
    expect(seeded[0]!.getAttribute('aria-label')).toMatch(/^专注时段 · 整理本周重点, /);
    expect(gridEventButtons('复盘 · 本周进展')).toHaveLength(1);
    expect(gridEventButtons('留白日 · 不排会议')).toHaveLength(1);

    expect(dialog()).toBeNull();
    const newButton = toolbarNewButton();
    expect(newButton.textContent?.trim()).toBe('新建日程');
    await click(newButton);

    const form = dialog();
    expect(form).not.toBeNull();
    expect(form?.getAttribute('aria-modal')).toBe('true');
    const headingId = form?.getAttribute('aria-labelledby');
    expect(headingId).toBeTruthy();
    expect(document.getElementById(headingId!)?.textContent).toBe('新建日程');
    const titleField = fieldByLabel(form!, '标题');
    expect((titleField as HTMLInputElement).value).toBe('');
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', dirty: false, draft: { title: '', start: '2026-06-15T09:00:00', end: '2026-06-15T10:00:00' } });
    expect(buttonByText(form!, '保存日程').type).toBe('submit');
    expect(container.querySelector('.cal-layout-frame')?.hasAttribute('inert')).toBe(true);
    expect(container.querySelector('main.cal-page')?.hasAttribute('inert')).toBe(false);
  });

  it('rejects an empty title on save, marks the title aria-invalid, focuses it and persists nothing', async () => {
    const ctrl = makeController();
    await renderLoaded(ctrl);
    const rawBefore = window.localStorage.getItem(EVENT_STORE_KEY);
    const countBefore = ctrl.getSnapshot().events.length;

    await click(toolbarNewButton());
    const form = dialog()!;
    const titleField = fieldByLabel(form, '标题');
    expect(titleField.getAttribute('aria-invalid')).toBeNull();
    expect(form.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(titleField);

    await click(buttonByText(form, '保存日程'));

    expect(dialog()).toBe(form);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', attempted: true, errors: { title: 'title-required' } });
    expect(titleField.getAttribute('aria-invalid')).toBe('true');
    const describedBy = (titleField.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    expect(describedBy.length).toBeGreaterThan(0);
    const titleError = describedBy.map(id => document.getElementById(id)).find(node => node?.classList.contains('cal-field-error'));
    expect(titleError?.textContent).toBe('请为日程填写标题。');
    const summary = form.querySelector<HTMLElement>('[role="alert"]');
    expect(summary?.textContent).toBe('请检查标出的字段，然后重试。');
    expect(document.activeElement).toBe(titleField);
    expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true');

    // Failed validation neither saves nor rewrites storage.
    expect(ctrl.getSnapshot().events).toHaveLength(countBefore);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);
    expect(parseStore(rawBefore).ok).toBe(true);

    // Editing the invalid field clears its error state and accessible description.
    await editValue(titleField, '补上标题');
    expect(titleField.value).toBe('补上标题');
    expect(titleField.getAttribute('aria-invalid')).toBeNull();
    expect(document.getElementById(titleError!.id)).toBeNull();
    expect(ctrl.getSnapshot().modal).toMatchObject({ dirty: true });
    expect((ctrl.getSnapshot().modal as { errors?: Record<string, string> }).errors?.title).toBeUndefined();
    expect(ctrl.getSnapshot().events).toHaveLength(countBefore);
  });

  it('saves a valid event, closes the dialog and renders the persisted event in the month grid', async () => {
    const ctrl = makeController();
    window.localStorage.setItem(EVENT_STORE_KEY, JSON.stringify({ version: 1, seeded: true, events: [] }));
    await renderLoaded(ctrl);
    expect(ctrl.getSnapshot()).toMatchObject({ status: 'ready', seeded: false, events: [] });
    const title = '年度评审 · UI 冒烟';

    toolbarNewButton().focus();
    await click(toolbarNewButton());
    expect(document.activeElement).toBe(fieldByLabel(dialog()!, '标题'));
    const form = dialog()!;
    const titleField = fieldByLabel(form, '标题');
    await editValue(titleField, title);
    await editValue(fieldByLabel(form, '地点'), '会议室 A');
    await editValue(fieldByLabel(form, '备注'), '检查保存路径');
    await click(buttonByText(form, '保存日程'));

    expect(dialog()).toBeNull();
    expect(alertDialog()).toBeNull();
    const snap = ctrl.getSnapshot();
    expect(snap.modal).toBeNull();
    expect(snap.toast).toEqual({ kind: 'saved', title });
    expect(snap.events).toHaveLength(1);
    const saved = snap.events[0]!;
    expect(saved).toMatchObject({
      title, location: '会议室 A', notes: '检查保存路径', allDay: false, color: 'cobalt',
      start: '2026-06-15T09:00:00', end: '2026-06-15T10:00:00',
    });
    expect(saved.id).toBeTruthy();
    expect(saved.createdAt).toBe(NOW.toISOString());

    const raw = window.localStorage.getItem(EVENT_STORE_KEY);
    expect(raw).not.toBeNull();
    const parsed = parseStore(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('stored event store is invalid');
    expect(parsed.value?.seeded).toBe(true);
    expect(parsed.value?.events).toEqual(snap.events);

    // The dialog is closed and the saved title is visible and actionable after it closes.
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const rendered = gridEventButtons(title);
    expect(rendered).toHaveLength(1);
    expect(rendered[0]!.getAttribute('aria-label')).toContain(title);
    expect(rendered[0]!.closest('[role="gridcell"]')?.getAttribute('data-date')).toBe('2026-06-15');
    const page = container.querySelector<HTMLElement>('main.cal-page')!;
    expect(page.hasAttribute('inert')).toBe(false);
    expect(container.querySelector('.cal-layout-frame')?.hasAttribute('inert')).toBe(false);
    // A new chip does not become the opener of the toolbar action that created it; the toolbar button stays actionable.
    expect(document.activeElement).toBe(toolbarNewButton());
    const toast = container.querySelector<HTMLElement>('[data-notice="toast"]');
    expect(toast?.getAttribute('role')).toBe('status');
    expect(toast?.textContent).toContain('已保存');
    expect(toast?.textContent).toContain(title);
  });

  it('asks before deleting; cancel keeps the event while confirm removes it from the UI and storage', async () => {
    const ctrl = makeController();
    const original = fixtureEvent({ title: '需要删除的日程' });
    const rawBefore = seedStore([original]);
    await renderLoaded(ctrl);
    expect(gridEventButtons(original.title)).toHaveLength(1);

    // Open the saved event, then request deletion from the edit form.
    gridEventButtons(original.title)[0]!.focus();
    await click(gridEventButtons(original.title)[0]!);
    let open = dialog()!;
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', editingId: original.id });
    expect((fieldByLabel(open, '标题') as HTMLInputElement).value).toBe(original.title);
    await click(buttonByText(open, '删除日程'));

    // A clean delete goes straight to the delete confirmation dialog.
    let deleting = dialog()!;
    expect(ctrl.getSnapshot().modal).toEqual({ kind: 'delete', id: original.id });
    expect(deleting.textContent).toContain('确认删除');
    const deletingHeading = deleting.getAttribute('aria-labelledby');
    expect(document.getElementById(deletingHeading!)?.textContent).toBe(zh('form.confirmDelete'));
    expect(deleting.textContent).toContain(original.title);
    expect(deleting.textContent).toContain(zh('form.deleteHint'));
    expect(alertDialog()).toBeNull();
    const cancelDelete = buttonByText(deleting, '取消');
    expect(document.activeElement).toBe(cancelDelete);

    // Cancel returns to the editor with the saved values and leaves storage untouched.
    await click(cancelDelete);
    open = dialog()!;
    expect(alertDialog()).toBeNull();
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', editingId: original.id, dirty: false });
    expect(ctrl.getSnapshot().events).toEqual([original]);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);
    expect(gridEventButtons(original.title)).toHaveLength(1);
    expect((fieldByLabel(open, '标题') as HTMLInputElement).value).toBe(original.title);
    expect(document.activeElement).toBe(fieldByLabel(open, '标题'));

    // The same editor can back out or enter confirmation again, then really delete.
    await click(buttonByText(open, '取消'));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(gridEventButtons(original.title)[0]);
    await click(gridEventButtons(original.title)[0]!);
    await click(buttonByText(dialog()!, '删除日程'));
    deleting = dialog()!;
    expect(ctrl.getSnapshot().modal).toEqual({ kind: 'delete', id: original.id });
    const confirmDelete = deleting.querySelector<HTMLButtonElement>('.cal-delete-actions .cal-btn-danger');
    expect(confirmDelete?.textContent?.trim()).toBe('删除日程');
    await click(confirmDelete!);

    expect(dialog()).toBeNull();
    expect(alertDialog()).toBeNull();
    expect(ctrl.getSnapshot().modal).toBeNull();
    expect(ctrl.getSnapshot().events).toEqual([]);
    expect(ctrl.getSnapshot().toast).toEqual({ kind: 'deleted', title: original.title });
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).not.toBe(rawBefore);
    const parsed = parseStore(window.localStorage.getItem(EVENT_STORE_KEY));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('stored event store is invalid');
    expect(parsed.value?.events).toEqual([]);
    expect(gridEventButtons(original.title)).toHaveLength(0);
    expect(document.activeElement).toBe(container.querySelector('main.cal-page'));
    expect(container.querySelector('[data-notice="toast"]')?.textContent).toContain('已删除');
  });

  it('closes a clean form on Escape, but protects dirty edits with a discard confirmation', async () => {
    const ctrl = makeController();
    const original = fixtureEvent();
    const rawBefore = seedStore([original]);
    await renderLoaded(ctrl);

    // Clean edit: Escape closes without a confirmation.
    await click(gridEventButtons(original.title)[0]!);
    let form = dialog()!;
    let titleField = fieldByLabel(form, '标题') as HTMLInputElement;
    expect(titleField.value).toBe(original.title);
    await pressKey(titleField, 'Escape');
    expect(alertDialog()).toBeNull();
    expect(dialog()).toBeNull();
    expect(ctrl.getSnapshot().modal).toBeNull();
    expect(ctrl.getSnapshot().events).toEqual([original]);

    // Dirty edit: Escape must not save or discard; it opens the in-dialog confirmation.
    await click(gridEventButtons(original.title)[0]!);
    form = dialog()!;
    titleField = fieldByLabel(form, '标题') as HTMLInputElement;
    const unsaved = '尚未保存的改动';
    await editValue(titleField, unsaved);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', dirty: true, draft: { title: unsaved } });
    await pressKey(titleField, 'Escape');

    let confirm = alertDialog();
    expect(confirm).not.toBeNull();
    expect(dialog()).toBe(form);
    expect(confirm?.getAttribute('aria-modal')).toBe('true');
    expect(confirm?.textContent).toContain('当前更改尚未保存，确定放弃吗？');
    expect(confirm?.textContent).toContain('你对这条日程的修改不会被保存。');
    expect(document.getElementById(confirm!.getAttribute('aria-labelledby')!)?.textContent).toBe(zh('discardHint'));
    expect(document.getElementById(confirm!.getAttribute('aria-describedby')!)?.textContent).toBe(zh('discardDetail'));
    const keepEditing = buttonByText(confirm!, '继续编辑');
    expect(buttonByText(confirm!, '放弃更改').textContent?.trim()).toBe(zh('discard'));
    expect(document.activeElement).toBe(keepEditing);
    expect(titleField.value).toBe(unsaved);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', dirty: true, draft: { title: unsaved } });
    expect(ctrl.getSnapshot().events).toEqual([original]);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);

    // Tab cannot leave the confirmation for the inert form or the page underneath.
    const discard = buttonByText(confirm!, '放弃更改');
    await pressKey(keepEditing, 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(discard);
    await pressKey(discard, 'Tab');
    expect(document.activeElement).toBe(keepEditing);
    expect(alertDialog()).toBe(confirm);
    expect(titleField.value).toBe(unsaved);
    expect(ctrl.getSnapshot().events).toEqual([original]);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);

    // Escape again while the confirmation is open dismisses only the confirmation and returns focus to editing.
    await pressKey(keepEditing, 'Escape');
    expect(alertDialog()).toBeNull();
    expect(dialog()).toBe(form);
    expect(titleField.value).toBe(unsaved);
    expect(document.activeElement).toBe(titleField);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', dirty: true, draft: { title: unsaved } });

    // Explicit Keep editing also just returns to the dirty form.
    await pressKey(titleField, 'Escape');
    confirm = alertDialog()!;
    await click(buttonByText(confirm, '继续编辑'));
    expect(alertDialog()).toBeNull();
    expect(dialog()).toBe(form);
    expect(titleField.value).toBe(unsaved);
    expect(document.activeElement).toBe(titleField);

    // Cancel on a dirty form asks the same question; discarding closes without modifying saved data.
    await pressKey(titleField, 'Escape');
    confirm = alertDialog()!;
    const discardCurrent = buttonByText(confirm, '放弃更改');
    expect(discardCurrent.textContent?.trim()).toBe(zh('discard'));
    expect(discardCurrent.classList.contains('cal-btn-danger-outline')).toBe(true);
    await click(discardCurrent);
    expect(alertDialog()).toBeNull();
    expect(dialog()).toBeNull();
    expect(ctrl.getSnapshot().modal).toBeNull();
    expect(ctrl.getSnapshot().events).toEqual([original]);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);
    expect(gridEventButtons(unsaved)).toHaveLength(0);
    expect(gridEventButtons(original.title)).toHaveLength(1);
  });

  it('warns before deleting a dirty edit and only deletes the saved version after explicit discard', async () => {
    const ctrl = makeController();
    const original = fixtureEvent({ title: '保留版本' });
    const rawBefore = seedStore([original]);
    await renderLoaded(ctrl);
    // Open the saved event from its own button, then edit its title.
    gridEventButtons(original.title)[0]!.focus();
    await click(gridEventButtons(original.title)[0]!);
    const form = dialog()!;
    const titleField = fieldByLabel(form, '标题');
    await editValue(titleField, '临时改名');

    await click(buttonByText(form, '删除日程'));
    let confirm = alertDialog()!;
    expect(confirm.textContent).toContain(zh('deleteDiscardDetail'));
    expect(buttonByText(confirm, '继续编辑')).toBeTruthy();
    expect(buttonByText(confirm, '放弃修改并删除')).toBeTruthy();
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', editingId: original.id, dirty: true });
    expect(ctrl.getSnapshot().events).toEqual([original]);

    // The dirty-delete confirmation keeps both forward and reverse Tab inside its own actions.
    const keepDirtyEdit = buttonByText(confirm, '继续编辑');
    const discardAndDelete = buttonByText(confirm, '放弃修改并删除');
    expect(document.activeElement).toBe(keepDirtyEdit);
    await pressKey(keepDirtyEdit, 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(discardAndDelete);
    await pressKey(discardAndDelete, 'Tab');
    expect(document.activeElement).toBe(keepDirtyEdit);
    expect(alertDialog()).toBe(confirm);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);

    // Keeping the edit changes nothing.
    await click(buttonByText(confirm, '继续编辑'));
    expect(alertDialog()).toBeNull();
    expect(dialog()).toBe(form);
    expect((fieldByLabel(form, '标题') as HTMLInputElement).value).toBe('临时改名');
    expect(document.activeElement).toBe(fieldByLabel(form, '标题'));
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);

    // Discarding edits flows into the delete confirmation, where cancel still keeps the saved event.
    await click(buttonByText(form, '删除日程'));
    confirm = alertDialog()!;
    await click(buttonByText(confirm, '放弃修改并删除'));
    expect(alertDialog()).toBeNull();
    let deleting = dialog()!;
    expect(ctrl.getSnapshot().modal).toEqual({ kind: 'delete', id: original.id });
    expect(deleting.textContent).toContain(original.title);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);
    expect(ctrl.getSnapshot().events).toEqual([original]);

    // Cancelling the delete confirmation returns to the saved editor instead of deleting.
    await click(buttonByText(deleting, '取消'));
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', editingId: original.id, dirty: false });
    expect(alertDialog()).toBeNull();
    expect((fieldByLabel(dialog()!, '标题') as HTMLInputElement).value).toBe(original.title);
    expect(document.activeElement).toBe(fieldByLabel(dialog()!, '标题'));
    expect(ctrl.getSnapshot().events).toEqual([original]);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);
    // Escape returns to the grid while the original chip remains the opener of this edit.
    await pressKey(fieldByLabel(dialog()!, '标题'), 'Escape');
    expect(alertDialog()).toBeNull();
    expect(dialog()).toBeNull();
    expect(ctrl.getSnapshot().modal).toBeNull();
    expect(ctrl.getSnapshot().events).toEqual([original]);
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toBe(rawBefore);
    expect(document.activeElement).toBe(gridEventButtons(original.title)[0]);
    // Editing again and explicitly confirming removal uses a trigger that no longer exists afterwards.
    await click(gridEventButtons(original.title)[0]!);
    await editValue(fieldByLabel(dialog()!, '标题'), '再次临时改名');
    await click(buttonByText(dialog()!, '删除日程'));
    confirm = alertDialog()!;
    await click(buttonByText(confirm, '放弃修改并删除'));
    deleting = dialog()!;
    await click(deleting.querySelector<HTMLButtonElement>('.cal-delete-actions .cal-btn-danger')!);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('main.cal-page'));
    expect(ctrl.getSnapshot().events).toEqual([]);
    const parsed = parseStore(window.localStorage.getItem(EVENT_STORE_KEY));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('stored event store is invalid');
    expect(parsed.value?.events).toEqual([]);
  });

  it('keeps an opened saved event editing when Cmd+A is pressed in the title and text replaces it', async () => {
    const ctrl = makeController();
    const original = fixtureEvent({ title: '初稿标题' });
    seedStore([original]);
    await renderLoaded(ctrl);

    const openerBeforeEdit = gridEventButtons(original.title)[0]!;
    openerBeforeEdit.focus();
    await click(openerBeforeEdit);
    const form = dialog()!;
    const titleField = fieldByLabel(form, '标题') as HTMLInputElement;
    const headingId = form.getAttribute('aria-labelledby')!;
    const headingBefore = document.getElementById(headingId);
    titleField.focus();
    titleField.setSelectionRange(0, titleField.value.length);
    expect(titleField.selectionStart).toBe(0);
    expect(titleField.selectionEnd).toBe(original.title.length);

    // Select-all shortcut and the replacement text a browser would insert.
    await pressKey(titleField, 'a', { metaKey: true, code: 'KeyA', keyCode: 65 });
    await editValue(titleField, '改写后的标题');

    expect(document.contains(form)).toBe(true);
    expect(dialog()).toBe(form);
    expect(document.getElementById(headingId)).toBe(headingBefore);
    expect(alertDialog()).toBeNull();
    expect(titleField.value).toBe('改写后的标题');
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', editingId: original.id, dirty: true, draft: { title: '改写后的标题' } });
    expect(ctrl.getSnapshot().events).toEqual([original]);

    // The edited value saves normally through the same dialog.
    await click(buttonByText(form, '保存日程'));
    expect(dialog()).toBeNull();
    const edited = gridEventButtons('改写后的标题').filter(button => button.closest('[data-date="2026-06-15"]'));
    expect(edited).toHaveLength(1);
    expect(edited[0]).toBe(openerBeforeEdit);
    expect(document.activeElement).toBe(edited[0]);
    expect(ctrl.getSnapshot().modal).toBeNull();
    expect(ctrl.getSnapshot().events).toHaveLength(1);
    expect(ctrl.getSnapshot().events[0]).toMatchObject({ id: original.id, title: '改写后的标题', start: original.start, end: original.end });
    const parsed = parseStore(window.localStorage.getItem(EVENT_STORE_KEY));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('stored event store is invalid');
    expect(parsed.value?.events[0]?.title).toBe('改写后的标题');
    expect(gridEventButtons('改写后的标题')).toHaveLength(1);
    expect(gridEventButtons(original.title)).toHaveLength(0);
  });

  it('shows the sample-not-saved explanation when the first sample write fails and recovers on retry', async () => {
    const ctrl = makeController();
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    try { await renderLoaded(ctrl); } finally { spy.mockRestore(); }
    expect(ctrl.getSnapshot()).toMatchObject({ storageError: true, seedNotSaved: true, seeded: true, samples: true });
    const storageNotice = container.querySelector<HTMLElement>('[data-notice="storage"]')!;
    expect(storageNotice.textContent).toContain(zh('storageErrorTitle'));
    const samplesNotice = container.querySelector<HTMLElement>('[data-notice="samples"]')!;
    expect(samplesNotice.textContent).toContain(zh('form.notSavedTitle'));
    expect(samplesNotice.textContent).toContain(zh('form.notSaved'));
    expect(samplesNotice.querySelector('button')).toBeNull();
    await click(buttonByText(storageNotice, zh('storageRetry')));
    expect(ctrl.getSnapshot()).toMatchObject({ storageError: false, seedNotSaved: false, seeded: true });
    expect(container.querySelector('[data-notice="samples"]')?.textContent).toContain(zh('form.seeded'));
    expect(container.querySelector('[data-notice="samples"] button')?.textContent).toBe(zh('clearSamples'));
  });

  it('exposes the all-day control as an ARIA switch and restores typed times when switched back', async () => {
    const ctrl = makeController();
    await renderLoaded(ctrl);
    await click(toolbarNewButton());
    const form = dialog()!;
    await editValue(fieldByLabel(form, zh('form.title')), '全日程测试');
    await editValue(fieldByLabel(form, zh('form.endTime')), '12:30');
    const toggle = form.querySelector<HTMLInputElement>('.cal-switch input')!;
    expect(toggle.getAttribute('role')).toBe('switch');
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    await click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.checked).toBe(true);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { allDay: true } });
    await click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { allDay: false, start: '2026-06-15T09:00:00', end: '2026-06-15T12:30:00' } });
  });

  it('shows a non-blocking notice for a corrupt layout record while keeping calendar content usable', async () => {
    const ctrl = makeController();
    await renderLoaded(ctrl);
    const t = translator('zh');
    function View() {
      const state = React.useSyncExternalStore(ctrl.subscribe, ctrl.getSnapshot, ctrl.getSnapshot);
      return <CalendarView ctrl={ctrl} state={state} t={t} lang="zh" scheme="light" layoutIssue="corrupt" />;
    }
    await act(async () => { root.render(<View />); });
    const notice = container.querySelector<HTMLElement>('[data-notice="layout"]');
    expect(notice?.getAttribute('role')).toBe('status');
    expect(notice?.textContent).toContain(zh('layoutIssueTitle'));
    expect(notice?.textContent).toContain(zh('layoutIssue.corrupt'));
    expect(container.querySelector('.cal-layout-frame')).not.toBeNull();
    expect(gridEventButtons('专注时段 · 整理本周重点')).toHaveLength(1);
  });
});

function applyWith(apply: (ctx: unknown) => void, options: { storage?: boolean } = {}): Host {
  const host = createHost(options);
  apply(host.ctx);
  return host;
}

function registeredBanks(host: Host): { zh: Readonly<Record<string, string>>; en: Readonly<Record<string, string>> } {
  const banks = host.banks();
  if (!banks) throw new Error('client did not register locale banks');
  return banks as { zh: Readonly<Record<string, string>>; en: Readonly<Record<string, string>> };
}

async function renderMain(main: MainComponent, host: Host, lang: LocaleLang): Promise<void> {
  const t = translator(lang);
  host.setActive(lang);
  await act(async () => { root.render(React.createElement(main, { t })); });
}

describe('client entry (source)', () => {
  it('registers the dictionaries, sidebar glyph and main panel in named effects and returns their disposers', () => {
    expect(sourceName).toBe('dsh-calendar');
    expect(sourceInject).toEqual(['slots', 'locale', 'theme']);
    const host = applyWith(applySource as (ctx: unknown) => void);

    expect(host.calls[0]).toBe('bind:dsh-calendar');
    expect(host.effects.map(effect => effect.label)).toEqual([
      'dsh-calendar: dictionaries',
      'dsh-calendar: sidebar',
      'dsh-calendar: main',
      'dsh-calendar: plugin settings',
    ]);
    expect(host.effects.every(effect => typeof effect.cleanup === 'function')).toBe(true);

    const banks = registeredBanks(host);
    expect(banks.zh.panel).toBe('日历');
    expect(banks.en.panel).toBe('Calendar');
    expect(banks.zh['form.save']).toBe('保存日程');
    expect(banks.en['form.save']).toBe('Save event');
    expect(banks.zh['weekdayShort.0']).toBeTruthy();
    expect(banks.en['months.5']).toBe('June');
    expect(banks.zh.titleRequired).not.toContain('{');
    expect(localeBanks.zh.panel).toBe('日历');

    expect([...host.slots.keys()]).toEqual(['sidebar.panellist', 'main', 'plugins.bundle.config']);
    const sidebar = host.slots.get('sidebar.panellist')!;
    expect(sidebar.options).toMatchObject({ name: 'sidebar.panellist', id: PANEL_ID, order: 40, locale: NS });
    expect(typeof sidebar.options.label).toBe('function');
    expect((sidebar.options.label as () => string)()).toBe('日历');
    expect(sidebar.options.label).not.toBe(sidebar.component);
    const main = host.slots.get('main')!;
    expect(main.options).toEqual({ name: 'main', key: PANEL_ID, locale: NS });
    expect(typeof main.component).toBe('function');
    const settings = host.slots.get('plugins.bundle.config')!;
    expect(settings.options).toEqual({ name: 'plugins.bundle.config', key: '@matter/dsh-calendar', locale: NS });
    expect(typeof settings.component).toBe('function');

    // The registered glyph renders a decorative calendar icon and reflects active state.
    host.setActive('zh');
    expect((sidebar.options.label as () => string)()).toBe('日历');

    // Every effect disposer reaches its registration cleanup exactly once.
    for (const effect of host.effects) (effect.cleanup as () => void)();
    expect(host.calls.filter(call => call.startsWith('dispose:'))).toEqual(expect.arrayContaining([
      'dispose:locale.register:dsh-calendar',
      'dispose:inject:sidebar.panellist',
      'dispose:register:sidebar.panellist',
      'dispose:inject:main',
      'dispose:register:main',
      'dispose:inject:plugins.bundle.config',
      'dispose:register:plugins.bundle.config',
    ]));
  });

  it('selects only active.colorScheme from the standard theme prop so font or token changes do not rerender the calendar', async () => {
    const host = applyWith(applySource as (ctx: unknown) => void, { storage: true });
    const main = host.slots.get('main')!.component as MainComponent;
    let selector: ((snapshot: unknown) => unknown) | undefined;
    const useTheme = (select: (snapshot: unknown) => unknown) => {
      selector = select;
      return select({ active: { colorScheme: 'dark', fontSizes: { text: 14 }, revision: 1 } });
    };
    await act(async () => { root.render(React.createElement(main, { t: translator('zh'), useTheme })); });
    await until(() => container.querySelector('.cal-layout-frame') !== null);
    expect(selector).toBeTypeOf('function');
    expect(selector!({ active: { colorScheme: 'dark', fontSizes: { text: 14 }, revision: 1 } })).toBe('dark');
    expect(selector!({ active: { colorScheme: 'dark', fontSizes: { text: 20 }, revision: 2 } })).toBe('dark');
    expect(selector!({ active: { colorScheme: 'light' } })).toBe('light');
    expect(container.querySelector('.dsh-cal-root')?.getAttribute('data-scheme')).toBe('dark');
    for (const effect of host.effects) (effect.cleanup as () => void)();
  });

  it('moves local storage notes and Mac readings off the calendar header onto the plugin settings page', async () => {
    const ctrl = makeController();
    await renderLoaded(ctrl);
    const actions = container.querySelector<HTMLElement>('.cal-head-actions')!;
    expect(actions.querySelector('.cal-local')).toBeNull();
    expect(actions.querySelector('.cal-native-entry')).toBeNull();
    expect(actions.querySelector('.cal-new-btn')).toBeNull();
    expect(actions.querySelector('[data-layout-toggle][data-side="right"]')).not.toBeNull();

    const host = applyWith(applySource as (ctx: unknown) => void);
    const settings = host.slots.get('plugins.bundle.config')!.component as React.ComponentType<Record<string, unknown>>;
    const t = translator('zh');
    await act(async () => { root.render(React.createElement(settings, { t, view: 'page' })); });
    expect(container.querySelector('.cal-plugin-settings-host')?.getAttribute('lang')).toBe('zh-CN');
    expect(container.querySelector('.cal-plugin-settings-title')?.textContent).toBe(zh('settings.title'));
    expect(container.querySelector('.cal-plugin-local h3')?.textContent).toBe(zh('settings.localTitle'));
    expect(container.querySelector('.cal-plugin-local p')?.textContent).toBe(zh('settings.localBody'));
    expect(container.querySelector('.cal-native-embedded')).not.toBeNull();
    expect(container.querySelector('.cal-native-unavailable')).not.toBeNull();
    expect(container.querySelector('.cal-new-btn')).toBeNull();

    await act(async () => { root.render(React.createElement(settings, { t, view: 'summary' })); });
    expect(container.textContent).toBe(zh('settings.summary'));
    for (const effect of host.effects) (effect.cleanup as () => void)();
  });

  it('renders the two-column calendar layout with right-rail tabs, mini calendar, color filters and split rail', async () => {
    const ctrl = makeController();
    await renderLoaded(ctrl);
    const frame = container.querySelector<HTMLElement>('[data-dsh-calendar-layout-frame]')!;
    expect(frame.getAttribute('data-left-mode')).toBe('closed');
    expect(frame.getAttribute('data-right-mode')).toBe('push');
    expect((frame.querySelector('.dsh-calendar-layout-left') as HTMLElement).hidden).toBe(true);
    expect(container.querySelector('.cal-sidebar')).toBeNull();
    expect(container.querySelector('.cal-head [data-layout-toggle][data-side="left"]')).toBeNull();
    const toolbar = container.querySelector<HTMLElement>('.cal-toolbar')!;
    expect(container.querySelector('.cal-head')?.hasAttribute('data-window-drag')).toBe(true);
    expect([...toolbar.children].map(el => el.className.split(' ')[0])).toEqual(['cal-period', 'cal-viewtabs', 'cal-nav']);
    expect([...container.querySelectorAll('.cal-toolbar .cal-viewtabs .cal-viewpill')].map(tab => tab.textContent)).toEqual([
      zh('views.month'), zh('views.week'), zh('views.day'), zh('views.year'),
    ]);
    expect([...container.querySelectorAll('.cal-toolbar .cal-viewtabs .cal-viewpill')].map(tab => tab.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false']);
    const rail = container.querySelector<HTMLElement>('.dsh-calendar-rail')!;
    expect(rail.hidden).toBe(false);
    const railTab = (title: string) => [...rail.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent?.trim() === title)!;
    expect([...rail.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map(tab => tab.textContent?.trim())).toEqual([
      zh('rail.dayTab'), zh('rail.upcomingTab'), zh('views.agenda'), zh('panel'),
    ]);
    expect(container.querySelectorAll('[role="separator"]')).toHaveLength(1);
    expect(container.querySelector('.cal-rail-panel')?.textContent).toContain('专注时段 · 整理本周重点');

    await click(railTab(zh('panel')));
    expect(container.querySelector('.cal-rail-calendar')).not.toBeNull();
    const railDay = container.querySelector<HTMLButtonElement>('.cal-rail-calendar .cal-mini-day[data-date="2026-06-16"]')!;
    expect(railDay).not.toBeNull();
    await click(railDay);
    expect(ctrl.getSnapshot().selectedDate).toBe('2026-06-16');
    expect(ctrl.getSnapshot().modal).toBeNull();
    await click(railTab(zh('rail.dayTab')));
    expect(container.querySelector('.cal-rail-panel h2')?.textContent).toContain('6月16日');

    await click(railTab(zh('views.agenda')));
    expect(container.querySelector('.cal-rail-agenda .cal-agenda-layout')).not.toBeNull();
    expect(container.querySelector('.cal-rail-agenda')?.textContent).toContain('复盘 · 本周进展');

    await click(railTab(zh('panel')));
    const cobalt = container.querySelector<HTMLButtonElement>('.cal-rail-calendar .cal-color-filter[data-color="cobalt"]')!;
    expect(cobalt.getAttribute('aria-pressed')).toBe('true');
    await click(cobalt);
    expect(ctrl.getSnapshot().hiddenColors).toEqual(['cobalt']);
    expect(gridEventButtons('专注时段 · 整理本周重点')).toHaveLength(0);
    await click(railTab(zh('rail.dayTab')));
    expect(container.querySelector('.cal-rail-panel')?.textContent).not.toContain('专注时段 · 整理本周重点');
    await click(railTab(zh('panel')));
    await click(container.querySelector('.cal-rail-calendar .cal-color-filter[data-color="cobalt"]')!);
    expect(gridEventButtons('专注时段 · 整理本周重点')).toHaveLength(1);

    const fullscreen = container.querySelector<HTMLButtonElement>('[data-dsh-calendar-rail-fullscreen]')!;
    expect(fullscreen.getAttribute('aria-label')).toBe(zh('rail.fullscreen'));
    await click(fullscreen);
    expect(frame.getAttribute('data-right-mode')).toBe('fullscreen');
    expect(container.querySelector('.dsh-calendar-layout-main')?.hasAttribute('inert')).toBe(true);
    await click(container.querySelector('[data-dsh-calendar-rail-fullscreen]')!);
    expect(frame.getAttribute('data-right-mode')).toBe('push');
    await click(container.querySelector('[data-dsh-calendar-rail-split]')!);
    expect(rail.getAttribute('data-split')).toBe('true');
    expect(container.querySelectorAll('.dsh-calendar-rail [role="tab"]')).toHaveLength(8);
    const splitter = container.querySelector<HTMLElement>('[role="separator"][aria-label="' + zh('rail.paneResize') + '"]')!;
    expect(splitter).not.toBeNull();
    await pressKey(splitter, 'ArrowRight');
    await click(container.querySelector('button[aria-label="' + zh('rail.collapse') + '"]')!);
    expect(container.querySelector<HTMLElement>('.dsh-calendar-layout-right')?.hidden).toBe(true);
    const rightToggle = container.querySelector<HTMLButtonElement>('.cal-head [data-layout-toggle][data-side="right"]')!;
    expect(rightToggle.disabled).toBe(false);
    await click(rightToggle);
    expect(container.querySelector<HTMLElement>('.dsh-calendar-layout-right')?.hidden).toBe(false);
    expect(container.querySelector('.dsh-calendar-rail')?.getAttribute('data-split')).toBe('true');
  });

  it('switches toward Automation tasks via the top-level capsule and keeps the calendar with an unavailable notice when navigation fails', async () => {
    const ctrl = makeController();
    await renderLoaded(ctrl);
    const pageTabs = [...container.querySelectorAll<HTMLButtonElement>('.cal-page-switch [role="tab"]')];
    expect(pageTabs.map(tab => tab.textContent)).toEqual([zh('pages.calendar'), zh('pages.automation')]);
    expect(pageTabs[0]!.getAttribute('aria-selected')).toBe('true');
    expect(pageTabs[1]!.getAttribute('aria-selected')).toBe('false');
    await click(pageTabs[1]!);
    expect(container.querySelector('.cal-page-automation')).toBeNull();
    expect(container.querySelector('.cal-layout-frame')).not.toBeNull();
    expect(container.querySelector('.cal-toolbar .cal-viewtabs')).not.toBeNull();
    const notice = container.querySelector<HTMLElement>('[data-notice="automation"]');
    expect(notice?.getAttribute('role')).toBe('alert');
    expect(notice?.textContent).toContain(zh('automation.unavailableTitle'));
    expect(notice?.textContent).toContain(zh('automation.unavailableBody'));
    expect(container.querySelector('.cal-page-switch [role="tab"][aria-selected="true"]')?.textContent).toBe(zh('pages.calendar'));
    await click(notice!.querySelector('button')!);
    expect(container.querySelector('[data-notice="automation"]')).toBeNull();
    const calendarTab = container.querySelector<HTMLButtonElement>('.cal-page-switch [role="tab"][aria-selected="true"]')!;
    await pressKey(calendarTab, 'ArrowRight');
    expect(container.querySelector('[data-notice="automation"]')).not.toBeNull();
    expect(container.querySelector('.cal-layout-frame')).not.toBeNull();
  });

  it('seeds editable sample events in the active locale', async () => {
    const ctrl = makeController(fixedClock, welcomeCopyFor(en));
    await renderLoaded(ctrl, 'en');
    const titles = ctrl.getSnapshot().events.map(event => event.title);
    expect(titles).toEqual(expect.arrayContaining([
      en('samples.focusTitle'), en('samples.reviewTitle'), en('samples.breakTitle'),
    ]));
    expect(titles.join(' ')).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it('reports a failed local write as an error, never as a successful save, and persists it on retry', async () => {
    const ctrl = makeController();
    seedStore([]);
    await renderLoaded(ctrl);
    await click(toolbarNewButton());
    const form = dialog()!;
    const title = '写入失败待重试';
    await editValue(fieldByLabel(form, zh('form.title')), title);
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    try {
      await click(buttonByText(form, zh('form.save')));
    } finally {
      spy.mockRestore();
    }
    const snap = ctrl.getSnapshot();
    expect(snap).toMatchObject({ storageError: true, toast: null, modal: null });
    expect(container.querySelector('[data-notice="toast"]')).toBeNull();
    expect(container.querySelector('[data-notice="storage"]')?.textContent).toContain(zh('storageErrorTitle'));
    expect(container.textContent).not.toContain(zh('form.savedTitle'));
    expect(gridEventButtons(title)).toHaveLength(1);
    const retry = container.querySelector<HTMLElement>('[data-notice="storage"]');
    await click(buttonByText(retry!, zh('storageRetry')));
    expect(ctrl.getSnapshot()).toMatchObject({ storageError: false, toast: null });
    expect(window.localStorage.getItem(EVENT_STORE_KEY)).toContain(title);
  });

  it('updates the mounted surface, open dialog and lang attribute when the host switches it from Chinese to English', async () => {
    const host = applyWith(applySource as (ctx: unknown) => void, { storage: true });
    const main = host.slots.get('main')!.component as MainComponent;
    const now = new Date();
    const year = now.getFullYear();
    const monthIndex = now.getMonth();
    const zhPeriod = `${year}年${monthIndex + 1}月`;
    const enPeriod = `${en(`months.${monthIndex}`)} ${year}`;

    await renderMain(main, host, 'zh');
    await until(() => container.querySelector('.cal-layout-frame') !== null);
    const rootElement = container.querySelector<HTMLElement>('.dsh-cal-root.cal-host');
    expect(rootElement).not.toBeNull();
    expect(rootElement?.getAttribute('lang')).toBe('zh-CN');
    expect(rootElement?.getAttribute('data-mounted')).toBe('true');
    expect(rootElement?.getAttribute('data-scheme')).toBe('light');
    expect(container.querySelector('.cal-host h1')?.textContent).toBe('日历');
    expect(container.querySelector('.cal-period-title')?.textContent).toBe(zhPeriod);
    expect(container.querySelector('[data-view]')?.getAttribute('data-view')).toBe('month');
    expect(container.querySelector('.cal-host footer')?.textContent).toBe(zh('footer'));

    // Open the dialog under Chinese so the locale change is exercised with live modal state.
    await click(toolbarNewButton());
    expect(dialog()?.querySelector('h2')?.textContent).toBe('新建日程');
    expect(fieldByLabel(dialog()!, '标题')).toBeTruthy();
    await editValue(fieldByLabel(dialog()!, '标题'), '保持打开的草稿');

    // The same mounted instance receives an English translator from the host.
    await renderMain(main, host, 'en');
    const switchedRoot = container.querySelector<HTMLElement>('.dsh-cal-root.cal-host');
    expect(switchedRoot).toBe(rootElement);
    expect(switchedRoot?.getAttribute('lang')).toBe('en');
    expect(switchedRoot?.getAttribute('data-mounted')).toBe('true');
    expect(container.querySelector('.cal-host h1')?.textContent).toBe('Calendar');
    expect(container.querySelector('.cal-period-title')?.textContent).toBe(enPeriod);
    expect(container.querySelector('.cal-host footer')?.textContent).toBe(en('footer'));
    expect(toolbarNewButton().textContent?.trim()).toBe(en('new'));
    // The controller-owned draft survives the prop change; the dialog re-renders with the new translator.
    expect(dialog()?.querySelector('h2')?.textContent).toBe('New event');
    expect((fieldByLabel(dialog()!, 'Title') as HTMLInputElement).value).toBe('保持打开的草稿');
    expect(buttonByText(dialog()!, 'Save event')).toBeTruthy();

    // Switching back works as well and does not accumulate duplicate roots or dialogs.
    await renderMain(main, host, 'zh');
    expect(switchedRoot?.getAttribute('lang')).toBe('zh-CN');
    expect(container.querySelectorAll('.cal-host')).toHaveLength(1);
    expect(container.querySelector('.cal-period-title')?.textContent).toBe(zhPeriod);
    expect(dialog()?.querySelector('h2')?.textContent).toBe('新建日程');
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);

    // The dialog stays inside the slot tree rather than document.body.
    expect(container.contains(dialog()!)).toBe(true);
    // Unmount removes both the tree and the in-tree dialog.
    await act(async () => { root.unmount(); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelector('.cal-overlay')).toBeNull();
    expect(container.querySelector('.cal-host')).toBeNull();
    // A new root is needed because afterEach unmounts; mount a fresh one for teardown symmetry.
    root = createRoot(container);
  });
});

describe('built client bundle (lib/client.js)', () => {
  it('loads through window.__ModuleLoader__, publishes its stylesheet, applies registrations and renders with clean disposal', async () => {
    const source = await readFile(resolve(process.cwd(), 'lib/client.js'), 'utf8');
    let spec: { id: string; factory: (require: (id: string) => unknown) => Record<string, unknown>; meta: () => { stylesheets: Record<string, { text: (context: unknown) => string }> } } | undefined;
    const loader = { load(input: typeof spec) { spec = input; } };
    const target = window as unknown as { __ModuleLoader__?: typeof loader };
    const previous = target.__ModuleLoader__;
    target.__ModuleLoader__ = loader;
    try {
      // eslint-disable-next-line no-new-func
      new Function(source)();
    } finally {
      if (previous === undefined) delete target.__ModuleLoader__;
      else target.__ModuleLoader__ = previous;
    }
    expect(spec).toBeDefined();
    expect(spec!.id).toBe('@matter/dsh-calendar');

    const meta = spec!.meta();
    const stylesheet = meta.stylesheets['src/calendar.css'];
    expect(stylesheet).toBeDefined();
    const css = stylesheet!.text({});
    expect(typeof css).toBe('string');
    expect(css).toContain('.dsh-cal-root');
    expect(css.length).toBeGreaterThan(1000);

    const runtime = new Map<string, unknown>([
      ['react', React],
      ['react/jsx-runtime', JsxRuntime],
      ['react-dom', ReactDOM],
    ]);
    const exports = spec!.factory(id => {
      if (!runtime.has(id)) throw new Error(`Unexpected external require: ${id}`);
      return runtime.get(id);
    });
    expect(Object.keys(exports).sort()).toEqual(['apply', 'inject', 'name']);
    expect(exports.name).toBe('dsh-calendar');
    expect(exports.inject).toEqual(['slots', 'locale', 'theme']);
    expect(exports.default).toBeUndefined();
    expect(typeof exports.apply).toBe('function');

    const host = applyWith(exports.apply as (ctx: unknown) => void, { storage: true });
    expect(host.effects.map(effect => effect.label)).toEqual([
      'dsh-calendar: dictionaries',
      'dsh-calendar: sidebar',
      'dsh-calendar: main',
      'dsh-calendar: plugin settings',
    ]);
    expect(host.effects.every(effect => typeof effect.cleanup === 'function')).toBe(true);
    const banks = registeredBanks(host);
    expect(banks.zh.panel).toBe('日历');
    expect(banks.en.panel).toBe('Calendar');
    expect([...host.slots.keys()]).toEqual(['sidebar.panellist', 'main', 'plugins.bundle.config']);
    expect(host.slots.get('sidebar.panellist')!.options).toMatchObject({ id: PANEL_ID, order: 40, locale: NS });
    expect((host.slots.get('sidebar.panellist')!.options.label as () => string)()).toBe('日历');
    host.setActive('en');
    expect((host.slots.get('sidebar.panellist')!.options.label as () => string)()).toBe('Calendar');
    expect(host.slots.get('main')!.options).toEqual({ name: 'main', key: PANEL_ID, locale: NS });
    expect(host.slots.get('plugins.bundle.config')!.options).toEqual({ name: 'plugins.bundle.config', key: '@matter/dsh-calendar', locale: NS });

    const main = host.slots.get('main')!.component as MainComponent;
    const now = new Date();
    const zhPeriod = `${now.getFullYear()}年${now.getMonth() + 1}月`;
    const enPeriod = `${en(`months.${now.getMonth()}`)} ${now.getFullYear()}`;
    await renderMain(main, host, 'zh');
    await until(() => container.querySelector('.cal-layout-frame') !== null);
    const hostRoot = container.querySelector<HTMLElement>('.dsh-cal-root.cal-host');
    expect(hostRoot?.getAttribute('lang')).toBe('zh-CN');
    expect(hostRoot?.getAttribute('data-mounted')).toBe('true');
    expect(container.querySelector('.cal-host h1')?.textContent).toBe('日历');
    expect(container.querySelector('.cal-period-title')?.textContent).toBe(zhPeriod);
    expect(container.querySelectorAll('.cal-main [role="gridcell"]')).toHaveLength(42);
    expect(container.querySelectorAll('.cal-main .cal-month-grid .cal-event').length).toBeGreaterThan(0);

    await renderMain(main, host, 'en');
    expect(container.querySelector('.dsh-cal-root.cal-host')).toBe(hostRoot);
    expect(hostRoot?.getAttribute('lang')).toBe('en');
    expect(container.querySelector('.cal-host h1')?.textContent).toBe('Calendar');
    expect(container.querySelector('.cal-period-title')?.textContent).toBe(enPeriod);
    expect(toolbarNewButton().textContent?.trim()).toBe(en('new'));
    await click(toolbarNewButton());
    expect(dialog()?.querySelector('h2')?.textContent).toBe('New event');
    expect(buttonByText(dialog()!, en('form.save'))).toBeTruthy();

    await act(async () => { root.unmount(); });
    expect(dialog()).toBeNull();
    expect(container.querySelector('.cal-host')).toBeNull();
    root = createRoot(container);

    for (const effect of host.effects) (effect.cleanup as () => void)();
    expect(host.calls.filter(call => call.startsWith('dispose:'))).toEqual(expect.arrayContaining([
      'dispose:locale.register:dsh-calendar',
      'dispose:register:sidebar.panellist',
      'dispose:register:main',
    ]));
  });
});

describe('period summary copy', () => {
  it('keeps the header subtitle free of a stray trailing classifier in month, week and day views', async () => {
    const ctrl = makeController();
    const second = fixtureEvent({ id: 'evt-second', title: '下午的日程', start: '2026-06-15T14:00:00', end: '2026-06-15T15:00:00' });
    seedStore([fixtureEvent(), second]);
    await renderLoaded(ctrl, 'zh');
    for (const view of ['month', 'week', 'day'] as const) {
      await act(async () => { ctrl.setView(view); });
      expect(ctrl.getSnapshot().view).toBe(view);
      const subtitles = Array.from(container.querySelectorAll<HTMLElement>('.cal-period-sub'));
      expect(subtitles.length, `${view} subtitle count`).toBe(view === 'week' ? 2 : 1);
      if (view === 'week') {
        // Week view keeps the range caption first and the event-count summary second.
        expect(subtitles[0]!.textContent?.trim()).toBe('2026年6月15日 – 2026年6月21日');
      }
      const subtitle = subtitles.at(-1)!;
      expect(subtitle.textContent?.trim(), `${view} subtitle text`).toBe('2 条日程');
      expect(subtitle.textContent).not.toContain('本月');
      expect(subtitle.textContent).not.toContain('2026年6月');
      expect(zh('summary', { count: 2, month: '2026年6月' })).toBe('2 条日程');
    }
    await renderView(ctrl, 'en');
    for (const view of ['month', 'week', 'day'] as const) {
      await act(async () => { ctrl.setView(view); });
      const subtitles = Array.from(container.querySelectorAll<HTMLElement>('.cal-period-sub'));
      expect(subtitles.length, `en ${view} subtitle count`).toBe(view === 'week' ? 2 : 1);
      if (view === 'week') expect(subtitles[0]!.textContent?.trim()).toBe('June 15, 2026 – June 21, 2026');
      const subtitle = subtitles.at(-1)!;
      expect(subtitle.textContent?.trim(), `en ${view} subtitle text`).toBe('2 events');
      expect(subtitle.textContent).not.toContain('June');
      expect(en('summary', { count: 2, month: 'June 2026' })).toBe('2 events');
    }
  });
});
