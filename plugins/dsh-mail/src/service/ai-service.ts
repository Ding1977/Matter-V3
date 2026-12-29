/**
 * Mail-facing AI orchestration.
 *
 * Reads only cached mail or local drafts through MailService, asks the injected
 * provider seam for one bounded generation, validates the output and returns it.
 * AI output is never written to storage, drafts, annotations or the send queue.
 */
import { htmlToText } from 'html-to-text'
import { MailError } from '../domain/errors.ts'
import type { Actor, Draft, EmailAddress, MessageDetail } from '../domain/types.ts'
import type { AiProvider } from '../ai/provider.ts'
import {
  MAX_AI_QUESTION_CHARS, buildAskPrompt, buildDraftReplyPrompt, buildReviewPrompt, buildSummaryPrompt,
  buildTranslatePrompt, clipMailBody, parseDraftReplyResponse, parsePlainTextResponse, parseReviewResponse,
  parseSummaryResponse, type MailAiDraftContext, type MailAiMessageContext,
} from '../ai/mail-actions.ts'
import type {
  MailAiActionInput, MailAiActionResponse, MailAiResult, MailAiStatus, MailAiTargetLanguage, MailAiTone,
} from '../ai/types.ts'
import type { MailService } from './mail-service.ts'

const ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/
const TARGET_LANGUAGES = new Set<MailAiTargetLanguage>(['zh', 'en'])
const TONES = new Set<MailAiTone>(['concise', 'formal', 'friendly', 'decline', 'follow_up'])

function requireId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) throw new MailError('invalid_request', `${field} is invalid.`)
  return value
}

function addresses(list: EmailAddress[]): string {
  return list.map(entry => {
    const address = typeof entry.address === 'string' ? entry.address : ''
    const name = typeof entry.name === 'string' ? entry.name.trim() : ''
    if (!address) return name
    return name ? `${name} <${address}>` : address
  }).join(', ')
}

function messageContext(message: MessageDetail): MailAiMessageContext {
  const plain = message.bodyText?.trim()
    ? message.bodyText
    : message.bodyHtml
      ? htmlToText(message.bodyHtml, { wordwrap: false, limits: { maxDepth: 100 } })
      : ''
  const clipped = clipMailBody(plain)
  if (clipped.text.trim() === '') throw new MailError('invalid_request', 'This message has no cached text to analyze.')
  return {
    subject: typeof message.subject === 'string' ? message.subject : '',
    from: addresses(message.from),
    to: addresses(message.to),
    cc: addresses(message.cc),
    date: message.date ?? message.internalDate ?? '',
    bodyText: clipped.text,
    truncated: clipped.truncated,
    attachments: message.attachments.map(attachment => ({
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.size,
    })),
  }
}

function draftContext(draft: Draft): MailAiDraftContext {
  const clipped = clipMailBody(draft.body)
  return {
    from: addresses([draft.from]),
    to: addresses(draft.to),
    cc: addresses(draft.cc),
    bcc: addresses(draft.bcc),
    subject: draft.subject,
    body: clipped.text,
    truncated: clipped.truncated,
    attachments: draft.attachments.map(attachment => ({
      filename: attachment.filename,
      contentType: attachment.contentType,
      size: attachment.size,
    })),
  }
}

function parseResult(action: MailAiActionInput['action'], raw: string, input: MailAiActionInput): MailAiResult {
  switch (action) {
    case 'summary': return parseSummaryResponse(raw)
    case 'translate': return { targetLanguage: input.targetLanguage ?? 'zh', text: parsePlainTextResponse(raw) }
    case 'draft_reply': return parseDraftReplyResponse(raw)
    case 'ask': return { answer: parsePlainTextResponse(raw) }
    case 'review_send': return parseReviewResponse(raw)
  }
}

export interface MailAiServiceDependencies {
  mail: MailService
  provider: AiProvider
}

/** Single AI authority for the mail plugin. Callers are always the host-attested owner. */
export class MailAiService {
  private readonly mail: MailService
  private readonly provider: AiProvider

  constructor(deps: MailAiServiceDependencies) {
    this.mail = deps.mail
    this.provider = deps.provider
  }

  private requireUser(caller: Actor): void {
    if (!caller || caller.kind !== 'user') throw new MailError('forbidden', 'Only the mailbox owner can use AI assistance.')
  }

  async status(caller: Actor): Promise<MailAiStatus> {
    this.requireUser(caller)
    const settings = await this.mail.getSettings(caller)
    if (!settings.aiEnabled) return { enabled: false, available: false, reason: 'disabled' }
    let providerStatus: { available: boolean; provider?: string; model?: string } = { available: false }
    try { providerStatus = await this.provider.status() } catch { providerStatus = { available: false } }
    if (!providerStatus.available) return { enabled: true, available: false, reason: 'unavailable' }
    return {
      enabled: true,
      available: true,
      ...(providerStatus.provider === undefined ? {} : { provider: providerStatus.provider }),
      ...(providerStatus.model === undefined ? {} : { model: providerStatus.model }),
    }
  }

  private async prepare(caller: Actor, input: MailAiActionInput): Promise<{ system: string; prompt: string; maxTokens: number }> {
    if (!input || typeof input !== 'object') throw new MailError('invalid_request', 'AI request is invalid.')
    switch (input.action) {
      case 'summary':
      case 'translate':
      case 'draft_reply':
      case 'ask': {
        const messageId = requireId(input.messageId, 'messageId')
        const opened = await this.mail.getCachedMessage(caller, messageId)
        const context = messageContext(opened.message)
        if (input.action === 'summary') return buildSummaryPrompt(context)
        if (input.action === 'translate') {
          const targetLanguage = input.targetLanguage ?? 'zh'
          if (!TARGET_LANGUAGES.has(targetLanguage)) throw new MailError('invalid_request', 'targetLanguage is invalid.')
          return buildTranslatePrompt(context, targetLanguage)
        }
        if (input.action === 'draft_reply') {
          const tone = input.tone ?? 'concise'
          if (!TONES.has(tone)) throw new MailError('invalid_request', 'tone is invalid.')
          return buildDraftReplyPrompt(context, tone)
        }
        const question = typeof input.question === 'string' ? input.question.trim() : ''
        if (question === '' || question.length > MAX_AI_QUESTION_CHARS) throw new MailError('invalid_request', 'question is invalid.')
        return buildAskPrompt(context, question)
      }
      case 'review_send': {
        const draftId = requireId(input.draftId, 'draftId')
        const draft = await this.mail.getDraft(caller, draftId)
        return buildReviewPrompt(draftContext(draft))
      }
      default:
        throw new MailError('invalid_request', 'AI action is invalid.')
    }
  }

  async act(caller: Actor, input: MailAiActionInput, signal?: AbortSignal): Promise<MailAiActionResponse> {
    this.requireUser(caller)
    const settings = await this.mail.getSettings(caller)
    if (!settings.aiEnabled) throw new MailError('forbidden', 'AI assistance is disabled in mail settings.', { reason: 'ai_disabled' })
    const prepared = await this.prepare(caller, input)
    const completion = await this.provider.complete({ ...prepared, ...(signal ? { signal } : {}) })
    const result = parseResult(input.action, completion.text, input)
    return { action: input.action, result, provider: completion.provider, model: completion.model }
  }
}
