import type { EventStoreV1 } from './eventStore';
import type { StoredLayoutState } from './layoutStore';

/** Generic Connection channel and endpoint for the plugin's own Host-storage bridge. */
export const STORE_CHANNEL = '/dsh-calendar-store';
export const STORE_ENDPOINT = 'store';

export type EventsLoad =
  | { status: 'missing' }
  | { status: 'ok'; store: EventStoreV1 }
  | { status: 'corrupt' }
  | { status: 'unsupported' };

export type LayoutLoad =
  | { status: 'missing' }
  | { status: 'ok'; state: StoredLayoutState }
  | { status: 'corrupt' }
  | { status: 'unsupported' };

export type StoreRequest =
  | { op: 'loadEvents' }
  | { op: 'saveEvents'; store: EventStoreV1 }
  | { op: 'loadLayout' }
  | { op: 'saveLayout'; layout: StoredLayoutState };

export type StoreValue =
  | { kind: 'events'; result: EventsLoad }
  | { kind: 'layout'; result: LayoutLoad }
  | { kind: 'saved' };

export type StoreResponse =
  | { ok: true; value: StoreValue }
  | { ok: false; error: { code: string; message: string; details: object } };

export const STORE_ERROR_CODES = ['store/forbidden', 'store/invalid', 'store/write-failed', 'store/unavailable'] as const;

export function storeError(code: (typeof STORE_ERROR_CODES)[number], message: string): { ok: false; error: { code: string; message: string; details: Record<string, never> } } {
  return { ok: false, error: { code, message, details: {} } };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse an untrusted request at the Host boundary before touching the domain. */
export function parseStoreRequest(value: unknown): StoreRequest | null {
  if (!isObject(value) || typeof value.op !== 'string') return null;
  if (value.op === 'loadEvents' || value.op === 'loadLayout') {
    return Object.keys(value).length === 1 ? { op: value.op } : null;
  }
  if (value.op === 'saveEvents') {
    return Object.keys(value).every((key) => key === 'op' || key === 'store') && isObject(value.store) ? { op: 'saveEvents', store: value.store as unknown as EventStoreV1 } : null;
  }
  if (value.op === 'saveLayout') {
    return Object.keys(value).every((key) => key === 'op' || key === 'layout') && isObject(value.layout) ? { op: 'saveLayout', layout: value.layout as unknown as StoredLayoutState } : null;
  }
  return null;
}
