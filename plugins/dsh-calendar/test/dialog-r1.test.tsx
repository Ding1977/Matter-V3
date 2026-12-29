// @vitest-environment jsdom
/**
 * R1 two-layer create/edit dialog: first-layer fields, Enter submit with IME guard,
 * quick durations, more options, color names, inline validation, conditional counters,
 * cross-day hint, create vs save, toast copy.
 */
import { act } from 'react';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import CalendarView from '../src/ui/Calendar';
import { CalendarController } from '../src/ui/calendarController';
import { dictionaryFor, interpolate, lookup, welcomeCopyFor, type LocaleLang, type Translate } from '../src/ui/copy';
import { CalendarRepository, serializeStore } from '../src/domain/eventStore';
import { EVENT_STORE_KEY, type CalendarEvent } from '../src/domain/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const NOW = new Date(2026, 5, 15, 10, 0, 0);
function translator(lang: LocaleLang): Translate {
  const dict = dictionaryFor(lang);
  return (key, params) => {
    const value = lookup(dict, key);
    return interpolate(typeof value === 'string' ? value : key, params);
  };
}
const zh = translator('zh');
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  window.localStorage.clear();
  document.body.innerHTML = '';
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => { root.unmount(); }); document.body.innerHTML = ''; });

function makeController(clock = () => new Date(NOW)): CalendarController {
  const repo = new CalendarRepository(() => window.localStorage, EVENT_STORE_KEY, clock, welcomeCopyFor(zh));
  return new CalendarController(clock, welcomeCopyFor(zh), repo);
}
async function render(ctrl: CalendarController): Promise<void> {
  function Harness() {
    const state = React.useSyncExternalStore(ctrl.subscribe, ctrl.getSnapshot, ctrl.getSnapshot);
    return <CalendarView ctrl={ctrl} state={state} t={zh} lang="zh" scheme="light" />;
  }
  await act(async () => { root.render(<Harness />); });
}
async function click(el: Element): Promise<void> { await act(async () => { (el as HTMLElement).click(); }); }
async function editValue(field: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const proto = field instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(field, value);
  await act(async () => { field.dispatchEvent(new window.Event('input', { bubbles: true })); });
}
function dialog(): HTMLElement { return document.querySelector<HTMLElement>('[role="dialog"]')!; }
function buttonByText(scope: ParentNode, text: string): HTMLButtonElement {
  return Array.from(scope.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === text)!;
}
async function openNew(ctrl: CalendarController): Promise<void> {
  await act(async () => { ctrl.openCreate({ date: '2026-06-16' }); });
  await render(ctrl);
}

describe('R1 dialog structure', () => {
  it('renders the first layer only: large title, date + all-day, times + duration, quick durations, more options collapsed', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await openNew(ctrl);
    const form = dialog();
    expect(form.querySelector('h2')?.textContent).toBe('新建日程');
    expect(form.querySelector('.cal-title-input')).not.toBeNull();
    expect(document.activeElement).toBe(form.querySelector('.cal-title-input'));
    expect(form.querySelector('.cal-dialog-glyph')).toBeNull();
    expect(form.querySelector('.cal-dialog-sub')).toBeNull();
    expect(form.querySelector('.cal-required')).toBeNull();
    expect(form.querySelector('.cal-optional')).toBeNull();
    expect(form.querySelector('.cal-form-error-summary')).toBeNull();
    expect(form.textContent).not.toContain('必填');
    expect(form.textContent).not.toContain('选填');
    expect(form.textContent).not.toContain('0 / 120');
    expect(form.querySelectorAll('input[type="date"]')).toHaveLength(1);
    expect(form.querySelectorAll('input[type="time"]')).toHaveLength(2);
    expect(form.querySelector('.cal-duration')?.textContent).toBe('1 小时');
    const quick = [...form.querySelectorAll<HTMLButtonElement>('.cal-quick-btn')];
    expect(quick.map(b => b.textContent)).toEqual(['30 分钟', '1 小时', '2 小时']);
    expect(quick[1]!.getAttribute('aria-pressed')).toBe('true');
    expect(form.querySelector('.cal-more-options')).toBeNull();
    const toggle = buttonByText(form, '更多选项');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(buttonByText(form, '创建').type).toBe('submit');
    expect(buttonByText(form, '取消')).toBeTruthy();
  });

  it('quick duration changes the end time and marks the matching preset', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await openNew(ctrl);
    const form = dialog();
    await click([...form.querySelectorAll<HTMLButtonElement>('.cal-quick-btn')][0]!);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { end: '2026-06-16T09:30:00' } });
    expect(form.querySelector('.cal-duration')?.textContent).toBe('30 分钟');
    await click([...form.querySelectorAll<HTMLButtonElement>('.cal-quick-btn')][2]!);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { end: '2026-06-16T11:00:00' } });
    expect(form.querySelector('.cal-duration')?.textContent).toBe('2 小时');
    // Crossing midnight moves the end into the next day and shows a hint.
    const start = form.querySelector<HTMLInputElement>('input[type="time"][aria-label="开始时间"]')!;
    await editValue(start, '23:30');
    expect(form.querySelector('[data-cross-day]')?.textContent).toContain('2026年6月17日 01:30');
  });

  it('expands more options with end date, location, notes and named color dots', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await openNew(ctrl);
    const form = dialog();
    await click(buttonByText(form, '更多选项'));
    expect(buttonByText(form, '更多选项').getAttribute('aria-expanded')).toBe('true');
    expect(form.querySelector('.cal-more-options')).not.toBeNull();
    expect(form.querySelector('#cal-end-date, .cal-more-options input[type="date"]')).not.toBeNull();
    const colors = [...form.querySelectorAll<HTMLInputElement>('input[name="cal-event-color"]')];
    expect(colors).toHaveLength(6);
    expect([...form.querySelectorAll('.cal-color-name')].map(el => el.textContent)).toEqual(['蓝', '绿', '琥珀', '红', '紫', '灰']);
    expect(form.querySelectorAll('.cal-color-option[data-color="cobalt"] .cal-color-check')).toHaveLength(1);
  });

  it('Enter submits the title field, and IME composition Enter does not', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await openNew(ctrl);
    const title = dialog().querySelector<HTMLInputElement>('.cal-title-input')!;
    await editValue(title, '快速创建');
    // IME composing Enter must not submit.
    await act(async () => { title.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true })); });
    expect(dialog()).not.toBeNull();
    await act(async () => { title.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(ctrl.getSnapshot().events.some(e => e.title === '快速创建')).toBe(true);
    expect(ctrl.getSnapshot().toast).toEqual({ kind: 'created', title: '快速创建' });
  });

  it('shows inline title error with no summary, focuses title, and clears on input; counters appear only at 80%', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await openNew(ctrl);
    const form = dialog();
    await click(buttonByText(form, '创建'));
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', errors: { title: 'title-required' } });
    expect(form.querySelector('.cal-form-error-summary')).toBeNull();
    const title = form.querySelector<HTMLInputElement>('.cal-title-input')!;
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(title);
    expect(document.getElementById(title.getAttribute('aria-describedby')!.split(' ')[0]!)?.textContent).toBe('请为日程填写标题。');
    // Counter hidden at short length; appears at 96/120 (80%).
    expect(form.querySelector('.cal-counter')).toBeNull();
    await editValue(title, 'a'.repeat(95));
    expect(form.querySelector('.cal-counter')).toBeNull();
    await editValue(title, 'a'.repeat(96));
    expect(form.querySelector('.cal-counter')?.textContent).toBe('96 / 120');
    expect(title.getAttribute('aria-invalid')).toBeNull();
  });

  it('auto-expands more options when editing an event with location, notes or non-default color', async () => {
    const event: CalendarEvent = { id: 'evt-1', title: '有详情', start: '2026-06-15T11:00:00', end: '2026-06-15T12:00:00', allDay: false, color: 'sage', location: '会议室', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
    window.localStorage.setItem(EVENT_STORE_KEY, serializeStore({ version: 1, seeded: true, events: [event] }));
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await act(async () => { ctrl.openEdit('evt-1'); });
    const form = dialog();
    expect(form.querySelector('.cal-more-options')).not.toBeNull();
    expect(buttonByText(form, '更多选项').getAttribute('aria-expanded')).toBe('true');
    expect(buttonByText(form, '保存')).toBeTruthy();
    expect(buttonByText(form, '删除日程')).toBeTruthy();
    expect(buttonByText(form, '创建')).toBeUndefined();
  });

  it('keeps more options collapsed when editing a plain default event', async () => {
    const event: CalendarEvent = { id: 'evt-2', title: '普通', start: '2026-06-15T11:00:00', end: '2026-06-15T12:00:00', allDay: false, color: 'cobalt', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
    window.localStorage.setItem(EVENT_STORE_KEY, serializeStore({ version: 1, seeded: true, events: [event] }));
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await act(async () => { ctrl.openEdit('evt-2'); });
    expect(dialog().querySelector('.cal-more-options')).toBeNull();
  });

  it('all-day switch hides time inputs and quick durations and shows the all-day help', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await openNew(ctrl);
    const form = dialog();
    const toggle = form.querySelector<HTMLInputElement>('.cal-switch input')!;
    await click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(form.querySelectorAll('input[type="time"]')).toHaveLength(0);
    expect(form.querySelector('.cal-quick-durations')).toBeNull();
    expect(form.querySelector('.cal-help')?.textContent).toContain('全天日程');
    await click(toggle);
    expect(form.querySelectorAll('input[type="time"]')).toHaveLength(2);
  });

  it('shows 已创建 toast when creating and 已保存 toast when editing', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await openNew(ctrl);
    await editValue(dialog().querySelector<HTMLInputElement>('.cal-title-input')!, '新事件');
    await click(buttonByText(dialog(), '创建'));
    expect(ctrl.getSnapshot().toast).toEqual({ kind: 'created', title: '新事件' });
    expect(container.textContent).toContain('已创建「新事件」');
    const created = ctrl.getSnapshot().events.find(e => e.title === '新事件')!;
    await act(async () => { ctrl.openEdit(created.id); });
    await editValue(dialog().querySelector<HTMLInputElement>('.cal-title-input')!, '改名事件');
    await click(buttonByText(dialog(), '保存'));
    expect(ctrl.getSnapshot().toast).toEqual({ kind: 'saved', title: '改名事件' });
    expect(container.textContent).toContain('已保存「改名事件」');
  });
});
