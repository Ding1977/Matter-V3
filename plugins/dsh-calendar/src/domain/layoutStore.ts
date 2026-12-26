/** Versioned layout preference record shared by the Host storage RPC and the layout hook. */

export const LAYOUT_STORAGE_KEY = 'matter.dsh-calendar:layout:v2';
export const LAYOUT_RECORD_VERSION = 1;

export interface StoredLayoutState {
  readonly leftOpen: boolean;
  readonly leftWidth: number;
  readonly rightOpen: boolean;
  readonly rightWidth: number;
  readonly activeTabId: string | null;
  readonly secondaryActiveTabId: string | null;
  readonly split: boolean;
  readonly splitRatio: number;
  readonly splitRestoreWidth: number | null;
  readonly fullscreen: boolean;
}

export interface LayoutBounds {
  readonly leftMinWidth: number;
  readonly leftMaxWidth: number;
  readonly rightMinWidth: number;
  readonly rightMaxWidth: number;
  readonly minSplitRatio: number;
  readonly maxSplitRatio: number;
}

export const CALENDAR_LAYOUT_BOUNDS: LayoutBounds = Object.freeze({
  leftMinWidth: 192,
  leftMaxWidth: 360,
  rightMinWidth: 320,
  rightMaxWidth: 640,
  minSplitRatio: 0.2,
  maxSplitRatio: 0.8,
});

export type LayoutRecordRead =
  | { ok: true; state: StoredLayoutState | null }
  | { ok: false; reason: 'corrupt' | 'unsupported' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function bounded(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function ratio(value: number, bounds: LayoutBounds): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(bounds.maxSplitRatio, Math.max(bounds.minSplitRatio, value));
}

/** Read a strict version-1 record; types must be exact, values are clamped into the calendar bounds. */
export function parseLayoutRecord(raw: unknown, bounds: LayoutBounds = CALENDAR_LAYOUT_BOUNDS): LayoutRecordRead {
  if (!isRecord(raw)) return { ok: false, reason: 'corrupt' };
  if (raw.version !== LAYOUT_RECORD_VERSION) return { ok: false, reason: 'unsupported' };
  if (Object.keys(raw).some((key) => key !== 'version' && key !== 'state')) return { ok: false, reason: 'corrupt' };
  const state = raw.state;
  if (!isRecord(state)) return { ok: false, reason: 'corrupt' };
  const allowed = ['leftOpen', 'leftWidth', 'rightOpen', 'rightWidth', 'activeTabId', 'secondaryActiveTabId', 'split', 'splitRatio', 'splitRestoreWidth', 'fullscreen'];
  if (Object.keys(state).some((key) => !allowed.includes(key))) return { ok: false, reason: 'corrupt' };
  if (typeof state.leftOpen !== 'boolean' || typeof state.rightOpen !== 'boolean' || typeof state.split !== 'boolean' || typeof state.fullscreen !== 'boolean') return { ok: false, reason: 'corrupt' };
  if (typeof state.leftWidth !== 'number' || typeof state.rightWidth !== 'number' || typeof state.splitRatio !== 'number') return { ok: false, reason: 'corrupt' };
  if (state.activeTabId !== null && typeof state.activeTabId !== 'string') return { ok: false, reason: 'corrupt' };
  if (state.secondaryActiveTabId !== null && typeof state.secondaryActiveTabId !== 'string') return { ok: false, reason: 'corrupt' };
  if (state.splitRestoreWidth !== null && typeof state.splitRestoreWidth !== 'number') return { ok: false, reason: 'corrupt' };
  return {
    ok: true,
    state: {
      leftOpen: state.leftOpen,
      leftWidth: bounded(state.leftWidth, bounds.leftMinWidth, bounds.leftMaxWidth),
      rightOpen: state.rightOpen,
      rightWidth: bounded(state.rightWidth, bounds.rightMinWidth, bounds.rightMaxWidth),
      activeTabId: state.activeTabId,
      secondaryActiveTabId: state.secondaryActiveTabId,
      split: state.split,
      splitRatio: ratio(state.splitRatio, bounds),
      splitRestoreWidth: state.splitRestoreWidth === null ? null : bounded(state.splitRestoreWidth, bounds.rightMinWidth, bounds.rightMaxWidth),
      fullscreen: state.fullscreen,
    },
  };
}

export function layoutRecord(state: StoredLayoutState): { version: typeof LAYOUT_RECORD_VERSION; state: StoredLayoutState } {
  return { version: LAYOUT_RECORD_VERSION, state };
}

/**
 * Lenient reader for the legacy localStorage v2 shape (flat object, fields may be
 * absent). Returns null when the legacy value is unusable; callers keep the legacy
 * key untouched in that case so protected data is never overwritten.
 */
export function normalizeLegacyLayout(raw: unknown, bounds: LayoutBounds = CALENDAR_LAYOUT_BOUNDS): StoredLayoutState | null {
  if (!isRecord(raw)) return null;
  const bool = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;
  const num = (value: unknown, min: number, max: number, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? bounded(value, min, max) : fallback;
  const tab = (value: unknown) => typeof value === 'string' || value === null ? value as string | null : null;
  return {
    leftOpen: bool(raw.leftOpen, false),
    leftWidth: num(raw.leftWidth, bounds.leftMinWidth, bounds.leftMaxWidth, 240),
    rightOpen: bool(raw.rightOpen, false),
    rightWidth: num(raw.rightWidth, bounds.rightMinWidth, bounds.rightMaxWidth, 340),
    activeTabId: tab(raw.activeTabId),
    secondaryActiveTabId: tab(raw.secondaryActiveTabId),
    split: bool(raw.split, false),
    splitRatio: typeof raw.splitRatio === 'number' && Number.isFinite(raw.splitRatio) ? ratio(raw.splitRatio, bounds) : 0.5,
    splitRestoreWidth: typeof raw.splitRestoreWidth === 'number' && Number.isFinite(raw.splitRestoreWidth)
      ? bounded(raw.splitRestoreWidth, bounds.rightMinWidth, bounds.rightMaxWidth) : null,
    fullscreen: bool(raw.fullscreen, false),
  };
}
