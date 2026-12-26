import type { Translate } from './copy';
import {
  isRecord, parseEventsResult, type NativeCalendar, type NativeEvent, type NativeEventsResult, type NativeRequest, type NativeResponse,
} from '../native/protocol';

export type NativeRpc = (payload: NativeRequest, signal: AbortSignal) => Promise<unknown>;

export type NativeCalendarState = {
  phase: 'loading' | 'ready' | 'failed';
  calendars: readonly NativeCalendar[];
  selected: string | null;
  events: readonly NativeEvent[];
  reading: boolean;
  /** True without a confirmed complete snapshot for `selected`; retained data is unconfirmed. */
  stale: boolean;
  /** A metadata-only selection was not searched. It is never an empty-calendar confirmation. */
  unsearched: boolean;
  failure: string | null;
  partial: NativeEventsResult | null;
};

type Listener = () => void;

/** Parse only the bounded wire contract; a rejected native read never becomes an empty success. */
export function decodeNative(value: unknown): { ok: true; value: unknown } | { ok: false; code: string } {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return { ok: false, code: 'invalid-response' };
  if (value.ok) return Object.prototype.hasOwnProperty.call(value, 'value') ? { ok: true, value: value.value } : { ok: false, code: 'invalid-response' };
  const error = value.error;
  if (!isRecord(error) || typeof error.code !== 'string' || typeof error.message !== 'string' || !isRecord(error.details)) return { ok: false, code: 'invalid-response' };
  return { ok: false, code: error.code };
}

/**
 * Stable, host-localizable key for a bridge failure. Only known codes are kept;
 * arbitrary text from a transport or error message never becomes a UI key.
 */
export type NativeFailureReason = `native.${'cancelled' | 'timeout' | 'permission' | 'notFound' | 'unavailable' | 'invalid' | 'transport' | 'failed'}`;
export function nativeFailureKey(code: string): NativeFailureReason {
  if (code === 'native/cancelled') return 'native.cancelled';
  if (code === 'native/timeout') return 'native.timeout';
  if (code === 'native/permission-denied') return 'native.permission';
  if (code === 'native/not-found') return 'native.notFound';
  if (code === 'native/unsupported-platform' || code === 'native/runner-missing') return 'native.unavailable';
  if (code === 'native/forbidden') return 'native.permission';
  if (code === 'native/invalid-response' || code === 'native/unavailable') return 'native.invalid';
  if (code === 'native/transport-failed') return 'native.transport';
  return 'native.failed';
}

/** A read with omitted or unusable records confirms only its listed events, never an empty calendar. */
export function isConfirmedNativeRead(state: NativeCalendarState): boolean {
  return !state.reading && !state.stale && !state.unsearched && state.selected !== null &&
    state.partial?.scope === 'calendar' && state.partial.calendars.length === 1 &&
    state.partial.calendars[0]!.id === state.selected && state.partial.calendars[0]!.writable &&
    state.partial.events.length === state.events.length && state.partial.recurringCount === 0 &&
    state.partial.invalidCount === 0 && state.partial.truncatedCount === 0;
}

/** Native reads do not write. Cancelling only stops this client from waiting, not an in-flight AppleEvent. */
export class NativeCalendarController {
  private state: NativeCalendarState = {
    phase: 'loading', calendars: [], selected: null, events: [], reading: false, stale: true, unsearched: false, failure: null, partial: null,
  };
  private readonly listeners = new Set<Listener>();
  private generation = 0;
  private abort: AbortController | null = null;
  private disposed = false;

  /** The translator is read only when displaying a failure, so host locale changes affect retained errors too. */
  constructor(private readonly call: NativeRpc, private readonly t: Translate) {}
  subscribe = (listener: Listener): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = (): NativeCalendarState => this.state;
  private update(patch: Partial<NativeCalendarState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private async request(payload: NativeRequest, signal: AbortSignal): Promise<NativeResponse<unknown>> {
    try {
      const response = decodeNative(await this.call(payload, signal));
      if (response.ok) return response;
      // A late native envelope must not replace a cancellation the caller already observed.
      if (signal.aborted) return { ok: false, error: { code: 'native/cancelled', message: '', details: {} } };
      return { ok: false, error: { code: response.code, message: '', details: {} } };
    } catch (error) {
      if (signal.aborted) return { ok: false, error: { code: 'native/cancelled', message: '', details: {} } };
      return { ok: false, error: { code: 'native/transport-failed', message: '', details: {} } };
    }
  }
  private begin(): AbortController {
    this.abort?.abort();
    const control = new AbortController();
    this.abort = control;
    return control;
  }
  private owns(generation: number, control: AbortController): boolean {
    return !this.disposed && generation === this.generation && this.abort === control && !control.signal.aborted;
  }

  async load(): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.generation;
    const control = this.begin();
    // Any snapshot kept on screen during a metadata refresh is now unconfirmed. An
    // earlier metadata-only selection remains unsearched until a full read succeeds.
    this.update({ phase: this.state.calendars.length ? 'ready' : 'loading', reading: true, failure: null, stale: true });
    const response = await this.request({ action: 'calendars' }, control.signal);
    if (!this.owns(generation, control)) return;
    if (!response.ok) { this.update({ phase: this.state.calendars.length ? 'ready' : 'failed', reading: false, failure: nativeFailureKey(response.error.code) }); return; }
    try {
      const result = parseEventsResult(response.value);
      if (result.scope !== 'metadata') throw new Error('Unexpected event metadata');
      this.update({ phase: 'ready', calendars: result.calendars, selected: null, events: [], reading: false, stale: true, unsearched: false, failure: null, partial: null });
    } catch {
      if (this.owns(generation, control)) this.update({ phase: this.state.calendars.length ? 'ready' : 'failed', reading: false, failure: nativeFailureKey('native/invalid-response') });
    }
  }

  async select(id: string): Promise<void> {
    const index = this.state.calendars.findIndex(calendar => calendar.id === id);
    if (this.disposed || index < 0) return;
    const previous = this.state;
    const generation = ++this.generation;
    const control = this.begin();
    const sameCalendar = previous.selected === id;
    // Never relabel another calendar's events as belonging to the newly selected one.
    this.update(sameCalendar
      ? { selected: id, reading: true, failure: null, stale: true }
      : { selected: id, reading: true, failure: null, stale: true, unsearched: false, events: [], partial: null });
    const response = await this.request({ action: 'events', calendarIndex: index + 1 }, control.signal);
    if (!this.owns(generation, control)) return;
    try {
      if (!response.ok) throw { nativeCode: response.error.code };
      const result = parseEventsResult(response.value);
      if (result.scope !== 'calendar' || result.events.some(event => event.calendarIndex !== index + 1) ||
        // The native script returns metadata for the requested calendar only;
        // its identity must still match the metadata that offered the selection.
        result.calendars.length !== 1 || result.calendars[0]!.id !== previous.calendars[index]!.id ||
        result.calendars[0]!.title !== previous.calendars[index]!.title || result.calendars[0]!.writable !== previous.calendars[index]!.writable) {
        throw { nativeCode: 'native/invalid-response' };
      }
      // Metadata-only read-only selections do not scan events, and their zero counters
      // are not an empty result. Retain only same-calendar unconfirmed data and say so.
      const unsearched = result.calendars[0]!.writable === false;
      this.update(unsearched
        ? { reading: false, stale: true, unsearched: true, events: sameCalendar ? previous.events : [], partial: sameCalendar ? previous.partial : null }
        : { reading: false, stale: false, unsearched: false, events: result.events, partial: result });
    } catch (error) {
      const code = isRecord(error) && typeof error.nativeCode === 'string' ? error.nativeCode : 'native/invalid-response';
      // Keep only the previously requested snapshot, now explicitly unconfirmed. A new
      // selection has no snapshot and never turns a failed read into an empty success.
      this.update({
        events: sameCalendar ? previous.events : [], partial: sameCalendar ? previous.partial : null,
        reading: false, stale: true, unsearched: sameCalendar && previous.unsearched, failure: nativeFailureKey(code),
      });
    }
  }
  retry(): void {
    if (this.state.calendars.length === 0) { void this.load(); return; }
    if (this.state.selected) void this.select(this.state.selected);
    else void this.load();
  }
  cancel(): void {
    if (!this.state.reading) return;
    ++this.generation;
    this.abort?.abort();
    this.abort = null;
    // Cancelling invalidates this attempt. Empty data is still unconfirmed, and a
    // metadata-only selection remains unsearched rather than becoming a failure alone.
    this.update({ reading: false, stale: true, failure: nativeFailureKey('native/cancelled') });
  }
  dispose(): void {
    this.disposed = true;
    ++this.generation;
    this.abort?.abort();
    this.abort = null;
    this.listeners.clear();
  }
}
