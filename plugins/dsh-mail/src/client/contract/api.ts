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
      if (options.signal?.aborted) throw new ApiError('请求已取消。', 'aborted', 0)
      throw new ApiError('无法连接邮件宿主。请检查连接后重试。', 'network', 0)
    }
    let text: string
    try { text = await response.text() }
    catch { throw new ApiError('邮件宿主返回了无法读取的响应。', 'bad_response', response.status) }
    let envelope: any
    try { envelope = text === '' ? null : JSON.parse(text) }
    catch { envelope = null }
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new ApiError(
        `邮件宿主返回了无法读取的响应（HTTP ${response.status}）。如果刚更新插件，请重启 DSH 后再试。`,
        'bad_response',
        response.status,
      )
    }
    if (!response.ok || envelope?.ok !== true) {
      const fault = envelope?.error
      throw new ApiError(typeof fault?.message === 'string' && fault.message ? fault.message : `请求失败（${response.status}）。`, typeof fault?.code === 'string' && fault.code ? fault.code : 'request_failed', response.status, fault?.detail)
    }
    return envelope.data
  }
}
