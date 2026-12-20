/**
 * Structured failures for the Matter desktop plugin.
 *
 * Every RPC reply is an envelope; failures become {@link MatterError} with a
 * stable code so views can map them to guidance without parsing messages.
 *
 * @module @matter/oc-matter/gui-src/errors
 */

/** Structured plugin failure. */
export class MatterError extends Error {
  /** Stable machine-routable failure code. */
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

/** Coerce an unknown thrown value into a MatterError. */
export function asMatterError(error: unknown): MatterError {
  if (error instanceof MatterError) return error
  if (error instanceof Error) return new MatterError("matter/unknown", error.message)
  return new MatterError("matter/unknown", String(error))
}

/** Failure code helper for views and tests. */
export function errorCodeOf(error: unknown): string {
  if (error instanceof MatterError) return error.code
  if (typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code
  }
  return "matter/unknown"
}

/** Failure detail helper for views and tests. */
export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === "object" && error !== null && typeof (error as { message?: unknown }).message === "string") {
    return (error as { message: string }).message
  }
  return String(error)
}

/** True when the failure is a stale-revision conflict. */
export function isConflictError(error: unknown): boolean {
  const code = errorCodeOf(error)
  return code.endsWith("/conflict")
}

/** True when the failure needs connection settings guidance. */
export function isConfigurationError(error: unknown): boolean {
  const code = errorCodeOf(error)
  return code === "matter/not-configured" || code === "matter/unauthorized" || code === "identity/unauthorized"
}

/** True when the failure is a transport/availability error. */
export function isConnectionError(error: unknown): boolean {
  const code = errorCodeOf(error)
  return (
    code === "matter/unreachable" ||
    code === "matter/invalid-response" ||
    code === "matter/rpc-unavailable" ||
    code === "http/transport-failed"
  )
}
