// @vitest-environment jsdom
/**
 * R1 two-column rail list (`sidebar.rail.list` key `dsh-calendar`): mini month,
 * color dots, selected-day section with create and rows, upcoming section,
 * loading/failure/empty states, shared controller and row click opens editor.
 * Also covers the main view's `railListAvailable` layout branch (no LayoutFrame/RightRail).
 */
import { act } from 'react';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import CalendarView from '../src/ui/Calendar';
import { CalendarRailList } from '../src/ui/CalendarRailList';
import { CalendarController } from '../src/ui/calendarController';
import { dictionaryFor, interpolate, lookup, welcomeCopyFor, type LocaleLang, type Translate } from '../src/ui/copy';
import { CalendarRepository, serializeStore } from '../src/domain/eventStore';
import { EVENT_STORE_KEY, type CalendarEvent } from '../src/domain/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function translator(lang: LocaleLang): Translate {
  const dict = dictionaryFor(lang);
  return (key, params) => {
    const value = lookup(dict, key);
    return interpolate(typeof value === 'string' ? value : key, params);
  };
}
const zh = translator('zh');
const en = translator('en');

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

const TODAY = new Date();
function makeController(clock = () => new Date(TODAY)): CalendarController {
  const repo = new CalendarRepository(() => window.localStorage, EVENT_STORE_KEY, clock, welcomeCopyFor(zh));
  return new CalendarController(clock, welcomeCopyFor(zh), repo);
}
function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return { id: 'e1', title: '示例日程', start: '2026-06-15T11:00:00', end: '2026-06-15T12:00:00', allDay: false, color: 'cobalt', createdAt: TODAY.toISOString(), updatedAt: TODAY.toISOString(), ...overrides };
}
async function render(ctrl: CalendarController, opts: { t?: Translate; lang?: LocaleLang; selectPanel?: () => void; view?: boolean } = {}): Promise<void> {
  const t = opts.t ?? zh;
  const lang = opts.lang ?? 'zh';
  function Harness() {
    const state = React.useSyncExternalStore(ctrl.subscribe, ctrl.getSnapshot, ctrl.getSnapshot);
    if (opts.view) return <CalendarView ctrl={ctrl} state={state} t={t} lang={lang} scheme="light" railListAvailable />;
    return <div data-rail-list="dsh-calendar"><CalendarRailList ctrl={ctrl} t={t} readLang={() => lang} scheme="light" selectPanel={opts.selectPanel ?? (() => {})} /></div>;
  }
  await act(async () => { root.render(<Harness />); });
}
async function click(el: Element): Promise<void> { await act(async () => { (el as HTMLElement).click(); }); }
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 120 && !check(); i++) await act(async () => { await Promise.resolve(); });
  expect(check()).toBe(true);
}

describe('CalendarRailList', () => {
  it('shows loading state while the controller is loading', async () => {
    const ctrl = makeController();
    await render(ctrl);
    const list = container.querySelector('[data-rail-list="dsh-calendar"]')!;
    expect(list.querySelector('[role="status"]')?.textContent).toContain(zh('loading'));
  });

  it('renders failure state with retry button when loading fails', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    window.localStorage.setItem(EVENT_STORE_KEY, '{bad');
    await act(async () => { ctrl.load(); });
    expect(ctrl.getSnapshot().status).toBe('failure');
    await render(ctrl);
    const list = container.querySelector('[data-rail-list="dsh-calendar"]')!;
    expect(list.querySelector('[role="alert"]')?.textContent).toContain(zh('loadErrorTitle'));
    const retry = list.querySelector<HTMLButtonElement>('.cal-rail-retry')!;
    expect(retry.textContent).toContain(zh('retry'));
  });

  it('renders mini month, color dots, selected day with rows and + button, and upcoming groups', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    const now = new Date();
    const d = (offset: number) => `${new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getFullYear()}-${String(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getMonth() + 1).padStart(2, '0')}-${String(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getDate()).padStart(2, '0')}`;
    const todayKey = d(0);
    const tomorrowKey = d(1);
    window.localStorage.setItem(EVENT_STORE_KEY, serializeStore({ version: 1, seeded: true, events: [
      event({ id: 'e1', title: '示例日程', start: `${todayKey}T11:00:00`, end: `${todayKey}T12:00:00` }),
      event({ id: 'e2', title: '明天的事', start: `${tomorrowKey}T14:00:00`, end: `${tomorrowKey}T15:00:00`, color: 'sage' }),
    ] }));
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    const list = container.querySelector('[data-rail-list="dsh-calendar"]')!;
    expect(list.querySelector('.cal-mini')).not.toBeNull();
    const emptyKey = d(2);
    await click(list.querySelector(`.cal-mini-day[data-date="${emptyKey}"]`)!);
    expect(ctrl.getSnapshot().selectedDate).toBe(emptyKey);
    const empty = list.querySelector(`[data-cal-rail-day="${emptyKey}"] [data-cal-rail-empty]`)!;
    expect(empty.textContent).toBe(zh('rail.emptyDay'));
    expect(list.querySelector('[data-cal-rail-new]')).not.toBeNull();
    await click(list.querySelector(`.cal-mini-day[data-date="${todayKey}"]`)!);
    const day = list.querySelector(`[data-cal-rail-day="${todayKey}"]`)!;
    const rows = day.querySelectorAll('[data-cal-rail-row]');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.getAttribute('data-cal-rail-row')).toBe('e1');
    expect(rows[0]!.textContent).toContain('示例日程');
    // upcoming groups exist
    expect(list.querySelector('.cal-rail-next-section')?.textContent).toContain('明天的事');
    // color dots: 6 buttons with aria-pressed
    const dots = [...list.querySelectorAll<HTMLButtonElement>('.cal-rail-color-dot')];
    expect(dots).toHaveLength(6);
    expect(dots[0]!.getAttribute('aria-pressed')).toBe('true');
    await click(dots[0]!);
    expect(ctrl.getSnapshot().hiddenColors).toEqual(['cobalt']);
    expect(list.querySelector(`[data-cal-rail-day="${todayKey}"] [data-cal-rail-empty]`)).not.toBeNull();
  });

  it('row click calls selectPanel then opens edit; + calls selectPanel then create', async () => {
    const selectPanel = vi.fn();
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    const y = TODAY.getFullYear(); const m = String(TODAY.getMonth() + 1).padStart(2, '0'); const dd = String(TODAY.getDate()).padStart(2, '0');
    const dayKey = `${y}-${m}-${dd}`;
    window.localStorage.setItem(EVENT_STORE_KEY, serializeStore({ version: 1, seeded: true, events: [event({ start: `${dayKey}T11:00:00`, end: `${dayKey}T12:00:00` })] }));
    await act(async () => { ctrl.load(); });
    await render(ctrl, { selectPanel });
    await click(container.querySelector('[data-cal-rail-row="e1"]')!);
    expect(selectPanel).toHaveBeenCalledTimes(1);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', editingId: 'e1' });
    await act(async () => { ctrl.closeModal(); });
    await click(container.querySelector('[data-cal-rail-new]')!);
    expect(selectPanel).toHaveBeenCalledTimes(2);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form' });
  });

  it('omits the upcoming section when there are no events in the next 14 days', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    window.localStorage.setItem(EVENT_STORE_KEY, serializeStore({ version: 1, seeded: true, events: [] }));
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    expect(container.querySelector('.cal-rail-next-section')).toBeNull();
  });

  it('renders English copy without CJK', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    window.localStorage.setItem(EVENT_STORE_KEY, serializeStore({ version: 1, seeded: true, events: [] }));
    await act(async () => { ctrl.load(); });
    await render(ctrl, { t: en, lang: 'en' });
    const text = container.querySelector('[data-rail-list="dsh-calendar"]')!.textContent ?? '';
    expect(text).not.toMatch(/[\u4e00-\u9fff]/);
    expect(container.querySelector('[data-cal-rail-new]')?.getAttribute('aria-label')).toBe(en('rail.createAria'));
  });
});

describe('CalendarView railListAvailable branch', () => {
  it('renders without LayoutFrame/RightRail when the rail list outlet exists', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl, { view: true });
    expect(container.querySelector('.cal-layout-frame')).toBeNull();
    expect(container.querySelector('.dsh-calendar-rail')).toBeNull();
    expect(container.querySelector('.cal-toolbar [data-cta="new"]')).not.toBeNull();
    expect(container.querySelector('[data-layout-toggle][data-side="right"]')).toBeNull();
    expect(container.querySelector('.cal-main')).not.toBeNull();
    expect(container.querySelector('.cal-foot')).not.toBeNull();
  });

  it('renders the self-contained right rail (3 tabs) when railListAvailable is false', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    function Harness() {
      const state = React.useSyncExternalStore(ctrl.subscribe, ctrl.getSnapshot, ctrl.getSnapshot);
      return <CalendarView ctrl={ctrl} state={state} t={zh} lang="zh" scheme="light" />;
    }
    await act(async () => { root.render(<Harness />); });
    expect(container.querySelector('.cal-layout-frame')).not.toBeNull();
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('.dsh-calendar-rail [role="tab"]')].map(t => t.textContent?.trim());
    expect(tabs).toEqual([zh('rail.dayTab'), zh('rail.upcomingTab'), zh('views.agenda')]);
  });
});
