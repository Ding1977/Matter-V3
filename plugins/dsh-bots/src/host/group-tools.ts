/**
 * Model-facing group tools (`bot_group_send`, `bot_group_ask`,
 * `bot_group_handoff`) available only to Matter-mode Bot Home sessions.
 *
 * Every call verifies the calling Bot is a Home-session member of the room;
 * non-member rooms and non-member mentions are refused with `bots/forbidden`.
 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  defineTool,
  ToolArgsError,
  ToolContextUnavailableError,
  type ParameterSchemaSpec as PS,
  type ToolRunContext,
  type ValueSchemaSpec as VS,
} from '@deepseek-ai/dsh-tools'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type { BotActivity } from './activity.ts'
import type { BotGroups } from './groups.ts'
import { installMatterTools, type ActivityToolDefinition } from './tools.ts'

/** Complete ordered list of group model tools. */
export const GROUP_TOOL_NAMES = ['bot_group_send', 'bot_group_ask', 'bot_group_handoff'] as const

/** Dependencies injected into group tool definitions. */
export interface GroupToolDeps {
  readonly activity: BotActivity
  readonly groups: BotGroups
}

class GroupToolError extends HarnessError {
  readonly details?: unknown
  constructor(code: string, message: string, details?: unknown) {
    super(message, code)
    this.name = 'GroupToolError'
    this.details = details
  }
}

async function withGroupErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof RemoteError) throw new GroupToolError(error.code, error.message, error.details)
    throw error
  }
}

function parseArgs<T>(schema: z.ZodType<T>, raw: unknown): T {
  const checked = schema.safeParse(raw)
  if (!checked.success) {
    throw new ToolArgsError(checked.error.issues.map(issue => `${issue.path.join('.') || 'arguments'}: ${issue.message}`))
  }
  return checked.data
}

function agentSessionId(exec: ToolRunContext): string | undefined {
  const agent = exec.agent as { readonly id?: unknown; readonly session?: { readonly id?: unknown } } | undefined
  if (agent === undefined) return undefined
  const fromSession = agent.session?.id
  if (typeof fromSession === 'string' && fromSession.length > 0) return fromSession
  return typeof agent.id === 'string' && agent.id.length > 0 ? agent.id : undefined
}

async function requireCallerBot(activity: BotActivity, exec: ToolRunContext): Promise<string> {
  if (exec.agent === undefined) {
    throw new ToolContextUnavailableError('group tools require an Agent session')
  }
  const sessionId = agentSessionId(exec)
  if (sessionId === undefined) {
    throw new GroupToolError('bots/forbidden', 'group tools operate only in a Bot Home session', { reason: 'not-a-bot-session' })
  }
  const botId = await activity.botIdForHomeSession(sessionId)
  if (botId === undefined) {
    throw new GroupToolError('bots/forbidden', 'group tools operate only in a Bot Home session', { reason: 'not-a-bot-session' })
  }
  return botId
}

const str = (description?: string): VS => ({ type: 'string', ...(description === undefined ? {} : { description }) })
const integer = (description?: string): VS => ({ type: 'integer', ...(description === undefined ? {} : { description }) })
const boolean = (description?: string): VS => ({ type: 'boolean', ...(description === undefined ? {} : { description }) })
const json = (description?: string): VS => ({ type: 'json', ...(description === undefined ? {} : { description }) })
const req = <T extends VS>(value: T): T & { readonly required: true } => ({ ...value, required: true })
const arr = (items: VS, description?: string): VS => ({
  type: 'array',
  items,
  ...(description === undefined ? {} : { description }),
})
const obj = (properties: Record<string, VS & { readonly required?: true }> = {}, description?: string): VS => ({
  type: 'object',
  properties: properties as PS,
  additionalProperties: false,
  ...(description === undefined ? {} : { description }),
})

function renderJson(_args: unknown, value: unknown): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

type AuthoredTool = {
  name: string
  description: string
  parameters: PS
  output: { schema: VS; render(args: unknown, value: unknown): { type: 'text'; text: string }[] }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
}
const authoredTool = defineTool as unknown as (options: AuthoredTool) => ActivityToolDefinition

const sendResultSchema = obj({
  quiet: req(boolean('True when the Bot quiet marker suppressed all forwarding.')),
  message: json('Saved room message summary when not quiet.'),
  effectiveFollowUps: req({ type: 'string', enum: ['queue', 'steer'], description: 'Effective delivery mode; steer requires an explicit request and a running target.' }),
  deliveredTo: arr(json(), 'Members whose outbox digest accepted this message (messageId is filled after delivery).'),
  ambiguousMentions: arr(str(), 'Mention tokens that matched more than one member and were not triggered.'),
}, 'Group message send result.')
const requestResultSchema = obj({
  requestId: req(str()),
  roomId: req(str()),
  fromBotId: req(str()),
  toBotId: req(str()),
  kind: req({ type: 'string', enum: ['handoff', 'peer'] }),
  state: req({ type: 'string', enum: ['sending', 'sent', 'failed', 'unknown', 'done'] }),
  payload: str(),
  depth: req(integer()),
  chainId: req(str()),
  retries: req(integer()),
  messageId: str(),
  lastError: str(),
  createdAt: req(integer()),
  updatedAt: req(integer()),
  rev: req(integer()),
}, 'Group request state.')

const maxBytesRefine = (maxBytes: number) => (value: string): boolean => Buffer.byteLength(value, 'utf8') <= maxBytes

const sendArgsZod = z.object({
  roomId: z.string().min(1).max(200),
  text: z.string().min(1).refine(maxBytesRefine(8192), { message: 'text must not exceed 8192 UTF-8 bytes' }),
  mentions: z.array(z.string().min(1).max(200)).max(50).optional(),
}).strict()
const askArgsZod = z.object({
  roomId: z.string().min(1).max(200),
  toBotId: z.string().min(1).max(200),
  question: z.string().min(1).refine(maxBytesRefine(8192), { message: 'question must not exceed 8192 UTF-8 bytes' }),
  requestId: z.string().min(1).max(128),
}).strict()
const handoffArgsZod = z.object({
  roomId: z.string().min(1).max(200),
  toBotId: z.string().min(1).max(200),
  task: z.string().min(1).refine(maxBytesRefine(8192), { message: 'task must not exceed 8192 UTF-8 bytes' }),
  requestId: z.string().min(1).max(128),
}).strict()

/**
 * Build the three group coordinator tools.
 * @param deps - Activity ownership lookup and BotGroups service.
 * @returns ordered tool definitions with strict parameters and bounded outputs.
 */
export function createGroupTools(deps: GroupToolDeps): ActivityToolDefinition[] {
  const { activity, groups } = deps
  const sendTool = authoredTool({
    name: 'bot_group_send',
    description:
      'Send one message to a room this Bot belongs to. Members mentioned by Bot id or unique display name (or all members in replyMode all) receive a bounded digest in their own session. The quiet marker NO_REPLY from a Bot is not forwarded. Returns whether the message was suppressed, the saved message, and ambiguous mentions that triggered no one.',
    parameters: {
      roomId: req(str('Group room id.')),
      text: req(str('Room message text, up to 8 KiB UTF-8; longer text is rejected.')),
      mentions: arr(str('Bot id or unique display name; explicit mentions must be room members.'), 'Optional recipients; text @mentions are also resolved.'),
    },
    output: { schema: sendResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(sendArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withGroupErrors(async () => {
        const result = await groups.sendMessage({
          roomId: args.roomId,
          author: { kind: 'bot', id: botId },
          text: args.text,
          ...(args.mentions === undefined ? {} : { mentions: args.mentions }),
        })
        return {
          quiet: result.quiet,
          ...(result.message === undefined ? {} : { message: result.message }),
          effectiveFollowUps: result.effectiveFollowUps,
          deliveredTo: result.deliveredTo,
          ambiguousMentions: result.ambiguousMentions,
        }
      })
    },
  })

  const askTool = authoredTool({
    name: 'bot_group_ask',
    description:
      'Ask another Bot member a question in a room. requestId is the idempotent request key: replaying it returns the same request; failed or unknown requests may be retried at most three times. Depth and per-chain budgets are enforced and rejected requests are recorded. Returns the request state.',
    parameters: {
      roomId: req(str('Group room id.')),
      toBotId: req(str('Target member Bot id; a member of the same room.')),
      question: req(str('Question text, up to 8 KiB UTF-8; longer text is rejected.')),
      requestId: req(str('Stable request id used for idempotency and retry accounting.')),
    },
    output: { schema: requestResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(askArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withGroupErrors(async () => await groups.requestBot({
        roomId: args.roomId,
        fromBotId: botId,
        toBotId: args.toBotId,
        text: args.question,
        requestId: args.requestId,
        kind: 'peer',
      }))
    },
  })

  const handoffTool = authoredTool({
    name: 'bot_group_handoff',
    description:
      'Hand a task to another Bot member in a room. requestId is the idempotent request key: replaying it returns the same request; failed or unknown requests may be retried at most three times. Depth and per-chain budgets are enforced and rejected requests are recorded. Returns the request state.',
    parameters: {
      roomId: req(str('Group room id.')),
      toBotId: req(str('Target member Bot id; a member of the same room.')),
      task: req(str('Handoff task text, up to 8 KiB UTF-8; longer text is rejected.')),
      requestId: req(str('Stable request id used for idempotency and retry accounting.')),
    },
    output: { schema: requestResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(handoffArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withGroupErrors(async () => await groups.requestBot({
        roomId: args.roomId,
        fromBotId: botId,
        toBotId: args.toBotId,
        text: args.task,
        requestId: args.requestId,
        kind: 'handoff',
      }))
    },
  })

  const definitions = [sendTool, askTool, handoffTool]
  if (definitions.length !== GROUP_TOOL_NAMES.length) throw new Error('Group tool registration is inconsistent')
  return definitions
}

/**
 * Register group tools at the plugin root and restrict them to Matter-mode
 * sessions.
 * @param ctx - plugin context owning the `tools` and `agents` services.
 * @param definitions - group tool definitions.
 */
export function installGroupTools(ctx: Context, definitions: readonly ActivityToolDefinition[]): void {
  installMatterTools(ctx, definitions, 'Group')
}
