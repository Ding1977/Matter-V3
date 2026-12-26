import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import {
  CalendarDays, CalendarPlus, CalendarX2, Check, CheckCircle2, ChevronLeft, ChevronRight, Clock3,
  HardDrive, Info, ListChecks, MapPin, Plus, RotateCw, ShieldCheck, TriangleAlert, X,
} from 'lucide-react';
import type { CalendarController, CalendarState } from './calendarController';
import type { LocaleLang, Translate } from './copy';
import { COLORS, VIEWS } from './copy';
import {
  HOUR_HEIGHT, eventLastDate, eventsOn, formatEventRange, formatLongDate, formatMediumDate,
  layoutTimed, monthLabel, monthMeta, viewRange, visibleEvents,
} from './calendarModel';
import { EventDialog } from './EventDialog';
import { addCalendarDays, clockTime, isValidDateKey, parseWallTime, toDateKey, weekStartKey } from '../domain/localDate';
import type { CalendarEvent, EventColor } from '../domain/types';
import {
  LayoutFrame, LayoutToggle, RightRail, useThreeColumnLayout,
  type LayoutPersistence, type RightRailLabels, type RightRailTab, type ThreeColumnLayoutController,
} from './layout';

export type CalendarProps = {
  ctrl: CalendarController;
  state: CalendarState;
  t: Translate;
  lang: LocaleLang;
  scheme: 'light' | 'dark';
  /** Host-provided layout preference load/save; absent in isolated component tests. */
  layoutPersistence?: LayoutPersistence;
  /** Non-blocking issue reported by the Host layout record reader. */
  layoutIssue?: 'corrupt' | 'unsupported' | 'unavailable' | null;
  /** Navigate to DSH's official Automation tasks panel; returns false when unavailable. */
  onOpenAutomation?: () => boolean;
};

const pad2 = (n: number) => String(n).padStart(2, '0');
const monthKey = (year: number, month: number, day = 1) => `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
const colorToken = (color: EventColor) => `var(--cal-event-${color})`;
const tintToken = (color: EventColor) => `var(--cal-event-${color}-bg)`;
const inkToken = (color: EventColor) => `var(--cal-event-${color}-ink)`;

function weekdayLabels(t: Translate, short: boolean): string[] {
  return Array.from({ length: 7 }, (_, i) => t(`${short ? 'weekdayShort' : 'weekdayLong'}.${i}`));
}
function monthTitleFor(year: number, month: number, t: Translate, lang: LocaleLang): string {
  return t('monthTitle', { month: lang === 'zh' ? month : t(`months.${month - 1}`), year });
}
function eventAria(event: CalendarEvent, t: Translate, lang: LocaleLang): string {
  const range = formatEventRange(event, t, lang);
  return `${event.title}, ${range}${event.location ? `, ${event.location}` : ''}`;
}

function IconButton({ label, className = '', onClick, children, disabled }: { label: string; className?: string; onClick: () => void; children: React.ReactNode; disabled?: boolean }) {
  return <button type="button" className={`cal-iconbtn ${className}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}>{children}</button>;
}

/** Native buttons keep every event reachable by keyboard and usable on touch screens. */
function EventButton({ event, t, lang, onOpen, variant, showPlace = false }: { event: CalendarEvent; t: Translate; lang: LocaleLang; onOpen: (id: string) => void; variant: 'chip' | 'timed' | 'row'; showPlace?: boolean }) {
  const aria = eventAria(event, t, lang);
  const time = variant === 'chip' ? (event.allDay ? '' : clockTime(event.start)) : null;
  return (
    <button type="button" className={`cal-event cal-event-${variant}`} data-color={event.color}
      title={aria} aria-label={aria} onClick={(e) => { e.stopPropagation(); onOpen(event.id); }}>
      {variant === 'chip' && <span className="cal-event-dot" aria-hidden="true" />}
      {time && <span className="cal-event-time">{time}</span>}
      <span className="cal-event-title">{event.title}</span>
      {showPlace && event.location && <span className="cal-event-place"><MapPin size={12} aria-hidden="true" />{event.location}</span>}
      {variant === 'row' && !event.allDay && <span className="cal-event-rowtime">{clockTime(event.start)} – {event.end.slice(0, 10) === event.start.slice(0, 10) ? clockTime(event.end) : (clockTime(event.end) === '00:00' ? '24:00' : formatMediumDate(event.end.slice(0, 10), t, lang) + ' ' + clockTime(event.end))}</span>}
    </button>
  );
}

function MonthView({ state, ctrl, t, lang }: Omit<CalendarProps, 'scheme'>) {
  const meta = monthMeta(state.anchor);
  const weekdays = weekdayLabels(t, true);
  const today = toDateKey(new Date());
  const selected = state.selectedDate ?? state.anchor;
  return (
    <section className="cal-card cal-month" aria-label={t('monthTitle', { month: lang === 'zh' ? meta.month : t(`months.${meta.month - 1}`), year: meta.year })}>
      <div className="cal-weekdays" aria-hidden="true">{weekdays.map((w, i) => <span key={i} className={i >= 5 ? 'is-weekend' : ''}>{w}</span>)}</div>
      <div className="cal-month-grid" role="grid" aria-readonly="true">
        {Array.from({ length: 6 }, (_, row) => (
          <div className="cal-week" role="row" key={row}>
            {meta.days.slice(row * 7, row * 7 + 7).map((date, col) => {
              const d = Number(date.slice(8));
              const events = eventsOn(state.events, date);
              const outside = date.slice(0, 7) !== meta.first.slice(0, 7);
              const isToday = date === today;
              const isSelected = date === selected;
              const expanded = state.expandedDays.includes(date);
              const first = events[0];
              const more = events.length - 1;
              return (
                <div key={date} role="gridcell" aria-selected={isSelected} data-date={date} data-outside={outside || undefined}
                  className={`cal-cell${isSelected ? ' is-selected' : ''}${isToday ? ' is-today' : ''}${col >= 5 ? ' is-weekend' : ''}`}>
                  <button type="button" className="cal-cell-date" aria-label={`${formatLongDate(date, t, lang)}${events.length ? ` · ${t('monthCount', { count: events.length })}` : ''}`} aria-pressed={isSelected}
                    onClick={() => ctrl.setDate(date)} onDoubleClick={() => ctrl.openCreate({ date })}>
                    <span className="cal-cell-num">{d}</span>
                  </button>
                  <div className="cal-cell-events">
                    {events.slice(0, 1).map(event => (
                      <span key={event.id} className="cal-chip-wrap">
                        <EventButton event={event} t={t} lang={lang} onOpen={(id) => ctrl.openEdit(id)} variant="chip" />
                        {more > 0 && <button type="button" className="cal-more" aria-label={t('more', { count: more })} title={t('more', { count: more })} onClick={(e) => { e.stopPropagation(); ctrl.setDate(date); if (!expanded) ctrl.toggleDay(date); }}>+{more}</button>}
                      </span>
                    ))}
                    {!first && <span className="cal-cell-dot" aria-hidden="true" />}
                  </div>
                  {expanded && events.length > 0 && (
                    <div className="cal-cell-pop" role="group" aria-label={t('eventsOnDay', { date: formatMediumDate(date, t, lang) })}>
                      {events.map(event => <EventButton key={event.id} event={event} t={t} lang={lang} onOpen={(id) => ctrl.openEdit(id)} variant="chip" />)}
                      <button type="button" className="cal-linkbtn cal-pop-close" aria-label={t('list.collapse')} title={t('list.collapse')} onClick={() => ctrl.toggleDay(date)}><X size={13} aria-hidden="true" />{t('list.collapse')}</button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <button type="button" className="cal-month-mobile-empty" onClick={() => ctrl.openCreate({ date: selected })}><Plus size={15} aria-hidden="true" />{t('new')}</button>
    </section>
  );
}

function AllDayStrip({ events, ctrl, t, lang, compact }: { events: CalendarEvent[]; ctrl: CalendarController; t: Translate; lang: LocaleLang; compact: boolean }) {
  const dayEvents = events.filter(e => e.allDay);
  return (
    <div className={`cal-allday${compact ? ' is-compact' : ''}`}>
      <div className="cal-allday-label">{t('allDay')}</div>
      <div className="cal-allday-items">
        {dayEvents.length === 0 ? <span className="cal-allday-empty">{t('week.noAllDay')}</span> : dayEvents.map(event => (
          <EventButton key={event.id} event={event} t={t} lang={lang} onOpen={(id) => ctrl.openEdit(id)} variant={compact ? 'row' : 'chip'} showPlace={compact} />
        ))}
      </div>
      <IconButton label={t('new')} className="cal-allday-add" onClick={() => ctrl.openCreate({ date: events[0]?.start.slice(0, 10), allDay: true })}><Plus size={15} aria-hidden="true" /></IconButton>
    </div>
  );
}

function TimeGrid({ columns, ctrl, t, lang, mode }: { columns: { date: string; placements: ReturnType<typeof layoutTimed>; allDay: CalendarEvent[]; label: string; sub: string; dateNum: string; isToday: boolean }[]; ctrl: CalendarController; t: Translate; lang: LocaleLang; mode: 'week' | 'day' }) {
  const hours = useMemo(() => Array.from({ length: 24 }, (_, h) => `${pad2(h)}:00`), []);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && el.scrollHeight > el.clientHeight) el.scrollTop = Math.max(0, (now.getHours() - 2) * HOUR_HEIGHT);
    // Only set initial scroll position; current time ticks shouldn't fight the user's scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);
  const todayKey = toDateKey(now);
  const nowTop = now.getHours() * 60 + now.getMinutes();
  return (
    <div className={`cal-card cal-timegrid cal-timegrid-${mode}`}>
      <div className="cal-tg-head">
        <div className="cal-gutter-head" />
        {columns.map(col => (
          <div key={col.date} className={`cal-tg-dayhead${col.isToday ? ' is-today' : ''}`}>
            <button type="button" className="cal-tg-dayheadbtn" onClick={() => ctrl.setDate(col.date)} onDoubleClick={() => ctrl.openCreate({ date: col.date })} aria-label={col.label} aria-pressed={ctrl.getSnapshot().selectedDate === col.date}>
              {mode === 'week' ? <><span className="cal-tg-weekday">{col.sub}</span><span className="cal-tg-datenum">{col.dateNum}</span></> : <><span className="cal-tg-weekday">{col.sub}</span><span className="cal-tg-datebig">{col.dateNum}</span></>}
            </button>
            {col.isToday && <span className="cal-today-pill">{t('today')}</span>}
          </div>
        ))}
      </div>
      <div className="cal-allday-row">
        <div className="cal-gutter-cell">{t('allDay')}</div>
        {columns.map(col => (
          <div key={col.date} className="cal-allday-col">
            <AllDayStrip events={col.allDay} ctrl={ctrl} t={t} lang={lang} compact={mode === 'day'} />
            {col.allDay.filter(e => e.allDay).length === 0 && mode === 'week' && <button type="button" className="cal-allday-hit" aria-label={t('new')} title={t('new')} onClick={() => ctrl.openCreate({ date: col.date, allDay: true })}><Plus size={13} aria-hidden="true" /></button>}
          </div>
        ))}
      </div>
      <div className="cal-tg-scroll" ref={scrollRef}>
        <div className="cal-tg-inner" style={{ '--hour': `${HOUR_HEIGHT}px` } as CSSProperties}>
          <div className="cal-tg-hours" aria-hidden="true">
            {hours.map(h => <div key={h} className="cal-tg-hour"><span>{h}</span></div>)}
          </div>
          <div className="cal-tg-cols">
            {columns.map(col => {
              const share = mode === 'week' ? 7 : 1;
              const events = eventsOn(ctrl.getSnapshot().events, col.date);
              return (
                <div key={col.date} className={`cal-tg-col${col.isToday ? ' is-today' : ''}`} style={{ '--share': share } as CSSProperties} data-date={col.date}>
                  {hours.map((h, hour) => (
                    <button key={h} type="button" className="cal-slot" style={{ height: HOUR_HEIGHT }} aria-label={`${t('new')} · ${formatLongDate(col.date, t, lang)} ${pad2(hour)}:00`} onClick={() => ctrl.openCreate({ date: col.date, hour })}><span className="cal-slot-plus" aria-hidden="true"><Plus size={14} /></span></button>
                  ))}
                  {col.isToday && col.date === todayKey && <div className="cal-now" style={{ top: `${(nowTop / 60) * HOUR_HEIGHT}px` }} aria-hidden="true"><span /></div>}
                  {col.placements.map(p => (
                    <button key={p.event.id} type="button" className="cal-event cal-event-timed" data-color={p.event.color} style={{ top: p.top, height: p.height, left: `calc(${p.lane} * 100% / ${p.lanes} + 3px)`, width: `calc(100% / ${p.lanes} - 6px)` }}
                      title={eventAria(p.event, t, lang)} aria-label={eventAria(p.event, t, lang)} onClick={() => ctrl.openEdit(p.event.id)}>
                      <span className="cal-timed-time">{clockTime(p.event.start)}{p.height >= 38 ? ` – ${clockTime(p.event.end)}` : ''}</span>
                      <span className="cal-event-title">{p.event.title}</span>
                      {p.event.location && p.height >= 62 && <span className="cal-event-place"><MapPin size={11} aria-hidden="true" />{p.event.location}</span>}
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function WeekView({ state, ctrl, t, lang }: Omit<CalendarProps, 'scheme'>) {
  const first = weekStartKey(state.anchor);
  const todayKey = toDateKey(new Date());
  const columns = Array.from({ length: 7 }, (_, i) => {
    const date = addCalendarDays(first, i);
    return {
      date, placements: layoutTimed(state.events, date), allDay: state.events.filter(e => e.allDay && date >= e.start.slice(0, 10) && date <= eventLastDate(e)),
      label: formatLongDate(date, t, lang), sub: t(`weekdayShort.${i}`), dateNum: String(Number(date.slice(8))), isToday: date === todayKey,
    };
  });
  return <TimeGrid columns={columns} ctrl={ctrl} t={t} lang={lang} mode="week" />;
}

function DayView({ state, ctrl, t, lang }: Omit<CalendarProps, 'scheme'>) {
  const date = state.anchor;
  const todayKey = toDateKey(new Date());
  const columns = [{
    date, placements: layoutTimed(state.events, date), allDay: state.events.filter(e => e.allDay && date >= e.start.slice(0, 10) && date <= eventLastDate(e)),
    label: formatLongDate(date, t, lang), sub: t(`weekdayLong.${(new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7}`), dateNum: String(Number(date.slice(8))), isToday: date === todayKey,
  }];
  const events = eventsOn(state.events, date);
  return (
    <div className="cal-day-layout">
      <div className="cal-day-agenda cal-card" aria-label={t('eventsOnDay', { date: formatMediumDate(date, t, lang) })}>
        <div className="cal-day-agenda-head"><Clock3 size={16} aria-hidden="true" /><h2>{formatLongDate(date, t, lang)}</h2></div>
        {events.length === 0 ? <p className="cal-daydetail-empty">{t('noEvents')}</p> : (
          <ul className="cal-daydetail-list">
            {events.map(event => (
              <li key={event.id}><button type="button" className="cal-daydetail-item" onClick={() => ctrl.openEdit(event.id)}>
                <span className="cal-event-dot" data-color={event.color} aria-hidden="true" />
                <span className="cal-daydetail-body"><span className="cal-daydetail-title">{event.title}</span><span className="cal-daydetail-meta">{formatEventRange(event, t, lang)}{event.location ? ` · ${event.location}` : ''}</span></span>
              </button></li>
            ))}
          </ul>
        )}
        <button type="button" className="cal-linkbtn" onClick={() => ctrl.openCreate({ date })}><Plus size={14} aria-hidden="true" />{t('empty.action', { date: formatMediumDate(date, t, lang) })}</button>
      </div>
      <TimeGrid columns={columns} ctrl={ctrl} t={t} lang={lang} mode="day" />
    </div>
  );
}

function AgendaView({ state, ctrl, t, lang }: Omit<CalendarProps, 'scheme'>) {
  const range = viewRange('agenda', state.anchor, state.events, t, lang);
  const today = toDateKey(new Date());
  // A single timed event crossing midnight is listed on each day it occupies, not only its start day.
  const days = range.dates.map(date => ({ date, events: eventsOn(state.events, date) })).filter(d => d.events.length > 0);
  return (
    <div className="cal-agenda-layout">
      <div className="cal-agenda-summary cal-card">
        <span className="cal-agenda-icon" aria-hidden="true"><ListChecks size={20} /></span>
        <div className="cal-agenda-summary-text">
          <div className="cal-agenda-summary-head">
            <p className="cal-eyebrow">{t('views.agenda')}</p>
            <span className="cal-count-pill">{t('monthCount', { count: range.viewEvents.length })}</span>
          </div>
          <p className="cal-agenda-span">{formatMediumDate(range.first, t, lang)} — {formatMediumDate(range.last, t, lang)}</p>
        </div>
      </div>
      {days.length === 0 ? (
        <div className="cal-card cal-empty cal-empty-agenda">
          <span className="cal-empty-art" aria-hidden="true"><CalendarX2 size={30} /></span>
          <h2>{t('emptyAgenda')}</h2>
          <p>{t('empty.body')}</p>
          <button type="button" className="cal-btn cal-btn-primary" onClick={() => ctrl.openCreate({ date: state.anchor })}><CalendarPlus size={16} aria-hidden="true" />{t('empty.action', { date: formatMediumDate(state.anchor, t, lang) })}</button>
        </div>
      ) : (
        <div className="cal-agenda-days">
          {days.map(({ date, events }) => {
            const parsed = parseWallTime(`${date}T00:00:00`)!;
            const d = new Date(Date.UTC(parsed.dateKey.slice(0, 4) ? Number(date.slice(0, 4)) : 0, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
            const weekday = t(`weekdayLong.${(d.getUTCDay() + 6) % 7}`);
            return (
              <section key={date} className={`cal-agenda-day cal-card${date === today ? ' is-today' : ''}`} aria-label={t('agendaGroup', { weekday, count: events.length })}>
                <header className="cal-agenda-dayhead">
                  <div className="cal-agenda-date"><span className="cal-agenda-daynum">{Number(date.slice(8))}</span><span className="cal-agenda-month">{monthLabel(Number(date.slice(5, 7)), t, lang)}</span></div>
                  <div><h2>{weekday}</h2><p>{formatMediumDate(date, t, lang)}{date === today ? ` · ${t('today')}` : ''}</p></div>
                  <IconButton label={`${t('new')} · ${formatMediumDate(date, t, lang)}`} onClick={() => ctrl.openCreate({ date })}><Plus size={17} aria-hidden="true" /></IconButton>
                </header>
                <ul className="cal-agenda-list">
                  {events.map(event => (
                    <li key={event.id}><button type="button" className="cal-agenda-item" data-color={event.color} aria-label={eventAria(event, t, lang)} onClick={() => ctrl.openEdit(event.id)}>
                      <span className="cal-agenda-time">{event.allDay ? t('allDay') : <><strong>{clockTime(event.start)}</strong><span>{event.end.slice(0, 10) === event.start.slice(0, 10) && clockTime(event.end) !== '00:00' ? clockTime(event.end) : formatMediumDate(eventLastDate(event), t, lang)}</span></>}</span>
                      <span className="cal-agenda-body"><span className="cal-agenda-title">{event.title}</span>{event.location && <span className="cal-agenda-meta"><MapPin size={13} aria-hidden="true" />{event.location}</span>}</span>
                      <ChevronRight size={17} className="cal-agenda-chevron" aria-hidden="true" />
                    </button></li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MiniMonth({ year, month, state, ctrl, t, lang, sidebar = false }: { year: number; month: number; state: CalendarState; ctrl: CalendarController; t: Translate; lang: LocaleLang; sidebar?: boolean }) {
  const anchor = monthKey(year, month);
  const meta = monthMeta(anchor);
  const today = toDateKey(new Date());
  const count = state.events.filter(e => e.start.slice(0, 7) === anchor.slice(0, 7)).length;
  return (
    <section className={`cal-card cal-mini${state.anchor.slice(0, 7) === anchor.slice(0, 7) && state.view === 'month' ? ' is-current' : ''}`} aria-label={monthTitleFor(year, month, t, lang)}>
      <button type="button" className="cal-mini-title" aria-label={`${monthTitleFor(year, month, t, lang)} · ${t('monthCount', { count })}`} onClick={() => { ctrl.go(monthKey(year, month, Math.min(Number(state.anchor.slice(8)), new Date(Date.UTC(year, month, 0)).getUTCDate()))); ctrl.setView('month'); }}>
        <span>{monthLabel(month, t, lang)}</span><span className="cal-mini-count">{count > 0 ? t('monthCount', { count }) : ''}</span>
      </button>
      <div className="cal-mini-weekdays" aria-hidden="true">{[0, 1, 2, 3, 4, 5, 6].map(i => <span key={i}>{t(`weekdaysNarrow.${i}`)}</span>)}</div>
      <div className="cal-mini-grid">
        {Array.from({ length: meta.leading }, (_, i) => <span key={`blank-${i}`} aria-hidden="true" />)}
        {Array.from({ length: meta.inMonth }, (_, i) => {
          const date = addCalendarDays(meta.first, i);
          const events = eventsOn(state.events, date);
          const open = state.expandedDays.includes(`year:${date}`);
          return (
            <span key={date} className="cal-mini-cell">
              <button type="button" data-date={date} className={`cal-mini-day${date === today ? ' is-today' : ''}${events.length ? ' has-events' : ''}`} aria-label={`${formatMediumDate(date, t, lang)}${events.length ? ` · ${t('monthCount', { count: events.length })}` : ''}`} title={events.map(e => e.title).join(' · ') || undefined} onClick={() => { if (sidebar) { ctrl.go(date); return; } if (events.length) ctrl.toggleDay(`year:${date}`); else ctrl.openCreate({ date }); }}>
                {Number(date.slice(8))}
                {events.slice(0, 3).map(e => <span key={e.id} className="cal-mini-dot" data-color={e.color} aria-hidden="true" />)}
              </button>
              {!sidebar && open && events.length > 0 && (
                <div className="cal-mini-pop" role="group" aria-label={t('eventsOnDay', { date: formatMediumDate(date, t, lang) })}>
                  {events.map(event => <button key={event.id} type="button" className="cal-mini-event" data-color={event.color} onClick={() => ctrl.openEdit(event.id)}><span className="cal-event-dot" aria-hidden="true" /><span>{event.title}</span></button>)}
                </div>
              )}
            </span>
          );
        })}
      </div>
    </section>
  );
}

function YearView({ state, ctrl, t, lang }: Omit<CalendarProps, 'scheme'>) {
  const year = Number(state.anchor.slice(0, 4));
  return (
    <div className="cal-year">
      <p className="cal-year-hint"><Info size={14} aria-hidden="true" />{t('yearHint')}</p>
      <div className="cal-year-grid">
        {Array.from({ length: 12 }, (_, i) => <MiniMonth key={i} year={year} month={i + 1} state={state} ctrl={ctrl} t={t} lang={lang} />)}
      </div>
    </div>
  );
}

type PageTab = 'calendar' | 'automation';

/** Top-level page switch shared by Calendar and Automation tasks; uses the DSH capsule tabs. */
function PageSwitch({ onOpenAutomation, t }: { onOpenAutomation: () => boolean; t: Translate }) {
  const tabs: readonly { id: PageTab; label: string }[] = [
    { id: 'calendar', label: t('pages.calendar') },
    { id: 'automation', label: t('pages.automation') },
  ];
  // The calendar tab is the current page; the automation tab is a navigable sibling
  // panel owned by DSH. It calls the public layout navigation instead of embedding it.
  const activate = (next: PageTab): void => {
    if (next === 'automation') onOpenAutomation();
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number | undefined;
    if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const target = tabs[next];
    if (target === undefined) return;
    if (target.id === 'automation') activate(target.id);
    else event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next)?.focus();
  };
  return (
    <div className="cal-viewtabs cal-page-switch" role="tablist" aria-label={t('pages.label')} data-size="md" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
      <span className="cal-viewtabs-indicator" aria-hidden="true" style={{ width: `calc((100% - 8px) / ${tabs.length})`, transform: 'translateX(0%)' }} />
      {tabs.map((tab, index) => {
        const selected = tab.id === 'calendar';
        return (
          <button key={tab.id} id={`cal-page-tab-${tab.id}`} type="button" role="tab" className="cal-viewpill" aria-selected={selected} aria-controls="cal-page-panel" tabIndex={selected ? 0 : -1} onClick={() => activate(tab.id)} onKeyDown={event => onKeyDown(event, index)}>
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

function Toolbar({ state, ctrl, t, lang, layout, onOpenAutomation }: Omit<CalendarProps, 'scheme' | 'layoutPersistence' | 'layoutIssue' | 'onOpenAutomation'> & { layout: ThreeColumnLayoutController; onOpenAutomation: () => boolean }) {
  const period = state.view === 'week' ? 'week' : state.view === 'day' ? 'day' : state.view === 'year' ? 'year' : 'month';
  const range = viewRange(state.view, state.anchor, state.events, t, lang);
  const selectedView = state.view;
  const selectedIndex = Math.max(0, VIEWS.indexOf(selectedView));
  const onViewKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    let next: number | undefined;
    if (event.key === 'ArrowLeft') next = (index + VIEWS.length - 1) % VIEWS.length;
    else if (event.key === 'ArrowRight') next = (index + 1) % VIEWS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = VIEWS.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    const list = event.currentTarget.parentElement;
    const nextView = VIEWS[next];
    if (list === null || nextView === undefined) return;
    list.querySelectorAll<HTMLButtonElement>('[role="tab"]').item(next)?.focus();
    ctrl.setView(nextView);
  };
  return (
    <section className="cal-head" data-window-drag="">
      <div className="cal-head-top">
        <div className="cal-title-block">
          <span className="cal-title-mark" aria-hidden="true"><CalendarDays size={22} /></span>
          <div><p className="cal-eyebrow">{t('tagline')}</p><h1>{t('panel')}</h1></div>
        </div>
        <div className="cal-head-actions">
          <PageSwitch t={t} onOpenAutomation={onOpenAutomation} />
          <LayoutToggle panel={layout.right} side="right" labels={{ expandAria: t('rail.expand') }} />
        </div>
      </div>
      <div className="cal-toolbar" data-lang={lang}>
        <div className="cal-period">
          <h2 className="cal-period-title" aria-live="polite">{range.title}</h2>
          {state.view === 'week' && <p className="cal-period-sub">{formatMediumDate(range.first, t, lang)} – {formatMediumDate(range.last, t, lang)}</p>}
          {state.view !== 'year' && <p className="cal-period-sub">{t('summary', { count: range.viewEvents.length, month: monthTitleFor(Number(state.anchor.slice(0, 4)), Number(state.anchor.slice(5, 7)), t, lang) })}</p>}
        </div>
        <div className="cal-viewtabs" role="tablist" aria-label={t('views.label')} data-size="md" style={{ gridTemplateColumns: `repeat(${VIEWS.length}, minmax(0, 1fr))` }}>
          <span className="cal-viewtabs-indicator" aria-hidden="true" style={{ width: `calc((100% - 8px) / ${VIEWS.length})`, transform: `translateX(${selectedIndex * 100}%)` }} />
          {VIEWS.map((view, index) => {
            const selected = selectedView === view;
            return (
              <button key={view} id={`cal-view-tab-${view}`} type="button" role="tab" className="cal-viewpill" aria-selected={selected} aria-controls="cal-view-panel" tabIndex={selected ? 0 : -1} onClick={() => ctrl.setView(view)} onKeyDown={event => onViewKeyDown(event, index)}>
                {t(`views.${view}`)}
              </button>
            );
          })}
        </div>
        <div className="cal-nav" role="group" aria-label={t('dateRange')}>
          <IconButton label={t('nav.previous', { period: t(`nav.periods.${period}`) })} onClick={() => ctrl.nav(-1)}><ChevronLeft size={19} aria-hidden="true" /></IconButton>
          <button type="button" className="cal-btn cal-btn-secondary cal-today" onClick={() => ctrl.goToday()}>{t('today')}</button>
          <IconButton label={t('nav.next', { period: t(`nav.periods.${period}`) })} onClick={() => ctrl.nav(1)}><ChevronRight size={19} aria-hidden="true" /></IconButton>
        </div>
      </div>
    </section>
  );
}

function CalendarRailCalendar({ state, allEvents, ctrl, t, lang }: {
  state: CalendarState; allEvents: readonly CalendarEvent[];
  ctrl: CalendarController; t: Translate; lang: LocaleLang;
}) {
  const year = Number(state.anchor.slice(0, 4));
  const month = Number(state.anchor.slice(5, 7));
  return (
    <div className="cal-rail-panel cal-rail-calendar">
      <section className="cal-rail-section" aria-label={t('rail.calendarNav')}>
        <MiniMonth year={year} month={month} state={state} ctrl={ctrl} t={t} lang={lang} sidebar />
      </section>
      <section className="cal-rail-section" aria-label={t('rail.colors')}>
        <div className="cal-rail-section-head">
          <span>{t('rail.colors')}</span>
          {state.hiddenColors.length > 0 && (
            <button type="button" className="cal-linkbtn" onClick={() => { ctrl.clearColorFilters(); }}>{t('rail.showAllColors')}</button>
          )}
        </div>
        <p className="cal-rail-section-hint">{t('rail.colorsHint')}</p>
        <div className="cal-color-filters">
          {COLORS.map(color => {
            const hidden = state.hiddenColors.includes(color);
            const count = allEvents.filter(event => event.color === color).length;
            return (
              <button key={color} type="button" className="cal-color-filter" data-color={color} data-hidden={hidden || undefined}
                aria-pressed={!hidden} aria-label={t('rail.colorToggle', { color: t(`form.colors.${color}`), count })}
                onClick={() => { ctrl.toggleColorFilter(color); }}>
                <span className="cal-swatch" aria-hidden="true" />
                <span className="cal-color-filter-name">{t(`form.colors.${color}`)}</span>
                <span className="cal-color-filter-count">{count}</span>
                <span className="cal-color-filter-check" aria-hidden="true">{!hidden && <Check size={13} />}</span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function CalendarEventList({ events, ctrl, t, lang }: { events: readonly CalendarEvent[]; ctrl: CalendarController; t: Translate; lang: LocaleLang }) {
  return (
    <ul className="cal-rail-list">
      {events.map(event => (
        <li key={event.id}>
          <button type="button" className="cal-sel-event" data-color={event.color} aria-label={eventAria(event, t, lang)} onClick={() => { ctrl.openEdit(event.id); }}>
            <span className="cal-sel-rail" aria-hidden="true" />
            <span className="cal-sel-body">
              <span className="cal-sel-title">{event.title}</span>
              <span className="cal-sel-meta"><Clock3 size={13} aria-hidden="true" />{formatEventRange(event, t, lang)}</span>
              {event.location && <span className="cal-sel-meta"><MapPin size={13} aria-hidden="true" />{event.location}</span>}
            </span>
            <ChevronRight size={17} className="cal-sel-chevron" aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}

function CalendarDayRail({ state, ctrl, t, lang }: { state: CalendarState; ctrl: CalendarController; t: Translate; lang: LocaleLang }) {
  const date = state.selectedDate ?? state.anchor;
  const events = eventsOn(state.events, date);
  const today = toDateKey(new Date());
  return (
    <div className="cal-rail-panel">
      <header className="cal-rail-head">
        <div>
          <p className="cal-eyebrow">{date === today ? t('today') : t('selectedDay')}</p>
          <h2>{formatLongDate(date, t, lang)}</h2>
        </div>
        <button type="button" className="cal-btn cal-btn-primary cal-rail-new" onClick={() => { ctrl.openCreate({ date }); }}>
          <Plus size={15} aria-hidden="true" /><span>{t('new')}</span>
        </button>
      </header>
      {events.length === 0 ? (
        <div className="cal-rail-empty">
          <span className="cal-empty-art" aria-hidden="true"><CalendarPlus size={26} /></span>
          <p>{t('noEvents')}</p>
          <button type="button" className="cal-btn cal-btn-soft" onClick={() => { ctrl.openCreate({ date }); }}>
            <Plus size={15} aria-hidden="true" />{t('empty.action', { date: formatMediumDate(date, t, lang) })}
          </button>
        </div>
      ) : (
        <CalendarEventList events={events} ctrl={ctrl} t={t} lang={lang} />
      )}
    </div>
  );
}

function CalendarUpcomingRail({ state, ctrl, t, lang }: { state: CalendarState; ctrl: CalendarController; t: Translate; lang: LocaleLang }) {
  const today = toDateKey(new Date());
  const range = viewRange('agenda', today, state.events, t, lang);
  const groups = range.dates
    .map(date => ({ date, events: eventsOn(state.events, date) }))
    .filter(group => group.events.length > 0);
  return (
    <div className="cal-rail-panel">
      <header className="cal-rail-head">
        <div>
          <p className="cal-eyebrow">{t('upcoming')}</p>
          <h2>{formatMediumDate(range.first, t, lang)} – {formatMediumDate(range.last, t, lang)}</h2>
        </div>
      </header>
      {groups.length === 0 ? (
        <p className="cal-rail-empty-text">{t('emptyAgenda')}</p>
      ) : (
        groups.map(group => (
          <section key={group.date} className="cal-rail-day">
            <h3>{formatMediumDate(group.date, t, lang)} <span>{t('monthCount', { count: group.events.length })}</span></h3>
            <CalendarEventList events={group.events} ctrl={ctrl} t={t} lang={lang} />
          </section>
        ))
      )}
    </div>
  );
}

function Notice({ state, ctrl, t, seedCleared, setSeedCleared, automationUnavailable, onDismissAutomation, layoutIssue }: {
  state: CalendarState; ctrl: CalendarController; t: Translate; seedCleared: boolean; setSeedCleared: (value: boolean) => void;
  automationUnavailable: boolean; onDismissAutomation: () => void; layoutIssue?: 'corrupt' | 'unsupported' | 'unavailable' | null;
}) {
  const showSamples = (state.seeded || state.samples) && !seedCleared;
  const sampleTitle = state.seedNotSaved ? t('form.notSavedTitle') : state.seeded ? t('form.seededTitle') : t('samples.remainingTitle');
  const sampleBody = state.seedNotSaved ? t('form.notSaved') : state.seeded ? t('form.seeded') : t('samples.remainingBody');
  return (
    <div className="cal-notices">
      {state.storageError && (
        <div className="cal-notice is-error" role="alert" data-notice="storage">
          <TriangleAlert size={18} aria-hidden="true" />
          <div className="cal-notice-body"><strong>{t('storageErrorTitle')}</strong><p>{t('storageErrorBody')}</p></div>
          <div className="cal-notice-action"><button type="button" className="cal-btn cal-btn-secondary" onClick={() => ctrl.retry()}><RotateCw size={15} aria-hidden="true" />{t('storageRetry')}</button></div>
        </div>
      )}
      {state.toast && (
        <div className="cal-notice is-success" role="status" aria-live="polite" data-notice="toast">
          <CheckCircle2 size={18} aria-hidden="true" />
          <div className="cal-notice-body"><strong>{t(state.toast.kind === 'saved' ? 'form.savedTitle' : 'form.deletedTitle')}</strong><p>{t(state.toast.kind === 'saved' ? 'form.saved' : 'form.deleted', { title: state.toast.title })}</p></div>
          <div className="cal-notice-action"><IconButton label={t('dismiss')} onClick={() => ctrl.dismissToast()}><X size={16} aria-hidden="true" /></IconButton></div>
        </div>
      )}
      {showSamples && (
        <div className="cal-notice is-info" data-notice="samples">
          <Info size={18} aria-hidden="true" />
          <div className="cal-notice-body"><strong>{sampleTitle}</strong><p>{sampleBody}</p></div>
          <div className="cal-notice-action">
            {state.samples && !state.seedNotSaved && <button type="button" className="cal-btn cal-btn-secondary" onClick={() => { ctrl.clearAll(); setSeedCleared(true); }}>{t('clearSamples')}</button>}
          </div>
        </div>
      )}
      {layoutIssue && (
        <div className="cal-notice is-info" role="status" data-notice="layout">
          <Info size={18} aria-hidden="true" />
          <div className="cal-notice-body"><strong>{t('layoutIssueTitle')}</strong><p>{t(`layoutIssue.${layoutIssue}`)}</p></div>
        </div>
      )}
      {automationUnavailable && (
        <div className="cal-notice is-error" role="alert" data-notice="automation">
          <TriangleAlert size={18} aria-hidden="true" />
          <div className="cal-notice-body"><strong>{t('automation.unavailableTitle')}</strong><p>{t('automation.unavailableBody')}</p></div>
          <div className="cal-notice-action"><IconButton label={t('dismiss')} onClick={onDismissAutomation}><X size={16} aria-hidden="true" /></IconButton></div>
        </div>
      )}
    </div>
  );
}

export function CalendarView({ ctrl, state, t, lang, scheme, layoutPersistence, layoutIssue, onOpenAutomation }: CalendarProps) {
  const [seedCleared, setSeedCleared] = useState(false);
  const [automationUnavailable, setAutomationUnavailable] = useState(false);
  const mainRef = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const hadModal = useRef(false);
  const layout = useThreeColumnLayout({
    right: { defaultOpen: true, defaultWidth: 320, minWidth: 320, maxWidth: 640, defaultTab: 'day', splitMinWidth: 600 },
    minMainWidth: 340,
    sidebarAutoCollapseWidth: 720,
    persisted: layoutPersistence,
  });
  const tryOpenAutomation = (): boolean => {
    const opened = typeof onOpenAutomation === 'function' ? onOpenAutomation() : false;
    if (!opened) setAutomationUnavailable(true);
    return opened;
  };
  // Only focus inside the calendar layout is an opener candidate for the modal.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      const scope = mainRef.current?.closest<HTMLElement>('.cal-layout-frame') ?? mainRef.current;
      if (target instanceof HTMLElement && target !== mainRef.current && scope?.contains(target)) opener.current = target;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);
  // Keep inert and focus restoration in one owner, after the React commit that removes a saved or deleted trigger.
  // The whole calendar frame (main column and right rail) is inert while a modal is open.
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const frame = main.closest<HTMLElement>('.cal-layout-frame') ?? main;
    if (state.modal) {
      hadModal.current = true;
      frame.setAttribute('inert', '');
      return;
    }
    frame.removeAttribute('inert');
    if (hadModal.current) {
      hadModal.current = false;
      const target = opener.current;
      opener.current = null;
      // Restore only after inert is gone. A detached, moved or disabled trigger falls back to the calendar page.
      const scope = main.closest<HTMLElement>('.cal-layout-frame') ?? main;
      if (target && scope.contains(target) && !target.matches(':disabled') && !target.closest('[inert]')) {
        target.focus({ preventScroll: true });
        if (document.activeElement === target) return;
      }
      main.focus({ preventScroll: true });
    }
  }, [state.modal]);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (state.modal || event.target !== event.currentTarget) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); ctrl.nav(-1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); ctrl.nav(1); }
  };
  if (state.status === 'loading') {
    return <main className="cal-page cal-page-loading" ref={mainRef}><div className="cal-state cal-card" role="status" aria-live="polite"><span className="cal-state-art is-loading" aria-hidden="true"><RotateCw size={26} /></span><h1>{t('panel')}</h1><p>{t('loading')}</p></div></main>;
  }
  if (state.status === 'failure') {
    const reason = state.failure === 'corrupt' ? t('loadCorrupt') : state.failure === 'unsupported' ? t('loadUnsupported') : t('loadUnavailable');
    return (
      <main className="cal-page cal-page-failure" ref={mainRef}>
        <div className="cal-state cal-card cal-failure" role="alert">
          <span className="cal-state-art is-error" aria-hidden="true"><HardDrive size={28} /></span>
          <h1>{t('loadErrorTitle')}</h1>
          <p>{reason}</p>
          {state.protectedData && <p className="cal-protected"><ShieldCheck size={15} aria-hidden="true" />{t('protected')}</p>}
          <button type="button" className="cal-btn cal-btn-primary" onClick={() => ctrl.retry()}><RotateCw size={17} aria-hidden="true" />{t('retry')}</button>
        </div>
      </main>
    );
  }
  const visible = visibleEvents(state.events, state.hiddenColors);
  const viewState: CalendarState = visible === state.events ? state : { ...state, events: visible };
  const railLabels: RightRailLabels = {
    collapseAria: t('rail.collapse'),
    tabsAria: t('rail.tabs'),
    splitAria: t('rail.split'),
    unsplitAria: t('rail.unsplit'),
    fullscreenAria: t('rail.fullscreen'),
    exitFullscreenAria: t('rail.exitFullscreen'),
    paneResizeAria: t('rail.paneResize'),
    emptyTitle: t('rail.emptyTitle'),
    emptyBody: t('rail.emptyBody'),
  };
  const railTabs: readonly RightRailTab[] = [
    { id: 'day', title: t('rail.dayTab'), content: <CalendarDayRail state={viewState} ctrl={ctrl} t={t} lang={lang} /> },
    { id: 'upcoming', title: t('rail.upcomingTab'), content: <CalendarUpcomingRail state={viewState} ctrl={ctrl} t={t} lang={lang} /> },
    { id: 'agenda', title: t('views.agenda'), content: <div className="cal-rail-panel cal-rail-agenda"><AgendaView state={viewState} ctrl={ctrl} t={t} lang={lang} /></div> },
    { id: 'calendar', title: t('panel'), content: <CalendarRailCalendar state={viewState} allEvents={state.events} ctrl={ctrl} t={t} lang={lang} /> },
  ];
  const mainView = viewState.view === 'month' || viewState.view === 'week' || viewState.view === 'day' || viewState.view === 'year' ? viewState.view : 'month';
  const mainState: CalendarState = mainView === viewState.view ? viewState : { ...viewState, view: mainView };
  return (
    <>
      <LayoutFrame
        layout={layout}
        right={<RightRail rail={layout.right} tabs={railTabs} labels={railLabels} />}
        labels={{ leftResizeAria: t('rail.resizeLeft'), rightResizeAria: t('rail.resizeRight') }}
        className="cal-layout-frame"
        mainClassName="cal-layout-main"
      >
        <main className="cal-page" id="cal-page-panel" ref={mainRef} tabIndex={-1} onKeyDown={onKeyDown} aria-label={t('panel')}>
          <div className="cal-shell">
            <Toolbar state={mainState} ctrl={ctrl} t={t} lang={lang} layout={layout} onOpenAutomation={tryOpenAutomation} />
            <Notice state={state} ctrl={ctrl} t={t} seedCleared={seedCleared} setSeedCleared={setSeedCleared} automationUnavailable={automationUnavailable} onDismissAutomation={() => setAutomationUnavailable(false)} layoutIssue={layoutIssue} />
            <div className="cal-main" id="cal-view-panel" data-view={mainState.view}>
              {mainState.view === 'month' && <MonthView state={mainState} ctrl={ctrl} t={t} lang={lang} />}
              {mainState.view === 'week' && <WeekView state={mainState} ctrl={ctrl} t={t} lang={lang} />}
              {mainState.view === 'day' && <DayView state={mainState} ctrl={ctrl} t={t} lang={lang} />}
              {mainState.view === 'year' && <YearView state={mainState} ctrl={ctrl} t={t} lang={lang} />}
            </div>
            <footer className="cal-foot"><span><HardDrive size={13} aria-hidden="true" />{t('footer')}</span></footer>
          </div>
        </main>
      </LayoutFrame>
      {state.modal && <EventDialog ctrl={ctrl} state={state} modal={state.modal} t={t} lang={lang} scheme={scheme} />}
    </>
  );
}

export default CalendarView;
