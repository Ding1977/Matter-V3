/**
 * Model-facing worker tools (`worker_start`, `worker_status`, `worker_stop`,
 * `worker_send`) available only to Matter-mode coordinator sessions.
 *
 * Every call operates on Activities and WorkerRuns owned by the calling Bot
 * Home session. Outputs are bounded summaries; worker claims, approvals, and
 * permission changes are never model tools.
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
import { installMatterTools, type ActivityToolDefinition } from './tools.ts'
import { WORKER_ADAPTER_KINDS, WORKER_STATES, type WorkerAdapterKind, type WorkerState } from './worker-types.ts'
import { WorkerRunError, workerRunDto, type WorkerRunRecord, type WorkerRuns } from './worker.ts'

/** Complete ordered list of worker model tools. */
export const WORKER_TOOL_NAMES = ['worker_start', 'worker_status', 'worker_stop', 'worker_send'] as const

/** Dependencies injected into worker tool definitions. */
export interface WorkerToolDeps {
  readonly activity: BotActivity
  readonly workers: WorkerRuns
}

class WorkerToolError extends HarnessError {
  readonly details?: unknown
  constructor(code: string, message: string, details?: unknown) {
    super(message, code)
    this.name = 'WorkerToolError'
    this.details = details
  }
}

async function withWorkerErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof RemoteError) throw new WorkerToolError(error.code, error.message, error.details)
    if (error instanceof WorkerRunError) throw new WorkerToolError(error.code, error.message, error.details)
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
    throw new ToolContextUnavailableError('worker tools require an Agent session')
  }
  const sessionId = agentSessionId(exec)
  if (sessionId === undefined) {
    throw new WorkerToolError('bots/forbidden', 'worker tools operate only in a Bot Home session', { reason: 'not-a-bot-session' })
  }
  const botId = await activity.botIdForHomeSession(sessionId)
  if (botId === undefined) {
    throw new WorkerToolError('bots/forbidden', 'worker tools operate only in a Bot Home session', { reason: 'not-a-bot-session' })
  }
  return botId
}

const str = (description?: string): VS => ({ type: 'string', ...(description === undefined ? {} : { description }) })
const integer = (description?: string): VS => ({ type: 'integer', ...(description === undefined ? {} : { description }) })
const boolean = (description?: string): VS => ({ type: 'boolean', ...(description === undefined ? {} : { description }) })
const req = <T extends VS>(value: T): T & { readonly required: true } => ({ ...value, required: true })
const arr = (items: VS, description?: string): VS => ({ type: 'array', items, ...(description === undefined ? {} : { description }) })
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

const ADAPTER_ENUM = [...WORKER_ADAPTER_KINDS] as readonly WorkerAdapterKind[]
const STATUS_ENUM = [...WORKER_STATES] as readonly WorkerState[]

const errorSchema = obj({
  code: req(str()),
  message: req(str()),
  retryable: req(boolean()),
})
const runSchema = obj({
  workerRunId: req(str()),
  activityId: req(str()),
  botId: req(str()),
  hostId: str(),
  adapter: req({ type: 'string', enum: ADAPTER_ENUM }),
  status: req({ type: 'string', enum: STATUS_ENUM }),
  sessionId: str(),
  worktree: str(),
  attempt: req(integer()),
  maxAttempts: integer(),
  startedAt: integer(),
  finishedAt: integer(),
  summary: str(),
  error: errorSchema,
  updatedAt: integer(),
}, 'Worker run summary.')
const statusResultSchema = obj({
  workerRun: runSchema,
  workerRuns: arr(runSchema),
  total: integer(),
}, 'Worker run status lookup result.')
const sendResultSchema = obj({
  workerRunId: req(str()),
  accepted: req({ type: 'boolean' }),
}, 'Worker message receipt.')

const modelInputZod = z.object({
  provider: z.string().min(1).max(120).optional(),
  model: z.string().min(1).max(200).optional(),
  reasoningEffort: z.string().min(1).max(60).optional(),
}).strict()
const worktreeInputZod = z.object({
  base: z.string().min(1).max(200).optional(),
  branch: z.string().min(1).max(200).optional(),
}).strict()
const budgetsInputZod = z.object({
  maxTokens: z.number().int().min(0).optional(),
  maxCostMicros: z.number().int().min(0).optional(),
}).strict()

const startArgsZod = z.object({
  activityId: z.string().min(1).max(200).optional(),
  goal: z.string().min(1).max(8000),
  instructions: z.string().max(16000).optional(),
  acceptance: z.string().max(4000).optional(),
  adapter: z.enum(ADAPTER_ENUM).optional(),
  repo: z.string().min(1).max(1024).optional(),
  worktree: worktreeInputZod.optional(),
  model: modelInputZod.optional(),
  permissionMode: z.string().min(1).max(100).optional(),
  budgets: budgetsInputZod.optional(),
  requestId: z.string().min(1).max(128).optional(),
}).strict()

const statusArgsZod = z.object({
  workerRunId: z.string().min(1).max(200).optional(),
  activityId: z.string().min(1).max(200).optional(),
}).strict().refine(value => value.workerRunId !== undefined || value.activityId !== undefined, {
  message: 'workerRunId or activityId is required',
})

const stopArgsZod = z.object({
  workerRunId: z.string().min(1).max(200),
  reason: z.string().max(200).optional(),
}).strict()

const sendArgsZod = z.object({
  workerRunId: z.string().min(1).max(200),
  text: z.string().min(1).max(16000),
}).strict()

const requestIdDsl = str('Idempotency key; omitted generates one automatically for this call.')

/**
 * Build the four worker coordinator tools.
 * @param deps - Activity ownership lookup and WorkerRuns service.
 * @returns ordered tool definitions with strict parameters and bounded outputs.
 */
export function createWorkerTools(deps: WorkerToolDeps): ActivityToolDefinition[] {
  const { activity, workers } = deps

  const startTool = authoredTool({
    name: 'worker_start',
    description:
      'Start a worker for one Activity owned by this Bot and return its initial run summary. Execution proceeds asynchronously; the Bot is woken when the worker settles or fails.',
    parameters: {
      activityId: str('Activity to execute. Omit to use the most recently updated active Activity owned by this Bot.'),
      goal: req(str('Concrete work goal for the worker; keep within 2 KiB.')),
      instructions: str('Optional delivery instructions; keep within 8 KiB.'),
      acceptance: str('Optional acceptance criteria; keep within 2 KiB.'),
      adapter: {
        type: 'string',
        enum: ADAPTER_ENUM,
        description: 'Execution adapter; defaults to the Host default (dsh-session creates an internal worker session).',
      },
      repo: str('Optional repository path for a managed worktree; omitted runs in the Bot home directory.'),
      worktree: obj({
        base: str('Base branch for the managed worktree; defaults to the repository default branch.'),
        branch: str('Explicit new branch name for the managed worktree.'),
      }, 'Optional managed worktree selection for repo.'),
      model: obj({
        provider: str('Model provider id.'),
        model: str('Model id.'),
        reasoningEffort: str('Optional reasoning effort id.'),
      }, 'Optional model selection for the worker session.'),
      permissionMode: str('Optional permission preset; only narrows within the Bot permission ceiling.'),
      budgets: obj({
        maxTokens: integer('Token cap for this worker run, non-negative.'),
        maxCostMicros: integer('Cost cap in micros for this worker run, non-negative.'),
      }, 'Optional per-run budget caps, intersected with the Activity budget.'),
      requestId: requestIdDsl,
    },
    output: { schema: runSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(startArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      const run = () => withWorkerErrors(async () => {
        const created: WorkerRunRecord = await workers.startRun({
          botId,
          ...(args.activityId === undefined ? {} : { activityId: args.activityId }),
          goal: args.goal,
          ...(args.instructions === undefined ? {} : { instructions: args.instructions }),
          ...(args.acceptance === undefined ? {} : { acceptance: args.acceptance }),
          ...(args.adapter === undefined ? {} : { adapter: args.adapter }),
          ...(args.repo === undefined ? {} : { repo: args.repo }),
          ...(args.worktree === undefined ? {} : { worktree: args.worktree }),
          ...(args.model === undefined ? {} : { model: args.model }),
          ...(args.permissionMode === undefined ? {} : { permissionMode: args.permissionMode }),
          ...(args.budgets === undefined ? {} : { budgets: args.budgets }),
          ...(args.requestId === undefined ? {} : { requestId: args.requestId }),
        })
        return workerRunDto(created)
      })
      if (args.requestId === undefined) return await run()
      const { requestId: _requestId, ...fingerprint } = args
      return await activity.runIdempotent('tool:worker_start', args.requestId, fingerprint, run)
    },
  })

  const statusTool = authoredTool({
    name: 'worker_status',
    description:
      'Read worker run state for one run id or every worker run of one Activity owned by this Bot. Returns bounded run summaries.',
    parameters: {
      workerRunId: str('Worker run to read.'),
      activityId: str('Activity whose worker runs to list, newest first.'),
    },
    output: { schema: statusResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(statusArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withWorkerErrors(async () => {
        if (args.workerRunId !== undefined) {
          const run = await workers.requireOwnedRun(args.workerRunId, botId)
          return { workerRun: workerRunDto(run) }
        }
        const activityId = args.activityId as string
        await activity.requireOwnedSidecar(activityId, botId)
        const runs = await workers.listRuns({ botId, activityId })
        const total = runs.length
        const bounded = runs.slice(0, 50).map(workerRunDto)
        return { workerRuns: bounded, total }
      })
    },
  })

  const stopTool = authoredTool({
    name: 'worker_stop',
    description:
      'Request cancellation of a worker run owned by this Bot. Returns the current run summary; stopping finishes asynchronously.',
    parameters: {
      workerRunId: req(str('Worker run to stop.')),
      reason: str('Optional short reason for cancellation.'),
    },
    output: { schema: runSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(stopArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withWorkerErrors(async () => {
        const run = await workers.stopRun(botId, args.workerRunId, args.reason)
        return workerRunDto(run)
      })
    },
  })

  const sendTool = authoredTool({
    name: 'worker_send',
    description:
      'Send a steering message to an active worker run owned by this Bot. Supported only by adapters with a live worker session.',
    parameters: {
      workerRunId: req(str('Active worker run to steer.')),
      text: req(str('Message text; keep within 8 KiB.')),
    },
    output: { schema: sendResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(sendArgsZod, rawArgs)
      const botId = await requireCallerBot(activity, exec)
      return await withWorkerErrors(async () => {
        return await workers.sendRun(botId, args.workerRunId, args.text)
      })
    },
  })

  return [startTool, statusTool, stopTool, sendTool]
}

/**
 * Install worker tools with the same Matter-only visibility rules as Activity
 * tools (mask + guard; standard and matter-worker sessions cannot see them).
 * @param ctx - plugin context owning `tools` and `agents`.
 * @param definitions - worker tool definitions.
 */
export function installWorkerTools(ctx: Context, definitions: readonly ActivityToolDefinition[]): void {
  installMatterTools(ctx, definitions, 'Worker')
}
