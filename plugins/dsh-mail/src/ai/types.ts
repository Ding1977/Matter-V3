/** Public host/client contract for mail AI assistance. */

export type MailAiAction = 'summary' | 'translate' | 'draft_reply' | 'ask' | 'review_send'
export type MailAiTargetLanguage = 'zh' | 'en'
export type MailAiTone = 'concise' | 'formal' | 'friendly' | 'decline' | 'follow_up'

export interface MailAiActionInput {
  action: MailAiAction
  messageId?: string
  draftId?: string
  targetLanguage?: MailAiTargetLanguage
  tone?: MailAiTone
  question?: string
}

export interface MailAiSummaryResult {
  overview: string
  keyPoints: string[]
  todos: string[]
  needsReply: boolean
}

export interface MailAiTranslateResult {
  targetLanguage: MailAiTargetLanguage
  text: string
}

export interface MailAiDraftReplyResult {
  subject: string
  body: string
}

export interface MailAiAskResult {
  answer: string
}

export interface MailAiReviewIssue {
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
}

export interface MailAiReviewResult {
  verdict: 'ok' | 'needs_changes'
  issues: MailAiReviewIssue[]
  suggestions: string[]
}

export type MailAiResult =
  | MailAiSummaryResult
  | MailAiTranslateResult
  | MailAiDraftReplyResult
  | MailAiAskResult
  | MailAiReviewResult

export interface MailAiActionResponse {
  action: MailAiAction
  result: MailAiResult
  provider: string
  model: string
}

export interface MailAiStatus {
  enabled: boolean
  available: boolean
  provider?: string
  model?: string
  reason?: 'disabled' | 'unavailable'
}
