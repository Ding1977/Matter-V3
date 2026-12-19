/**
 * Wire envelopes and stable plugin-level failure codes for the Matter proxy.
 *
 * The standalone Matter service already publishes `{ ok, value }` /
 * `{ ok: false, error }` envelopes. The server part forwards those envelopes
 * unchanged and adds four plugin-level codes for failures that happen before
 * the service can answer: missing configuration, unreachable transport,
 * rejected token and invalid response.
 *
 * @module @matter/oc-matter/errors
 */

/** Structured failure body carried in a failed envelope. */
export interface MatterErrorBody {
  /** Stable machine-routable failure code. */
  readonly code: string
  /** Human-readable detail; never parsed. */
  readonly message: string
  /** Structured detail fields carried beside the code. */
  readonly details?: unknown
}

/** One HTTP response envelope, matching the standalone service. */
export type MatterResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: MatterErrorBody }

/** Plugin-level error codes added before a Matter service call. */
export const PLUGIN_ERROR_CODES = {
  notConfigured: "matter/not-configured",
  unreachable: "matter/unreachable",
  unauthorized: "matter/unauthorized",
  invalidResponse: "matter/invalid-response",
} as const

/** Build one failed envelope. */
export function fail(code: string, message: string, details?: unknown): { readonly ok: false; readonly error: MatterErrorBody } {
  return { ok: false, error: { code, message, ...(details === undefined ? {} : { details }) } }
}

/** Build one successful envelope. */
export function ok<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value }
}

/** Error raised inside the plugin client or event bridge before an envelope exists. */
export class MatterCallError extends Error {
  /** Stable failure code. */
  readonly code: string
  /** Structured details, when any. */
  readonly details: unknown

  constructor(code: string, message: string, details?: unknown) {
    super(message)
    this.name = new.target.name
    this.code = code
    this.details = details
  }
}
