import { parseStoreValue, type EventStoreV1 } from '../../src/domain/eventStore';
import { CALENDAR_LAYOUT_BOUNDS, parseLayoutRecord, layoutRecord, type StoredLayoutState } from '../../src/domain/layoutStore';
import {
  STORE_CHANNEL, STORE_ENDPOINT, type StoreRequest, type StoreResponse, type StoreValue,
} from '../../src/domain/storageProtocol';

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** In-memory stand-in for the owner-only Host storage RPC. Test double only. */
export function createFakeHostStore() {
  let events: unknown = undefined;
  let layout: unknown = undefined;
  const requests: StoreRequest[] = [];

  async function respond(request: StoreRequest): Promise<StoreResponse> {
    requests.push(clone(request));
    let value: StoreValue;
    if (request.op === 'loadEvents') {
      if (events === undefined) value = { kind: 'events', result: { status: 'missing' } };
      else {
        const parsed = parseStoreValue(events);
        value = { kind: 'events', result: parsed.ok && parsed.value ? { status: 'ok', store: clone(parsed.value) } : { status: parsed.ok ? 'missing' : parsed.reason } };
      }
    } else if (request.op === 'saveEvents') {
      const parsed = parseStoreValue(request.store);
      if (!parsed.ok || parsed.value === null) return { ok: false, error: { code: 'store/invalid', message: 'invalid events', details: {} } };
      events = clone(parsed.value);
      value = { kind: 'saved' };
    } else if (request.op === 'loadLayout') {
      if (layout === undefined) value = { kind: 'layout', result: { status: 'missing' } };
      else {
        const parsed = parseLayoutRecord(layout, CALENDAR_LAYOUT_BOUNDS);
        value = { kind: 'layout', result: parsed.ok && parsed.state ? { status: 'ok', state: clone(parsed.state) } : { status: parsed.ok ? 'missing' : parsed.reason } };
      }
    } else {
      const parsed = parseLayoutRecord({ version: 1, state: request.layout }, CALENDAR_LAYOUT_BOUNDS);
      if (!parsed.ok || parsed.state === null) return { ok: false, error: { code: 'store/invalid', message: 'invalid layout', details: {} } };
      layout = layoutRecord(parsed.state);
      value = { kind: 'saved' };
    }
    return { ok: true, value };
  }

  return {
    /** Route the store channel here; native/other channels go to `delegate` when supplied. */
    route(delegate?: { rpc?: { call?: (...args: any[]) => unknown } }) {
      const handle = {
        rpc: {
          call(this: unknown, channel: string, endpoint: string, payload: unknown, signal?: AbortSignal): Promise<unknown> {
            if (channel === STORE_CHANNEL && endpoint === STORE_ENDPOINT) return respond(payload as StoreRequest);
            const original = delegate?.rpc;
            if (original && typeof original.call === 'function') {
              return Promise.resolve(original.call.call(original, channel, endpoint, payload, signal));
            }
            return Promise.reject(new Error(`Synthetic connection has no handler for ${channel}/${endpoint}`));
          },
        },
      };
      return handle;
    },
    get events(): EventStoreV1 | null { return events === undefined ? null : clone(events as EventStoreV1); },
    get layout(): StoredLayoutState | null {
      if (layout === undefined) return null;
      const parsed = parseLayoutRecord(layout, CALENDAR_LAYOUT_BOUNDS);
      return parsed.ok ? parsed.state : null;
    },
    setEventsRaw(value: unknown) { events = value; },
    setLayoutRaw(value: unknown) { layout = value; },
    requests,
  };
}
