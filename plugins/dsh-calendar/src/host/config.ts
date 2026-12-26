export interface HostConfig {
  /** Deadline for one osascript read (also the upper bound for reminder polling). */
  readonly nativeReadTimeoutMs: number;
  /** How long the EventKit reminder fetch spins waiting for its completion callback. */
  readonly nativeReminderSpinMs: number;
  /** Maximum stdout accepted from one osascript process. */
  readonly nativeMaxOutputBytes: number;
  /** Minimum gap between two native reads started by the same owner Peer. */
  readonly nativeMinIntervalMs: number;
  /** Whole-plugin concurrent osascript processes. */
  readonly nativeMaxConcurrent: number;
  /** Concurrent osascript processes started by one Peer. */
  readonly nativeMaxConcurrentPerPeer: number;
  /** Maximum serialized size of one stored events or layout record. */
  readonly storeMaxRecordBytes: number;
}

export const DEFAULT_HOST_CONFIG: HostConfig = Object.freeze({
  nativeReadTimeoutMs: 12_000,
  nativeReminderSpinMs: 9_000,
  nativeMaxOutputBytes: 6 * 1024 * 1024,
  nativeMinIntervalMs: 200,
  nativeMaxConcurrent: 4,
  nativeMaxConcurrentPerPeer: 2,
  storeMaxRecordBytes: 4 * 1024 * 1024,
});

const RANGES = {
  nativeReadTimeoutMs: [100, 120_000],
  nativeReminderSpinMs: [25, 20_000],
  nativeMaxOutputBytes: [64 * 1024, 32 * 1024 * 1024],
  nativeMinIntervalMs: [0, 60_000],
  nativeMaxConcurrent: [1, 16],
  nativeMaxConcurrentPerPeer: [1, 8],
  storeMaxRecordBytes: [1024, 16 * 1024 * 1024],
} as const;

function integerIn(value: unknown, min: number, max: number, key: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}`);
  }
  return value;
}

/** Validate and normalise the tunable Host config; malformed values fail loud at activation. */
export function normalizeHostConfig(input: unknown): HostConfig {
  if (input === undefined || input === null) return { ...DEFAULT_HOST_CONFIG };
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('dsh-calendar config must be an object');
  const raw = input as Record<string, unknown>;
  const values: Record<string, number> = { ...DEFAULT_HOST_CONFIG };
  for (const key of Object.keys(values) as (keyof HostConfig)[]) {
    if (raw[key] === undefined) continue;
    const [min, max] = RANGES[key];
    values[key] = integerIn(raw[key], min, max, key);
  }
  // Keep the JXA polling deadline strictly below the subprocess deadline so a slow
  // EventKit callback reports the script's own timeout instead of being killed first.
  values.nativeReminderSpinMs = Math.min(values.nativeReminderSpinMs!, Math.max(25, values.nativeReadTimeoutMs! - 500));
  if (values.nativeMaxConcurrentPerPeer! > values.nativeMaxConcurrent!) values.nativeMaxConcurrentPerPeer = values.nativeMaxConcurrent!;
  return values as unknown as HostConfig;
}

/** Cordis Standard Schema so values from `cordis.patch.yml` are validated and defaulted. */
export const Config = {
  '~standard': {
    version: 1 as const,
    vendor: 'dsh-calendar',
    validate(value: unknown): { value: HostConfig } | { issues: Array<{ message: string }> } {
      try {
        return { value: normalizeHostConfig(value) };
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error) }] };
      }
    },
  },
};
