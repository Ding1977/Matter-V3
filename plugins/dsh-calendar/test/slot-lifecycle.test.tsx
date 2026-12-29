// @vitest-environment jsdom
/**
 * SlotCore-equivalent lifecycle harness: a single-slot occupant owns child
 * declarations; releasing an entry releases its shared children recursively.
 * The real client entry is applied and disposed against it to prove it never
 * shadows `sidebar`, steals `children`, rewrites pins or filters owner data.
 */
import { describe, expect, it, vi } from 'vitest';
import { apply, inject, name } from '../src/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Declarations = Record<string, { kind: 'single' | 'keyed' | 'list'; contributions: Set<string> }>;
interface Entry {
  readonly name: string;
  readonly options: Record<string, unknown>;
  readonly component: unknown;
  children?: Declarations;
}

class SlotCoreEquivalent {
  readonly entriesBySlot = new Map<string, Entry[]>();
  readonly entriesSpy = vi.fn((slot: string) => this.entriesBySlot.get(slot) ?? []);
  readonly entriesOfSlotSpy = vi.fn((slot: string) => this.entriesBySlot.get(slot) ?? []);
  readonly setPinned = vi.fn<(id: string, pinned: boolean) => void>();
  private readonly declared = new Map<string, Set<Entry>>();

  entries(slot: string): readonly Entry[] { return this.entriesSpy(slot); }
  list(slot: string): readonly Entry[] { return this.entriesBySlot.get(slot) ?? []; }
  entriesOfSlot(slot: string): readonly Entry[] { return this.entriesOfSlotSpy(slot); }
  subscribe(): () => void { return () => {}; }

  private releaseEntry(entry: Entry): void {
    const list = this.entriesBySlot.get(entry.name);
    if (list) {
      const index = list.indexOf(entry);
      if (index !== -1) list.splice(index, 1);
    }
    // Mirrors SlotCore.releaseEntry -> releaseChildren: shared declarations are cleared.
    if (entry.children !== undefined) {
      for (const declaration of Object.values(entry.children)) declaration.contributions.clear();
    }
  }

  register(options: Record<string, unknown>, component: unknown): () => void {
    const name = String(options.name);
    const entry: Entry = { name, options, component };
    const list = this.entriesBySlot.get(name) ?? [];
    this.entriesBySlot.set(name, list);
    list.push(entry);
    for (const owner of this.declared.get(name) ?? []) {
      owner.children?.[name]?.contributions.add(JSON.stringify(options));
    }
    return () => { this.releaseEntry(entry); };
  }

  inject(key: string, callback: () => (() => void) | void): () => void {
    return callback() ?? (() => {});
  }

  declareOwner(entry: Entry): void {
    entry.children = {
      'sidebar.brand.mark': { kind: 'single', contributions: new Set(['brand.mark']) },
      'sidebar.workspaces': { kind: 'list', contributions: new Set(['workspace-browser']) },
      'sidebar.settings': { kind: 'single', contributions: new Set(['settings-entry']) },
      'sidebar.panellist.actions': { kind: 'list', contributions: new Set(['plugins', 'schedules', 'dsh-market']) },
      'sidebar.footer.action': { kind: 'single', contributions: new Set(['footer']) },
    };
    const list = this.entriesBySlot.get(entry.name) ?? [];
    this.entriesBySlot.set(entry.name, list);
    list.unshift(entry);
    for (const child of Object.keys(entry.children)) {
      const set = this.declared.get(child) ?? new Set<Entry>();
      set.add(entry);
      this.declared.set(child, set);
    }
  }
}

function makeContext(core: SlotCoreEquivalent) {
  const cleanups: Array<() => void> = [];
  const banks = new Map<string, Record<string, Record<string, string>>>();
  const ctx = {
    effect(fn: () => (() => void) | void, _label?: string) {
      const cleanup = fn();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
    },
    get: () => undefined,
    slots: {
      inject: (key: string, callback: () => (() => void) | void) => core.inject(key, callback),
      register: (options: Record<string, unknown>, component: unknown) => core.register(options, component),
      entries: core.entriesSpy,
      entriesOfSlot: core.entriesOfSlotSpy,
      subscribe: () => () => {},
    },
    locale: {
      register(ns: string, dict: Record<string, Record<string, string>>) { banks.set(ns, dict); return () => { banks.delete(ns); }; },
      bind(ns: string) { return (key: string) => banks.get(ns)?.en?.[key] ?? key; },
    },
  };
  return { ctx, cleanups, dispose() { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); } };
}

describe('client slot lifecycle against a SlotCore-equivalent registry', () => {
  it('leaves the official sidebar entry, its children declarations and user pin state untouched across apply, dispose and re-apply', () => {
    const core = new SlotCoreEquivalent();
    const official: Entry = { name: 'sidebar', options: { name: 'sidebar' }, component: () => null };
    core.declareOwner(official);
    const officialChildren = official.children!;
    const declarationsBefore = Object.fromEntries(Object.entries(officialChildren).map(([key, value]) => [key, [...value.contributions]]));
    const coreEntriesBefore = [...(core.entriesBySlot.get('sidebar') ?? [])];

    expect(name).toBe('dsh-calendar');
    expect(inject).toEqual(['slots', 'locale', 'theme']);

    const first = makeContext(core);
    apply(first.ctx as never);
    expect([...core.entriesBySlot.keys()].sort()).toEqual(['main', 'plugins.bundle.config', 'sidebar', 'sidebar.panellist', 'sidebar.rail.list']);
    expect(core.list('sidebar')).toEqual(coreEntriesBefore);
    expect(official.children).toBe(officialChildren);
    expect(core.entriesSpy).not.toHaveBeenCalled();
    expect(core.entriesOfSlotSpy).not.toHaveBeenCalled();
    expect(core.setPinned).not.toHaveBeenCalled();
    first.dispose();
    expect(core.list('sidebar')).toEqual(coreEntriesBefore);
    expect(core.list('sidebar.panellist')).toEqual([]);
    expect(core.list('main')).toEqual([]);
    expect(core.list('plugins.bundle.config')).toEqual([]);
    for (const [key, declaration] of Object.entries(officialChildren)) {
      expect([...declaration.contributions], `${key} declarations intact after dispose`).toEqual(declarationsBefore[key]);
    }
    expect(official.children).toBe(officialChildren);

    const second = makeContext(core);
    apply(second.ctx as never);
    second.dispose();
    expect(core.list('sidebar')).toEqual(coreEntriesBefore);
    expect(official.children).toBe(officialChildren);
    for (const [key, declaration] of Object.entries(officialChildren)) {
      expect([...declaration.contributions], `${key} declarations intact after HMR re-apply`).toEqual(declarationsBefore[key]);
    }
    expect(core.setPinned).not.toHaveBeenCalled();
  });

  it('registers the keyed sidebar.rail.list entry only while the outlet is declared', () => {
    const core = new SlotCoreEquivalent();
    const official: Entry = { name: 'sidebar', options: { name: 'sidebar' }, component: () => null };
    core.declareOwner(official);
    const host = makeContext(core);
    apply(host.ctx as never);
    expect(core.list('sidebar.rail.list').map(entry => entry.options)).toEqual([{ name: 'sidebar.rail.list', key: 'dsh-calendar', locale: 'dsh-calendar' }]);
    host.dispose();
    expect(core.list('sidebar.rail.list')).toEqual([]);
  });

  it('registers only the calendar plugin\'s own sidebar entry, main panel and settings slot', () => {
    const core = new SlotCoreEquivalent();
    const official: Entry = { name: 'sidebar', options: { name: 'sidebar' }, component: () => null };
    core.declareOwner(official);
    const host = makeContext(core);
    apply(host.ctx as never);
    expect(core.list('sidebar.panellist').map(entry => entry.options)).toEqual([
      { name: 'sidebar.panellist', id: 'dsh-calendar', order: 40, label: expect.any(Function), locale: 'dsh-calendar' },
    ]);
    expect(core.list('main').map(entry => entry.options)).toEqual([{ name: 'main', key: 'dsh-calendar', locale: 'dsh-calendar' }]);
    expect(core.list('sidebar.rail.list').map(entry => entry.options)).toEqual([{ name: 'sidebar.rail.list', key: 'dsh-calendar', locale: 'dsh-calendar' }]);
    expect(core.list('plugins.bundle.config').map(entry => entry.options)).toEqual([
      { name: 'plugins.bundle.config', key: '@matter/dsh-calendar', locale: 'dsh-calendar' },
    ]);
    host.dispose();
    expect(core.list('sidebar.panellist')).toEqual([]);
    expect(core.list('sidebar.rail.list')).toEqual([]);
    expect(core.list('main')).toEqual([]);
  });
});
