/**
 * Model-facing worker tool: the single `dispatch_worker` dispatch entry
 * registered for Bot Home sessions by the `preset-tools.ts` preset row
 * (`agent/created` + `agent.ctx.tools.register()`).
 *
 * R4 converged the previous `worker_start` / `worker_status` / `worker_stop` /
 * `worker_send` tools into this one entry (v1 spec §3.2): calling it creates a
 * queued WorkerRun for one Matter issue bound to the calling Bot and returns
 * `{workerRunId, sessionId?}`. Run status is read from the `dsh-bots-worker`
 * session projection and `dshBots/listWorkerRuns`; no status/stop/send model
 * tools are exposed. Every call operates only on Matter issues and WorkerRuns
 * owned by the calling Bot Home session; outputs are bounded.
 */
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
import type { BotsStore } from './store.ts'
import type { BotToolDefinition } from './tool-types.ts'
import { WORKER_ADAPTER_KINDS, type WorkerAdapterKind } from './worker-types.ts'
import { WorkerRunError, type WorkerRunRecord, type WorkerRuns } from './worker.ts'

/** Complete ordered list of worker model tools (single dispatch entry). */
export const WORKER_TOOL_NAMES = ['dispatch_worker'] as const

/** Dependencies injected into the worker tool definition. */
export interface WorkerToolDeps {
  readonly store: BotsStore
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

async function requireCallerBot(store: BotsStore, exec: ToolRunContext): Promise<string> {
  if (exec.agent === undefined) {
    throw new ToolContextUnavailableError('worker tools require an Agent session')
  }
  const sessionId = agentSessionId(exec)
  if (sessionId === undefined) {
    throw new WorkerToolError('bots/forbidden', 'worker tools operate only in a Bot Home session', { reason: 'not-a-bot-session' })
  }
  const botId = await store.botIdForHomeSession(sessionId)
  if (botId === undefined) {
    throw new WorkerToolError('bots/forbidden', 'worker tools operate only in a Bot Home session', { reason: 'not-a-bot-session' })
  }
  return botId
}

const str = (description?: string): VS => ({ type: 'string', ...(description === undefined ? {} : { description }) })
const integer = (description?: string): VS => ({ type: 'integer', ...(description === undefined ? {} : { description }) })
const req = <T extends VS>(value: T): T & { readonly required: true } => ({ ...value, required: true })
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
const authoredTool = defineTool as unknown as (options: AuthoredTool) => BotToolDefinition

const ADAPTER_ENUM = [...WORKER_ADAPTER_KINDS] as readonly WorkerAdapterKind[]

const dispatchResultSchema = obj({
  workerRunId: req(str()),
  sessionId: str(),
  issueId: str(),
  status: req(str()),
}, 'Dispatch receipt; read live status from listWorkerRuns or the worker projection.')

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

const dispatchArgsZod = z.object({
  issueId: z.string().min(1).max(200).optional(),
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

const requestIdDsl = str('Idempotency key; omitted generates one automatically for this call.')

/**
 * Build the single `dispatch_worker` coordinator tool.
 * @param deps - Bot Home lookup and WorkerRuns service.
 * @returns ordered tool definitions with strict parameters and bounded outputs.
 */
export function createWorkerTools(deps: WorkerToolDeps): BotToolDefinition[] {
  const { store, workers } = deps

  const dispatchTool = authoredTool({
    name: 'dispatch_worker',
    description:
      'Dispatch an independent top-level worker session for one Matter issue bound to this Bot and return its run id. Execution proceeds asynchronously; the Bot is woken when the worker settles or fails, and run state is read from the worker session observation and listWorkerRuns.',
    parameters: {
      issueId: str('Matter issue to execute. Omit to use the most recently bound issue for this Bot.'),
      goal: req(str('Concrete work goal for the worker; keep within 2 KiB.')),
      instructions: str('Optional delivery instructions; keep within 8 KiB.'),
      acceptance: str('Optional acceptance criteria; keep within 2 KiB.'),
      adapter: {
        type: 'string',
        enum: ADAPTER_ENUM,
        description: 'Execution adapter; defaults to the Host default (dsh-session creates an independent top-level worker session).',
      },
      repo: str('Optional repository path; a local worker gets a DSH native worktree (ctx.worktrees) or the gap worktree adapter; omitted runs in the Bot home directory.'),
      worktree: obj({
        base: str('Base branch for the worker worktree; defaults to the repository default branch.'),
        branch: str('Explicit new branch name for the worker worktree.'),
      }, 'Optional worktree selection for repo.'),
      model: obj({
        provider: str('Model provider id.'),
        model: str('Model id.'),
        reasoningEffort: str('Optional reasoning effort id.'),
      }, 'Optional model selection for the worker session.'),
      permissionMode: str('Optional permission preset; only narrows within the Bot permission ceiling.'),
      budgets: obj({
        maxTokens: integer('Token cap for this worker run, non-negative.'),
        maxCostMicros: integer('Cost cap in micros for this worker run, non-negative.'),
      }, 'Optional per-run budget caps.'),
      requestId: requestIdDsl,
    },
    output: { schema: dispatchResultSchema, render: renderJson },
    execute: async (rawArgs, exec) => {
      const args = parseArgs(dispatchArgsZod, rawArgs)
      const botId = await requireCallerBot(store, exec)
      const run = () => withWorkerErrors(async () => {
        const created: WorkerRunRecord = await workers.startRun({
          botId,
          ...(args.issueId === undefined ? {} : { issueId: args.issueId }),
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
        return {
          workerRunId: created.workerRunId,
          ...(created.sessionId === undefined && created.handle?.sessionId === undefined
            ? {}
            : { sessionId: created.sessionId ?? created.handle?.sessionId }),
          ...(created.issueId === undefined ? {} : { issueId: created.issueId }),
          status: created.state,
        }
      })
      if (args.requestId === undefined) return await run()
      const { requestId: _requestId, ...fingerprint } = args
      return await store.runIdempotent('tool:dispatch_worker', args.requestId, fingerprint, run)
    },
  })

  return [dispatchTool]
}
