import { timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { Route } from './routes/schemas.ts'
import { accountsRoutes } from './routes/accounts.ts'
import { messagesRoutes } from './routes/messages.ts'
import { annotationsRoutes } from './routes/annotations.ts'
import { draftsRoutes } from './routes/drafts.ts'
import { sendRoutes } from './routes/send.ts'
import { settingsRoutes } from './routes/settings.ts'
import { aiRoutes } from './routes/ai.ts'
import { MailError } from '../domain/errors.ts'
import type { Actor } from '../domain/types.ts'
import type { HostResources } from './resources.ts'
import type { MailAiService } from '../service/ai-service.ts'

/** HTTP is an owner-only surface. Caller identity never comes from a request body. */


function ownerHandling(service: any, ai: MailAiService, caller: Actor, route: string, input: any, signal: AbortSignal): Promise<unknown> {
  switch (route) {
    case '/api/mail/accounts/list': return service.listAccounts(caller)
    case '/api/mail/accounts/add': return service.addAccount(caller, input)
    case '/api/mail/accounts/update': {
      const { accountId: target, ...rest } = input
      return service.updateAccount(caller, target, rest)
    }
    case '/api/mail/accounts/test': return service.testAccount(caller, input.accountId)
    case '/api/mail/accounts/sync': return service.syncMailbox(caller, input.accountId, input.folderPath)
    case '/api/mail/accounts/remove': return service.removeAccount(caller, input.accountId, input.confirmed)
    case '/api/mail/accounts/clear-cache': return service.clearCache(caller, input.accountId)
    case '/api/mail/grants/get': return service.getGrant(caller, input.accountId)
    case '/api/mail/grants/set': return service.setGrant(caller, input.accountId, { read: input.read, draft: input.draft, organize: input.organize, trash: input.trash })
    case '/api/mail/folders/list': return service.listFolders(caller, input.accountId)
    case '/api/mail/messages/list': return service.listMessages(caller, input)
    case '/api/mail/messages/search': return service.searchMessages(caller, input)
    case '/api/mail/messages/get': return service.getMessage(caller, input.messageId)
    case '/api/mail/messages/cache-body': return service.cacheBody(caller, input.accountId, input.messageId)
    case '/api/mail/messages/thread': return service.getThread(caller, input.messageId, input.limit)
    case '/api/mail/messages/attachment': return readAttachment(service, caller, input.attachmentId)
    case '/api/mail/messages/attachment-file': return readAttachmentFile(service, caller, input.attachmentId)
    case '/api/mail/messages/inline-images': return service.readInlineImages(caller, input.messageId)
    case '/api/mail/messages/remote-image': return readRemoteImage(service, caller, input.messageId, input.url, signal)
    case '/api/mail/messages/update': return service.updateMessages(caller, omitUndefined(input), input.requestId)
    case '/api/mail/messages/trash': return service.trashMessages(caller, omitUndefined(input))
    case '/api/mail/annotations/list': return service.listAnnotations(caller, input.messageId)
    case '/api/mail/annotations/add': return service.addAnnotation(caller, omitUndefined(input), input.requestId)
    case '/api/mail/annotations/status': return service.setAnnotationStatus(caller, input.annotationId, input.status)
    case '/api/mail/drafts/create': return service.createDraft(caller, omitUndefined(input))
    case '/api/mail/drafts/update': return service.updateDraft(caller, omitUndefined(input))
    case '/api/mail/drafts/copy': return service.copyDraft(caller, input.draftId, input.requestId)
    case '/api/mail/drafts/get': return service.getDraft(caller, input.draftId)
    case '/api/mail/drafts/list': return service.listDrafts(caller, omitUndefined(input))
    case '/api/mail/drafts/attachment-add': return addAttachment(service, caller, input)
    case '/api/mail/drafts/attachment-remove': return service.removeDraftAttachment(caller, input.draftId, input.attachmentId, input.expectedRevision)
    case '/api/mail/send/request': return service.requestSend(caller, input.draftId, input.expectedRevision, input.requestId)
    case '/api/mail/send/get': return service.getSendRequest(caller, input.requestId)
    case '/api/mail/send/list': return service.listSendRequests(caller, input.draftId)
    case '/api/mail/send/pending-count': return service.countPendingSendRequests(caller)
    case '/api/mail/send/confirm': return service.confirmSend(caller, input.requestId, input.expectedRevision, input.expectedDigest)
    case '/api/mail/send/decline': return service.declineSend(caller, input.requestId)
    case '/api/mail/send/resolve-unknown': return service.resolveUnknownDelivery(caller, input.jobId, input.outcome)
    case '/api/mail/delivery/get': return service.getDeliveryJob(caller, input.jobId)
    case '/api/mail/queue/run': return service.deliverQueue(caller, input.limit)
    case '/api/mail/settings/get': return service.getSettings(caller)
    case '/api/mail/settings/set': return service.setSettings(caller, omitUndefined(input))
    case '/api/mail/ai/status': return ai.status(caller)
    case '/api/mail/ai/action': return ai.act(caller, omitUndefined(input), signal)
    case '/api/mail/operations/list': return service.getOperations(caller, input.afterSeq, input.limit)
    case '/api/mail/changes/list': return service.getChanges(caller, input.afterSeq, input.limit)
    default: throw new MailError('not_found', 'Route not found.')
  }
}

// The runtime publicly exposes only already-cached bytes for a readable attachment.
async function readAttachment(service: any, caller: Actor, attachmentId: string): Promise<unknown> {
  const att = await service.readAttachment(caller, attachmentId)
  const { bytes, ...meta } = att
  return { ...meta, dataBase64: bytes.toString('base64') }
}

async function readAttachmentFile(service: any, caller: Actor, attachmentId: string): Promise<unknown> {
  const file = await service.readAttachmentFile(caller, attachmentId)
  return { filename: file.filename, contentType: file.contentType, size: file.size, dataBase64: file.bytes.toString('base64') }
}

async function readRemoteImage(service: any, caller: Actor, messageId: string, url: string, signal: AbortSignal): Promise<unknown> {
  const image = await service.fetchRemoteImage(caller, messageId, url, signal)
  return { contentType: image.contentType, size: image.size, dataBase64: image.bytes.toString('base64') }
}

function omitUndefined(input: any): any {
  return Object.fromEntries(Object.entries(input).filter(([key, value]) => value !== undefined && key !== 'request_id'))
}

function parseBase64Strict(raw: string, maxBytes: number): Buffer {
  if (raw.length === 0 || raw.length % 4 !== 0) throw new MailError('invalid_request', 'Attachment data is not valid base64.')
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(raw)) throw new MailError('invalid_request', 'Attachment data is not valid base64.')
  // Four base64 characters encode three bytes; account for padding to reject oversized data before allocating the decoded buffer.
  const padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0
  const length = (raw.length / 4) * 3 - padding
  if (length > maxBytes) throw new MailError('invalid_request', 'The attachment is too large for this request limit.')
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.toString('base64') !== raw) throw new MailError('invalid_request', 'Attachment data is not canonical base64.')
  if (bytes.length === 0) throw new MailError('invalid_request', 'Attachment data is empty.')
  return bytes
}
async function addAttachment(service: any, caller: Actor, input: any): Promise<unknown> {
  const bytes = parseBase64Strict(input.dataBase64, 32 * 1024 * 1024)
  return service.addDraftAttachment(caller, input.draftId, input.expectedRevision, input.filename, input.contentType, bytes)
}


/** Strict request boundaries. Unknown fields, malformed types and missing revisions are rejected before service calls. */
const routes: Route[] = [...accountsRoutes, ...messagesRoutes, ...annotationsRoutes, ...draftsRoutes, ...sendRoutes, ...settingsRoutes, ...aiRoutes]
const routesByPath = new Map(routes.map(route => [route.path, route]))
const STATUS = { name: 'dsh-mail', version: '0.1.0', ownerOnly: true, liveMailTested: false, deliveryIsExplicit: true, maxRequestBytes: 48 * 1024 * 1024, maxAttachmentBytes: 32 * 1024 * 1024 }
// status is answered without instantiating storage or exposing paths and configuration secrets.
const STATUS_PATH = '/api/mail/status'

export function mailHttpPaths(): readonly string[] { return [STATUS_PATH, ...routes.map(r => r.path)] }

const headers = (status: number): Headers => new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
function json(status: number, value: unknown, extra?: Record<string, string>): Response { return new Response(JSON.stringify(value), { status, headers: Object.assign(headers(status), extra ?? {}) }) }
function fail(error: unknown, statusOnly: boolean): Response {
  if (error instanceof MailError) {
    // Runtime detail may contain the current optimistic-lock/send decision view only; never echo raw input or secrets.
    const body: any = { ok: false, error: { code: error.code, message: error.message, ...(error.detail === undefined ? {} : { detail: error.detail }) } }
    return json(error.httpStatus, body)
  }
  if (error instanceof z.ZodError) return json(400, { ok: false, error: { code: 'invalid_request', message: 'The request fields are invalid.' } })
  return json(500, { ok: false, error: { code: 'internal_error', message: 'The mail operation could not be completed.' } })
}

class TooLarge extends Error {}
function declaredTooLarge(request: Request, limit: number): boolean {
  const raw = request.headers.get('content-length')
  if (raw === null) return false
  if (!/^(?:0|[1-9][0-9]*)$/.test(raw)) throw new MailError('invalid_request', 'Content-Length is invalid.')
  return Number(raw) > limit
}
async function readBytes(request: Request, limit: number): Promise<Uint8Array> {
  if (declaredTooLarge(request, limit)) throw new TooLarge()
  if (!request.body) return new Uint8Array(0)
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      length += value.byteLength
      if (length > limit) {
        await reader.cancel().catch(() => undefined)
        throw new TooLarge()
      }
      chunks.push(value)
    }
  } finally { reader.releaseLock() }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

function same(a: string, b: string): boolean {
  const left = Buffer.from(a), right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
/**
 * Owner-only buffered HTTP API. Request objects must already be authenticated
 * by the host; no browser cookie or user-supplied identity is trusted here.
 */
export async function dispatchMail(request: Request, resources: HostResources, ownerToken?: string): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  try {
    if (path !== STATUS_PATH && !routesByPath.has(path)) return fail(new MailError('not_found', 'Route not found.'), false)
    const route = routesByPath.get(path)
    const method = route?.mode ?? 'GET'
    if (request.method !== method) return json(405, { ok: false, error: { code: 'method_not_allowed', message: 'Method not allowed.' } })
    // A response timeout is never used to infer SMTP delivery. Queue runs await the explicit operation.
    if (path === STATUS_PATH) {
      // Do not bring up storage or state merely to report status.
      return json(200, { ok: true, data: { ...STATUS, maxRequestBytes: resources.config.maxRequestBytes } })
    }
    if (ownerToken !== undefined) {
      const presented = request.headers.get('authorization') ?? ''
      if (!presented.startsWith('Bearer ') || !same(presented.slice(7), ownerToken)) return json(401, { ok: false, error: { code: 'forbidden', message: 'Mailbox owner authentication is required.' } })
    }
    if (url.search || path.includes('//') || path.includes('%')) return fail(new MailError('invalid_request', 'Unexpected query or path.'), false)
    const type = request.headers.get('content-type')?.toLowerCase() ?? ''
    if (method === 'POST' && !/^application\/json(?:\s*;\s*charset=utf-8)?$/.test(type)) return json(415, { ok: false, error: { code: 'unsupported_media_type', message: 'Content-Type must be application/json.' } })
    const bytes = await readBytes(request, resources.config.maxRequestBytes)
    let raw: string
    let input: unknown
    try { raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes); input = JSON.parse(raw) } catch { input = undefined }
    if (input === undefined && typeof raw! === 'string') return fail(new MailError('invalid_request', 'The request body is not valid UTF-8.'), false)
    if (!input || typeof input !== 'object' || Array.isArray(input)) return fail(new MailError('invalid_request', 'A JSON object is required.'), false)
    const parsed = route!.schema!.safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const field = typeof issue?.path?.[0] === 'string' ? issue.path[0] : ''
      const reason = issue?.code === 'too_big' ? 'too_long' : 'format'
      return fail(new MailError('invalid_request', 'The request fields are invalid.', field === '' ? undefined : { field, reason }), false)
    }
    const safe = parsed.data
    const response = await resources.invoke(async (service, shutdownSignal) => {
      const caller = resources.ownerActor()
      const signal = AbortSignal.any([request.signal, shutdownSignal])
      // Do not reflect secrets or credentials even if an unexpected MailError detail is returned by a dependency.
      const result = await ownerHandling(service, resources.ai, caller, path, safe, signal)
      return result
    })
    return json(200, { ok: true, data: response })
  } catch (error) {
    if (error instanceof TooLarge) return json(413, { ok: false, error: { code: 'payload_too_large', message: 'The request is too large.' } })
    return fail(error, false)
  }
}

/** Route contributions for the host connection service; payloads are parsed with the same dispatcher as direct use. */
export function httpRoutes(resources: HostResources, ownerToken?: string): { path: string; methods: ['GET' | 'POST']; requestBody: 'buffered'; fetch: (request: Request) => Promise<Response> }[] {
  return mailHttpPaths().map(path => ({
    path,
    methods: [path === STATUS_PATH ? 'GET' : 'POST'],
    requestBody: 'buffered',
    fetch: (request: Request) => dispatchMail(request, resources, ownerToken),
  }))
}
