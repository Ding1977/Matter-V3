/**
 * AI assistance routes.
 *
 * These are owner-only requests that read cached mail or local drafts and return
 * ephemeral suggestions. They never write mail state, drafts or the send queue.
 */
import { z } from 'zod'
import { empty, id, type Route } from './schemas.ts'

export const aiRoutes: Route[] = [
  { path: '/api/mail/ai/status', mode: 'POST', schema: empty, run: a => a },
  {
    path: '/api/mail/ai/action',
    mode: 'POST',
    schema: z.object({
      action: z.enum(['summary', 'translate', 'draft_reply', 'ask', 'review_send']),
      messageId: id.optional(),
      draftId: id.optional(),
      targetLanguage: z.enum(['zh', 'en']).optional(),
      tone: z.enum(['concise', 'formal', 'friendly', 'decline', 'follow_up']).optional(),
      question: z.string().min(1).max(2000).optional(),
    }).strict().superRefine((value, ctx) => {
      if (value.action === 'review_send') {
        if (value.draftId === undefined) ctx.addIssue({ code: 'custom', message: 'draftId is required.' })
        return
      }
      if (value.messageId === undefined) ctx.addIssue({ code: 'custom', message: 'messageId is required.' })
      if (value.action === 'ask' && (value.question === undefined || value.question.trim() === '')) {
        ctx.addIssue({ code: 'custom', message: 'question is required.' })
      }
    }),
    run: a => a,
  },
]
