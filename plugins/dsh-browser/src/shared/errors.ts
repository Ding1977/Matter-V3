/** Stable browser error vocabulary shared by the plugin host, tools and RPC. */
export const BROWSER_ERROR_CODES = [
  'browser_unavailable',
  'browser_protocol_unsupported',
  'browser_disabled',
  'browser_url_rejected',
  'browser_scope_unavailable',
  'browser_page_not_found',
  'browser_page_not_granted',
  'browser_consent_required',
  'browser_privileged_denied',
  'browser_stale_ref',
  'browser_element_not_interactable',
  'browser_expected_url_mismatch',
  'browser_dialog_open',
  'browser_focus_guard',
  'browser_user_took_over',
  'browser_navigation_failed',
  'browser_invalid_request',
  'browser_limit_exceeded',
  'browser_timeout',
  'browser_aborted',
  'browser_capability_unavailable',
  'browser_cdp_unavailable',
  'browser_capture_failed',
  'browser_prompt_expired',
  'browser_download_failed',
  'browser_upload_denied',
  'browser_profile_not_found',
  'browser_import_failed',
  'browser_extension_unavailable',
  'browser_password_vault_unavailable',
  'browser_cookie_access_denied',
  'browser_internal_error',
] as const

export type BrowserErrorCode = (typeof BROWSER_ERROR_CODES)[number]

const ERROR_CODE_SET = new Set<string>(BROWSER_ERROR_CODES)

export function isBrowserErrorCode(value: unknown): value is BrowserErrorCode {
  return typeof value === 'string' && ERROR_CODE_SET.has(value)
}

export interface BrowserErrorEnvelope {
  readonly code: BrowserErrorCode | 'browser/unknown-outcome'
  readonly message: string
  readonly details: Readonly<Record<string, unknown>>
}

/** Typed browser failure. Messages are safe to show to the model and UI; secrets never go in details. */
export class BrowserError extends Error {
  readonly code: BrowserErrorCode
  readonly details: Readonly<Record<string, unknown>>

  constructor(code: BrowserErrorCode, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message)
    this.name = 'BrowserError'
    this.code = code
    this.details = details
  }
}

/** Convert only explicitly classified errors; unknown failures never get an invented success code. */
export function toBrowserErrorEnvelope(error: unknown): BrowserErrorEnvelope {
  if (error instanceof BrowserError) {
    return { code: error.code, message: error.message, details: error.details }
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return { code: 'browser_aborted', message: 'The browser operation was aborted.', details: {} }
  }
  // Errors forwarded from the Desktop BrowserHost bridge carry their stable code instead of a local class.
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && isBrowserErrorCode(error.code)) {
    const message = 'message' in error && typeof error.message === 'string' && error.message.length > 0
      ? error.message.slice(0, 4_000) : 'The browser operation failed.'
    const details = 'details' in error && typeof error.details === 'object' && error.details !== null && !Array.isArray(error.details)
      ? error.details as Record<string, unknown> : {}
    return { code: error.code, message, details }
  }
  return { code: 'browser/unknown-outcome', message: 'The browser operation outcome is unconfirmed; refresh before retrying.', details: {} }
}

/** BrowserError with a stable message when a caller simply needs a typed failure. */
export function browserError(code: BrowserErrorCode, message: string, details?: Readonly<Record<string, unknown>>): BrowserError {
  return new BrowserError(code, message, details)
}
