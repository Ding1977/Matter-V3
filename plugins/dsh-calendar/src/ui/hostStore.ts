import { createWelcomeStore, parseStore, parseStoreValue, sortEvents, type EventStoreV1, type WelcomeCopy } from '../domain/eventStore';
import {
  LAYOUT_STORAGE_KEY, normalizeLegacyLayout, parseLayoutRecord, type StoredLayoutState,
} from '../domain/layoutStore';
import {
  STORE_CHANNEL, STORE_ENDPOINT,
  type StoreRequest, type StoreResponse,
} from '../domain/storageProtocol';
import { EVENT_STORE_KEY } from '../domain/types';
import type { CalendarRepositoryLike, CalendarSaveResult } from './calendarController';
import type { RepositoryLoad } from '../domain/eventStore';

export type HostStoreRpc = (payload: StoreRequest, signal?: AbortSignal) => Promise<unknown>;

/** Read the official connection handle structurally; no host package enters the browser bundle. */
export function connectionStoreRpc(connection: unknown): HostStoreRpc | null {
  if (typeof connection !== 'object' || connection === null) return null;
  const rpc = (connection as { rpc?: unknown }).rpc;
  if (typeof rpc !== 'object' || rpc === null) return null;
  const call = (rpc as { call?: unknown }).call;
  if (typeof call !== 'function') return null;
  return (payload: StoreRequest, signal?: AbortSignal) =>
    (call as (channel: string, endpoint: string, payload: StoreRequest, signal?: AbortSignal) => Promise<unknown>)
      .call(rpc, STORE_CHANNEL, STORE_ENDPOINT, payload, signal);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Decode the Host envelope without trusting any message text; unknown shapes return null. */
export function decodeStoreResponse(value: unknown): StoreResponse | null {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return null;
  if (value.ok) {
    if (!isRecord(value.value)) return null;
    const kind = value.value.kind;
    if (kind === 'saved') return value as unknown as StoreResponse;
    if (kind === 'events' && isRecord(value.value.result) && typeof value.value.result.status === 'string') return value as unknown as StoreResponse;
    if (kind === 'layout' && isRecord(value.value.result) && typeof value.value.result.status === 'string') return value as unknown as StoreResponse;
    return null;
  }
  const error = value.error;
  if (!isRecord(error) || typeof error.code !== 'string' || typeof error.message !== 'string' || !isRecord(error.details)) return null;
  return value as unknown as StoreResponse;
}

const DEFAULT_STORE_TIMEOUT_MS = 8_000;

async function callWithTimeout<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => { controller.abort(); }, timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

export interface LegacyStorage {
  getItem(key: string): string | null;
  removeItem(key: string): void;
}

/** Only used to read and retire pre-Host localStorage data during one-time migration. */
export function browserLegacyStorage(): LegacyStorage | null {
  try {
    const store = (globalThis as { localStorage?: Storage }).localStorage;
    if (store === undefined || typeof store.getItem !== 'function' || typeof store.removeItem !== 'function') return null;
    return store;
  } catch {
    return null;
  }
}

function readLegacyEvents(legacy: LegacyStorage | null): { kind: 'none' } | { kind: 'store'; store: EventStoreV1 } | { kind: 'failure'; reason: 'corrupt' | 'unsupported' } {
  if (legacy === null) return { kind: 'none' };
  let raw: string | null;
  try {
    raw = legacy.getItem(EVENT_STORE_KEY);
  } catch {
    return { kind: 'none' };
  }
  if (raw === null) return { kind: 'none' };
  const parsed = parseStore(raw);
  if (!parsed.ok) return { kind: 'failure', reason: parsed.reason };
  if (parsed.value === null) return { kind: 'none' };
  return { kind: 'store', store: parsed.value };
}

function retireLegacyKey(legacy: LegacyStorage | null, key: string): void {
  if (legacy === null) return;
  try { legacy.removeItem(key); } catch { /* Migration succeeded; the old copy is harmless. */ }
}

/**
 * Host-storage repository. All reads and writes travel through the owner-only
 * Connection RPC; localStorage is only read once to migrate legacy data and is
 * never written by the plugin.
 */
export class RemoteCalendarRepository implements CalendarRepositoryLike {
  private readonly timeoutMs: number;
  private readonly clock: () => Date;
  private readonly welcomeCopy?: WelcomeCopy;
  private readonly legacy: LegacyStorage | null;

  constructor(
    private readonly rpc: () => HostStoreRpc | null,
    options: { legacy?: LegacyStorage | null; clock?: () => Date; welcome?: WelcomeCopy; timeoutMs?: number } = {},
  ) {
    this.legacy = options.legacy === undefined ? browserLegacyStorage() : options.legacy;
    this.clock = options.clock ?? (() => new Date());
    this.welcomeCopy = options.welcome;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_STORE_TIMEOUT_MS;
  }

  private async call(request: StoreRequest, timeoutMs: number): Promise<StoreResponse | null> {
    const call = this.rpc();
    if (call === null) return null;
    try {
      return decodeStoreResponse(await callWithTimeout((signal) => call(request, signal), timeoutMs));
    } catch {
      return null;
    }
  }

  async load(): Promise<RepositoryLoad> {
    const call = this.rpc();
    if (call === null) return { ok: false, reason: 'unavailable' };
    const response = await this.call({ op: 'loadEvents' }, this.timeoutMs);
    if (response === null) return { ok: false, reason: 'unavailable' };
    if (!response.ok) {
      return { ok: false, reason: response.error.code === 'store/forbidden' || response.error.code === 'store/unavailable' ? 'unavailable' : 'unavailable' };
    }
    if (response.value.kind !== 'events') return { ok: false, reason: 'unavailable' };
    const result = response.value.result;
    if (result.status === 'corrupt') return { ok: false, reason: 'corrupt' };
    if (result.status === 'unsupported') return { ok: false, reason: 'unsupported' };
    if (result.status === 'ok') {
      const parsed = parseStoreValue(result.store);
      if (!parsed.ok) return { ok: false, reason: parsed.reason };
      if (parsed.value === null) return { ok: false, reason: 'unavailable' };
      return { ok: true, store: parsed.value, seededNow: false, persistent: true };
    }
    // Host record missing: one-time legacy localStorage migration, then first-run samples.
    const legacy = readLegacyEvents(this.legacy);
    if (legacy.kind === 'failure') return { ok: false, reason: legacy.reason };
    if (legacy.kind === 'store') {
      const saved = await this.save(legacy.store);
      if (saved.ok) retireLegacyKey(this.legacy, EVENT_STORE_KEY);
      return { ok: true, store: legacy.store, seededNow: false, persistent: saved.ok };
    }
    if (this.welcomeCopy === undefined) return { ok: false, reason: 'unavailable' };
    const welcome = createWelcomeStore(this.clock(), this.welcomeCopy);
    const saved = await this.save(welcome);
    return { ok: true, store: welcome, seededNow: true, persistent: saved.ok };
  }

  async save(store: EventStoreV1): Promise<CalendarSaveResult> {
    let plain: EventStoreV1;
    try {
      plain = JSON.parse(JSON.stringify({ version: 1, seeded: true, events: sortEvents(store.events) })) as EventStoreV1;
    } catch {
      return { ok: false, reason: 'storage' };
    }
    const response = await this.call({ op: 'saveEvents', store: plain }, this.timeoutMs);
    if (response !== null && response.ok && response.value.kind === 'saved') return { ok: true };
    return { ok: false, reason: 'storage' };
  }
}

export type LayoutIssue = 'corrupt' | 'unsupported' | 'unavailable' | null;
export interface HostLayoutLoad {
  readonly state: StoredLayoutState | null;
  readonly issue: LayoutIssue;
}

/** Load the layout preference from Host storage; legacy localStorage v2 is migrated once. */
export async function loadHostLayout(
  rpc: () => HostStoreRpc | null,
  legacy: LegacyStorage | null = browserLegacyStorage(),
  timeoutMs = DEFAULT_STORE_TIMEOUT_MS,
): Promise<HostLayoutLoad> {
  const call = rpc();
  if (call === null) return { state: null, issue: 'unavailable' };
  let response: StoreResponse | null;
  try {
    response = decodeStoreResponse(await callWithTimeout((signal) => call({ op: 'loadLayout' }, signal), timeoutMs));
  } catch {
    response = null;
  }
  if (response === null || !response.ok) return { state: null, issue: 'unavailable' };
  if (response.value.kind !== 'layout') return { state: null, issue: 'unavailable' };
  const result = response.value.result;
  if (result.status === 'corrupt') return { state: null, issue: 'corrupt' };
  if (result.status === 'unsupported') return { state: null, issue: 'unsupported' };
  if (result.status === 'ok') {
    const parsed = parseLayoutRecord({ version: 1, state: result.state });
    if (!parsed.ok) return { state: null, issue: parsed.reason };
    return { state: parsed.state, issue: null };
  }
  if (legacy === null) return { state: null, issue: null };
  let raw: string | null;
  try { raw = legacy.getItem(LAYOUT_STORAGE_KEY); } catch { raw = null; }
  if (raw === null) return { state: null, issue: null };
  let candidate: unknown;
  try { candidate = JSON.parse(raw); } catch { return { state: null, issue: 'corrupt' }; }
  const normalized = normalizeLegacyLayout(candidate);
  if (normalized === null) return { state: null, issue: 'corrupt' };
  if (await saveHostLayout(rpc, normalized, timeoutMs)) retireLegacyKey(legacy, LAYOUT_STORAGE_KEY);
  return { state: normalized, issue: null };
}

export async function saveHostLayout(
  rpc: () => HostStoreRpc | null,
  state: StoredLayoutState,
  timeoutMs = DEFAULT_STORE_TIMEOUT_MS,
): Promise<boolean> {
  const call = rpc();
  if (call === null) return false;
  try {
    const response = decodeStoreResponse(await callWithTimeout((signal) => call({ op: 'saveLayout', layout: state }, signal), timeoutMs));
    return response !== null && response.ok && response.value.kind === 'saved';
  } catch {
    return false;
  }
}
