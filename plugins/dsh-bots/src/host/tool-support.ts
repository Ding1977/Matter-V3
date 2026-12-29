/**
 * Shared plumbing for the Bot Home model tools (`worker-tools.ts`,
 * `ask-tools.ts`): strict argument parsing, caller-Bot resolution from the
 * Agent session, and the small schema builders used by authored tool
 * definitions. Each tool module keeps its own error identity so failed tool
 * results stay attributable to the module that raised them.
 */
import {
  defineTool,
  ToolArgsError,
  ToolContextUnavailableError,
  type ParameterSchemaSpec as PS,
  type ToolRunContext,
  type ValueSchemaSpec as VS,
} from '@deepseek-ai/dsh-tools'
import type { z } from 'zod'
import type { BotsStore } from './store.ts'
import type { BotToolDefinition } from './tool-types.ts'

/** Caller identity of one Bot Home tool execution. */
export interface BotCaller {
  readonly botId: string
  readonly sessionId: string
}

/** Error factory injected by each tool module to keep its own error identity. */
export type ToolErrorFactory = (code: string, message: string, details?: unknown) => Error

/** Options for `requireCallerBot`. */
export interface RequireCallerBotOptions {
  /** Noun phrase used in messages (`worker tools`, `Bot ask tools`). */
  readonly label: string
  readonly error: ToolErrorFactory
}

/** Parse raw tool arguments with a strict zod schema or throw `ToolArgsError`. */
export function parseArgs<T>(schema: z.ZodType<T>, raw: unknown): T {
  const checked = schema.safeParse(raw)
  if (!checked.success) {
    throw new ToolArgsError(checked.error.issues.map(issue => `${issue.path.join('.') || 'arguments'}: ${issue.message}`))
  }
  return checked.data
}

/** Resolve the Agent session id from one tool execution context. */
export function agentSessionId(exec: ToolRunContext): string | undefined {
  const agent = exec.agent as { readonly id?: unknown; readonly session?: { readonly id?: unknown } } | undefined
  if (agent === undefined) return undefined
  const fromSession = agent.session?.id
  if (typeof fromSession === 'string' && fromSession.length > 0) return fromSession
  return typeof agent.id === 'string' && agent.id.length > 0 ? agent.id : undefined
}

/**
 * Resolve the calling Bot from the execution's Bot Home session. Non-Home
 * sessions are refused with `bots/forbidden` (`not-a-bot-session`).
 */
export async function requireCallerBot(
  store: BotsStore,
  exec: ToolRunContext,
  options: RequireCallerBotOptions,
): Promise<BotCaller> {
  if (exec.agent === undefined) {
    throw new ToolContextUnavailableError(`${options.label} require an Agent session`)
  }
  const sessionId = agentSessionId(exec)
  if (sessionId === undefined) {
    throw options.error('bots/forbidden', `${options.label} operate only in a Bot Home session`, { reason: 'not-a-bot-session' })
  }
  const botId = await store.botIdForHomeSession(sessionId)
  if (botId === undefined) {
    throw options.error('bots/forbidden', `${options.label} operate only in a Bot Home session`, { reason: 'not-a-bot-session' })
  }
  return { botId, sessionId }
}

/** String value schema with an optional description. */
export const str = (description?: string): VS => ({ type: 'string', ...(description === undefined ? {} : { description }) })

/** Integer value schema with an optional description. */
export const integer = (description?: string): VS => ({ type: 'integer', ...(description === undefined ? {} : { description }) })

/** Boolean value schema with an optional description. */
export const booleanType = (description?: string): VS => ({ type: 'boolean', ...(description === undefined ? {} : { description }) })

/** Array value schema with an item schema and optional description. */
export const arr = (items: VS, description?: string): VS => ({
  type: 'array',
  items,
  ...(description === undefined ? {} : { description }),
})

/** Mark a parameter schema as required. */
export const req = <T extends VS>(value: T): T & { readonly required: true } => ({ ...value, required: true })

/** Closed object value schema (explicit `additionalProperties: false`). */
export const obj = (properties: Record<string, VS & { readonly required?: true }> = {}, description?: string): VS => ({
  type: 'object',
  properties: properties as PS,
  additionalProperties: false,
  ...(description === undefined ? {} : { description }),
})

/** Render any tool result as pretty JSON text. */
export function renderJson(_args: unknown, value: unknown): { type: 'text'; text: string }[] {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

/** Author-facing tool definition shape accepted by `defineTool`. */
export type AuthoredTool = {
  name: string
  description: string
  parameters: PS
  output: { schema: VS; render(args: unknown, value: unknown): { type: 'text'; text: string }[] }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
}

/** Typed `defineTool` wrapper for the schema-literal style used by Bot tools. */
export const authoredTool = defineTool as unknown as (options: AuthoredTool) => BotToolDefinition
