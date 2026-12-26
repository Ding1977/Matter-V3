/**
 * Model-facing Activity tools for the Matter coordinator preset.
 *
 * Exactly ten tools are registered: list, get, link, unlink, transition,
 * settle, ask, wait, promote, adopt. User-only authority actions (create,
 * answer) and worker tools are deliberately not provided. Every call operates
 * only on Activities owned by the calling Bot Home session.
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import {
  defineTool,
  ToolArgsError,
  ToolContextUnavailableError,
  type ParameterSchemaSpec as PS,
  type ToolDefinition,
  type ToolRunContext,
  type ValueSchemaSpec as VS,
} from '@deepseek-ai/dsh-tools'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type { BotActivity } from './activity.ts'
import { ACTIVITY_LINK_KINDS } from './activity.ts'
import { getHostService } from './home-session.ts'
import type { BotMatter } from './matter.ts'
import {
  ACTIVITY_STATUSES,
  BotTransition,
} from './transition.ts'

/** Complete ordered list of Activity model tools. */
export const ACTIVITY_TOOL_NAMES = [
  'activity_list',
  'activity_get',
  'activity_link',
  'activity_unlink',
  'activity_transition',
  'activity_settle',
  'activity_ask',
  'activity_wait',
  'activity_promote',
  'activity_adopt',
] as const

/** Dependencies injected into the Activity tool definitions. */
export interface ActivityToolDeps {
  readonly activity: BotActivity
  readonly transition: BotTransition
  /** S4 Matter binding service; when omitted promote/adopt return `bots/not-ready`. */
  readonly matter?: BotMatter
}

class BotToolError extends HarnessError {
  readonly details?: unknown
  constructor(code: string, message: string, details?: unknown) {
    super(message, code)
    this.name = 'BotToolError'
    this.details = details
  }
}

async function withRemoteErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof RemoteError) {
      throw new BotToolError(error.code, error.message, error.details)
    }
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

async function callerBotId(activity: BotActivity, exec: ToolRunContext): Promise<string | undefined> {
  const sessionId = agentSessionId(exec)
  if (sessionId === undefined) return undefined
  return await activity.botIdForHomeSession(sessionId)
}

async function requireCallerBot(activity: BotActivity, exec: ToolRunContext): Promise<string> {
  if (exec.agent === undefined) {
    throw new ToolContextUnavailableError('activity tool requires an Agent session')
  }
  const botId = await callerBotId(activity, exec)
  if (botId === undefined) {
    throw new BotToolError('bots/forbidden', 'activity tools operate only in a Bot Home session', {
      reason: 'not-a-bot-session',
    })
  }
  return botId
}

// Schema DSL helpers for the DSH tool registry.
const str = (description?: string) => ({ type: 'string' as const, ...(description === undefined ? {} : { description }) })
const integer = (description?: string) => ({ type: 'integer' as const, ...(description === undefined ? {} : { description }) })
const boolean = (description?: string) => ({ type: 'boolean' as const, ...(description === undefined ? {} : { description }) })
const number = (description?: string) => ({ type: 'number' as const, ...(description === undefined ? {} : { description }) })
const json = () => ({ type: 'json' as const })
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
export type ActivityToolDefinition = ToolDefinition & { readonly name: string }
const authoredTool = defineTool as unknown as (options: AuthoredTool) => ActivityToolDefinition

const STATUS_ENUM = [...ACTIVITY_STATUSES] as const
const LINK_KIND_ENUM = [...ACTIVITY_LINK_KINDS] as const
const blockerInputZod = z.object({
  kind: z.enum(['human', 'external']),
  question: z.string().max(4000).optional(),
  options: z.array(z.string().max(200)).max(20).optional(),
  reason: z.string().max(4000).optional(),
  wakeRef: z.string().max(512).optional(),
}).strict()
const blockerDsl = obj({
  kind: req({ type: 'string', enum: ['human', 'external'], description: 'Who the Activity is blocked on.' }),
  question: str('Question for the owner when kind is human.'),
  options: arr(str(), 'Choices offered with a human question.'),
  reason: str('Why the Activity waits when kind is external.'),
  wakeRef: str('Opaque reference for the external wake condition.'),
})
const requestIdDsl = str('Idempotency key; omitted generates one automatically and records it on the audit event.')

const matterBindingSchema = obj({
  issueId: req(str()),
  rev: integer(),
  statusConfirmedAt: number(),
  stale: req({ type: 'boolean' }),
  bindingState: req({ type: 'string', enum: ['active', 'trashed'] }),
  questionCommentId: str(),
})
const summarySchema = obj({
  activityId: req(str()),
  displayId: req(str()),
  number: integer(),
  issueId: str(),
  botId: req(str()),
  hostId: str(),
  title: req(str()),
  status: req({ type: 'string', enum: STATUS_ENUM }),
  blocker: req(json()),
  execution: req(json()),
  rev: req(integer()),
  updatedAt: req(number()),
  linkKinds: arr(str()),
  matter: matterBindingSchema,
})
const detailSchema = obj({
  activityId: req(str()),
  displayId: req(str()),
  number: integer(),
  issueId: str(),
  botId: req(str()),
  hostId: str(),
  title: req(str()),
  status: req({ type: 'string', enum: STATUS_ENUM }),
  blocker: req(json()),
  execution: req(json()),
  rev: req(integer()),
  updatedAt: req(number()),
  linkKinds: arr(str()),
  description: str(),
  links: arr(json()),
  recentEvents: arr(json()),
  matter: matterBindingSchema,
})
const linkSchema = obj({
  linkId: req(str()),
  activityId: req(str()),
  kind: req({ type: 'string', enum: LINK_KIND_ENUM }),
  value: req(str()),
  label: str(),
  createdAt: req(number()),
  createdBy: req(str()),
})
const linkResultSchema = obj({
  link: req(linkSchema),
  created: req({ type: 'boolean' }),
})
const unlinkResultSchema = obj({
  removed: req({ type: 'boolean' }),
})
const listResultSchema = obj({
  activities: req(arr(summarySchema)),
  total: req(integer()),
})

const transitionArgsZod = z.object({
  activityId: z.string().min(1).max(200),
  expectedRev: z.number().int().min(0),
  status: z.enum(STATUS_ENUM).optional(),
  blocker: z.union([blockerInputZod, z.null()]).optional(),
  requestId: z.string().min(1).max(128).optional(),
}).strict()
const settleArgsZod = z.object({
  activityId: z.string().min(1).max(200),
  expectedRev: z.number().int().min(0),
  outcome: z.enum(['done', 'canceled', 'duplicate']),
  evidence: z.string().max(4096).optional(),
  requestId: z.string().min(1).max(128).optional(),
  force: z.boolean().optional(),
  forceReason: z.string().max(512).optional(),
}).strict()
const askArgsZod = z.object({
  activityId: z.string().min(1).max(200),
  expectedRev: z.number().int().min(0),
  question: z.string().min(1).max(4000),
  options: z.array(z.string().max(200)).max(20).optional(),
  requestId: z.string().min(1).max(128).optional(),
}).strict()
const waitArgsZod = z.object({
  activityId: z.string().min(1).max(200),
  expectedRev: z.number().int().min(0),
  reason: z.string().min(1).max(4000),
  wakeRef: z.string().max(512).optional(),
  requestId: z.string().min(1).max(128).optional(),
}).strict()
const promoteArgsZod = z.object({
  activityId: z.string().min(1).max(200),
  expectedRev: z.number().int().min(0),
  requestId: z.string().min(1).max(200).optional(),
}).strict()
const adoptArgsZod = z.object({
  issueId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200).optional(),
}).strict()
const listArgsZod = z.object({
  status: z.enum(STATUS_ENUM).optional(),
  blockerKind: z.enum(['human', 'external', 'none']).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict()
const getArgsZod = z.object({
  activityId: z.string().min(1).max(200).optional(),
  issueId: z.string().min(1).max(200).optional(),
}).strict().refine(value => value.activityId !== undefined || value.issueId !== undefined, {
  message: 'activityId or issueId is required',
})
const linkArgsZod = z.object({
  activityId: z.string().min(1).max(200),
  kind: z.enum(LINK_KIND_ENUM),
  value: z.string().min(1).max(2048),
  label: z.string().max(512).optional(),
  requestId: z.string().min(1).max(128).optional(),
}).strict()
const unlinkArgsZod = z.object({
  activityId: z.string().min(1).max(200),
  kind: z.enum(LINK_KIND_ENUM),
  value: z.string().min(1).max(2048),
  requestId: z.string().min(1).max(128).optional(),
}).strict()

/**
 * Build the eight Activity coordinator tools.
 * @param deps - Activity read/write services shared with the Host.
 * @returns ordered tool definitions with strict parameters and outputs.
 */
export function createActivityTools(deps: ActivityToolDeps): ActivityToolDefinition[] {
  const { activity, transition, matter } = deps

  const listTool = authoredTool({
    name: 'activity_list',
    description:
      'List Activity summaries owned by this Bot, newest updates first. Returns matching summaries and the total before limit.',
    parameters: {
      status: { type: 'string', enum: STATUS_ENUM, description: 'Only return Activities in this main status.' },
      blockerKind: {
        type: 'string',
        enum: ['human', 'external', 'none'],
        description: 'Only return Activities with this blocker kind; none matches unblocked Activities.',
      },
      limit: integer('Maximum rows returned; default 20, range 1–100.'),
    },
    output: { schema: listResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(listArgsZod, rawArgs)
      return await withRemoteErrors(async () => {
        const botId = await callerBotId(activity, exec)
        if (botId === undefined) return { activities: [], total: 0 }
        return await activity.listForTool({
          botId,
          ...(args.status === undefined ? {} : { status: args.status }),
          ...(args.blockerKind === undefined ? {} : { blockerKind: args.blockerKind }),
          ...(args.limit === undefined ? {} : { limit: args.limit }),
        })
      })
    },
  })

  const getTool = authoredTool({
    name: 'activity_get',
    description:
      'Read one Activity owned by this Bot: main state, blocker, derived execution rollup, links, and recent event summaries.',
    parameters: {
      activityId: str('Activity id returned by a previous read. Prefer this over issueId.'),
      issueId: str('Bound Matter issue id, for example ISS-12, when activityId is unknown.'),
    },
    output: { schema: detailSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(getArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withRemoteErrors(async () => {
        let activityId = args.activityId
        if (activityId === undefined) {
          const found = await activity.findByIssueId(args.issueId as string)
          if (found === undefined) {
            throw new BotToolError('bots/not-found', `activity for issue "${args.issueId as string}" does not exist`, {
              issueId: args.issueId,
            })
          }
          activityId = found.activityId
        } else {
          await activity.requireOwnedSidecar(activityId, botId)
        }
        await activity.requireOwnedSidecar(activityId, botId)
        return await activity.getActivityDetail(activityId)
      })
    },
  })

  const linkTool = authoredTool({
    name: 'activity_link',
    description:
      'Attach one native external key or URL to Activity. Linking the same kind and value again returns the existing link.',
    parameters: {
      activityId: req(str('Activity to update.')),
      kind: req({
        type: 'string',
        enum: LINK_KIND_ENUM,
        description: 'Link kind: dispatch, pr, dsp, apr, url, file, or automation.',
      }),
      value: req(str('Native literal key or URL, for example ISS-12, a PR URL, or a dispatch id.')),
      label: str('Optional short display label.'),
      requestId: requestIdDsl,
    },
    output: { schema: linkResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(linkArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      const requestId = args.requestId ?? `req_${randomUUID()}`
      const run = () => withRemoteErrors(async () => {
        await activity.requireOwnedSidecar(args.activityId, botId)
        return await activity.link({
          activityId: args.activityId,
          kind: args.kind,
          value: args.value,
          ...(args.label === undefined ? {} : { label: args.label }),
          createdBy: botId,
          requestId,
        })
      })
      if (args.requestId === undefined) return await run()
      const { requestId: _requestId, ...fingerprint } = args
      return await activity.runIdempotent('tool:activity_link', args.requestId, fingerprint, run)
    },
  })

  const unlinkTool = authoredTool({
    name: 'activity_unlink',
    description:
      'Remove one external link from Activity by kind and value. Removing a missing link is a no-op and returns removed false.',
    parameters: {
      activityId: req(str('Activity to update.')),
      kind: req({ type: 'string', enum: LINK_KIND_ENUM, description: 'Link kind to remove.' }),
      value: req(str('Exact value used when the link was created.')),
      requestId: requestIdDsl,
    },
    output: { schema: unlinkResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(unlinkArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      const requestId = args.requestId ?? `req_${randomUUID()}`
      const run = () => withRemoteErrors(async () => {
        await activity.requireOwnedSidecar(args.activityId, botId)
        return await activity.unlink({
          activityId: args.activityId,
          kind: args.kind,
          value: args.value,
          createdBy: botId,
          requestId,
        })
      })
      if (args.requestId === undefined) return await run()
      const { requestId: _requestId, ...fingerprint } = args
      return await activity.runIdempotent('tool:activity_unlink', args.requestId, fingerprint, run)
    },
  })

  const transitionTool = authoredTool({
    name: 'activity_transition',
    description:
      'Change the main status and/or blocker of Activity. Pass the rev from your last read as expectedRev; a stale rev conflicts instead of overwriting. Returns the updated Activity detail.',
    parameters: {
      activityId: req(str('Activity to update.')),
      expectedRev: req(integer('Current rev from the last read.')),
      status: {
        type: 'string',
        enum: STATUS_ENUM,
        description: 'Target main status. Terminal statuses are reached through activity_settle.',
      },
      blocker: {
        oneOf: [blockerDsl, { type: 'null' }],
        description: 'New blocker object to set, or null to clear; omit to keep the current blocker.',
      },
      requestId: requestIdDsl,
    },
    output: { schema: detailSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(transitionArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withRemoteErrors(async () => {
        await activity.requireOwnedSidecar(args.activityId, botId)
        return await transition.transition(args, { kind: 'bot', id: botId })
      })
    },
  })

  const settleTool = authoredTool({
    name: 'activity_settle',
    description:
      'Close Activity as done, canceled, or duplicate. Clearing any blocker first is required; done requires non-empty delivery evidence unless a Matter deliverable already exists. Bound Activities pass Matter close gates before status changes. An active Automation link blocks done unless force and forceReason are supplied, and the forced reason is recorded. Returns the updated Activity detail.',
    parameters: {
      activityId: req(str('Activity to update.')),
      expectedRev: req(integer('Current rev from the last read.')),
      outcome: req({ type: 'string', enum: ['done', 'canceled', 'duplicate'], description: 'Terminal main status.' }),
      evidence: str('Delivery evidence or brief outcome reason; required when outcome is done.'),
      force: boolean('Force done while an active Automation is linked; requires forceReason.'),
      forceReason: str('Reason recorded in the settle event when force is true.'),
      requestId: requestIdDsl,
    },
    output: { schema: detailSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(settleArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withRemoteErrors(async () => {
        await activity.requireOwnedSidecar(args.activityId, botId)
        return await transition.settle(args, { kind: 'bot', id: botId })
      })
    },
  })

  const askTool = authoredTool({
    name: 'activity_ask',
    description:
      'Set a human blocker with a question and optional choices, then end the turn. On a Matter-bound Activity the question is also posted as a Matter issue comment and must be answered there. Returns the updated Activity detail including the generated askEventId on the blocker.',
    parameters: {
      activityId: req(str('Activity to update.')),
      expectedRev: req(integer('Current rev from the last read.')),
      question: req(str('Decision needed from the owner.')),
      options: arr(str(), 'Optional choices the owner can pick from.'),
      requestId: requestIdDsl,
    },
    output: { schema: detailSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(askArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withRemoteErrors(async () => {
        await activity.requireOwnedSidecar(args.activityId, botId)
        return await transition.ask(args, { kind: 'bot', id: botId })
      })
    },
  })

  const waitTool = authoredTool({
    name: 'activity_wait',
    description:
      'Set an external blocker with a reason and optional wake reference. Use this instead of polling. Returns the updated Activity detail.',
    parameters: {
      activityId: req(str('Activity to update.')),
      expectedRev: req(integer('Current rev from the last read.')),
      reason: req(str('External condition being waited on, such as CI or an external reply.')),
      wakeRef: str('Optional opaque reference for the external wake condition.'),
      requestId: requestIdDsl,
    },
    output: { schema: detailSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(waitArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withRemoteErrors(async () => {
        await activity.requireOwnedSidecar(args.activityId, botId)
        return await transition.wait(args, { kind: 'bot', id: botId })
      })
    },
  })

  const promoteTool = authoredTool({
    name: 'activity_promote',
    description:
      'Bind this Activity to a newly created Matter issue. Retrying with the same requestId returns the same issue; the updated Activity displays the Matter issue id.',
    parameters: {
      activityId: req(str('Activity to bind.')),
      expectedRev: req(integer('Current rev from the last read.')),
      requestId: requestIdDsl,
    },
    output: { schema: detailSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(promoteArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      if (matter === undefined) {
        throw new BotToolError('bots/not-ready', 'Matter binding is not configured', { service: 'matter', reason: 'matter-not-configured' })
      }
      return await withRemoteErrors(async () => {
        await activity.requireOwnedSidecar(args.activityId, botId)
        const requestId = args.requestId ?? `activity:${args.activityId}:promote`
        return await matter.promote({
          activityId: args.activityId,
          expectedRev: args.expectedRev,
          requestId,
          explicitRequestId: args.requestId !== undefined,
          actor: { kind: 'bot', id: botId },
        })
      })
    },
  })

  const adoptTool = authoredTool({
    name: 'activity_adopt',
    description:
      'Create an Activity bound to an existing Matter issue without assigning a local number. Rejects an issue that is already bound to another active Activity.',
    parameters: {
      issueId: req(str('Existing Matter issue id, for example ISS-12.')),
      requestId: requestIdDsl,
    },
    output: { schema: detailSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(adoptArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      const sessionId = agentSessionId(exec)
      if (sessionId === undefined) throw new ToolContextUnavailableError('activity_adopt requires an Agent session')
      if (matter === undefined) {
        throw new BotToolError('bots/not-ready', 'Matter binding is not configured', { service: 'matter', reason: 'matter-not-configured' })
      }
      return await withRemoteErrors(async () => {
        return await matter.adopt({
          issueId: args.issueId,
          requestId: args.requestId ?? `req_${randomUUID()}`,
          explicitRequestId: args.requestId !== undefined,
          botId,
          ownerSessionId: sessionId,
          actor: { kind: 'bot', id: botId },
        })
      })
    },
  })

  const definitions = [
    listTool,
    getTool,
    linkTool,
    unlinkTool,
    transitionTool,
    settleTool,
    askTool,
    waitTool,
    promoteTool,
    adoptTool,
  ]
  if (definitions.length !== ACTIVITY_TOOL_NAMES.length) throw new Error('Activity tool registration is inconsistent')
  return definitions
}

interface AgentLike {
  readonly id?: string
  readonly session?: { readonly id?: string; readonly header?: { readonly agentPreset?: string } }
  readonly ctx?: unknown
}

interface AgentPresetsLike {
  composedPreset?(agentCtx: unknown): string | undefined
  presetForSession?(session: unknown): string | null
}

interface ToolSurfaceLike {
  register?(definition: ActivityToolDefinition): (() => void) | void
  guard?(guard: (exec: { readonly agent?: unknown; readonly name?: string }) => unknown): (() => void) | void
}

interface AgentScopedToolsLike {
  restrict?(filter: { readonly deny?: readonly string[] }): () => void
}

function agentOfPayload(payload: unknown): AgentLike | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined
  const direct = payload as AgentLike & { readonly agent?: unknown }
  if (typeof direct.id === 'string') return direct
  if (typeof direct.agent === 'object' && direct.agent !== null) return direct.agent as AgentLike
  return undefined
}

/**
 * Whether this Agent is composed under the Matter coordinator preset.
 * @param ctx - plugin context carrying `agentPresets`.
 * @param agent - target Agent.
 * @returns true only when the preset resolves to `matter`.
 */
export function isMatterPresetAgent(ctx: unknown, agent: AgentLike): boolean {
  const presets = getHostService<AgentPresetsLike>(ctx, 'agentPresets')
  if (presets !== undefined) {
    try {
      if (typeof presets.composedPreset === 'function' && presets.composedPreset(agent.ctx) === 'matter') return true
    } catch {
      // Fall through to the session-recorded preset.
    }
    try {
      if (typeof presets.presetForSession === 'function' && agent.session !== undefined && presets.presetForSession(agent.session) === 'matter') return true
    } catch {
      // Fall through to the header.
    }
  }
  return agent.session?.header?.agentPreset === 'matter'
}

interface AgentsServiceLike {
  list?(): readonly AgentLike[]
  get?(sessionId: string): AgentLike | undefined
}

/**
 * Register a set of Matter-only tools at the plugin root and restrict them to
 * Matter mode sessions: non-Matter Agents inherit a deny mask and a monotonic
 * guard.
 * @param ctx - plugin context owning the `tools` and `agents` services.
 * @param definitions - tool definitions to register.
 * @param label - human label used in guard diagnostics.
 */
export function installMatterTools(ctx: Context, definitions: readonly ActivityToolDefinition[], label = 'Activity'): void {
  const tools = getHostService<ToolSurfaceLike>(ctx, 'tools')
  if (tools === undefined) return
  const names = definitions.map(definition => definition.name)
  if (typeof tools.register === 'function') {
    for (const definition of definitions) {
      try {
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => {
            const off = tools.register?.(definition)
            return typeof off === 'function' ? off : () => undefined
          }, `dsh-bots: tool ${definition.name}`)
        } else {
          tools.register(definition)
        }
      } catch (error) {
        ctx.logger?.warn?.(`dsh-bots: failed to register tool ${definition.name}: ${error instanceof Error ? error.message : 'unknown'}`)
      }
    }
  }
  const masks = new Map<AgentLike, () => void>()
  const detach = (agent: AgentLike): void => {
    const dispose = masks.get(agent)
    if (dispose === undefined) return
    masks.delete(agent)
    try {
      dispose()
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: tool mask dispose failed: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }
  const attach = (agent: AgentLike): void => {
    if (isMatterPresetAgent(ctx, agent)) {
      detach(agent)
      return
    }
    if (masks.has(agent)) return
    const agentTools = getHostService<AgentScopedToolsLike>(agent.ctx, 'tools')
    if (agentTools === undefined || typeof agentTools.restrict !== 'function') return
    try {
      masks.set(agent, agentTools.restrict({ deny: names }))
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to restrict ${label} tools for agent: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }
  const refreshAll = (): void => {
    const agents = getHostService<AgentsServiceLike>(ctx, 'agents')
    if (agents === undefined || typeof agents.list !== 'function') return
    let list: readonly AgentLike[]
    try {
      list = agents.list()
    } catch {
      return
    }
    for (const agent of list) attach(agent)
  }
  const offs: Array<() => void> = []
  const on = (ctx as unknown as {
    readonly on?: (name: string, listener: (...args: unknown[]) => unknown) => (() => void) | undefined
  }).on
  if (typeof on === 'function') {
    try {
      const created = on.call(ctx, 'agent/created', (payload: unknown) => {
        const agent = agentOfPayload(payload)
        if (agent !== undefined) attach(agent)
      })
      if (typeof created === 'function') offs.push(created)
      const disposed = on.call(ctx, 'agent/disposed', (payload: unknown) => {
        const agent = agentOfPayload(payload)
        if (agent !== undefined) detach(agent)
      })
      if (typeof disposed === 'function') offs.push(disposed)
      const selected = on.call(ctx, 'agent-preset/selected', () => { refreshAll() })
      if (typeof selected === 'function') offs.push(selected)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to subscribe agent lifecycle for ${label} tools: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }
  refreshAll()
  if (typeof tools.guard === 'function') {
    try {
      const offGuard = tools.guard((exec) => {
        if (exec.agent === undefined || typeof exec.name !== 'string') return undefined
        if (!names.includes(exec.name)) return undefined
        if (isMatterPresetAgent(ctx, exec.agent as AgentLike)) return undefined
        return {
          reason: `${label} tools are available only in Matter mode sessions.`,
          info: { name: 'BotToolError', code: 'bots/forbidden' },
        }
      })
      if (typeof offGuard === 'function') offs.push(offGuard)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-bots: failed to guard ${label} tools: ${error instanceof Error ? error.message : 'unknown'}`)
    }
  }
  const cleanup = (): void => {
    for (const off of offs) {
      try {
        off()
      } catch {
        // Disposal continues for remaining registrations.
      }
    }
    offs.length = 0
    for (const dispose of masks.values()) {
      try {
        dispose()
      } catch {
        // Disposal continues for remaining masks.
      }
    }
    masks.clear()
  }
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => cleanup, `dsh-bots: ${label} tool visibility`)
  } else {
    ctx.logger?.warn?.(`dsh-bots: no effect scope for ${label} tool visibility cleanup`)
  }
}

/**
 * Register Activity tools at the plugin root and restrict them to Matter
 * mode sessions.
 * @param ctx - plugin context owning the `tools` and `agents` services.
 * @param definitions - Activity tool definitions to register.
 */
export function installActivityTools(ctx: Context, definitions: readonly ActivityToolDefinition[]): void {
  installMatterTools(ctx, definitions, 'Activity')
}

/** Exported for callers that validate a link kind literal. */
export function isActivityLinkKind(value: string): boolean {
  return (ACTIVITY_LINK_KINDS as readonly string[]).includes(value)
}
