import { parseStoreValue } from '../domain/eventStore.js';
import { CALENDAR_LAYOUT_BOUNDS, layoutRecord, parseLayoutRecord } from '../domain/layoutStore.js';
import {
  STORE_CHANNEL, parseStoreRequest, storeError, type EventsLoad, type LayoutLoad, type StoreRequest, type StoreValue,
} from '../domain/storageProtocol.js';
import type { RpcPeerLike } from '../native/bridge.js';
import { isOwnerPeer } from '../native/bridge.js';

/** Minimal structural contracts for the Host storage-domain service (no private DSH import). */
interface DomainTable {
  get(key: string): unknown;
  put(key: string, value: unknown): Promise<void>;
}
interface DomainHandle {
  table(name: string): DomainTable;
  close(): Promise<void>;
}
interface StorageDomainService {
  open(spec: unknown): Promise<DomainHandle>;
}

const DOMAIN_NAME = 'dsh_calendar';
const TABLE = 'records';
const EVENTS_KEY = 'events';
const LAYOUT_KEY = 'layout';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

// The domain boundary rejects anything that is not a plain JSON object; version,
// corruption and layout rules are enforced by the shared versioned readers below,
// so malformed user data stays readable and protected instead of blocking the domain.
const recordSchema = {
  parse(value: unknown): unknown {
    if (!isPlainRecord(value)) throw new Error('Calendar record must be a plain object');
    return value;
  },
};

const domainSpec = {
  name: DOMAIN_NAME,
  version: 1,
  tables: { [TABLE]: { valueSchema: recordSchema } },
};

type OpenFailure = { readonly failure: 'unsupported' | 'corrupt' | 'unavailable' };

export class HostCalendarStore {
  private closing = false;
  private domain: DomainHandle | null = null;
  private readonly opening: Promise<OpenFailure | null>;
  private readonly recordLimit: number;

  constructor(storageDomain: StorageDomainService, recordLimit: number) {
    this.recordLimit = recordLimit;
    this.opening = storageDomain.open(domainSpec).then(
      (handle) => {
        if (this.closing) { void handle.close(); return { failure: 'unavailable' as const }; }
        this.domain = handle;
        return null;
      },
      (error: unknown) => {
        const code = typeof error === 'object' && error !== null && 'code' in error ? String((error as { code?: unknown }).code) : '';
        if (code === 'version-mismatch') return { failure: 'unsupported' as const };
        if (code === 'malformed-medium') return { failure: 'corrupt' as const };
        return { failure: 'unavailable' as const };
      },
    );
  }

  close(): void {
    this.closing = true;
    const open = this.domain;
    this.domain = null;
    if (open !== null) void open.close();
  }

  private async ready(): Promise<DomainHandle | OpenFailure> {
    const failure = await this.opening;
    if (failure !== null) return failure;
    if (this.closing || this.domain === null) return { failure: 'unavailable' };
    return this.domain;
  }

  private sizeOk(value: unknown): boolean {
    try { return JSON.stringify(value).length <= this.recordLimit; } catch { return false; }
  }

  async handle(request: StoreRequest): Promise<ReturnType<typeof storeError> | { ok: true; value: StoreValue }> {
    const handle = await this.ready();
    if (!('table' in handle)) {
      if (request.op === 'loadEvents') {
        if (handle.failure === 'unavailable') return storeError('store/unavailable', 'Calendar host storage is unavailable');
        const result: EventsLoad = { status: handle.failure };
        return { ok: true, value: { kind: 'events', result } };
      }
      if (request.op === 'loadLayout') {
        if (handle.failure === 'unavailable') return storeError('store/unavailable', 'Calendar host storage is unavailable');
        const result: LayoutLoad = { status: handle.failure };
        return { ok: true, value: { kind: 'layout', result } };
      }
      return storeError('store/unavailable', 'Calendar host storage is unavailable');
    }
    const table = handle.table(TABLE);
    if (request.op === 'loadEvents') {
      const raw = table.get(EVENTS_KEY);
      if (raw === undefined) return { ok: true, value: { kind: 'events', result: { status: 'missing' } } };
      const parsed = parseStoreValue(raw);
      if (!parsed.ok) return { ok: true, value: { kind: 'events', result: { status: parsed.reason } } };
      if (parsed.value === null) return { ok: true, value: { kind: 'events', result: { status: 'missing' } } };
      return { ok: true, value: { kind: 'events', result: { status: 'ok', store: parsed.value } } };
    }
    if (request.op === 'saveEvents') {
      if (!this.sizeOk(request.store)) return storeError('store/invalid', 'Calendar events exceed the storage limit');
      const parsed = parseStoreValue(request.store);
      if (!parsed.ok || parsed.value === null) return storeError('store/invalid', 'Calendar events failed validation');
      try {
        await table.put(EVENTS_KEY, parsed.value);
        return { ok: true, value: { kind: 'saved' } };
      } catch {
        return storeError('store/write-failed', 'Calendar events could not be written to host storage');
      }
    }
    if (request.op === 'loadLayout') {
      const raw = table.get(LAYOUT_KEY);
      if (raw === undefined) return { ok: true, value: { kind: 'layout', result: { status: 'missing' } } };
      const parsed = parseLayoutRecord(raw, CALENDAR_LAYOUT_BOUNDS);
      if (!parsed.ok) return { ok: true, value: { kind: 'layout', result: { status: parsed.reason } } };
      if (parsed.state === null) return { ok: true, value: { kind: 'layout', result: { status: 'missing' } } };
      return { ok: true, value: { kind: 'layout', result: { status: 'ok', state: parsed.state } } };
    }
    if (!this.sizeOk(request.layout)) return storeError('store/invalid', 'Layout preference exceeds the storage limit');
    const parsed = parseLayoutRecord({ version: 1, state: request.layout }, CALENDAR_LAYOUT_BOUNDS);
    if (!parsed.ok || parsed.state === null) return storeError('store/invalid', 'Layout preference failed validation');
    try {
      await table.put(LAYOUT_KEY, layoutRecord(parsed.state));
      return { ok: true, value: { kind: 'saved' } };
    } catch {
      return storeError('store/write-failed', 'Layout preference could not be written to host storage');
    }
  }
}

export function storeRpcHandler(store: HostCalendarStore) {
  return async (endpoint: string, payload: unknown, _signal: AbortSignal, peer?: RpcPeerLike | null) => {
    if (!isOwnerPeer(peer)) return storeError('store/forbidden', 'Calendar storage requires owner access');
    if (endpoint !== 'store') return storeError('store/invalid', 'Unknown calendar storage endpoint');
    const request = parseStoreRequest(payload);
    if (request === null) return storeError('store/invalid', 'Calendar storage request is invalid');
    try {
      return await store.handle(request);
    } catch {
      return storeError('store/unavailable', 'Calendar host storage is unavailable');
    }
  };
}

export interface StoreScopeLike {
  connection: { rpc: { handle(channel: string, handler: ReturnType<typeof storeRpcHandler>): () => Promise<void> } };
  storageDomain: StorageDomainService;
  effect(fn: () => (() => void) | void, label?: string): void;
}

/**
 * Optional Host attachment: opens the `dsh-calendar` storage domain and serves the
 * owner-only storage RPC. Absent storageDomain simply leaves the RPC unregistered.
 */
export function attachCalendarStore(scope: StoreScopeLike, recordLimit: number): void {
  const store = new HostCalendarStore(scope.storageDomain, recordLimit);
  scope.connection.rpc.handle(STORE_CHANNEL, storeRpcHandler(store));
  scope.effect(() => () => { store.close(); }, 'dsh-calendar: storage domain');
}
