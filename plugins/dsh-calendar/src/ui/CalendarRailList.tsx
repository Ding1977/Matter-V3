import { useCallback, useSyncExternalStore, type CSSProperties } from 'react';
import { ChevronLeft, ChevronRight, Clock3, Plus, RotateCw } from 'lucide-react';
import type { CalendarController, CalendarState } from './calendarController';
import type { LocaleLang, Translate } from './copy';
import { COLORS } from './copy';
import { eventsOn, formatEventRange } from './calendarModel';
import { MiniMonth } from './Calendar';
import { addCalendarDays, addCalendarMonths, toDateKey } from '../domain/localDate';
import type { CalendarEvent } from '../domain/types';

export type CalendarRailListProps = {
  ctrl: CalendarController;
  t: Translate;
  readLang: () => LocaleLang;
  scheme: 'light' | 'dark';
  /** Switch the central panel to the calendar (`ctx.layout.selectPanel('dsh-calendar')`). */
  selectPanel: () => void;
};

const pad2 = (value: number) => String(value).padStart(2, '0');
const monthKey = (year: number, month: number, day = 1) => `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;

function eventAria(event: CalendarEvent, t: Translate, lang: LocaleLang): string {
  return `${event.title}, ${formatEventRange(event, t, lang)}${event.location ? `, ${event.location}` : ''}`;
}

function dayTitle(dateKey: string, t: Translate, lang: LocaleLang): string {
  const weekday = t(`weekdayLong.${(new Date(Date.parse(`${dateKey}T00:00:00Z`)).getUTCDay() + 6) % 7}`);
  if (lang === 'zh') return t('rail.dayLabel', { month: Number(dateKey.slice(5, 7)), day: Number(dateKey.slice(8)), weekday });
  return t('rail.dayLabel', { month: t(`months.${Number(dateKey.slice(5, 7)) - 1}`), day: Number(dateKey.slice(8)), weekday });
}

function EventRow({ event, ctrl, t, lang, onOpen }: { event: CalendarEvent; ctrl: CalendarController; t: Translate; lang: LocaleLang; onOpen: () => void }) {
  return (
    <li>
      <button type="button" className="cal-rail-row" data-cal-rail-row={event.id} data-color={event.color} aria-label={eventAria(event, t, lang)}
        onClick={(clickEvent) => { clickEvent.stopPropagation(); onOpen(); }}>
        <span className="cal-rail-row-rail" aria-hidden="true" />
        <span className="cal-rail-row-body">
          <span className="cal-rail-row-title">{event.title}</span>
          <span className="cal-rail-row-meta"><Clock3 size={12} aria-hidden="true" />{formatEventRange(event, t, lang)}</span>
        </span>
      </button>
    </li>
  );
}

/**
 * Calendar right-column list for the two-column sidebar fork (`sidebar.rail.list` key `dsh-calendar`).
 * Reads the shared controller state: mini month, color filters, selected-day section with create and
 * rows, and the upcoming 14-day section. Clicking a row opens its editor in the main calendar panel.
 */
export function CalendarRailList({ ctrl, t, readLang, scheme, selectPanel }: CalendarRailListProps) {
  const state: CalendarState = useSyncExternalStore(ctrl.subscribe, ctrl.getSnapshot, ctrl.getSnapshot);
  const lang = readLang();
  const style = { colorScheme: scheme, fontFamily: 'var(--dsw-font-family)' } as CSSProperties;
  const year = Number(state.anchor.slice(0, 4));
  const month = Number(state.anchor.slice(5, 7));
  const today = toDateKey(new Date());
  const selectedDate = state.selectedDate ?? state.anchor;

  const openRow = useCallback((id: string) => {
    selectPanel();
    ctrl.openEdit(id);
  }, [ctrl, selectPanel]);
  const create = useCallback((date: string) => {
    selectPanel();
    ctrl.setDate(date);
    ctrl.openCreate({ date });
  }, [ctrl, selectPanel]);
  const pickDate = useCallback((date: string) => {
    ctrl.go(date);
    ctrl.setDate(date);
  }, [ctrl]);
  const goMonth = useCallback((delta: number) => {
    ctrl.go(addCalendarMonths(monthKey(year, month, 1), delta));
  }, [ctrl, year, month]);

  const visibleDays = state.events.filter(event => !state.hiddenColors.includes(event.color));
  const selectedEvents = eventsOn(visibleDays, selectedDate);
  const groups: Array<{ date: string; events: CalendarEvent[] }> = [];
  for (let offset = 0; offset < 14; offset++) {
    const date = addCalendarDays(today, offset);
    const events = eventsOn(visibleDays, date);
    if (events.length > 0) groups.push({ date, events });
  }
  const yearCount = state.events.filter(event => event.start.slice(0, 4) === String(year) && event.start.slice(0, 7) === monthKey(year, month, 1).slice(0, 7)).length;

  return (
    <div className="cal-rail-list-root dsh-cal-root" data-rail-list="dsh-calendar" data-scheme={scheme} style={style} lang={lang === 'zh' ? 'zh-CN' : 'en'}>
      {state.status === 'loading' ? (
        <div className="cal-rail-state" role="status"><span className="cal-state-art is-loading" aria-hidden="true"><RotateCw size={20} /></span><p>{t('loading')}</p></div>
      ) : state.status === 'failure' ? (
        <div className="cal-rail-state is-error" role="alert">
          <p className="cal-rail-state-title">{t('loadErrorTitle')}</p>
          <p className="cal-rail-state-body">{state.failure === 'corrupt' ? t('loadCorrupt') : state.failure === 'unsupported' ? t('loadUnsupported') : t('loadUnavailable')}</p>
          <button type="button" className="cal-btn cal-btn-secondary cal-rail-retry" onClick={() => ctrl.retry()}><RotateCw size={14} aria-hidden="true" />{t('retry')}</button>
        </div>
      ) : (
        <>
          <section className="cal-rail-cal" aria-label={t('rail.listLabel')}>
            <div className="cal-rail-cal-head">
              <button type="button" className="cal-rail-cal-nav" aria-label={t('rail.previousMonth')} title={t('rail.previousMonth')} onClick={() => goMonth(-1)}><ChevronLeft size={16} aria-hidden="true" /></button>
              <span className="cal-rail-cal-title">{t('monthTitle', { month: lang === 'zh' ? month : t(`months.${month - 1}`), year })}</span>
              <span className="cal-rail-cal-count">{t('monthCount', { count: yearCount })}</span>
              <button type="button" className="cal-rail-cal-nav" aria-label={t('rail.nextMonth')} title={t('rail.nextMonth')} onClick={() => goMonth(1)}><ChevronRight size={16} aria-hidden="true" /></button>
            </div>
            <MiniMonth year={year} month={month} state={state} ctrl={ctrl} t={t} lang={lang} sidebar />
          </section>
          <section className="cal-rail-colors" aria-label={t('rail.colors')}>
            <div className="cal-rail-color-dots" role="group" aria-label={t('rail.colors')}>
              {COLORS.map(color => {
                const hidden = state.hiddenColors.includes(color);
                const count = state.events.filter(event => event.color === color).length;
                const name = t(`form.colors.${color}`);
                return (
                  <button key={color} type="button" className="cal-rail-color-dot" data-color={color} data-hidden={hidden || undefined}
                    aria-pressed={!hidden} aria-label={t('rail.colorToggle', { color: name, count })} title={name}
                    onClick={() => { ctrl.toggleColorFilter(color); }}>
                    <span className="cal-swatch" aria-hidden="true" />
                  </button>
                );
              })}
            </div>
            {state.hiddenColors.length > 0 && <button type="button" className="cal-linkbtn" onClick={() => ctrl.clearColorFilters()}>{t('rail.showAllColors')}</button>}
          </section>
          <section className="cal-rail-day-section" data-cal-rail-day={selectedDate} aria-label={t('selectedDay')}>
            <div className="cal-rail-day-head">
              <h3 className="cal-rail-day-title">{dayTitle(selectedDate, t, lang)}</h3>
              <button type="button" className="cal-rail-new" data-cal-rail-new aria-label={t('rail.createAria')} title={t('rail.createAria')} onClick={() => create(selectedDate)}><Plus size={15} aria-hidden="true" /></button>
            </div>
            {selectedEvents.length === 0 ? (
              <p className="cal-rail-empty-text" data-cal-rail-empty>{t('rail.emptyDay')}</p>
            ) : (
              <ul className="cal-rail-rows">{selectedEvents.map(event => <EventRow key={event.id} event={event} ctrl={ctrl} t={t} lang={lang} onOpen={() => openRow(event.id)} />)}</ul>
            )}
          </section>
          {groups.length > 0 && (
            <section className="cal-rail-next-section" aria-label={t('rail.nextDays')}>
              {groups.map(group => (
                <div key={group.date} className="cal-rail-next-group">
                  <h4 className="cal-rail-next-day">{dayTitle(group.date, t, lang)}<span>{t('monthCount', { count: group.events.length })}</span></h4>
                  <ul className="cal-rail-rows">{group.events.map(event => <EventRow key={event.id} event={event} ctrl={ctrl} t={t} lang={lang} onOpen={() => openRow(event.id)} />)}</ul>
                </div>
              ))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

export default CalendarRailList;
