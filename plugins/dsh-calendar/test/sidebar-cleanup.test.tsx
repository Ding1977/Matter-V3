// @vitest-environment jsdom
import { act } from 'react';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hideRepeatedSidebarPanels } from '../src/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type SidebarEntry = {
  component?: unknown;
  inject?: () => Record<string, unknown>;
  children?: Record<string, unknown>;
  options?: Record<string, unknown>;
};

function setUp(entries: SidebarEntry[]) {
  const cleanups: (() => void)[] = [];
  const ctx = {
    effect(fn: () => unknown) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup as () => void);
    },
    slots: {
      entries: (key: string) => (key === 'sidebar' ? entries : []),
      entriesOfSlot: (key: string) => (key === 'sidebar' ? entries : []),
      inject: (_key: string, callback: () => unknown) => callback(),
      register(options: Record<string, unknown>, component: unknown) {
        const entry: SidebarEntry = { component, options, inject: options.inject as (() => Record<string, unknown>) | undefined };
        entries.unshift(entry);
        return () => {
          const index = entries.indexOf(entry);
          if (index !== -1) entries.splice(index, 1);
        };
      },
    },
  };
  return { ctx, cleanups };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('sidebar cleanup', () => {
  it('waits for the sidebar entry, reapplies the official unpin state, and filters the More entries', async () => {
    const entries: SidebarEntry[] = [];
    const { ctx, cleanups } = setUp(entries);
    hideRepeatedSidebarPanels(ctx as never);
    expect(entries).toEqual([]);

    const setPinned = vi.fn<(id: string, pinned: boolean) => void>();
    const renderSlot = vi.fn<(key: string, owner: unknown, opts?: unknown) => unknown>(() => null);
    const original: SidebarEntry = {
      component(props: Record<string, unknown>) {
        (props.renderSlot as (key: string, owner: unknown) => unknown)('sidebar.panellist.actions', {
          entries: [{ id: 'plugins' }, { id: 'schedules' }, { id: 'dsh-market' }, { id: 'dsh-calendar' }],
        });
        return null;
      },
      inject: () => ({ setPinned, renderSlot }),
      children: { declared: { kind: 'single', scope: 'root' } },
    };
    entries.push(original);

    await new Promise(resolve => setTimeout(resolve, 50));
    expect(entries).toHaveLength(2);
    const shadow = entries[0]!;
    expect(shadow.options?.priority).toBe(-1);
    expect(shadow.children).toBe(original.children);

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const props = (shadow.inject as () => Record<string, unknown>)();
    await act(async () => { root.render(React.createElement(shadow.component as React.ComponentType<Record<string, unknown>>, props)); });

    expect(setPinned).toHaveBeenCalledWith('schedules', false);
    expect(setPinned).toHaveBeenCalledWith('dsh-market', false);
    const moreCall = renderSlot.mock.calls.find(([key]) => key === 'sidebar.panellist.actions');
    expect(moreCall?.[1]).toMatchObject({ entries: [{ id: 'plugins' }, { id: 'dsh-calendar' }] });

    await act(async () => { root.unmount(); });
    for (const cleanup of cleanups) cleanup();
    expect(entries).toEqual([original]);
  });

  it('registers immediately when the sidebar entry already exists', () => {
    const entries: SidebarEntry[] = [{ component: () => null, inject: () => ({}), children: {} }];
    const { ctx, cleanups } = setUp(entries);
    hideRepeatedSidebarPanels(ctx as never);
    expect(entries).toHaveLength(2);
    expect(entries[0]!.options?.priority).toBe(-1);
    for (const cleanup of cleanups) cleanup();
    expect(entries).toHaveLength(1);
  });
});
