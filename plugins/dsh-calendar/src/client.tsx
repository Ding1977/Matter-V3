import { useEffect, useMemo, useState, useSyncExternalStore, type ComponentType, type CSSProperties } from 'react';
import { CalendarDays } from 'lucide-react';
import { CalendarView } from './ui/Calendar';
import { CalendarController } from './ui/calendarController';
import { CalendarPluginSettings } from './ui/PluginSettings';
import type { ScheduleEntryStore, ScheduleSlotEntry } from './ui/AutomationTasks';
import { NS, PANEL_ID, langFromTranslation, languageOf, localeBanks, welcomeCopyFor, type LocaleLang, type Translate } from './ui/copy';

/** Bounded client-facing contract; this file is bundled independently of the host entry. */
export const name = 'dsh-calendar';
/** Bundle package name that owns the calendar's Plugins-page settings slot. */
export const BUNDLE_PACKAGE = '@matter/dsh-calendar';

type ThemeSnapshot = { active?: { colorScheme?: string } } | null | undefined;
type ThemeHook = <T>(selector: (snapshot: ThemeSnapshot) => T) => T;
type Slots = {
  inject(key: string, callback: () => (() => void) | void): () => void;
  register(options: Record<string, unknown>, component: (props: any) => unknown): () => void;
  entries?(key: string): readonly unknown[];
  entriesOfSlot?(key: string): readonly unknown[];
  subscribe?(key: string, listener: () => void): () => void;
};
type ConnectionScope = {
  connection?: unknown;
  effect(fn: () => (() => void) | void, label?: string): void;
};
type ClientContext = {
  effect(fn: () => (() => void) | void, label?: string): void;
  slots: Slots;
  locale: Locale;
  /** Start a child plugin that waits for a service without gating this plugin. */
  inject?(deps: string[], callback: (ctx: ConnectionScope) => void): unknown;
  /** Optional lookup: the local planner must also mount when no connection exists. */
  get?(service: string): unknown;
};
type Locale = {
  register(ns: string, banks: Record<string, Record<string, string>>): () => void;
  bind(ns: string): Translate;
  getSnapshot?(this: unknown): { readonly active?: string };
};
// The installed renderer's slot kit supplies t; only theme needs a selector hook.
function readScheme(snapshot: ThemeSnapshot): 'light' | 'dark' {
  return snapshot?.active?.colorScheme === 'dark' ? 'dark' : 'light';
}

function Icon({ size = 18, active = false }: { size?: number; active?: boolean }) {
  return (
    <span className="cal-panel-glyph" data-active={active || undefined} style={{ width: size, height: size }}>
      <CalendarDays size={size} strokeWidth={active ? 2 : 1.7} aria-hidden="true" focusable="false" />
    </span>
  );
}

type ConnectionStore = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): unknown;
};

/**
 * Observe the host's optional connection through a child Cordis plugin. The
 * planner itself stays active while that service is absent or still starting.
 * A replaced or withdrawn service publishes a new identity for React to follow.
 */
function watchConnection(ctx: ClientContext): ConnectionStore {
  let connection: unknown = null;
  const listeners = new Set<() => void>();
  const publish = (next: unknown) => {
    const value = next ?? null;
    if (Object.is(connection, value)) return;
    connection = value;
    for (const listener of [...listeners]) listener();
  };
  if (typeof ctx.inject === 'function') {
    let revision = 0;
    ctx.inject(['connection'], child => {
      const owned = ++revision;
      publish(child.connection);
      child.effect(() => () => {
        if (revision === owned) publish(null);
      }, 'dsh-calendar: connection release');
    });
  } else {
    publish(ctx.get?.('connection'));
  }
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => connection,
  };
}

type Props = {
  t: Translate;
  useTheme?: ThemeHook;
  readLang?: () => LocaleLang;
  nav?: { setPanel?: (id: string) => void };
} & Record<string, unknown>;
type SettingsSlotProps = Props & { view?: 'page' | 'summary' };

/**
 * Follow the official schedule plugin's `main` entry (`key: 'schedules'`).
 * Keeping the entry identity as the snapshot lets the calendar host the real
 * Automation tasks page without duplicating its UI or coupling to its module.
 */
function watchScheduleEntry(ctx: ClientContext): ScheduleEntryStore {
  const { slots } = ctx;
  const read = (): ScheduleSlotEntry | null => {
    try {
      const live = typeof slots.entriesOfSlot === 'function'
        ? slots.entriesOfSlot('main')
        : typeof slots.entries === 'function' ? slots.entries('main') : [];
      for (const raw of live ?? []) {
        const candidate = raw as Partial<ScheduleSlotEntry> | null | undefined;
        if (candidate?.options?.key === 'schedules' && typeof candidate.component === 'function') {
          return candidate as ScheduleSlotEntry;
        }
      }
    } catch {
      // The registry may still be settling during boot; a later change event retries.
    }
    return null;
  };
  let current = read();
  const listeners = new Set<() => void>();
  let dispose: (() => void) | null = null;
  const update = () => {
    const next = read();
    if (next === current) return;
    current = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (dispose === null && typeof slots.subscribe === 'function') {
        try {
          const stop = slots.subscribe('main', update);
          dispose = typeof stop === 'function' ? stop : null;
        } catch {
          dispose = null;
        }
      }
      update();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && dispose !== null) {
          const stop = dispose;
          dispose = null;
          try { stop(); } catch { /* Registry already released. */ }
        }
      };
    },
    getSnapshot: () => current,
  };
}

/**
 * Sidebar rows that duplicate entries owned elsewhere: the official
 * Automation tasks launcher (its main page is hosted in the calendar's own
 * tab) and the marketplace row (it remains reachable from Plugins and
 * Settings). DSH only remembers unpin choices in memory and resets them on
 * reload, so the calendar shadow reapplies the official unpin call on every
 * sidebar mount and removes the same ids from the More menu's owner entries.
 */
const REPEATED_SIDEBAR_PANELS = new Set(['schedules', 'dsh-market']);

type SidebarSlotEntry = {
  component?: unknown;
  inject?: () => Record<string, unknown>;
  children?: Record<string, unknown>;
};

export function hideRepeatedSidebarPanels(ctx: ClientContext): void {
  const { slots } = ctx;
  if (typeof slots.entries !== 'function' || typeof slots.entriesOfSlot !== 'function') return;

  function findOriginal(): SidebarSlotEntry | null {
    for (const raw of slots.entries?.('sidebar') ?? []) {
      const entry = raw as SidebarSlotEntry;
      if (entry.component !== FilteredSidebar) return entry;
    }
    return null;
  }

  function findOwn(): SidebarSlotEntry | undefined {
    for (const raw of slots.entries?.('sidebar') ?? []) {
      const entry = raw as SidebarSlotEntry;
      if (entry.component === FilteredSidebar) return entry;
    }
    return undefined;
  }

  function syncChildren(): void {
    const original = findOriginal();
    const own = findOwn();
    if (original?.children === undefined || own === undefined) return;
    // The sidebar shell already declared these child slots; reuse that
    // declaration for the wrapper instead of declaring them a second time.
    own.children = original.children;
  }

  function FilteredSidebar(props: Record<string, unknown>) {
    const setPinned = props.setPinned as ((id: string, pinned: boolean) => void) | undefined;
    useEffect(() => {
      if (typeof setPinned !== 'function') return;
      for (const id of REPEATED_SIDEBAR_PANELS) setPinned(id, false);
    }, [setPinned]);

    const original = findOriginal();
    if (original === null || typeof original.component !== 'function') return null;
    syncChildren();
    const Original = original.component as ComponentType<Record<string, unknown>>;
    const renderSlot = props.renderSlot as ((key: string, owner: unknown, opts?: unknown) => unknown);
    const withoutRepeated = (owner: unknown): unknown => {
      if (owner === null || typeof owner !== 'object') return owner;
      const record = owner as { entries?: unknown };
      if (!Array.isArray(record.entries)) return owner;
      const entries = record.entries.filter(entry => {
        const candidate = entry as { id?: unknown } | null;
        return typeof candidate?.id !== 'string' || !REPEATED_SIDEBAR_PANELS.has(candidate.id);
      });
      return entries.length === record.entries.length ? owner : { ...owner, entries };
    };
    const filteredRenderSlot = (key: string, owner: unknown, opts?: unknown): unknown => (
      renderSlot(key, key === 'sidebar.panellist.actions' ? withoutRepeated(owner) : owner, opts)
    );
    return <Original {...props} renderSlot={filteredRenderSlot} />;
  }

  ctx.effect(() => slots.inject('sidebar', () => {
    let disposed = false;
    let dispose: (() => void) | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const registerWhenReady = (): void => {
      if (disposed || dispose !== undefined) return;
      const original = findOriginal();
      if (original === null) return;
      dispose = slots.register({
        name: 'sidebar',
        priority: -1,
        locale: 'sidebar',
        inject: () => {
          const live = findOriginal();
          return live !== null && typeof live.inject === 'function' ? live.inject() : {};
        },
      }, FilteredSidebar);
      syncChildren();
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    registerWhenReady();
    if (dispose === undefined) timer = setInterval(registerWhenReady, 25);
    return () => {
      disposed = true;
      if (timer !== undefined) clearInterval(timer);
      dispose?.();
    };
  }), 'dsh-calendar: hide duplicate sidebar entries');
}

function ConnectedCalendar(input: Props & { scheduleEntry?: ScheduleEntryStore; bindLocale?: (namespace: string) => Translate }) {
  const { t, useTheme, readLang, scheduleEntry, bindLocale, ...hostProps } = input;
  const lang: LocaleLang = readLang ? readLang() : langFromTranslation(t);
  const controller = useMemo(() => new CalendarController(() => new Date(), welcomeCopyFor(t)), []);
  // Keep the controller until the panel unmounts; StrictMode remounts replay load explicitly.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    controller.load();
    setMounted(true);
    return () => controller.dispose();
  }, [controller]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const scheme = typeof useTheme === 'function' ? readScheme(useTheme(snapshot => snapshot)) : 'light';
  const style = useMemo(() => ({ colorScheme: scheme, fontFamily: 'var(--dsw-font-family)' }) as CSSProperties, [scheme]);
  return (
    <div className="dsh-cal-root cal-host" data-scheme={scheme} style={style} lang={lang === 'zh' ? 'zh-CN' : 'en'} data-mounted={mounted || undefined}>
      <CalendarView ctrl={controller} state={state} t={t} lang={lang} scheme={scheme} automation={{ store: scheduleEntry, hostProps, bindLocale }} />
    </div>
  );
}

function mount(ctx: ClientContext, useTheme: ThemeHook | undefined): void {
  const t = ctx.locale.bind(NS);
  const readLang = (): LocaleLang => {
    const snapshot = ctx.locale.getSnapshot?.();
    return typeof snapshot?.active === 'string' ? languageOf(snapshot.active) : langFromTranslation(t);
  };
  const scheduleEntry = watchScheduleEntry(ctx);
  const bindLocale = (namespace: string): Translate => ctx.locale.bind(namespace);
  const connections = watchConnection(ctx);
  ctx.effect(() => ctx.locale.register(NS, { en: localeBanks.en, zh: localeBanks.zh }), 'dsh-calendar: dictionaries');
  hideRepeatedSidebarPanels(ctx);
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 40, label: () => t('panel'), locale: NS,
  }, Icon)), 'dsh-calendar: sidebar');
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS,
  }, (props: Props) => (
    <ConnectedCalendar
      {...props}
      readLang={readLang}
      useTheme={props.useTheme ?? useTheme}
      scheduleEntry={scheduleEntry}
      bindLocale={bindLocale}
    />
  ))), 'dsh-calendar: main');
  ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: BUNDLE_PACKAGE, locale: NS,
  }, (props: SettingsSlotProps) => (
    <CalendarPluginSettings
      view={props.view ?? 'page'}
      t={props.t}
      readLang={readLang}
      useTheme={props.useTheme ?? useTheme}
      connections={connections}
    />
  ))), 'dsh-calendar: plugin settings');
}

export const inject = ['slots', 'locale'];
export function apply(ctx: ClientContext): void {
  mount(ctx, undefined);
}

export default { name, inject, apply };
