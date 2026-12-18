/** Stable failures callers can branch on without parsing messages. */
export type MailErrorCode =
  | 'forbidden'
  | 'not_found'
  | 'revision_conflict'
  | 'needs_user_confirmation'
  | 'capability_unavailable'
  | 'rate_limited'
  | 'unavailable'
  | 'invalid_request'

const STATUS: Record<MailErrorCode, number> = {
  forbidden: 403,
  not_found: 404,
  revision_conflict: 409,
  needs_user_confirmation: 428,
  capability_unavailable: 501,
  rate_limited: 429,
  unavailable: 503,
  invalid_request: 400,
}

export class MailError extends Error {
  readonly code: MailErrorCode
  readonly httpStatus: number
  /** Safe to show to the caller; never contains credentials or bodies. */
  readonly detail?: unknown

  constructor(code: MailErrorCode, message: string, detail?: unknown) {
    super(message)
    this.name = 'MailError'
    this.code = code
    this.httpStatus = STATUS[code]
    if (detail !== undefined) this.detail = detail
  }
}

export function isMailError(error: unknown): error is MailError {
  return error instanceof MailError
}
