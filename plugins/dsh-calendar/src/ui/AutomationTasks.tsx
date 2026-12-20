import {
  Component, useMemo, useRef, useSyncExternalStore,
  type ComponentType, type ReactNode,
} from 'react';
import { CalendarClock } from 'lucide-react';
import type { LocaleLang, Translate } from './copy';

/** The live slot registration the official Automation tasks panel exposes on `main`. */
export type ScheduleSlotEntry = {
  readonly component: ComponentType<Record<string, unknown>>;
  readonly options?: { readonly key?: string; readonly id?: string };
  readonly inject?: (...args: unknown[]) => Record<string, unknown>;
  readonly store?: unknown;
  readonly locale?: string;
  readonly module?: string;
};

/** Observable lookup of the official Automation tasks `main` slot entry. */
export type ScheduleEntryStore = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ScheduleSlotEntry | null;
};

/** Gallery supplied from the client entry so this view can reuse the official panel. */
export type AutomationBridge = {
  readonly store?: ScheduleEntryStore | null;
  readonly hostProps?: Readonly<Record<string, unknown>>;
  readonly bindLocale?: (namespace: string) => Translate;
};

type Observable<T> = {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
};

type ObservableSelectorHook = <S>(selector: (snapshot: unknown) => S, isEqual?: (left: S, right: S) => boolean) => S;

/** One stable selector hook per observable source, matching the slot renderer's binding. */
const selectorHooks = new WeakMap<object, ObservableSelectorHook>();

function observableHook(source: Observable<unknown>): ObservableSelectorHook {
  const cached = selectorHooks.get(source as object);
  if (cached !== undefined) return cached;
  const subscribe = (onChange: () => void) => source.subscribe(onChange);
  const getSnapshot = () => source.getSnapshot();
  const hook = function useObservable<S>(selector: (snapshot: unknown) => S, isEqual: (left: S, right: S) => boolean = Object.is): S {
    const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const cache = useRef<{ value: S } | null>(null);
    const next = selector(snapshot);
    if (cache.current !== null && isEqual(cache.current.value, next)) return cache.current.value;
    cache.current = { value: next };
    return next;
  } as ObservableSelectorHook;
  selectorHooks.set(source as object, hook);
  return hook;
}

type StoreInstance = Observable<Record<string, unknown>> & { readonly actions?: Record<string, unknown> };

function createScheduleStore(handle: unknown): { instance: StoreInstance | null; actions: unknown } {
  if (handle === null || typeof handle !== 'object') return { instance: null, actions: undefined };
  const create = (handle as { create?: unknown }).create;
  if (typeof create !== 'function') return { instance: null, actions: undefined };
  try {
    const instance = (create as () => unknown).call(handle) as StoreInstance;
    if (instance === null || typeof instance !== 'object'
      || typeof instance.getSnapshot !== 'function' || typeof instance.subscribe !== 'function') {
      return { instance: null, actions: undefined };
    }
    const actions = instance.actions ?? (handle as { actions?: unknown }).actions;
    return { instance, actions };
  } catch (error) {
    console.error('dsh-calendar: schedule editor store could not be created', error);
    return { instance: null, actions: undefined };
  }
}

/** Bind the entry's `hooks` face to React selector hooks and keep plain injected fields. */
function bindScheduleInjected(entry: ScheduleSlotEntry, actions: unknown): Record<string, unknown> {
  let face: Record<string, unknown> = {};
  if (typeof entry.inject === 'function') {
    try {
      const result = actions === undefined ? entry.inject() : entry.inject(actions);
      if (result !== null && typeof result === 'object') face = result;
    } catch (error) {
      console.error('dsh-calendar: automation panel injection failed', error);
    }
  }
  const { hooks, keyedHooks: _keyedHooks, ...rest } = face;
  const bound: Record<string, unknown> = { ...rest };
  if (hooks !== null && typeof hooks === 'object') {
    for (const [name, source] of Object.entries(hooks as Record<string, unknown>)) {
      if (source === null || typeof source !== 'object') continue;
      const candidate = source as Partial<Observable<unknown>>;
      if (typeof candidate.getSnapshot !== 'function' || typeof candidate.subscribe !== 'function') continue;
      bound[`use${name.charAt(0).toUpperCase()}${name.slice(1)}`] = observableHook(source as Observable<unknown>);
    }
  }
  return bound;
}

function Unavailable({ t }: { t: Translate }): ReactNode {
  return (
    <div className="cal-automation-empty" role="status">
      <span className="cal-state-art" aria-hidden="true"><CalendarClock size={24} /></span>
      <h2>{t('automation.unavailableTitle')}</h2>
      <p>{t('automation.unavailableBody')}</p>
    </div>
  );
}

class AutomationBoundary extends Component<{ readonly children: ReactNode; readonly title: string; readonly body: string }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    console.error('dsh-calendar: Automation tasks panel failed to render', error);
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="cal-automation-empty" role="alert">
          <span className="cal-state-art" aria-hidden="true"><CalendarClock size={24} /></span>
          <h2>{this.props.title}</h2>
          <p>{this.props.body}</p>
        </div>
      );
    }
    return this.props.children;
  }
}

function ScheduleEntrySurface({ entry, hostProps, bindLocale, t, lang }: {
  readonly entry: ScheduleSlotEntry;
  readonly hostProps?: Readonly<Record<string, unknown>>;
  readonly bindLocale?: (namespace: string) => Translate;
  readonly t: Translate;
  readonly lang: LocaleLang;
}): ReactNode {
  const namespace = entry.locale ?? 'schedule.manager';
  const scheduleT = useMemo<Translate>(() => {
    if (bindLocale !== undefined) {
      try {
        const bound = bindLocale(namespace);
        return (key, params) => bound(key, params);
      } catch (error) {
        console.error(`dsh-calendar: could not bind locale namespace '${namespace}'`, error);
      }
    }
    return t;
  }, [bindLocale, namespace, t, lang]);
  const scheduleStore = useMemo(() => createScheduleStore(entry.store), [entry]);
  const injected = useMemo(() => bindScheduleInjected(entry, scheduleStore.actions), [entry, scheduleStore.actions]);
  const props = useMemo(() => {
    const base: Record<string, unknown> = { ...(hostProps ?? {}), t: scheduleT };
    if (scheduleStore.instance !== null) {
      base.useStore = observableHook(scheduleStore.instance);
      base.actions = scheduleStore.actions;
    }
    return { ...base, ...injected };
  }, [hostProps, scheduleT, scheduleStore, injected]);
  const Panel = entry.component;
  return <Panel {...props} />;
}

const EMPTY_STORE: ScheduleEntryStore = {
  subscribe: () => () => {},
  getSnapshot: () => null,
};

/**
 * Hosts the official DSH Automation tasks `main` entry inside the calendar's
 * top-level tab. The catalog, editor, menus, filters and Host actions keep
 * running through the schedule plugin's own registered component; this adapter
 * only supplies the runtime seats the slot renderer normally binds.
 */
export function AutomationTasksPanel({ store, hostProps, bindLocale, t, lang }: {
  readonly store?: ScheduleEntryStore | null;
  readonly hostProps?: Readonly<Record<string, unknown>>;
  readonly bindLocale?: (namespace: string) => Translate;
  readonly t: Translate;
  readonly lang: LocaleLang;
}): ReactNode {
  const effectiveStore = store ?? EMPTY_STORE;
  const entry = useSyncExternalStore(effectiveStore.subscribe, effectiveStore.getSnapshot, effectiveStore.getSnapshot);
  if (entry === null) return <Unavailable t={t} />;
  return (
    <AutomationBoundary title={t('automation.errorTitle')} body={t('automation.errorBody')}>
      <ScheduleEntrySurface entry={entry} hostProps={hostProps} bindLocale={bindLocale} t={t} lang={lang} />
    </AutomationBoundary>
  );
}
