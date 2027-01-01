/**
 * Model-facing Bot Home tools for the secondary issue state and owner asks:
 * `ask_owner`, `set_state`, and `read_answer`.
 *
 * Every tool operates only on Matter issues bound to the calling Bot Home
 * session (`botOwnsIssue`); non-Home sessions are refused with
 * `bots/forbidden`. Timeline writes go straight to Matter's
 * `matterIssues/appendBotTimeline` (`bots/state`, `bots/ask`) with a
 * `requestId`/`sourceId` minted from this call's `at` and `seq`, so reusing an
 * `askId` after an answer writes a new `bots/ask` row (new uid) instead of
 * being deduped as the old ask; an agent-level repeat call while the ask is
 * still unanswered appends another state/ask pair rather than replaying the
 * first call. `needs_you` is only written by `ask_owner`; `set_state` accepts
 * `working|waiting|reviewing`. Answers are read back from Matter activity
 * (`bots/answer` whose `payload.askId` matches and whose `seq` is later than
 * the ask row) within the newest 10 x 100 activity rows.
 */
import { HarnessError } from '@deepseek-ai/dsh-error'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type { BotsStore } from './store.ts'
import type { BotToolDefinition } from './tool-types.ts'
import {
  arr,
  authoredTool,
  booleanType,
  integer,
  obj,
  parseArgs,
  renderJson,
  req,
  requireCallerBot as requireToolCallerBot,
  str,
} from './tool-support.ts'
import type { DshBotsDomain } from './domain.ts'
import type { BotMatter } from './matter.ts'
import type { MatterActivityItem } from './matter-client.ts'
import { botOwnsIssue } from './task-projection.ts'

/** Complete ordered list of ask/state Bot Home model tools. */
export const ASK_TOOL_NAMES = ['ask_owner', 'set_state', 'read_answer'] as const

/** Secondary states a Bot may write directly through `set_state`. */
export const DIRECT_BOT_STATES = ['working', 'waiting', 'reviewing'] as const

/** Limits mirrored from Matter's `bots/ask` payload validation. */
export const ASK_QUESTION_MAX = 140
export const ASK_OPTIONS_MAX = 4
export const ASK_OPTION_KEY_MAX = 32
export const ASK_OPTION_LABEL_MAX = 20
export const ASK_ID_MAX = 400

/** Dependencies injected into the ask tool definitions. */
export interface AskToolDeps {
  readonly store: BotsStore
  readonly matter: BotMatter
  /** Await storage readiness to check issue ownership. */
  readonly ready: Promise<DshBotsDomain>
  /** Clock override for deterministic tests. */
  readonly now: () => number
  readonly logger?: { warn?(message: string): void; info?(message: string): void; debug?(message: string): void }
}

class AskToolError extends HarnessError {
  readonly details?: unknown
  constructor(code: string, message: string, details?: unknown) {
    super(message, code)
    this.name = 'AskToolError'
    this.details = details
  }
}

function askToolError(code: string, message: string, details?: unknown): AskToolError {
  return new AskToolError(code, message, details)
}

async function withAskErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof RemoteError) throw new AskToolError(error.code, error.message, error.details)
    throw error
  }
}

const askOptionZod = z.object({
  key: z.string().trim().min(1).max(ASK_OPTION_KEY_MAX),
  label: z.string().trim().min(1).max(ASK_OPTION_LABEL_MAX),
}).strict()

const askArgsZod = z.object({
  issueId: z.string().trim().min(1).max(200),
  askId: z.string().trim().min(1).max(200),
  question: z.string().trim().min(1).max(ASK_QUESTION_MAX),
  options: z.array(askOptionZod).max(ASK_OPTIONS_MAX).optional(),
  recommendedKey: z.string().trim().min(1).max(ASK_OPTION_KEY_MAX).optional(),
  multi: z.boolean().optional(),
  askFreeText: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
  const options = value.options ?? []
  const seen = new Set<string>()
  for (const [index, option] of options.entries()) {
    if (seen.has(option.key)) {
      ctx.addIssue({ code: 'custom', path: ['options', index, 'key'], message: 'duplicate option key' })
    }
    seen.add(option.key)
  }
  if (value.recommendedKey !== undefined && !seen.has(value.recommendedKey)) {
    ctx.addIssue({ code: 'custom', path: ['recommendedKey'], message: 'must match one option key' })
  }
})

const stateArgsZod = z.object({
  issueId: z.string().trim().min(1).max(200),
  state: z.enum(DIRECT_BOT_STATES),
}).strict()

const readArgsZod = z.object({
  issueId: z.string().trim().min(1).max(200),
  askId: z.string().trim().min(1).max(200),
}).strict()

const askOutputSchema = obj({
  askId: req(str()),
  issueId: req(str()),
  state: req(str()),
}, 'Ask receipt; the ask and its `needs_you` state were written to the issue timeline.')

const stateOutputSchema = obj({
  issueId: req(str()),
  state: req(str()),
}, 'State receipt; the secondary state was written to the issue timeline.')

const readOutputSchema = obj({
  answered: req(booleanType()),
  choices: arr(str(), 'Chosen option keys, when the owner picked options.'),
  text: str('Owner free-text answer, when supplied.'),
  at: integer('Answer instant in epoch milliseconds.'),
}, 'Answer read back for one ask.')

function parsePayloadJson(item: MatterActivityItem): Record<string, unknown> | undefined {
  if (typeof item.payloadJson !== 'string' || item.payloadJson.length === 0) return undefined
  try {
    const parsed = JSON.parse(item.payloadJson) as unknown
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

/** Bot ids and display names are the only `by`/`askedBy` values tools write. */
function botIdentity(domain: DshBotsDomain, botId: string): { readonly id: string; readonly name: string } {
  const row = domain.table('bots').get(botId) as { readonly name?: unknown } | undefined
  const name = typeof row?.name === 'string' && row.name.length > 0 ? row.name : botId
  return { id: botId, name }
}

/**
 * Build the three Bot Home ask/state tools.
 * @param deps - store, Matter bridge, domain readiness, clock and logger.
 * @returns ordered tool definitions with strict parameters and bounded outputs.
 */
export function createAskTools(deps: AskToolDeps): BotToolDefinition[] {
  const { store, matter, ready, now, logger } = deps
  let writeSeq = 0
  const nextWriteSeq = (): number => {
    writeSeq += 1
    return writeSeq
  }

  const callerOf = async (exec: Parameters<typeof requireToolCallerBot>[1]): Promise<{ readonly botId: string; readonly sessionId: string }> => {
    return await requireToolCallerBot(store, exec, { label: 'Bot ask tools', error: askToolError })
  }

  /** Verify issue ownership for one calling Bot; throws `bots/forbidden` when unbound. */
  const requireOwnedIssue = async (botId: string, issueId: string): Promise<DshBotsDomain> => {
    const domain = await ready
    if (!botOwnsIssue(domain, botId, issueId)) {
      throw askToolError('bots/forbidden', 'Matter issue is not bound to this Bot', { reason: 'issue-not-bound', issueId })
    }
    return domain
  }

  const askOwnerTool = authoredTool({
    name: 'ask_owner',
    description:
      'Ask the owner a decision question on one Matter issue bound to this Bot. Writes a `needs_you` secondary state plus a `bots/ask` row to the issue timeline; the owner answers from the Bots panel and the answer is read back with `read_answer`.',
    parameters: {
      issueId: req(str('Matter issue bound to this Bot.')),
      askId: req(str('Stable ask id for this question; reusing it after an answer starts a new ask occurrence.')),
      question: req(str('Question for the owner; at most 140 characters.')),
      options: arr(obj({
        key: req(str('Stable option key; at most 32 characters.')),
        label: req(str('Option label shown to the owner; at most 20 characters.')),
      }), 'Selectable answer options (0 to 4).'),
      recommendedKey: str('Recommended option key; must match one option.'),
      multi: booleanType('Allow selecting several options.'),
      askFreeText: booleanType('Allow a free-text answer (defaults to allowed).'),
    },
    output: { schema: askOutputSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(askArgsZod, rawArgs)
      const caller = await callerOf(exec)
      return await withAskErrors(async () => {
        const domain = await requireOwnedIssue(caller.botId, args.issueId)
        const bot = botIdentity(domain, caller.botId)
        const at = now()
        const askId = args.askId
        const options = (args.options ?? []).map(option => ({ key: option.key, label: option.label }))
        const seq = nextWriteSeq()
        await matter.appendBotTimeline({
          requestId: `ask-state:${args.issueId}:${askId}:${at}:${seq}`,
          issueId: args.issueId,
          sourceKind: 'dsh-bot-state',
          sourceId: `${caller.sessionId}:ask:${askId}:${at}:${seq}`,
          event: 'bots/state',
          actorId: `dsh:${caller.sessionId}`,
          at,
          payload: { state: 'needs_you', by: bot.id, since: at },
        })
        await matter.appendBotTimeline({
          requestId: `ask:${args.issueId}:${askId}:${at}:${seq}`,
          issueId: args.issueId,
          sourceKind: 'dsh-bot-ask',
          sourceId: `${askId}:${at}:${seq}`,
          event: 'bots/ask',
          actorId: `dsh:${caller.sessionId}`,
          at,
          payload: {
            askId,
            question: args.question,
            options,
            ...(args.recommendedKey === undefined ? {} : { recommendedKey: args.recommendedKey }),
            ...(args.multi === undefined ? {} : { multi: args.multi }),
            ...(args.askFreeText === undefined ? {} : { askFreeText: args.askFreeText }),
            askedBy: bot.name,
            askedAt: at,
          },
        })
        return { askId, issueId: args.issueId, state: 'needs_you' }
      })
    },
  })

  const setStateTool = authoredTool({
    name: 'set_state',
    description:
      'Write this Bot\'s secondary activity state for one Matter issue bound to this Bot: `working`, `waiting`, or `reviewing`. Use `ask_owner` to enter `needs_you`.',
    parameters: {
      issueId: req(str('Matter issue bound to this Bot.')),
      state: {
        type: 'string',
        enum: [...DIRECT_BOT_STATES],
        required: true,
        description: 'Secondary state to write; `needs_you` is reserved for `ask_owner`.',
      },
    },
    output: { schema: stateOutputSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(stateArgsZod, rawArgs)
      const caller = await callerOf(exec)
      return await withAskErrors(async () => {
        const domain = await requireOwnedIssue(caller.botId, args.issueId)
        const bot = botIdentity(domain, caller.botId)
        const at = now()
        const seq = nextWriteSeq()
        await matter.appendBotTimeline({
          requestId: `state:${args.issueId}:${caller.sessionId}:${at}:${seq}`,
          issueId: args.issueId,
          sourceKind: 'dsh-bot-state',
          sourceId: `${caller.sessionId}:state:${at}:${seq}`,
          event: 'bots/state',
          actorId: `dsh:${caller.sessionId}`,
          at,
          payload: { state: args.state, by: bot.id, since: at },
        })
        return { issueId: args.issueId, state: args.state }
      })
    },
  })

  const readAnswerTool = authoredTool({
    name: 'read_answer',
    description:
      'Read back the owner\'s answer to one ask on a Matter issue bound to this Bot. Returns the first `bots/answer` after the latest `bots/ask` with that `askId` within the newest 1000 activity rows.',
    parameters: {
      issueId: req(str('Matter issue bound to this Bot.')),
      askId: req(str('Ask id previously written with `ask_owner`.')),
    },
    output: { schema: readOutputSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(readArgsZod, rawArgs)
      const caller = await callerOf(exec)
      return await withAskErrors(async () => {
        await requireOwnedIssue(caller.botId, args.issueId)
        let latestAskSeq: number | undefined
        const answers: MatterActivityItem[] = []
        let beforeSeq: number | undefined
        // Newest-first pages; stop once both the latest ask and a later answer
        // are seen, or the page cap (10 x 100 rows) is reached.
        for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
          const page = await matter.getIssueActivity({
            issueId: args.issueId,
            limit: 100,
            ...(beforeSeq === undefined ? {} : { beforeSeq }),
          })
          for (const item of page.items) {
            const payload = parsePayloadJson(item)
            if (payload === undefined || payload.askId !== args.askId) continue
            if (item.eventType === 'bots/ask') {
              if (latestAskSeq === undefined || item.seq > latestAskSeq) latestAskSeq = item.seq
            } else if (item.eventType === 'bots/answer') {
              answers.push(item)
            }
          }
          const askSeq = latestAskSeq
          if (askSeq !== undefined && answers.some(item => item.seq > askSeq)) break
          if (page.nextBeforeSeq === undefined || page.items.length === 0) break
          beforeSeq = page.nextBeforeSeq
        }
        // An answer counts only when it is later than the latest ask for this
        // askId; without an ask row in the page the earliest answer wins.
        const eligible = latestAskSeq === undefined
          ? answers
          : answers.filter(item => item.seq > latestAskSeq)
        eligible.sort((left, right) => left.seq - right.seq)
        const answer = eligible[0]
        logger?.debug?.(`dsh-bots ask tool read_answer issue=${args.issueId} ask=${args.askId}`)
        if (answer === undefined) return { answered: false }
        const payload = parsePayloadJson(answer) ?? {}
        const choices = Array.isArray(payload.choices)
          ? payload.choices.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
          : undefined
        const text = typeof payload.text === 'string' && payload.text.length > 0 ? payload.text : undefined
        return {
          answered: true,
          ...(choices === undefined || choices.length === 0 ? {} : { choices }),
          ...(text === undefined ? {} : { text }),
          at: answer.at,
        }
      })
    },
  })

  return [askOwnerTool, setStateTool, readAnswerTool]
}
