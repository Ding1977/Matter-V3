import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { NATIVE_CHANNEL, NATIVE_ENDPOINT } from './protocol.js';
import {
  NativeBridgeError, invalidNativePayload, isRecord, parseEventsResult, parseRemindersResult, parseRequest,
  type NativeCalendar, type NativeEventsResult, type NativeReminder, type NativeRemindersResult, type NativeRequest,
} from './protocol.js';
import { EVENTS_SCRIPT, REMINDERS_SCRIPT } from './scripts.js';

const OSASCRIPT = '/usr/bin/osascript';
export const DEFAULT_READ_TIMEOUT_MS = 12_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 6 * 1024 * 1024;
export const DEFAULT_REMINDER_SPIN_MS = 9_000;

export type NativeCallOptions = { signal?: AbortSignal; timeoutMs?: number; maxOutputBytes?: number };
const MIN_READ_TIMEOUT_MS = 20;
const MAX_READ_TIMEOUT_MS = 120_000;

export interface NativeBridgeOptions {
  readonly readTimeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly reminderSpinMs?: number;
}

function readDeadline(options: NativeCallOptions, defaultTimeoutMs = DEFAULT_READ_TIMEOUT_MS): number {
  const requested = options.timeoutMs;
  // Only the transport's own short test deadlines may override the bounded default.
  // A request value cannot change it: only signal and timeoutMs are read by the runner.
  return typeof requested === 'number' && Number.isFinite(requested) && requested >= MIN_READ_TIMEOUT_MS && requested <= MAX_READ_TIMEOUT_MS
    ? requested : defaultTimeoutMs;
}

/** The environment osascript needs; unrelated secrets and variables are not inherited. */
export function minimalOsascriptEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' };
  for (const key of ['HOME', 'USER', 'LOGNAME', 'TMPDIR'] as const) {
    const value = source[key];
    if (typeof value === 'string' && value !== '') env[key] = value;
  }
  return env;
}

export type ScriptRunner = (script: string, args?: readonly string[], options?: NativeCallOptions) => Promise<string>;

type ExecFailure = Error & { code?: string | number; stderr?: string; killed?: boolean; signal?: NodeJS.Signals };

/**
 * Subprocess boundary. Every invocation has its own deadline and no data is sent to a network.
 * Tests inject a runner; production never writes real data from this read-only milestone.
 */
export function osascriptRunner(script: string, args: readonly string[] = [], options: NativeCallOptions = {}): Promise<string> {
  return assertNativePlatform().then(() => new Promise((resolve, reject) => {
    if (options.signal?.aborted) { reject(new NativeBridgeError('native/cancelled', 'Native read was cancelled')); return; }
    const deadline = readDeadline(options);
    let settled = false;
    const finish = (error: unknown, stdout = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
      if (error) reject(error);
      else resolve(stdout);
    };
    const child = execFile(OSASCRIPT, ['-l', 'JavaScript', '-e', script, '--', ...args], {
      timeout: deadline, killSignal: 'SIGTERM',
      maxBuffer: typeof options.maxOutputBytes === 'number' && options.maxOutputBytes > 0 ? options.maxOutputBytes : DEFAULT_MAX_OUTPUT_BYTES,
      encoding: 'utf8', windowsHide: true, env: minimalOsascriptEnv(),
    }, (error, stdout) => finish(error, stdout));
    const cancel = () => {
      if (settled) return;
      child.kill('SIGTERM');
      const aborted = new NativeBridgeError('native/cancelled', 'Native read was cancelled');
      finish(aborted);
      // Do not leave an uninterruptible helper behind if SIGTERM is ignored.
      const force = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 500);
      force.unref();
    };
    // `timer` only guards a runner that never reports its exit; execFile owns the normal deadline.
    const timer = setTimeout(() => finish(new NativeBridgeError('native/timeout', 'Native read timed out')), deadline + 1_000);
    timer.unref();
    options.signal?.addEventListener('abort', cancel, { once: true });
  }));
}

function classify(error: unknown): NativeBridgeError {
  if (error instanceof NativeBridgeError) return error;
  const e = error as ExecFailure;
  if (e?.code === 'ENOENT') return new NativeBridgeError('native/runner-missing', 'The macOS native reader is unavailable');
  if (e?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return new NativeBridgeError('native/unavailable', 'Native calendar output exceeds the read limit', { cause: error });
  if (e?.code === 'ABORT_ERR' || /^native\/cancelled$/.test(String((e as { code?: unknown })?.code ?? ''))) {
    return new NativeBridgeError('native/cancelled', 'Native read was cancelled');
  }
  if (e?.killed || e?.code === 'ETIMEDOUT') return new NativeBridgeError('native/timeout', 'Native read timed out');
  const detail = typeof e?.stderr === 'string' ? e.stderr : '';
  if (detail.includes('DSH_CALENDAR_NOT_FOUND')) return new NativeBridgeError('native/not-found', 'The selected calendar was not found');
  if (detail.includes('DSH_CALENDAR_INVALID_RESPONSE')) return new NativeBridgeError('native/invalid-response', 'Native calendar returned incomplete data');
  if (detail.includes('DSH_NATIVE_TIMEOUT')) return new NativeBridgeError('native/timeout', 'Native read timed out');
  if (detail.includes('DSH_NATIVE_PERMISSION_DENIED')) return new NativeBridgeError('native/permission-denied', 'macOS has not authorized this native read');
  // osascript exposes no structured permission error: recognize only the stable macOS denial diagnostics.
  if (/not authori[sz]ed|not permitted|not allowed|denied|权限|不允许|privilege/i.test(detail)) {
    return new NativeBridgeError('native/permission-denied', 'macOS has not authorized this native read');
  }
  return new NativeBridgeError('native/operation-failed', 'macOS could not complete the native read', { cause: error });
}

export class NativeBridge {
  private readonly runner: ScriptRunner;
  private readonly readTimeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly reminderSpinMs: number;

  constructor(runner?: ScriptRunner, options: NativeBridgeOptions = {}) {
    this.readTimeoutMs = options.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.reminderSpinMs = Math.min(options.reminderSpinMs ?? DEFAULT_REMINDER_SPIN_MS, Math.max(25, this.readTimeoutMs - 500));
    this.runner = runner ?? ((script, args, callOptions) => osascriptRunner(script, args, {
      ...callOptions,
      timeoutMs: callOptions?.timeoutMs ?? this.readTimeoutMs,
      maxOutputBytes: callOptions?.maxOutputBytes ?? this.maxOutputBytes,
    }));
  }

  private async run(script: string, args?: readonly string[], options: NativeCallOptions = {}): Promise<unknown> {
    let stdout: string;
    try {
      stdout = (await this.runner(script, args, options)).trim();
    } catch (error) { throw classify(error); }
    if (!stdout) throw new NativeBridgeError('native/invalid-response', 'Native calendar returned no data');
    try { return JSON.parse(stdout) as unknown; }
    catch (error) { throw new NativeBridgeError('native/invalid-response', 'Native calendar returned unreadable data', { cause: error }); }
  }

  /** Calendar metadata only. No event content is fetched on this path. */
  async readCalendars(options?: NativeCallOptions): Promise<NativeEventsResult> {
    const result = parseEventsResult(await this.run(EVENTS_SCRIPT, ['metadata'], options));
    if (result.scope !== 'metadata') throw new NativeBridgeError('native/invalid-response', 'Native calendar returned unrecognized metadata');
    return result;
  }

  /** One explicitly selected calendar; no implicit all-calendar scan or write-before-read. */
  async readEvents(calendarIndex: number, options?: NativeCallOptions): Promise<NativeEventsResult> {
    if (typeof calendarIndex !== 'number' || !Number.isSafeInteger(calendarIndex) || calendarIndex < 1) {
      throw new NativeBridgeError('native/invalid-payload', 'Calendar index is invalid');
    }
    const result = parseEventsResult(await this.run(EVENTS_SCRIPT, [String(calendarIndex)], options));
    if (result.scope !== 'calendar' || result.calendars.length !== 1 || result.calendars[0]!.id !== `native-calendar-${calendarIndex}` ||
      result.events.some(event => event.calendarIndex !== calendarIndex)) {
      throw new NativeBridgeError('native/invalid-response', 'Native events do not match the selected calendar');
    }
    return result;
  }

  async readReminders(options?: NativeCallOptions): Promise<NativeRemindersResult> {
    const deadline = readDeadline(options ?? {}, this.readTimeoutMs);
    const spin = Math.max(25, Math.min(this.reminderSpinMs, deadline - 500));
    return parseRemindersResult(await this.run(REMINDERS_SCRIPT, [String(spin)], options));
  }

  /**
   * EventKit changes require their own isolated verification. They are deliberately not
   * reachable from the renderer until identity and fresh-read checks have been exercised.
   */
  async completeReminder(_id: string, _completed: boolean): Promise<NativeReminder> {
    void _id; void _completed;
    throw new NativeBridgeError('native/write-disabled', 'Reminder writes are not enabled in this release');
  }

  async execute(request: NativeRequest, options?: NativeCallOptions): Promise<unknown> {
    try {
      if (request.action === 'calendars') return await this.readCalendars(options);
      if (request.action === 'events') return await this.readEvents(request.calendarIndex, options);
      if (request.action === 'reminders') return await this.readReminders(options);
      if (request.action === 'completeReminder') return await this.completeReminder(request.id, request.completed);
      if (request.action === 'createEvent' || request.action === 'updateEvent' || request.action === 'deleteEvent') {
        throw new NativeBridgeError('native/write-disabled', 'Native event writes are not enabled in this release');
      }
      return invalidNativePayload();
    } catch (error) { throw classify(error); }
  }

  /** Parse at the trust boundary; callers never pass unvalidated JSON to a script. */
  async executePayload(payload: unknown, options?: NativeCallOptions): Promise<unknown> {
    return this.execute(parseRequest(payload), options);
  }
}

export async function assertNativePlatform(platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== 'darwin') throw new NativeBridgeError('native/unsupported-platform', 'Native access requires macOS');
  try { await access(OSASCRIPT); } catch { throw new NativeBridgeError('native/runner-missing', 'The macOS native reader is unavailable'); }
}

export interface RpcPeerLike {
  readonly id?: unknown;
  readonly principal?: { readonly kind?: unknown } | null;
}

export interface RpcGateLimits {
  readonly minIntervalMs: number;
  readonly maxConcurrent: number;
  readonly maxConcurrentPerPeer: number;
}

export const DEFAULT_NATIVE_RPC_LIMITS: RpcGateLimits = Object.freeze({ minIntervalMs: 200, maxConcurrent: 4, maxConcurrentPerPeer: 2 });

export function isOwnerPeer(peer: RpcPeerLike | undefined | null): boolean {
  return peer?.principal?.kind === 'owner';
}

function peerKey(peer: RpcPeerLike | undefined | null): string {
  return typeof peer?.id === 'string' && peer.id !== '' ? peer.id : 'owner-without-id';
}

type Lease = { readonly ok: true; release(): void } | { readonly ok: false; error: NativeBridgeError };

/** Per-Peer and global concurrency plus a minimum start interval for native reads. */
export class NativeRpcGate {
  private globalActive = 0;
  private readonly peers = new Map<string, { active: number; last: number }>();

  constructor(private readonly limits: RpcGateLimits = DEFAULT_NATIVE_RPC_LIMITS) {}

  acquire(peer: RpcPeerLike | undefined | null): Lease {
    const key = peerKey(peer);
    const now = Date.now();
    let entry = this.peers.get(key);
    if (entry === undefined) {
      entry = { active: 0, last: -Infinity };
      this.peers.set(key, entry);
    }
    if (entry.active >= this.limits.maxConcurrentPerPeer || this.globalActive >= this.limits.maxConcurrent) {
      return { ok: false, error: new NativeBridgeError('native/busy', 'Too many native reads are already running') };
    }
    if (this.limits.minIntervalMs > 0 && now - entry.last < this.limits.minIntervalMs) {
      return { ok: false, error: new NativeBridgeError('native/rate-limited', 'Native reads are being requested too quickly') };
    }
    entry.active++;
    entry.last = now;
    this.globalActive++;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        entry!.active = Math.max(0, entry!.active - 1);
        this.globalActive = Math.max(0, this.globalActive - 1);
        if (entry!.active === 0 && now - entry!.last > 60_000) this.peers.delete(key);
      },
    };
  }
}

/**
 * Official generic RPC registration scoped to the plugin's Cordis context.
 * Connection owns the HTTP route and its authentication; it registers through
 * the caller's context, so this plugin must not register the returned disposer
 * a second time as an effect. Calling the returned disposer removes the route.
 */
export function registerNativeRpc(
  ctx: { connection: { rpc: { handle(channel: string, handler: ReturnType<typeof nativeRpcHandler>): () => Promise<void> } } },
  bridge: Pick<NativeBridge, 'executePayload'> = new NativeBridge(),
  limits: RpcGateLimits = DEFAULT_NATIVE_RPC_LIMITS,
): () => Promise<void> {
  // A retryable preparation must never register another route on the same path.
  return ctx.connection.rpc.handle(NATIVE_CHANNEL, nativeRpcHandler(bridge, limits));
}

/** Carrier-neutral handler for this plugin's read-only endpoint. Owner Peers only. */
export function nativeRpcHandler(bridge: Pick<NativeBridge, 'executePayload'>, limits: RpcGateLimits = DEFAULT_NATIVE_RPC_LIMITS) {
  const gate = new NativeRpcGate(limits);
  return async (endpoint: string, payload: unknown, signal: AbortSignal, peer?: RpcPeerLike | null) => {
    // Check the principal before revealing any endpoint or payload diagnostics.
    if (!isOwnerPeer(peer)) return errorEnvelope(new NativeBridgeError('native/forbidden', 'Native calendar reads require owner access'));
    if (endpoint !== NATIVE_ENDPOINT) return errorEnvelope(new NativeBridgeError('native/not-found', 'Unknown native read endpoint'));
    const lease = gate.acquire(peer);
    if (!lease.ok) return errorEnvelope(lease.error);
    try {
      const value = await bridge.executePayload(payload, { signal });
      return { ok: true as const, value };
    } catch (error) {
      return errorEnvelope(error);
    } finally {
      lease.release();
    }
  };
}

/**
 * Convert only explicitly classified failures into the generic Connection result.
 * Unknown failures never get an invented operation code or become a success.
 */
export function errorEnvelope(error: unknown): { ok: false; error: { code: string; message: string; details: Record<string, never> } } {
  const known = error instanceof NativeBridgeError ? error : null;
  const code = known?.code ?? 'native/unknown-outcome';
  const message = known?.message ?? 'The native operation outcome is unconfirmed; refresh before retrying';
  return { ok: false, error: { code, message, details: {} } };
}

export { invalidNativePayload, isRecord };
