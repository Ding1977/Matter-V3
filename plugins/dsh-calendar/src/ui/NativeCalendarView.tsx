import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  CalendarDays, CalendarOff, CheckCircle2, Circle, CircleStop, Clock3, FileText, HardDrive, Info, ListChecks, LoaderCircle,
  LockKeyhole, MapPin, RefreshCw, ShieldCheck, TriangleAlert,
} from 'lucide-react';
import { isConfirmedNativeRead, NativeCalendarController, type NativeCalendarState, type NativeRpc } from './nativeCalendar';
import { filterNativeReminders, NativeRemindersController, REMINDER_STATUS_FILTERS, type NativeRemindersState, type ReminderStatusFilter } from './nativeReminders';
import type { LocaleLang, Translate } from './copy';

export type Surface = 'calendars' | 'reminders';
/** A bounded DOM slice; the accepted snapshot and filter counts still cover every returned record. */
const REMINDER_PAGE = 200;

export type NativeProps = {
  rpc: NativeRpc | null;
  t: Translate;
  lang: LocaleLang;
  /** Leaves native data and its controller behind; local events stay in the legacy surface. */
  onOpenLocal?: () => void;
  /** Renders in a compact block inside the calendar's Plugins-page settings without page chrome. */
  embedded?: boolean;
};

/** UTC is explicit here; the native wire does not yet resolve event time zones. */
const wireTime = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

function Notice({ tone, icon, title, body, retry, t }: {
  tone: 'error' | 'info' | 'success'; icon: ReactNode; title: string; body?: string;
  retry?: { run: () => void; label: string }; t: Translate;
}) {
  return (
    <div className={`cal-notice is-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {icon}
      <div className="cal-notice-body"><strong>{title}</strong>{body && <p>{body}</p>}</div>
      {retry && <button type="button" className="cal-btn cal-btn-secondary cal-notice-action" onClick={retry.run}><RefreshCw size={14} aria-hidden="true" />{retry.label}</button>}
    </div>
  );
}

function Frame({ t, lang, onOpenLocal, onRefresh, reading, view, lede, children, embedded = false }: {
  t: Translate; lang: LocaleLang; onOpenLocal?: () => void;
  onRefresh?: () => void; reading: boolean; view?: ReactNode; lede?: string; children: ReactNode; embedded?: boolean;
}) {
  if (embedded) {
    return (
      <section className="cal-native-embedded" aria-label={t('native.title')} lang={lang === 'zh' ? 'zh-CN' : 'en'}>
        <header className="cal-native-embed-head">
          <div className="cal-native-embed-title">
            <span className="cal-native-embed-mark" aria-hidden="true"><HardDrive size={18} /></span>
            <div><p className="cal-eyebrow">{t('native.eyebrow')}</p><h3>{t('native.title')}</h3></div>
          </div>
          <div className="cal-native-embed-actions">
            <span className="cal-plugin-badge"><LockKeyhole size={13} aria-hidden="true" /><span>{t('native.readOnly')}</span></span>
            {onRefresh && (
              <button type="button" className="cal-btn cal-btn-secondary cal-native-refresh" onClick={onRefresh}>
                {reading ? <CircleStop size={15} aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
                {t(reading ? 'native.cancel' : 'native.refresh')}
              </button>
            )}
          </div>
        </header>
        <p className="cal-native-lede">{lede ?? t('native.subtitle')}</p>
        {view}
        {children}
        <p className="cal-native-embed-foot"><ShieldCheck size={13} aria-hidden="true" /><span>{t('native.noWrites')}</span></p>
      </section>
    );
  }
  return (
    <main className="cal-page cal-native-page" tabIndex={-1} aria-label={t('native.title')} lang={lang === 'zh' ? 'zh-CN' : 'en'}>
      <div className="cal-shell cal-native-shell">
        <header className="cal-head cal-native-head">
          <div className="cal-head-top">
            <div className="cal-title-block">
              <span className="cal-title-mark" aria-hidden="true"><HardDrive size={22} /></span>
              <div><p className="cal-eyebrow">{t('native.eyebrow')}</p><h1>{t('native.title')}</h1></div>
            </div>
            <div className="cal-head-actions">
              <span className="cal-local"><LockKeyhole size={14} aria-hidden="true" /><span>{t('native.readOnly')}</span></span>
              {onRefresh && (
                <button type="button" className="cal-btn cal-btn-secondary cal-native-refresh" onClick={onRefresh}>
                  {reading ? <CircleStop size={16} aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
                  {t(reading ? 'native.cancel' : 'native.refresh')}
                </button>
              )}
            </div>
          </div>
          <div className="cal-native-context">
            {onOpenLocal && <button type="button" className="cal-btn cal-btn-secondary cal-native-back" onClick={onOpenLocal}><CalendarDays size={16} aria-hidden="true" /><span>{t('native.backLocal')}</span></button>}
            <p className="cal-native-lede">{lede ?? t('native.subtitle')}</p>
          </div>
        </header>
        {view}
        {children}
        <footer className="cal-foot"><span><ShieldCheck size={13} aria-hidden="true" />{t('native.noWrites')}</span></footer>
      </div>
    </main>
  );
}

function Unavailable({ t, lang, onOpenLocal, embedded }: Pick<NativeProps, 't' | 'lang' | 'onOpenLocal' | 'embedded'>) {
  return (
    <Frame t={t} lang={lang} onOpenLocal={onOpenLocal} reading={false} embedded={embedded}>
      <section className="cal-card cal-native-unavailable" role="status">
        <span className="cal-state-art" aria-hidden="true"><HardDrive size={23} /></span>
        <div><h2>{t('native.unavailable')}</h2><p>{t('native.noWrites')}</p></div>
      </section>
    </Frame>
  );
}

const STATUS_LABEL: Record<ReminderStatusFilter, 'native.statusAll' | 'native.statusOpen' | 'native.statusCompleted'> = {
  all: 'native.statusAll', open: 'native.statusOpen', completed: 'native.statusCompleted',
};

/**
 * Reminder cards are read-only text. Filters inspect the accepted reply without another request or any mutation.
 * The DOM renders at most REMINDER_PAGE rows; that is a display limit, not a claim that native data was truncated.
 */
function ReminderReading({ state, t, onRead, onFilter, onStatus, onClear }: {
  state: NativeRemindersState; t: Translate; onRead: () => void;
  onFilter: (listId: string | null) => void; onStatus: (status: ReminderStatusFilter) => void; onClear: () => void;
}) {
  if (!state.snapshot) {
    if (state.failure) {
      return (
        <div className="cal-native-inline-state is-error cal-reminders-error" role="alert">
          <TriangleAlert size={23} aria-hidden="true" />
          <p>{t(state.failure)}</p>
          <button type="button" className="cal-btn cal-btn-secondary" onClick={onRead} disabled={state.reading}><RefreshCw size={14} aria-hidden="true" />{t('retry')}</button>
        </div>
      );
    }
    if (state.reading) {
      return (
        <section className="cal-reminders" aria-label={t('native.reminderScope')} aria-busy="true">
          <div className="cal-native-progress" role="status"><LoaderCircle size={19} className="cal-native-spinner" aria-hidden="true" /><span>{t('native.loadingReminders')}</span></div>
        </section>
      );
    }
    return (
      <section className="cal-card cal-reminders-start" aria-label={t('native.reminderScope')}>
        <span className="cal-state-art" aria-hidden="true"><ListChecks size={23} /></span>
        <div className="cal-reminders-start-body">
          <h2>{t('native.reminderScope')}</h2>
          <p>{t('native.openRemindersHint')}</p>
          <button type="button" className="cal-btn cal-btn-primary cal-reminders-read" onClick={onRead}><ListChecks size={16} aria-hidden="true" />{t('native.readReminders')}</button>
        </div>
      </section>
    );
  }
  const { snapshot, filter, reading, failure } = state;
  const matched = filterNativeReminders(snapshot, filter);
  const visible = matched.slice(0, REMINDER_PAGE);
  const shown = visible.length;
  const total = snapshot.reminders.length;
  const filtered = filter.listId !== null || filter.status !== 'all';
  const dueCount = snapshot.reminders.filter(reminder => reminder.due !== undefined).length;
  const undatedCount = total - dueCount;
  const listNames = new Map(snapshot.lists.map(list => [list.id, list.title.trim() || t('native.untitledList')]));
  const listName = filter.listId !== null ? listNames.get(filter.listId) : null;
  const more = matched.length > shown;
  const hasSnapshots = total > 0;
  return (
    <section className="cal-reminders" aria-label={t('native.reminderScope')} aria-busy={reading || undefined}>
      {failure && <Notice tone="error" icon={<TriangleAlert size={17} aria-hidden="true" />} title={t(failure)} retry={{ run: onRead, label: t('retry') }} t={t} />}
      {state.stale && !reading && <Notice tone="info" icon={<Info size={17} aria-hidden="true" />} title={t('native.reminderStale')} t={t} />}
      {reading && <div className="cal-native-progress" role="status"><LoaderCircle size={19} className="cal-native-spinner" aria-hidden="true" /><span>{t('native.loadingReminders')}</span></div>}
      <div className="cal-card cal-reminders-panel">
        <div className="cal-reminders-summary">
          <span className="cal-reminders-glyph" aria-hidden="true"><ListChecks size={20} /></span>
          <div className="cal-reminders-heading"><h2>{t('native.reminderScope')}</h2><p>{t('native.reminderCount', { total: snapshot.lists.length, due: dueCount, undated: undatedCount })}</p></div>
        </div>
        {snapshot.lists.length > 0 && (
          <div className="cal-reminders-filters">
            <label className="cal-field cal-reminder-field" htmlFor="cal-reminders-list">
              <span className="cal-label">{t('native.listFilter')}</span>
              <select id="cal-reminders-list" className="cal-input cal-reminder-select" value={filter.listId ?? ''}
                onChange={event => { onFilter(event.target.value || null); }}>
                <option value="">{t('native.allLists')}</option>
                {snapshot.lists.map(list => <option key={list.id} value={list.id}>{list.title.trim() || t('native.untitledList')}</option>)}
              </select>
            </label>
            <div className="cal-reminder-field" role="group" aria-labelledby="cal-reminders-status">
              <span className="cal-label" id="cal-reminders-status">{t('native.statusFilter')}</span>
              <div className="cal-reminders-statuses">
                {REMINDER_STATUS_FILTERS.map(status => (
                  <button key={status} type="button" className="cal-btn cal-btn-secondary cal-reminder-status" aria-pressed={filter.status === status}
                    onClick={() => { onStatus(status); }}>
                    {status === 'all' ? <ListChecks size={14} aria-hidden="true" /> : status === 'open' ? <Circle size={14} aria-hidden="true" /> : <CheckCircle2 size={14} aria-hidden="true" />}
                    {t(STATUS_LABEL[status])}
                  </button>
                ))}
              </div>
            </div>
            {filtered && <button type="button" className="cal-btn cal-btn-secondary cal-reminder-clear" onClick={onClear}>{t('native.clearFilters')}</button>}
          </div>
        )}
      </div>
      {snapshot.lists.length === 0 ? (
        <div className="cal-empty cal-card cal-reminders-empty" role="status"><span className="cal-empty-art" aria-hidden="true"><ListChecks size={25} /></span><h2>{t('native.reminderNoLists')}</h2></div>
      ) : !hasSnapshots ? (
        <div className="cal-empty cal-card cal-reminders-empty" role="status"><span className="cal-empty-art" aria-hidden="true"><CheckCircle2 size={25} /></span><h2>{t('native.reminderNoEntries')}</h2></div>
      ) : matched.length === 0 ? (
        <div className="cal-empty cal-card cal-reminders-empty" role="status"><span className="cal-empty-art" aria-hidden="true"><ListChecks size={25} /></span><h2>{t('native.filterEmptyTitle')}</h2><p>{t('native.filterEmptyHint')}</p></div>
      ) : (
        <>
          <p className="cal-reminders-match">{t('native.activeFilters', { shown, total })}</p>
          <ul className="cal-reminders-list" aria-label={t('native.activeFilters', { shown, total })}>
            {visible.map(reminder => (
              <li key={reminder.id} className="cal-card cal-reminder">
                <span className={`cal-reminder-mark${reminder.completed ? ' is-completed' : ''}`} aria-hidden="true">
                  {reminder.completed ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                </span>
                <div className="cal-reminder-body">
                  <h3 className="cal-reminder-title">{reminder.title.trim() || t('native.untitledReminder')}</h3>
                  <div className="cal-reminder-meta">
                    <span className="cal-reminder-tag cal-reminder-tag-list"><ListChecks size={13} aria-hidden="true" /><span>{listNames.get(reminder.listId) ?? t('native.untitledList')}</span></span>
                    <span className={`cal-reminder-tag${reminder.completed ? ' is-completed' : ''}`}>
                      {reminder.completed ? <CheckCircle2 size={13} aria-hidden="true" /> : <Circle size={13} aria-hidden="true" />}
                      <span>{t(reminder.completed ? 'native.completedBySystem' : 'native.reminderOpen')}</span>
                    </span>
                  </div>
                  {(reminder.due !== undefined || reminder.completedAt !== undefined || reminder.priority !== undefined) && (
                    <div className="cal-reminder-details">
                      {reminder.due !== undefined && <p className="cal-reminder-time"><Clock3 size={14} aria-hidden="true" /><span>{t('native.dueUtc')}</span><time dateTime={reminder.due}>{wireTime(reminder.due)}</time></p>}
                      {reminder.completedAt !== undefined && <p className="cal-reminder-time"><CheckCircle2 size={14} aria-hidden="true" /><span>{t('native.completedUtc', { time: wireTime(reminder.completedAt) })}</span></p>}
                      {reminder.priority !== undefined && <p className="cal-reminder-time"><Info size={14} aria-hidden="true" /><span>{t('native.priorityReported', { priority: reminder.priority })}</span></p>}
                    </div>
                  )}
                  {reminder.notes && <p className="cal-native-event-detail cal-reminder-notes"><FileText size={14} aria-hidden="true" /><span className="cal-native-event-copy">{reminder.notes}</span></p>}
                </div>
              </li>
            ))}
          </ul>
          {more && <Notice tone="info" icon={<Info size={17} aria-hidden="true" />} title={t('native.reminderMore', { shown, total: matched.length })} t={t} />}
        </>
      )}
      <p className="cal-reminders-wire-note"><Info size={14} aria-hidden="true" /><span>{t('native.wireTimeNote')}</span></p>
    </section>
  );
}

/** Owns a controller from effect setup to disposal, including StrictMode's mount replay. */
function useNativeController<S, T extends { getSnapshot(): S; subscribe(listener: () => void): () => void; dispose(): void }>(
  create: () => T, dependencies: readonly unknown[],
): [T | null, S | null] {
  const active = useRef<T | null>(null);
  const [state, setState] = useState<S | null>(null);
  useEffect(() => {
    const controller = create();
    active.current = controller;
    const sync = () => { if (active.current === controller) setState(controller.getSnapshot()); };
    const unsubscribe = controller.subscribe(sync);
    sync();
    return () => { unsubscribe(); controller.dispose(); if (active.current === controller) active.current = null; };
    // The caller owns the exact identity dependencies: RPC and translator for events, RPC alone for reminders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, dependencies);
  return [active.current, state];
}

function NativeReading({ rpc, t, lang, onOpenLocal, embedded }: NativeProps & { rpc: NativeRpc }) {
  const [surface, setSurface] = useState<Surface>('calendars');
  // The event controller owns the default request lifecycle. Keep its controller identity and first load unchanged.
  const active = useRef<NativeCalendarController | null>(null);
  const [state, setState] = useState<NativeCalendarState | null>(null);
  useEffect(() => {
    const controller = new NativeCalendarController(rpc, t);
    active.current = controller;
    const sync = () => { if (active.current === controller) setState(controller.getSnapshot()); };
    const unsubscribe = controller.subscribe(sync);
    sync();
    void controller.load();
    return () => { unsubscribe(); controller.dispose(); if (active.current === controller) active.current = null; };
  }, [rpc, t]);
  const [reminderController, reminders] = useNativeController<NativeRemindersState, NativeRemindersController>(() => new NativeRemindersController(rpc), [rpc]);
  const chooseSurface = (next: Surface) => {
    // Switching tabs never sends a read or disposes another surface's controller. Both are released only on native unmount.
    if (next !== surface) setSurface(next);
  };
  const toggleRead = () => {
    if (surface === 'reminders') {
      if (!reminderController) return;
      if (reminders?.reading) reminderController.cancel(); else reminderController.retry();
      return;
    }
    if (!active.current) return;
    if (!state || state.reading) active.current.cancel();
    else active.current.retry();
  };
  const startReminders = () => { if (reminderController && !reminderController.getSnapshot().reading) reminderController.retry(); };
  const nav = (
    <nav className="cal-native-nav" aria-label={t('native.surface')}>
      <div className="cal-views cal-native-tabs">
        <button type="button" className="cal-viewtab cal-native-tab" aria-pressed={surface === 'calendars'} onClick={() => { chooseSurface('calendars'); }}><CalendarDays size={15} aria-hidden="true" /><span>{t('native.tabCalendars')}</span></button>
        <button type="button" className="cal-viewtab cal-native-tab" aria-pressed={surface === 'reminders'} onClick={() => { chooseSurface('reminders'); }} aria-busy={surface === 'reminders' && reminders?.reading ? true : undefined}><ListChecks size={15} aria-hidden="true" /><span>{t('native.tabReminders')}</span></button>
      </div>
    </nav>
  );
  if (surface === 'reminders') {
    const reminderState: NativeRemindersState = reminders ?? { phase: 'idle', reading: false, stale: true, failure: null, snapshot: null, filter: { listId: null, status: 'all' } };
    // Before a first read, only the body CTA or error retry is an entry point. While that first read is pending the header can still cancel it.
    const firstReminderRead = !reminders || (!reminders.snapshot && !reminders.reading);
    return (
      <Frame t={t} lang={lang} onOpenLocal={onOpenLocal} onRefresh={firstReminderRead ? undefined : toggleRead} reading={reminderState.reading} view={nav} lede={t('native.subtitleReminders')} embedded={embedded}>
        <ReminderReading state={reminderState} t={t} onRead={startReminders}
          onFilter={listId => { reminderController?.setListFilter(listId); }} onStatus={status => { reminderController?.setStatusFilter(status); }} onClear={() => { reminderController?.clearFilters(); }} />
      </Frame>
    );
  }
  if (!state) {
    return (
      <Frame t={t} lang={lang} onOpenLocal={onOpenLocal} onRefresh={toggleRead} reading view={nav} embedded={embedded}>
        <div className="cal-state cal-card cal-native-loading" role="status"><span className="cal-state-art is-loading" aria-hidden="true"><LoaderCircle size={25} /></span><p>{t('native.loadingCalendars')}</p></div>
      </Frame>
    );
  }
  const controller = active.current;
  const confirmed = isConfirmedNativeRead(state);
  const selected = state.calendars.find(calendar => calendar.id === state.selected);
  const totalWritable = state.calendars.filter(calendar => calendar.writable).length;
  const counts = state.partial;
  const omitted = counts ? counts.recurringCount + counts.invalidCount + counts.truncatedCount : 0;
  const retained = state.partial !== null && (state.events.length > 0 || omitted > 0);
  const localName = selected?.title.trim() || t('native.untitled');
  return (
    <Frame t={t} lang={lang} onOpenLocal={onOpenLocal} onRefresh={state.calendars.length > 0 || !state.failure ? toggleRead : undefined} reading={state.reading} view={nav} embedded={embedded}>
      <section className={`cal-native-layout${state.calendars.length === 0 ? ' is-solo' : ''}`} aria-label={t('native.title')}>
        <aside className="cal-card cal-native-sidebar">
          <div className="cal-native-sidehead"><h2>{t('native.calendars')}</h2>{state.calendars.length > 0 && <span>{t('native.calendarCount', { total: state.calendars.length, writable: totalWritable })}</span>}</div>
          {state.failure && state.calendars.length === 0 ? (
            <div className="cal-native-inline-state is-error" role="alert">
              <TriangleAlert size={22} aria-hidden="true" />
              <p>{t(state.failure)}</p>
              <button type="button" className="cal-btn cal-btn-secondary" onClick={toggleRead} disabled={state.reading}><RefreshCw size={14} aria-hidden="true" />{t('retry')}</button>
            </div>
          ) : state.calendars.length === 0 && (state.phase === 'loading' || state.reading) ? (
            <div className="cal-native-inline-state" role="status"><LoaderCircle size={20} className="cal-native-spinner" aria-hidden="true" /><p>{t('native.loadingCalendars')}</p></div>
          ) : state.calendars.length === 0 ? (
            <div className="cal-empty cal-native-empty"><span className="cal-empty-art" aria-hidden="true"><CalendarOff size={25} /></span><h2>{t('native.noCalendars')}</h2></div>
          ) : (
            <>
              <p className="cal-native-list-label" id="cal-native-list">{t('native.selectTitle')}</p>
              <div className="cal-native-calendars" role="group" aria-labelledby="cal-native-list">
                {state.calendars.map(calendar => {
                  const activeCalendar = calendar.id === state.selected;
                  return (
                    <button key={calendar.id} type="button" className="cal-native-calendar" aria-pressed={activeCalendar} aria-busy={state.reading && activeCalendar ? true : undefined}
                      onClick={() => { if (controller) void controller.select(calendar.id); }}>
                      <span className="cal-native-calendar-mark" aria-hidden="true"><CalendarDays size={17} /></span>
                      <span className="cal-native-calendar-text">
                        <span className="cal-native-calendar-label">{calendar.title.trim() || t('native.untitled')}</span>
                        <span className="cal-native-calendar-access">{calendar.writable ? <ShieldCheck size={12} aria-hidden="true" /> : <LockKeyhole size={12} aria-hidden="true" />}{t(calendar.writable ? 'native.writable' : 'native.locked')}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="cal-native-hint">{t('native.selectHint')}</p>
            </>
          )}
        </aside>
        {state.calendars.length > 0 && <section className="cal-native-results" aria-label={selected ? localName : t('native.title')} aria-busy={state.reading || undefined}>
          {state.failure && state.calendars.length > 0 && (
            <Notice tone="error" icon={<TriangleAlert size={17} aria-hidden="true" />} title={t(state.failure)} retry={{ run: toggleRead, label: t('retry') }} t={t} />
          )}
          {state.stale && retained && (
            <Notice tone="info" icon={<Info size={17} aria-hidden="true" />} title={t('native.stale')} t={t} />
          )}
          {counts && omitted > 0 && (
            <Notice tone="info" icon={<Info size={17} aria-hidden="true" />} title={t('native.partial')} body={t('native.readSummary', { shown: state.events.length, recurring: counts.recurringCount, invalid: counts.invalidCount, truncated: counts.truncatedCount })} t={t} />
          )}
          {state.reading && (
            <div className="cal-native-progress" role="status"><LoaderCircle size={19} className="cal-native-spinner" aria-hidden="true" /><span>{t(state.selected ? 'native.loadingEvents' : 'native.loadingCalendars')}</span></div>
          )}
          {selected?.writable === false && !state.failure && (
            <Notice tone="info" icon={<LockKeyhole size={17} aria-hidden="true" />} title={state.unsearched ? t('native.notSearchedTitle') : t('native.locked')} body={state.unsearched ? t('native.notSearchedHint') : undefined} t={t} />
          )}
          {!selected && !state.failure && !state.reading && state.calendars.length > 0 && (
            <div className="cal-empty cal-native-welcome"><span className="cal-empty-art" aria-hidden="true"><CalendarDays size={27} /></span><h2>{t('native.selectTitle')}</h2><p>{t('native.selectHint')}</p></div>
          )}
          {selected && state.events.length === 0 && !state.reading && !state.failure && (
            confirmed ? (
              <div className="cal-empty cal-native-zero" role="status"><span className="cal-empty-art" aria-hidden="true"><ShieldCheck size={27} /></span><h2>{t('native.confirmedEmpty')}</h2><p>{t('native.confirmedHint')}</p></div>
            ) : !state.unsearched && omitted === 0 ? (
              <div className="cal-empty cal-native-stale" role="status"><span className="cal-empty-art" aria-hidden="true"><Info size={27} /></span><h2>{t('native.emptyConfirmation')}</h2><p>{t('native.stale')}</p></div>
            ) : null
          )}
          {selected && state.events.length > 0 && (
            <ul className="cal-native-eventlist" aria-label={t('native.eventCount', { count: state.events.length })}>
              {state.events.map(event => (
                <li key={event.uid} className="cal-card cal-native-event">
                  <div className="cal-native-event-when" aria-hidden="true"><Clock3 size={16} /></div>
                  <div className="cal-native-event-body">
                    <h3 className="cal-native-event-title">{event.title.trim() || t('native.untitled')}</h3>
                    <p className="cal-native-event-time">
                      {event.allDay ? <><CalendarDays size={14} aria-hidden="true" /><span>{t('native.allDay')}</span></> : <><Clock3 size={14} aria-hidden="true" /><time dateTime={event.start}>{wireTime(event.start)}</time><span aria-hidden="true">→</span><time dateTime={event.end}>{wireTime(event.end)}</time></>}
                    </p>
                    {event.location && <p className="cal-native-event-detail"><MapPin size={14} aria-hidden="true" /><span className="cal-native-event-copy">{event.location}</span></p>}
                    {event.notes && <p className="cal-native-event-detail cal-native-event-notes"><FileText size={14} aria-hidden="true" /><span className="cal-native-event-copy">{event.notes}</span></p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>}
      </section>
    </Frame>
  );
}

/** Native content is a separate read-only surface; it never enters the local controller or its storage. */
export function NativeCalendarView(props: NativeProps) {
  return props.rpc
    ? <NativeReading {...props} rpc={props.rpc} />
    : <Unavailable t={props.t} lang={props.lang} onOpenLocal={props.onOpenLocal} embedded={props.embedded} />;
}
