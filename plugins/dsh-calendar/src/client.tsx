import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { CalendarDays } from 'lucide-react';
import { CalendarView } from './ui/Calendar';
import { CalendarController } from './ui/calendarController';
import { CalendarPluginSettings } from './ui/PluginSettings';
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

type Props = {
  t: Translate;
  useTheme?: ThemeHook;
} & Record<string, unknown>;

type CalendarInput = Props & {
  readLang?: () => LocaleLang;
  connections: ConnectionStore;
  onOpenAutomation?: () => boolean;
};

function ConnectedCalendar(input: CalendarInput) {
  const { t, useTheme, readLang, connections, onOpenAutomation } = input;
  const lang: LocaleLang = readLang ? readLang() : langFromTranslation(t);
  const controller = useMemo(() => {
    const welcome = welcomeCopyFor(t);
    const repository = new RemoteCalendarRepository(
      () => connectionStoreRpc(connections.getSnapshot()),
      { clock: () => new Date(), welcome },
    );
    return new CalendarController(() => new Date(), welcome, repository);
  }, []);
  // Keep the controller until the panel unmounts; StrictMode remounts replay load explicitly.
  const [mounted, setMounted] = useState(false);
  const connection = useSyncExternalStore(connections.subscribe, connections.getSnapshot, connections.getSnapshot);
  const rpc = useMemo(() => connectionStoreRpc(connection), [connection]);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const scheme = useColorScheme(useTheme);
  const style = useMemo(() => ({ colorScheme: scheme, fontFamily: 'var(--dsw-font-family)' }) as CSSProperties, [scheme]);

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
    controller.load();
    setMounted(true);
    return () => controller.dispose();
  }, [controller]);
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
  // A connection that arrives after the first failed read retries the latest in-memory state.
  useEffect(() => {
    if (rpc === null) return;
    const snapshot = controller.getSnapshot();
    if ((snapshot.status === 'failure' && snapshot.failure === 'unavailable') || snapshot.storageError) controller.retry();
  }, [rpc, controller]);

  return (
    <div className="dsh-cal-root cal-host" data-scheme={scheme} style={style} lang={lang === 'zh' ? 'zh-CN' : 'en'} data-mounted={mounted || undefined}>
      <CalendarView
        ctrl={controller}
        state={useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot)}
        t={t}
        lang={lang}
        scheme={scheme}
        layoutPersistence={{ initial: layout.initial, save: saveLayout }}
        layoutIssue={layout.issue}
        onOpenAutomation={onOpenAutomation}
      />
    </div>
  );
}

function openAutomationFrom(ctx: ClientContext): () => boolean {
  return () => {
    try {
      const layout = ctx?.get?.('layout') as { selectPanel?: unknown } | undefined;
      if (layout === undefined || layout === null || typeof layout.selectPanel !== 'function') return false;
      (layout.selectPanel as (id: string) => void).call(layout, 'schedules');
      return true;
    } catch {
      // The official schedule panel is not registered or this connection cannot access it.
      return false;
    }
  };
}

function mount(ctx: ClientContext): void {
  const t = ctx.locale.bind(NS);
  const openAutomation = openAutomationFrom(ctx);
  const readLang = (): LocaleLang => {
    const snapshot = ctx.locale.getSnapshot?.();
    return typeof snapshot?.active === 'string' ? languageOf(snapshot.active) : langFromTranslation(t);
  };
  const connections = watchConnection(ctx);
  ctx.effect(() => ctx.locale.register(NS, { en: localeBanks.en, zh: localeBanks.zh }), 'dsh-calendar: dictionaries');
  ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 40, label: () => t('panel'), locale: NS,
  }, Icon)), 'dsh-calendar: sidebar');
  ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID, locale: NS,
  }, (props: Props) => (
    <ConnectedCalendar {...props} readLang={readLang} connections={connections} onOpenAutomation={openAutomation} />
  ))), 'dsh-calendar: main');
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
