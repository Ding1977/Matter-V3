/** Browser-side shape of the mail AI assistance API. */
export type AiAction = 'summary' | 'translate' | 'draft_reply' | 'ask' | 'review_send'
export type AiTone = 'concise' | 'formal' | 'friendly' | 'decline' | 'follow_up'
export type AiTargetLanguage = 'zh' | 'en'

export interface AiSummaryResult {
  overview: string
  keyPoints: string[]
  todos: string[]
  needsReply: boolean
}

export interface AiTranslateResult {
  targetLanguage: AiTargetLanguage
  text: string
}

export interface AiDraftReplyResult {
  subject: string
  body: string
}

export interface AiAskResult {
  answer: string
}

export interface AiReviewIssue {
  severity: 'high' | 'medium' | 'low'
  title: string
  detail: string
}

export interface AiReviewResult {
  verdict: 'ok' | 'needs_changes'
  issues: AiReviewIssue[]
  suggestions: string[]
}

export type AiActionResponse =
  | { action: 'summary'; result: AiSummaryResult; provider: string; model: string }
  | { action: 'translate'; result: AiTranslateResult; provider: string; model: string }
  | { action: 'draft_reply'; result: AiDraftReplyResult; provider: string; model: string }
  | { action: 'ask'; result: AiAskResult; provider: string; model: string }
  | { action: 'review_send'; result: AiReviewResult; provider: string; model: string }

export interface AiStatus {
  enabled: boolean
  available: boolean
  provider?: string
  model?: string
  reason?: 'disabled' | 'unavailable'
}
