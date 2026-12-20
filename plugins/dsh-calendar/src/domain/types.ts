export const EVENT_COLORS = ['cobalt', 'sage', 'amber', 'rose', 'violet', 'slate'] as const;

export type EventColor = (typeof EVENT_COLORS)[number];

/** A single, non-recurring event. Timestamps are local wall-clock time without an offset. */
export interface CalendarEvent {
  id: string;
  title: string;
  /** `YYYY-MM-DDTHH:mm:ss`; midnight for an all-day event. */
  start: string;
  /** Exclusive end, `YYYY-MM-DDTHH:mm:ss`; midnight of the day after an all-day event. */
  end: string;
  allDay: boolean;
  color: EventColor;
  location?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export type EventDraft = Pick<
  CalendarEvent,
  'title' | 'start' | 'end' | 'allDay' | 'color' | 'location' | 'notes'
>;

export const TITLE_MAX = 120;
export const LOCATION_MAX = 160;
export const NOTES_MAX = 2000;
export const EVENT_STORE_VERSION = 1;
export const EVENT_STORE_KEY = 'matter.dsh-calendar:events:v1';

export function isEventColor(value: unknown): value is EventColor {
  return typeof value === 'string' && (EVENT_COLORS as readonly string[]).includes(value);
}
