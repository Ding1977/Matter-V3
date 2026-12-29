// @vitest-environment jsdom
/**
 * R1 create-entry defaults and behaviors: default hour rule, month-cell blank click,
 * cell + button, date dot only selects, no onDoubleClick anywhere, all-day hit in week/day,
 * toolbar create button in every view, default create mode in dialog.
 */
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { act } from 'react';
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import CalendarView from '../src/ui/Calendar';
import { CalendarController } from '../src/ui/calendarController';
import { defaultHourFor, dictionaryFor, draftFor, interpolate, lookup, welcomeCopyFor, type LocaleLang, type Translate } from '../src/ui/copy';
import { addWallMinutes, formatDuration, wallDurationMinutes } from '../src/ui/calendarModel';
import { CalendarRepository, serializeStore } from '../src/domain/eventStore';
import { EVENT_STORE_KEY, type CalendarEvent } from '../src/domain/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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

function makeController(clock = fixedClock): CalendarController {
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
function dialog(): HTMLElement | null { return document.querySelector<HTMLElement>('[role="dialog"]'); }

describe('default hour rule', () => {
  it('uses 09:00 for other days, and the next full hour for today after 09:00', () => {
    expect(defaultHourFor('2026-06-16', NOW)).toBe(9);
    expect(defaultHourFor('2026-06-15', new Date(2026, 5, 15, 8, 50))).toBe(9);
    expect(defaultHourFor('2026-06-15', new Date(2026, 5, 15, 9, 0))).toBe(9);
    expect(defaultHourFor('2026-06-15', new Date(2026, 5, 15, 9, 1))).toBe(10);
    expect(defaultHourFor('2026-06-15', new Date(2026, 5, 15, 14, 20))).toBe(15);
    expect(defaultHourFor('2026-06-15', new Date(2026, 5, 15, 22, 30))).toBe(22);
    expect(defaultHourFor('2026-06-15', new Date(2026, 5, 15, 23, 30))).toBe(22);
  });
  it('draftFor honors the clock for today and keeps other days at 09:00', () => {
    expect(draftFor({ date: '2026-06-15', now: NOW })).toMatchObject({ start: '2026-06-15T11:00:00', end: '2026-06-15T12:00:00', allDay: false });
    expect(draftFor({ date: '2026-06-16', now: NOW })).toMatchObject({ start: '2026-06-16T09:00:00', end: '2026-06-16T10:00:00' });
    expect(draftFor({ date: '2026-06-15', hour: 14, now: NOW })).toMatchObject({ start: '2026-06-15T14:00:00', end: '2026-06-15T15:00:00' });
    expect(draftFor({ date: '2026-06-15', allDay: true })).toMatchObject({ start: '2026-06-15T00:00:00', end: '2026-06-16T00:00:00', allDay: true });
  });
  it('computes durations and rolls over to the next day', () => {
    expect(wallDurationMinutes('2026-06-15T09:00:00', '2026-06-15T10:30:00')).toBe(90);
    expect(addWallMinutes('2026-06-15T23:30:00', 60)).toBe('2026-06-16T00:30:00');
    expect(formatDuration(90, zh)).toBe('1 小时 30 分钟');
    expect(formatDuration(60, zh)).toBe('1 小时');
    expect(formatDuration(30, zh)).toBe('30 分钟');
  });
});

describe('create entries', () => {
  it('opens create from a blank month cell with 09:00-10:00 and marks it data-new-from="cell"', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    window.localStorage.setItem(EVENT_STORE_KEY, serializeStore({ version: 1, seeded: true, events: [] }));
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    const cell = container.querySelector<HTMLElement>('.cal-cell[data-date="2026-06-16"]')!;
    expect(cell.getAttribute('data-new-from')).toBe('cell');
    expect(cell.getAttribute('data-new-cell')).toBe('2026-06-16');
    await click(cell);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { start: '2026-06-16T09:00:00', end: '2026-06-16T10:00:00' } });
    expect(ctrl.getSnapshot().selectedDate).toBe('2026-06-16');
    expect(document.activeElement).toBe(dialog()!.querySelector('.cal-title-input'));
  });

  it('cell date dot only selects the day and does not open the dialog', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    const dot = container.querySelector<HTMLButtonElement>('.cal-cell[data-date="2026-06-16"] .cal-cell-date')!;
    await click(dot);
    expect(ctrl.getSnapshot().selectedDate).toBe('2026-06-16');
    expect(ctrl.getSnapshot().modal).toBeNull();
  });

  it('renders a cell + button only on non-outside cells and opens create for that date', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    const outside = container.querySelector('.cal-cell[data-outside]');
    expect(outside?.querySelector('.cal-cell-add')).toBeNull();
    const add = container.querySelector<HTMLButtonElement>('.cal-cell[data-date="2026-06-16"] .cal-cell-add')!;
    expect(add.getAttribute('data-new-from')).toBe('cell-button');
    expect(add.getAttribute('aria-label')).toContain('新建日程');
    await click(add);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { start: '2026-06-16T09:00:00', end: '2026-06-16T10:00:00' } });
  });

  it('outside cells do not open create on click', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    const outside = container.querySelector<HTMLElement>('.cal-cell[data-outside]')!;
    await click(outside);
    expect(ctrl.getSnapshot().modal).toBeNull();
  });

  it('toolbar new button exists in every view and uses today next-hour default', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    for (const view of ['month', 'week', 'day', 'year'] as const) {
      await act(async () => { ctrl.setView(view); });
      const button = container.querySelector<HTMLButtonElement>('[data-cta="new"]');
      expect(button, view).not.toBeNull();
      expect(button!.className).toContain('cal-btn-primary');
    }
    await act(async () => { ctrl.setView('month'); ctrl.setDate(null); });
    // anchor is 2026-06-15 (today at 10:00) -> next full hour 11:00
    await click(container.querySelector('[data-cta="new"]')!);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { start: '2026-06-15T11:00:00', end: '2026-06-15T12:00:00' } });
  });

  it('week and day all-day rows are clickable and prefill all-day create', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    for (const view of ['week', 'day'] as const) {
      await act(async () => { ctrl.setView(view); });
      const hit = container.querySelector<HTMLButtonElement>('.cal-allday-hit');
      expect(hit, view).not.toBeNull();
      await click(hit!);
      expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { allDay: true } });
      await act(async () => { ctrl.closeModal(); });
    }
  });

  it('time-slot click prefills the clicked hour in week view', async () => {
    const ctrl = makeController();
    await act(async () => { ctrl.load(); });
    await render(ctrl);
    await act(async () => { ctrl.setView('week'); });
    const slot = container.querySelector<HTMLButtonElement>('.cal-slot[aria-label*="14:00"]');
    expect(slot).not.toBeNull();
    await click(slot!);
    expect(ctrl.getSnapshot().modal).toMatchObject({ kind: 'form', draft: { end: (ctrl.getSnapshot().modal as { kind: string; draft: { end: string } }).kind === 'form' ? (ctrl.getSnapshot().modal as unknown as { draft: { end: string } }).draft.end : '' } });
    expect((ctrl.getSnapshot().modal as unknown as { draft: { start: string; end: string } }).draft).toMatchObject({ start: expect.stringMatching(/T14:00:00$/), end: expect.stringMatching(/T15:00:00$/) });
  });

  it('has no onDoubleClick handlers in any calendar source file', async () => {
    const srcRoot = join(process.cwd(), 'src');
    const files: string[] = [];
    const walk = async (dir: string) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (/\.(?:ts|tsx)$/.test(entry.name)) files.push(full);
      }
    };
    await walk(srcRoot);
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      expect(text, file).not.toContain('onDoubleClick');
    }
  });
});
