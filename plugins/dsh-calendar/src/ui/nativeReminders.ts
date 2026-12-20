import {
  parseRemindersResult, type NativeReminder, type NativeRemindersResult, type NativeRequest,
} from '../native/protocol';
import { decodeNative, nativeFailureKey, type NativeRpc } from './nativeCalendar';

export const REMINDER_STATUS_FILTERS = ['all', 'open', 'completed'] as const;
export type ReminderStatusFilter = typeof REMINDER_STATUS_FILTERS[number];
export type ReminderFilter = {
  /** null shows every returned list; otherwise this must be an id in the current snapshot. */
  listId: string | null;
  /** `completed` follows the system-reported boolean; it is not an interpretation of due dates. */
  status: ReminderStatusFilter;
};
export type NativeRemindersState = {
  phase: 'idle' | 'loading' | 'ready' | 'failed';
  reading: boolean;
  /** True without a confirmed, complete snapshot. Retained records are explicitly unconfirmed. */
  stale: boolean;
  failure: string | null;
  /** The last accepted reply; retained only as stale on a failed refresh. Errors never populate it. */
  snapshot: NativeRemindersResult | null;
  /** In-memory view selection only; it does not select what the native request reads. */
  filter: ReminderFilter;
};

/** The generic calendar messages name calendars; these keys keep reminder failures accurate. */
export function reminderFailureKey(code: string): string {
  // The browser decoder reports malformed envelopes with its own unprefixed sentinel.
  if (code === 'invalid-response') return 'native.reminderInvalid';
  const key = nativeFailureKey(code);
  if (key === 'native.timeout') return 'native.reminderTimeout';
  if (key === 'native.unavailable') return 'native.reminderUnavailable';
  if (key === 'native.invalid') return 'native.reminderInvalid';
  if (key === 'native.notFound') return 'native.failed';
  return key;
}

/** Filters apply only to the accepted snapshot in the order returned by the wire. */
export function filterNativeReminders(snapshot: NativeRemindersResult, filter: ReminderFilter): NativeReminder[] {
  if (filter.listId !== null && !snapshot.lists.some(list => list.id === filter.listId)) return [];
  return snapshot.reminders.filter(reminder => (filter.listId === null || reminder.listId === filter.listId) &&
    (filter.status === 'all' || (filter.status === 'completed') === reminder.completed));
}

type Listener = () => void;
const ALL: ReminderFilter = { listId: null, status: 'all' };

/**
 * Explicit, read-only reminder reads. Filtering is local to the accepted snapshot and never requests a write.
 * Cancelling stops this client from waiting; an AppleEvent already started may still finish in its runner.
 */
export class NativeRemindersController {
  private state: NativeRemindersState = {
    phase: 'idle', reading: false, stale: true, failure: null, snapshot: null, filter: ALL,
  };
  private readonly listeners = new Set<Listener>();
  private generation = 0;
  private abort: AbortController | null = null;
  private disposed = false;

  constructor(private readonly call: NativeRpc) {}
  subscribe = (listener: Listener): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = (): NativeRemindersState => this.state;
  private update(patch: Partial<NativeRemindersState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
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
  private async request(signal: AbortSignal): Promise<{ ok: true; value: unknown } | { ok: false; code: string }> {
    try {
      const response = decodeNative(await this.call({ action: 'reminders' } satisfies NativeRequest, signal));
      if (response.ok) {
        if (signal.aborted) return { ok: false, code: 'native/cancelled' };
        // The decoder keeps the envelope, not its outcome, as its discriminant. Malformed success replies are invalid data.
        return { ok: true, value: response.value };
      }
      return { ok: false, code: signal.aborted ? 'native/cancelled' : response.code };
    } catch {
      return { ok: false, code: signal.aborted ? 'native/cancelled' : 'native/transport-failed' };
    }
  }

  /** Only an explicit call reads reminders. A second call supersedes and aborts the first. */
  async load(): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.generation;
    const control = this.begin();
    this.update({
      phase: this.state.snapshot ? 'ready' : 'loading', reading: true, stale: true, failure: null,
    });
    const response = await this.request(control.signal);
    if (!this.owns(generation, control)) return;
    if (!response.ok) {
      this.fail(response.code);
      return;
    }
    let snapshot: NativeRemindersResult;
    try {
      snapshot = parseRemindersResult(response.value);
    } catch {
      // Parser and bridge messages can contain native data; only our known failure key leaves this boundary.
      this.fail('native/invalid-response');
      return;
    }
    const listId = this.state.filter.listId;
    // A list absent from the new reply cannot remain selected, even in a snapshot with other results.
    const filter = listId !== null && !snapshot.lists.some(list => list.id === listId)
      ? { ...this.state.filter, listId: null } : this.state.filter;
    this.update({ phase: 'ready', reading: false, stale: false, failure: null, snapshot, filter });
  }
  private fail(code: string): void {
    if (this.disposed) return;
    // Retain only a previously accepted snapshot, and only as unconfirmed. A first failure leaves no data.
    this.update({
      phase: this.state.snapshot ? 'ready' : 'failed', reading: false, stale: true, failure: reminderFailureKey(code),
    });
  }
  retry(): void { void this.load(); }
  /** Stop waiting for this attempt; a previously accepted snapshot stays visible as unconfirmed. */
  cancel(): void {
    if (this.disposed || !this.state.reading) return;
    ++this.generation;
    this.abort?.abort();
    this.abort = null;
    this.update({
      phase: this.state.snapshot ? 'ready' : 'failed', reading: false, stale: true, failure: reminderFailureKey('native/cancelled'),
    });
  }
  setListFilter(listId: string | null): void {
    if (this.disposed) return;
    const snapshot = this.state.snapshot;
    if (listId !== null && (!snapshot || !snapshot.lists.some(list => list.id === listId))) return;
    if (this.state.filter.listId === listId) return;
    this.update({ filter: { ...this.state.filter, listId } });
  }
  setStatusFilter(status: ReminderStatusFilter): void {
    if (this.disposed || !REMINDER_STATUS_FILTERS.includes(status) || this.state.filter.status === status) return;
    this.update({ filter: { ...this.state.filter, status } });
  }
  clearFilters(): void {
    if (this.disposed || (this.state.filter.listId === null && this.state.filter.status === 'all')) return;
    this.update({ filter: ALL });
  }
  dispose(): void {
    this.disposed = true;
    ++this.generation;
    this.abort?.abort();
    this.abort = null;
    this.listeners.clear();
  }
}
