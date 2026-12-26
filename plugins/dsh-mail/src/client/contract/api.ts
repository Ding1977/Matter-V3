export class ApiError extends Error {
  readonly code: string
  readonly status: number
  readonly detail: unknown
  constructor(message: string, code: string, status: number, detail?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.detail = detail
  }
}

export type MailApi = (method: string, input?: Record<string, unknown>, options?: { signal?: AbortSignal }) => Promise<any>
export const defaultFetch: typeof fetch = (input, init) => globalThis.fetch(input, init)

/** The host owns authentication and error prose. This adapter never rewrites a host fault. */
export function createApi(fetchImpl: typeof fetch = defaultFetch): MailApi {
  return async (method, input = {}, options = {}) => {
    let response: Response
    try {
      response = await fetchImpl(`/api/mail/${method}`, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
        ...(options.signal ? { signal: options.signal } : {}),
      })
    } catch {
      if (options.signal?.aborted) throw new ApiError('Request was cancelled.', 'aborted', 0)
      throw new ApiError('Could not reach the mail host. Check the connection and retry.', 'network', 0)
    }
    let text: string
    try { text = await response.text() }
    catch { throw new ApiError('The mail host returned an unreadable response.', 'bad_response', response.status) }
    let envelope: any
    try { envelope = text === '' ? null : JSON.parse(text) }
    catch { envelope = null }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new ApiError(
        `The mail host returned an unreadable response (HTTP ${response.status}). If the plugin was just updated, restart DSH and retry.`,
        'bad_response',
        response.status,
      )
    }
    if (!response.ok || envelope?.ok !== true) {
      const fault = envelope?.error
      throw new ApiError(typeof fault?.message === 'string' && fault.message ? fault.message : `Request failed (HTTP ${response.status}).`, typeof fault?.code === 'string' && fault.code ? fault.code : 'request_failed', response.status, fault?.detail)
    }
    return envelope.data
  }
}
