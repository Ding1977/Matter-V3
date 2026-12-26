// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  LayoutFrame, LayoutToggle, RightRail, useThreeColumnLayout,
  type RightRailController, type RightRailLabels, type RightRailTab, type StoredLayoutState, type ThreeColumnLayoutController,
  type ThreeColumnLayoutOptions,
} from '../src/ui/layout';

const railLabels: RightRailLabels = {
  collapseAria: 'Collapse right sidebar',
  tabsAria: 'Right sidebar tabs',
  splitAria: 'Split right sidebar',
  unsplitAria: 'Close split',
  fullscreenAria: 'Fullscreen right sidebar',
  exitFullscreenAria: 'Exit fullscreen',
  paneResizeAria: 'Resize split panes',
  emptyTitle: 'Choose a tab',
  emptyBody: 'Pick a tab first.',
};
const frameLabels = { leftResizeAria: 'Resize left sidebar', rightResizeAria: 'Resize right sidebar' };
const tabs: readonly RightRailTab[] = [
  { id: 'day', title: 'Day', content: <p>day body</p> },
  { id: 'upcoming', title: 'Upcoming', content: <p>upcoming body</p> },
];

let container: HTMLDivElement;
let root: Root;
let latest: ThreeColumnLayoutController | undefined;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  window.localStorage.clear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  latest = undefined;
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
  latest = undefined;
});

function Harness(props: { readonly options: ThreeColumnLayoutOptions; readonly rightTabs?: readonly RightRailTab[] }) {
  const layout = useThreeColumnLayout(props.options);
  latest = layout;
  return (
    <LayoutFrame
      layout={layout}
      labels={frameLabels}
      left={(
        <div>
          <button type="button" data-testid="left-collapse" onClick={() => { layout.left.close(); }}>left collapse</button>
          <p>left body</p>
        </div>
      )}
      right={<RightRail rail={layout.right} tabs={props.rightTabs ?? tabs} labels={railLabels} />}
    >
      <button type="button" data-testid="left-open" onClick={() => { layout.left.openPanel(); }}>open left</button>
      <LayoutToggle panel={layout.left} side="left" labels={{ expandAria: 'Open left sidebar' }} />
      <LayoutToggle panel={layout.right} side="right" labels={{ expandAria: 'Open right sidebar' }} />
      <p>main body</p>
    </LayoutFrame>
  );
}

const openBoth: ThreeColumnLayoutOptions = {
  left: { defaultOpen: true, defaultWidth: 240, minWidth: 200, maxWidth: 320 },
  right: { defaultOpen: true, defaultWidth: 340, minWidth: 280, maxWidth: 560, defaultTab: 'day' },
};

async function click(element: Element): Promise<void> {
  await act(async () => { (element as HTMLElement).click(); });
}

async function key(element: Element, keyName: string): Promise<void> {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true }));
  });
}

function separators(): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>('[role=separator]')];
}

describe('reusable three-column layout', () => {
  it('renders resizable left sidebar, main column and right rail with header toggles', async () => {
    await act(async () => { root.render(<Harness options={openBoth} />); });
    expect(container.querySelector('[data-dsh-calendar-layout-frame]')?.getAttribute('data-left-mode')).toBe('push');
    expect(container.querySelector('[data-dsh-calendar-layout-frame]')?.getAttribute('data-right-mode')).toBe('push');
    expect((container.querySelector('.dsh-calendar-layout-left') as HTMLElement).hidden).toBe(false);
    expect((container.querySelector('.dsh-calendar-layout-right') as HTMLElement).hidden).toBe(false);
    const leftToggle = container.querySelector<HTMLButtonElement>('[data-layout-toggle][data-side=left]')!;
    const rightToggle = container.querySelector<HTMLButtonElement>('[data-layout-toggle][data-side=right]')!;
    expect(leftToggle.disabled).toBe(true);
    expect(rightToggle.disabled).toBe(true);
    expect(leftToggle.getAttribute('aria-controls')).toBe(latest?.left.panelId);
    expect(rightToggle.getAttribute('aria-controls')).toBe(latest?.right.panelId);
    const handles = separators();
    expect(handles).toHaveLength(2);
    expect(handles[0]!.getAttribute('aria-label')).toBe(frameLabels.leftResizeAria);
    expect(handles[1]!.getAttribute('aria-label')).toBe(frameLabels.rightResizeAria);
    expect(handles[0]!.getAttribute('aria-valuenow')).toBe('240');
    expect(handles[1]!.getAttribute('aria-valuenow')).toBe('340');
  });

  it('resizes columns with keyboard separators and clamps to the configured bounds', async () => {
    await act(async () => { root.render(<Harness options={openBoth} />); });
    const [leftHandle, rightHandle] = separators();
    await key(rightHandle!, 'ArrowLeft');
    expect(latest?.right.width).toBe(356);
    expect(rightHandle!.getAttribute('aria-valuenow')).toBe('356');
    await key(rightHandle!, 'ArrowRight');
    expect(latest?.right.width).toBe(340);
    await key(rightHandle!, 'Home');
    expect(latest?.right.width).toBe(280);
    await key(rightHandle!, 'End');
    expect(latest?.right.width).toBe(560);
    await key(leftHandle!, 'ArrowRight');
    expect(latest?.left.width).toBe(256);
    await key(leftHandle!, 'Home');
    expect(latest?.left.width).toBe(200);
    await key(leftHandle!, 'End');
    expect(latest?.left.width).toBe(320);
  });

  it('collapses and expands both sidebars with focus returning to the owning header toggle', async () => {
    await act(async () => { root.render(<Harness options={openBoth} />); });
    await click(container.querySelector('[data-testid=left-collapse]')!);
    expect(latest?.left.open).toBe(false);
    expect((container.querySelector('.dsh-calendar-layout-left') as HTMLElement).hidden).toBe(true);
    const leftToggle = container.querySelector<HTMLButtonElement>('[data-layout-toggle][data-side=left]')!;
    expect(leftToggle.disabled).toBe(false);
    expect(document.activeElement).toBe(leftToggle);
    await click(leftToggle);
    expect(latest?.left.open).toBe(true);
    expect(document.activeElement).toBe(container.querySelector('[data-testid=left-collapse]'));

    const collapseRight = container.querySelector<HTMLButtonElement>('button[aria-label="Collapse right sidebar"]')!;
    await click(collapseRight);
    expect(latest?.right.open).toBe(false);
    expect((container.querySelector('.dsh-calendar-layout-right') as HTMLElement).hidden).toBe(true);
    const rightToggle = container.querySelector<HTMLButtonElement>('[data-layout-toggle][data-side=right]')!;
    expect(rightToggle.disabled).toBe(false);
    expect(document.activeElement).toBe(rightToggle);
    await click(rightToggle);
    expect(latest?.right.open).toBe(true);
    expect((container.querySelector('.dsh-calendar-layout-right') as HTMLElement).hidden).toBe(false);
  });

  it('persists widths, open flags, active tab and split state through Host-provided layout persistence', async () => {
    let saved: StoredLayoutState | null = null;
    const makeOptions = (): ThreeColumnLayoutOptions => ({
      ...openBoth,
      persisted: { initial: saved, save: (state) => { saved = state; } },
    });
    await act(async () => { root.render(<Harness options={makeOptions()} />); });
    await key(separators()[1]!, 'ArrowLeft');
    await click(container.querySelector('[role=tab][id*="upcoming"]')!);
    await click(container.querySelector('[data-dsh-calendar-rail-split]')!);
    expect(saved).toMatchObject({ leftOpen: true, leftWidth: 240, rightOpen: true, rightWidth: 500, activeTabId: 'upcoming', split: true, splitRatio: 0.5, splitRestoreWidth: 356 });
    expect(window.localStorage.getItem('matter.test.layout.v1')).toBeNull();
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await act(async () => { root.render(<Harness options={makeOptions()} />); });
    expect(latest?.right.width).toBe(500);
    expect(latest?.right.activeTabId).toBe('upcoming');
    expect(latest?.right.split).toBe(true);
    expect((container.querySelector('[data-dsh-calendar-rail]') as HTMLElement).getAttribute('data-split')).toBe('true');
    await click(container.querySelector('[data-dsh-calendar-rail-split]')!);
    expect(latest?.right.split).toBe(false);
    expect(latest?.right.width).toBe(356);
  });

  it('applies a layout snapshot that arrives after mount only until the user interacts', async () => {
    let initial: StoredLayoutState | undefined;
    const render = async () => { await act(async () => { root.render(<Harness options={{ ...openBoth, persisted: { initial, save: () => {} } }} />); }); };
    await render();
    expect(latest?.right.width).toBe(340);
    initial = { leftOpen: true, leftWidth: 260, rightOpen: true, rightWidth: 480, activeTabId: 'upcoming', secondaryActiveTabId: null, split: false, splitRatio: 0.5, splitRestoreWidth: null, fullscreen: false };
    await render();
    expect(latest?.right.width).toBe(480);
    expect(latest?.right.activeTabId).toBe('upcoming');
  });

  it('resizes the right rail with real pointer drag even though the parent supplies a fresh callback each render', async () => {
    await act(async () => { root.render(<Harness options={openBoth} />); });
    const frame = container.querySelector<HTMLElement>('[data-dsh-calendar-layout-frame]')!;
    const handle = separators()[1]!;
    const pointer = (type: string, x: number) => {
      const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
      Object.defineProperty(event, 'pointerId', { value: 7 });
      return event;
    };
    await act(async () => { handle.dispatchEvent(pointer('pointerdown', 500)); });
    expect(frame.getAttribute('data-dragging')).toBe('right');
    expect(handle.getAttribute('data-dragging')).toBe('true');
    await act(async () => { handle.dispatchEvent(pointer('pointermove', 420)); });
    expect(latest?.right.width).toBe(420);
    expect(handle.getAttribute('aria-valuenow')).toBe('420');
    await act(async () => { handle.dispatchEvent(pointer('pointerup', 420)); });
    expect(latest?.right.width).toBe(420);
    expect(frame.getAttribute('data-dragging')).toBeNull();
  });

  it('resizes the split divider with pointer drag', async () => {
    await act(async () => { root.render(<Harness options={openBoth} />); });
    await click(container.querySelector('[data-dsh-calendar-rail-split]')!);
    const panes = container.querySelector<HTMLElement>('.dsh-calendar-rail-panes')!;
    panes.getBoundingClientRect = () => ({ width: 500, height: 400, top: 0, left: 0, right: 500, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    const divider = container.querySelector<HTMLElement>('[role=separator][aria-label="Resize split panes"]')!;
    const pointer = (type: string, x: number) => {
      const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, button: 0 });
      Object.defineProperty(event, 'pointerId', { value: 9 });
      return event;
    };
    await act(async () => { divider.dispatchEvent(pointer('pointerdown', 250)); });
    expect(divider.getAttribute('data-dragging')).toBe('true');
    await act(async () => { divider.dispatchEvent(pointer('pointermove', 300)); });
    expect(latest?.right.splitRatio).toBeCloseTo(0.6, 5);
    await act(async () => { divider.dispatchEvent(pointer('pointerup', 300)); });
    expect(divider.getAttribute('data-dragging')).toBeNull();
  });

  it('splits the right rail into two panes, selects a tab in each pane and resizes the divider', async () => {
    await act(async () => { root.render(<Harness options={openBoth} />); });
    expect(container.querySelectorAll('[role=tab]')).toHaveLength(2);
    await click(container.querySelector('[data-dsh-calendar-rail-split]')!);
    expect(container.querySelector('[data-dsh-calendar-rail]')?.getAttribute('data-split')).toBe('true');
    expect(latest?.right.split).toBe(true);
    expect(latest?.right.width).toBe(500);
    const tabsNow = [...container.querySelectorAll<HTMLButtonElement>('[role=tab]')];
    expect(tabsNow).toHaveLength(4);
    await click(tabsNow[3]!);
    expect(latest?.right.secondaryActiveTabId).toBe('upcoming');
    const divider = container.querySelector<HTMLElement>('[role=separator][aria-label="Resize split panes"]')!;
    expect(divider.getAttribute('aria-valuenow')).toBe('50');
    await key(divider, 'ArrowRight');
    expect(latest?.right.splitRatio).toBe(0.55);
    await key(divider, 'End');
    expect(latest?.right.splitRatio).toBe(0.8);
    await key(divider, 'Home');
    expect(latest?.right.splitRatio).toBe(0.2);
    expect(divider.getAttribute('aria-valuenow')).toBe('20');
    await click(container.querySelector('[data-dsh-calendar-rail-split]')!);
    expect(latest?.right.split).toBe(false);
    expect(latest?.right.width).toBe(340);
    expect(container.querySelectorAll('[role=tab]')).toHaveLength(2);
  });

  it('toggles right-rail fullscreen, keeps content mounted, and exits on collapse', async () => {
    await act(async () => { root.render(<Harness options={openBoth} />); });
    const frame = container.querySelector<HTMLElement>('[data-dsh-calendar-layout-frame]')!;
    const fullscreen = container.querySelector<HTMLButtonElement>('[data-dsh-calendar-rail-fullscreen]')!;
    expect(fullscreen.getAttribute('aria-label')).toBe(railLabels.fullscreenAria);
    expect(fullscreen.getAttribute('aria-pressed')).toBe('false');
    await click(fullscreen);
    expect(latest?.right.fullscreen).toBe(true);
    expect(frame.getAttribute('data-right-mode')).toBe('fullscreen');
    expect((container.querySelector('.dsh-calendar-layout-main') as HTMLElement).hasAttribute('inert')).toBe(true);
    expect((container.querySelector('.dsh-calendar-layout-left') as HTMLElement).hasAttribute('inert')).toBe(true);
    expect(container.querySelector('[role=tab][aria-selected=true]')).not.toBeNull();
    const exit = container.querySelector<HTMLButtonElement>('[data-dsh-calendar-rail-fullscreen]')!;
    expect(exit.getAttribute('aria-label')).toBe(railLabels.exitFullscreenAria);
    expect(exit.getAttribute('aria-pressed')).toBe('true');
    await click(exit);
    expect(latest?.right.fullscreen).toBe(false);
    expect(frame.getAttribute('data-right-mode')).toBe('push');
    expect((container.querySelector('.dsh-calendar-layout-main') as HTMLElement).hasAttribute('inert')).toBe(false);
    await click(container.querySelector('[data-dsh-calendar-rail-fullscreen]')!);
    expect(latest?.right.fullscreen).toBe(true);
    await click(container.querySelector('button[aria-label="Collapse right sidebar"]')!);
    expect(latest?.right.open).toBe(false);
    expect(latest?.right.fullscreen).toBe(false);
    expect(frame.getAttribute('data-right-mode')).toBe('closed');
  });

  it('switches to overlay/drawer modes on a narrow frame and isolates covered columns with inert', async () => {
    await act(async () => { root.render(<Harness options={openBoth} />); });
    const frame = container.querySelector<HTMLElement>('[data-dsh-calendar-layout-frame]')!;
    // Crossing from a wide frame into a narrow one folds the sides once.
    frame.getBoundingClientRect = () => ({ width: 900, height: 700, top: 0, left: 0, right: 900, bottom: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    frame.getBoundingClientRect = () => ({ width: 390, height: 700, top: 0, left: 0, right: 390, bottom: 700, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    await act(async () => { window.dispatchEvent(new Event('resize')); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 420)); });
    expect(latest?.left.open).toBe(false);
    expect(latest?.right.open).toBe(false);
    expect(frame.getAttribute('data-left-mode')).toBe('closed');
    expect(frame.getAttribute('data-right-mode')).toBe('closed');
    const rightToggle = container.querySelector<HTMLButtonElement>('[data-layout-toggle][data-side=right]')!;
    await click(rightToggle);
    expect(frame.getAttribute('data-right-mode')).toBe('overlay');
    expect((container.querySelector('.dsh-calendar-layout-main') as HTMLElement).hasAttribute('inert')).toBe(true);
    expect((container.querySelector('.dsh-calendar-layout-main') as HTMLElement).getAttribute('aria-hidden')).toBe('true');
    await click(container.querySelector('button[aria-label="Collapse right sidebar"]')!);
    expect(frame.getAttribute('data-right-mode')).toBe('closed');
    expect((container.querySelector('.dsh-calendar-layout-main') as HTMLElement).hasAttribute('inert')).toBe(false);
    const leftToggle = container.querySelector<HTMLButtonElement>('[data-layout-toggle][data-side=left]')!;
    await click(leftToggle);
    expect(frame.getAttribute('data-left-mode')).toBe('drawer');
    expect((container.querySelector('.dsh-calendar-layout-main') as HTMLElement).hasAttribute('inert')).toBe(true);
    expect(container.querySelector('.dsh-calendar-layout-backdrop')).not.toBeNull();
    await click(container.querySelector('.dsh-calendar-layout-backdrop')!);
    expect(latest?.left.open).toBe(false);
    expect(frame.getAttribute('data-left-mode')).toBe('closed');
  });
});
