import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { CalendarDays } from 'lucide-react';
import { CalendarView } from './ui/Calendar';
import { CalendarController, type CalendarState } from './ui/calendarController';
import { CalendarPluginSettings } from './ui/PluginSettings';
import { CalendarRailList } from './ui/CalendarRailList';
import { loadHostLayout, saveHostLayout, connectionStoreRpc, RemoteCalendarRepository, type LayoutIssue } from './ui/hostStore';
import type { StoredLayoutState } from './domain/layoutStore';
import { NS, PANEL_ID, langFromTranslation, languageOf, localeBanks, welcomeCopyFor, type LocaleLang, type Translate } from './ui/copy';

/** Bounded client-facing contract; this file is bundled independently of the host entry. */
export const name = 'dsh-calendar';
/** Bundle package name that owns the calendar's Plugins-page settings slot. */
const BUNDLE_PACKAGE = '@matter/dsh-calendar';

type ThemeSnapshot = { active?: { colorScheme?: string } } | null | undefined;
type ThemeHook = <T>(selector: (snapshot: ThemeSnapshot) => T) => T;

function fallbackThemeHook<T>(selector: (snapshot: ThemeSnapshot) => T): T {
  return selector({ active: { colorScheme: 'light' } });
}

/** Subscribe only to the active color scheme, never the whole theme snapshot. */
function useColorScheme(useTheme: ThemeHook | undefined): 'light' | 'dark' {
  const hook = typeof useTheme === 'function' ? useTheme : fallbackThemeHook;
  const scheme = hook((snapshot) => snapshot?.active?.colorScheme);
  return scheme === 'dark' ? 'dark' : 'light';
}

type Slots = {
  inject(key: string, callback: () => (() => void) | void): () => void;
  register<P>(options: Record<string, unknown>, component: (props: P) => unknown): () => void;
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

/** Host services shared by the main calendar panel and the right-column rail list. */
type SharedCalendar = {
  controller: CalendarController;
  connections: ConnectionStore;
  readLang: () => LocaleLang;
  /** True while the host two-column sidebar declares the `sidebar.rail.list` outlet. */
  railListAvailable: () => boolean;
  subscribeRail: (listener: () => void) => () => void;
  selectPanel: () => void;
};

type Props = {
  t: Translate;
  useTheme?: ThemeHook;
} & Record<string, unknown>;

type CalendarInput = Props & {
  shared: SharedCalendar;
};

type InternalShared = SharedCalendar & {
  acquire: () => () => void;
  setRailAvailable: (value: boolean) => void;
};

/**
 * Create the controller once per mount scope so the main view and the rail list
 * observe the same events, selection, color filter and modal state. The first
 * subscriber triggers `load()`; the ctx effect disposes it.
 */
function createSharedCalendar(ctx: ClientContext, t: () => Translate, connections: ConnectionStore, readLang: () => LocaleLang, selectPanel: () => void): { shared: InternalShared; dispose: () => void } {
  let controller: CalendarController | null = null;
  let loadedOnce = false;
  let railAvailable = false;
  const railListeners = new Set<() => void>();
  const ensure = (): CalendarController => {
    if (controller !== null) return controller;
    const welcome = welcomeCopyFor(t());
    const repository = new RemoteCalendarRepository(() => connectionStoreRpc(connections.getSnapshot()), { clock: () => new Date(), welcome });
    controller = new CalendarController(() => new Date(), welcome, repository);
    return controller;
  };
  const shared: InternalShared = {
    get controller() { return ensure(); },
    connections,
    readLang,
    railListAvailable: () => railAvailable,
    acquire: () => () => {},
    setRailAvailable: () => {},
    subscribeRail(listener) {
      railListeners.add(listener);
      return () => { railListeners.delete(listener); };
    },
    selectPanel,
  };
  // Track the first live consumer of the controller so a mounted view owns its load and disposal window.
  const used = new Set<symbol>();
  const acquire = (): (() => void) => {
    const token = Symbol('calendar-consumer');
    used.add(token);
    // Load once per mount scope; remounting the panel after a rail click keeps the open modal and selection.
    if (!loadedOnce) {
      loadedOnce = true;
      ensure().load();
    }
    return () => { used.delete(token); };
  };
  shared.setRailAvailable = (value: boolean): void => {
    if (railAvailable === value) return;
    railAvailable = value;
    for (const listener of [...railListeners]) listener();
  };
  shared.acquire = acquire;
  const dispose = (): void => {
    railListeners.clear();
    controller?.dispose();
    controller = null;
    loadedOnce = false;
  };
  return { shared, dispose };
}

/** Keep the controller loaded while a component is mounted and retry after the connection arrives. */
function useSharedController(shared: InternalShared): CalendarController {
  const controller = shared.controller;
  const connection = useSyncExternalStore(shared.connections.subscribe, shared.connections.getSnapshot, shared.connections.getSnapshot);
  useEffect(() => {
    const release = shared.acquire();
    return release;
  }, [shared]);
  // A connection that arrives after the first failed read retries the latest in-memory state.
  useEffect(() => {
    if (connectionStoreRpc(connection) === null) return;
    const snapshot = controller.getSnapshot();
    if ((snapshot.status === 'failure' && snapshot.failure === 'unavailable') || snapshot.storageError) controller.retry();
  }, [connection, controller]);
  return controller;
}

function ConnectedCalendar(input: CalendarInput) {
  const { t, useTheme, shared } = input;
  const internal = shared as InternalShared;
  const lang: LocaleLang = shared.readLang();
  const controller = useSharedController(internal);
  const scheme = useColorScheme(useTheme);
  const style = useMemo(() => ({ colorScheme: scheme, fontFamily: 'var(--dsw-font-family)' }) as CSSProperties, [scheme]);

  const connection = useSyncExternalStore(shared.connections.subscribe, shared.connections.getSnapshot, shared.connections.getSnapshot);
  const rpc = useMemo(() => connectionStoreRpc(connection), [connection]);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;

  const [layout, setLayout] = useState<{ initial?: StoredLayoutState | null; issue: LayoutIssue }>({ initial: undefined, issue: null });
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingLayout = useRef<StoredLayoutState | null>(null);
  const flushLayout = useCallback(() => {
    if (saveTimer.current !== null) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const pending = pendingLayout.current;
    pendingLayout.current = null;
    if (pending !== null) void saveHostLayout(() => rpcRef.current, pending);
  }, []);
  useEffect(() => () => { flushLayout(); }, [flushLayout]);
  const saveLayout = useCallback((next: StoredLayoutState) => {
    pendingLayout.current = next;
    if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    // Layout changes arrive continuously while dragging; coalesce them into one Host write.
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      const pending = pendingLayout.current;
      pendingLayout.current = null;
      if (pending !== null) void saveHostLayout(() => rpcRef.current, pending);
    }, 250);
  }, []);

  useEffect(() => {
    if (rpc === null) {
      setLayout({ initial: null, issue: 'unavailable' });
      return;
    }
    let cancelled = false;
    setLayout({ initial: undefined, issue: null });
    void loadHostLayout(() => rpc).then((loaded) => {
      if (!cancelled) setLayout({ initial: loaded.state, issue: loaded.issue });
    });
    return () => { cancelled = true; };
  }, [rpc]);

  const railListAvailable = useSyncExternalStore(shared.subscribeRail, shared.railListAvailable, shared.railListAvailable);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);

  return (
    <div className="dsh-cal-root cal-host" data-scheme={scheme} style={style} lang={lang === 'zh' ? 'zh-CN' : 'en'} data-mounted={controller.getSnapshot() && mountedReady(state) ? true : undefined}>
      <CalendarView
        ctrl={controller}
        state={state}
        t={t}
        lang={lang}
        scheme={scheme}
        layoutPersistence={{ initial: layout.initial, save: saveLayout }}
        layoutIssue={layout.issue}
        railListAvailable={railListAvailable}
      />
    </div>
  );
}

/** True once the first load settled (ready or failure), matching the previous `mounted` flag. */
function mountedReady(state: CalendarState): boolean {
  return state.status !== 'loading';
}

type RailProps = {
  t: Translate;
  useTheme?: ThemeHook;
  shared: SharedCalendar;
};

function ConnectedRailList(input: RailProps) {
  const { t, useTheme, shared } = input;
  const internal = shared as InternalShared;
  const controller = useSharedController(internal);
  const scheme = useColorScheme(useTheme);
  return <CalendarRailList ctrl={controller} t={t} readLang={shared.readLang} scheme={scheme} selectPanel={shared.selectPanel} />;
}

function layoutFrom(ctx: ClientContext): { selectPanel?: unknown } | undefined {
  const direct = (ctx as { layout?: unknown }).layout;
  if (direct !== undefined && direct !== null) return direct as { selectPanel?: unknown };
  return ctx?.get?.('layout') as { selectPanel?: unknown } | undefined;
}

function selectCalendarPanelFrom(ctx: ClientContext): () => void {
  return () => {
    try {
      const layout = layoutFrom(ctx);
      if (layout === undefined || layout === null || typeof layout.selectPanel !== 'function') return;
      (layout.selectPanel as (id: string) => void).call(layout, PANEL_ID);
    } catch {
      // The calendar panel is not registered in this host; opening the editor still keeps controller state.
    }
  };
}

function mount(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS);
  const readLang = (): LocaleLang => {
    const snapshot = ctx.locale.getSnapshot?.();
    return typeof snapshot?.active === 'string' ? languageOf(snapshot.active) : langFromTranslation(t);
  };
  const connections = watchConnection(ctx);
  const shared = createSharedCalendar(ctx, () => t, connections, readLang, selectCalendarPanelFrom(ctx));
  ctx.effect(() => shared.dispose, 'dsh-calendar: shared controller');
  ctx.effect(() => ctx.locale.register(NS, { en: localeBanks.en, zh: localeBanks.zh }), 'dsh-calendar: dictionaries');
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 40, label: () => t('panel'), locale: NS,
  }, Icon)), 'dsh-calendar: sidebar');
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS,
  }, (props: Props) => <ConnectedCalendar {...props} shared={shared.shared} />)), 'dsh-calendar: main');
  // Two-column sidebar fork: the keyed right-column list. `slots.inject` stays silent when the
  // host has no `sidebar.rail.list` outlet (official one-column shell), so the fallback keeps its own rail.
  ctx.effect(() => ctx.slots.inject('sidebar.rail.list', () => {
    shared.shared.setRailAvailable(true);
    const off = ctx.slots.register({
      name: 'sidebar.rail.list', key: PANEL_ID, locale: NS,
    }, (props: Props) => <ConnectedRailList {...props} shared={shared.shared} />);
    return () => {
      off();
      shared.shared.setRailAvailable(false);
    };
  }), 'dsh-calendar: rail list');
  ctx.effect(() => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config', key: BUNDLE_PACKAGE, locale: NS,
  }, (props: Props & { view?: 'page' | 'summary' }) => (
    <CalendarPluginSettings
      view={props.view ?? 'page'}
      t={props.t}
      readLang={readLang}
      useTheme={props.useTheme}
      connections={connections}
    />
  ))), 'dsh-calendar: plugin settings');
}

export const inject = ['slots', 'locale', 'theme'];
export function apply(ctx: ClientContext): void {
  mount(ctx);
}
