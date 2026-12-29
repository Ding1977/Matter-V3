import type { CalendarEvent, EventColor, EventDraft } from '../domain/types';

export const NS = 'dsh-calendar';
export const PANEL_ID = 'dsh-calendar';
export type LocaleLang = 'zh' | 'en';
export type View = 'month' | 'week' | 'day' | 'year' | 'agenda';
export const VIEWS: readonly View[] = ['month', 'week', 'day', 'year'];
export const COLORS: readonly EventColor[] = ['cobalt', 'sage', 'amber', 'rose', 'violet', 'slate'];


/** Map a host locale id (for example `zh-CN`) to one of the plugin's two banks. */
export function languageOf(active: unknown): LocaleLang {
  return typeof active === 'string' && active.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

import { en as enBank } from '../locales/en';
import { zh as zhBank } from '../locales/zh';
import type { WelcomeCopy } from '../domain/eventStore';

export type Copy = Readonly<Record<string, unknown>>;
const banks: Record<LocaleLang, Copy> = { en: enBank, zh: zhBank };
export function dictionaryFor(lang: LocaleLang): Copy { return banks[lang]; }

/** Flat dotted lookup, with arrays kept intact for weekday/month labels. */
export type Translate = (key: string, params?: Record<string, number | string>) => string;
export type LeafKey = string;

/** Flatten the canonical nested dictionary for DSH's direct-key translator. */
export function flattenDictionary(dict: Copy, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(dict)) {
    const k = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out[k] = value;
    else if (Array.isArray(value)) value.forEach((item, i) => { out[`${k}.${i}`] = String(item); });
    else if (value && typeof value === 'object') Object.assign(out, flattenDictionary(value as Copy, k));
  }
  return out;
}
export const localeBanks: Record<LocaleLang, Readonly<Record<string, string>>> = { en: flattenDictionary(enBank), zh: flattenDictionary(zhBank) };

/** Derive the bank when the host exposes only a translator, not its locale snapshot. */
export function langFromTranslation(t: Translate): LocaleLang {
  return t('panel') === localeBanks.zh.panel ? 'zh' : 'en';
}

/** Editable welcome events, localized for the active host language. */
export function welcomeCopyFor(t: Translate): WelcomeCopy {
  return {
    focusTitle: t('samples.focusTitle'),
    focusNotes: t('samples.focusNotes'),
    reviewTitle: t('samples.reviewTitle'),
    reviewLocation: t('samples.reviewLocation'),
    reviewNotes: t('samples.reviewNotes'),
    breakTitle: t('samples.breakTitle'),
  };
}
export function lookup(dict: Copy, key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => (node && typeof node === 'object' ? (node as Copy)[part] : undefined), dict);
}
export function interpolate(template: string, params?: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (all, name) => params && name in params ? String(params[name]) : all);
}

/**
 * Default start hour for create entries that do not name an hour:
 * 09:00 for any other day, and for today after 09:00 the next full hour (clamped to 22:00).
 */
export function defaultHourFor(dateKey: string, now: Date): number {
  if (dateKey !== toLocalKey(now)) return 9;
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes > 9 * 60) return Math.min(22, now.getHours() + 1);
  return 9;
}

export interface MakeFormOptions { date?: string; allDay?: boolean; hour?: number; now?: Date; event?: CalendarEvent }
export function draftFor(opts: MakeFormOptions = {}): EventDraft {
  if (opts.event) return draftFrom(opts.event);
  const date = opts.date ?? toLocalKey(opts.now ?? new Date());
  if (opts.allDay) return { title: '', start: `${date}T00:00:00`, end: `${addDays(date, 1)}T00:00:00`, allDay: true, color: 'cobalt' };
  const hour = Math.max(0, Math.min(22, opts.hour ?? defaultHourFor(date, opts.now ?? new Date())));
  const at = (h: number) => `${date}T${String(h).padStart(2, '0')}:00:00`;
  return { title: '', start: at(hour), end: at(hour + 1), allDay: false, color: 'cobalt' };
}
export function draftFrom(event: CalendarEvent): EventDraft {
  return { title: event.title, start: event.start, end: event.end, allDay: event.allDay, color: event.color, ...(event.location !== undefined ? { location: event.location } : {}), ...(event.notes !== undefined ? { notes: event.notes } : {}) };
}
export function toLocalKey(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function addDays(key: string, days: number): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}
export function daysBetween(start: string, end: string): string[] {
  const out: string[] = [];
  if (start > end) return out;
  for (let cur = start; cur <= end && out.length < 42; cur = addDays(cur, 1)) out.push(cur);
  return out;
}

export function uiError(t: (key: string, params?: Record<string, string | number>) => string, code: string): string {
  switch (code) {
    case 'title-required': return t('titleRequired');
    case 'title-too-long': return t('titleTooLong', { max: 120 });
    case 'invalid-date': return t('invalidDate');
    case 'invalid-time': return t('invalidTime');
    case 'end-before-start': return t('endBeforeStart');
    case 'all-day-format': return t('allDayFormat');
    case 'invalid-color': return t('invalidColor');
    case 'location-too-long': return t('locationTooLong', { max: 160 });
    case 'notes-too-long': return t('notesTooLong', { max: 2000 });
    default: return t('invalidDate');
  }
}
