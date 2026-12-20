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
const MAX_OUTPUT_BYTES = 6 * 1024 * 1024;

export type NativeCallOptions = { signal?: AbortSignal; timeoutMs?: number };
const MIN_READ_TIMEOUT_MS = 20;
const MAX_READ_TIMEOUT_MS = 120_000;

function readDeadline(options: NativeCallOptions): number {
  const requested = options.timeoutMs;
  // Only the transport's own short test deadlines may override the bounded default.
  // A request value cannot change it: only signal and timeoutMs are read by the runner.
  return typeof requested === 'number' && Number.isFinite(requested) && requested >= MIN_READ_TIMEOUT_MS && requested <= MAX_READ_TIMEOUT_MS
    ? requested : DEFAULT_READ_TIMEOUT_MS;
}
export type ScriptRunner = (script: string, args?: readonly string[], options?: NativeCallOptions) => Promise<string>;

type ExecFailure = Error & { code?: string | number; stderr?: string; killed?: boolean; signal?: NodeJS.Signals };

/**
 * Subprocess boundary. Every invocation has its own deadline and no data is sent to a network.
 * Tests inject a runner; production never writes real data from this read-only milestone.
 */
export function osascriptRunner(script: string, args: readonly string[] = [], options: NativeCallOptions = {}): Promise<string> {
  return new Promise((resolve, reject) => {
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
      timeout: deadline, killSignal: 'SIGTERM', maxBuffer: MAX_OUTPUT_BYTES,
      encoding: 'utf8', windowsHide: true, env: { ...process.env, LC_ALL: 'en_US.UTF-8' },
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
  });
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
  // osascript exposes no structured permission error: recognize only the stable macOS denial diagnostics.
  if (/not authori[sz]ed|not permitted|not allowed|denied|权限|不允许|privilege/i.test(detail)) {
    return new NativeBridgeError('native/permission-denied', 'macOS has not authorized this native read');
  }
  return new NativeBridgeError('native/operation-failed', 'macOS could not complete the native read', { cause: error });
}

export class NativeBridge {
  constructor(private readonly runner: ScriptRunner = osascriptRunner) {}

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
    return parseRemindersResult(await this.run(REMINDERS_SCRIPT, [], options));
  }

  /**
   * EventKit changes require their own isolated verification. They are deliberately not
   * reachable from the renderer until identity and fresh-read checks have been exercised.
   */
  completeReminder(_id: string, _completed: boolean): Promise<NativeReminder> {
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


/**
 * Official generic RPC registration scoped to the plugin's Cordis context.
 * Connection owns the HTTP route and its authentication; it registers through
 * the caller's context, so this plugin must not register the returned disposer
 * a second time as an effect. Calling the returned disposer removes the route.
 */
export function registerNativeRpc(
  ctx: { connection: { rpc: { handle(channel: string, handler: ReturnType<typeof nativeRpcHandler>): () => Promise<void> } } },
  bridge: Pick<NativeBridge, 'executePayload'> = new NativeBridge(),
): () => Promise<void> {
  // A retryable preparation must never register another route on the same path.
  return ctx.connection.rpc.handle(NATIVE_CHANNEL, nativeRpcHandler(bridge));
}

/** Carrier-neutral handler for this plugin's read-only endpoint. */
export function nativeRpcHandler(bridge: Pick<NativeBridge, 'executePayload'>) {
  return async (endpoint: string, payload: unknown, signal: AbortSignal) => {
    if (endpoint !== NATIVE_ENDPOINT) return errorEnvelope(new NativeBridgeError('native/not-found', 'Unknown native read endpoint'));
    try {
      const value = await bridge.executePayload(payload, { signal });
      return { ok: true as const, value };
    } catch (error) {
      return errorEnvelope(error);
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
