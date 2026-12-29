/**
 * Composition of `dshBots/listIssueStates` rows: Matter owns the secondary
 * state (`bots/state`, `bots/ask`), while the Bots Host adds the owning Bot
 * identity and the live WorkerRun reference from its own `bots`/`worker_runs`
 * tables.
 *
 * Bot identity falls back in a fixed order:
 * 1. `actorId` shaped `dsh:<sessionId>` resolves through a Bot whose
 *    `homeSessionId` or `legacyHomeSessionId` equals that session id;
 * 2. the latest `worker_runs` row for the issue (any state) supplies its `botId`;
 * 3. `ask.askedBy` matches a Bot id or name;
 * 4. otherwise both `botId` and `botName` are the empty string (the DTO allows
 *    it and the panel only displays them).
 *
 * `worker` is attached only for a non-terminal WorkerRun
 * (`queued|starting|running|waiting`), latest by `updatedAt`; terminal runs
 * (`succeeded|failed|canceled|dead`) are omitted.
 */
import type { BotRecord } from './registry.ts'
import type { DshBotsDomain } from './domain.ts'
import type { IssueAskDto, IssueSecondaryStateDto, IssueWorkerRefDto, WorkerRunStatus } from '../shared/remote-types.ts'
import type { MatterBotAskView, MatterBotStateView } from './matter-client.ts'
import type { WorkerRunRecord } from './worker.ts'

/** WorkerRun states that count as live for the `worker` reference. */
export const NON_TERMINAL_WORKER_STATUSES: readonly WorkerRunStatus[] = ['queued', 'starting', 'running', 'waiting']

const SESSION_ACTOR_PREFIX = 'dsh:'

function botNameOfRow(row: unknown): string {
  const name = (row as { readonly name?: unknown } | undefined)?.name
  return typeof name === 'string' ? name : ''
}

/** Session id carried by a `dsh:<sessionId>` actor id, when the shape matches. */
export function sessionIdOfActor(actorId: string | undefined): string | undefined {
  if (typeof actorId !== 'string' || !actorId.startsWith(SESSION_ACTOR_PREFIX)) return undefined
  const sessionId = actorId.slice(SESSION_ACTOR_PREFIX.length)
  return sessionId.length > 0 ? sessionId : undefined
}

/** Find the Bot whose current or legacy Home session is `sessionId`. */
export function botForHomeSession(domain: DshBotsDomain, sessionId: string): BotRecord | undefined {
  for (const [, row] of domain.table('bots').entries()) {
    const record = row as unknown as BotRecord
    if (record.homeSessionId === sessionId || record.legacyHomeSessionId === sessionId) return record
  }
  return undefined
}

/** Latest `worker_runs` row for one issue, by `updatedAt` then id. */
export function latestWorkerRunForIssue(domain: DshBotsDomain, issueId: string): WorkerRunRecord | undefined {
  let best: WorkerRunRecord | undefined
  for (const [, row] of domain.table('worker_runs').entries()) {
    const run = row as unknown as WorkerRunRecord
    if (run.issueId !== issueId) continue
    if (best === undefined || (run.updatedAt ?? 0) > (best.updatedAt ?? 0)
      || ((run.updatedAt ?? 0) === (best.updatedAt ?? 0) && run.workerRunId > best.workerRunId)) {
      best = run
    }
  }
  return best
}

/** Latest non-terminal `worker_runs` row for one issue, when one is live. */
export function activeWorkerRunForIssue(domain: DshBotsDomain, issueId: string): WorkerRunRecord | undefined {
  let best: WorkerRunRecord | undefined
  for (const [, row] of domain.table('worker_runs').entries()) {
    const run = row as unknown as WorkerRunRecord
    if (run.issueId !== issueId) continue
    const status = run.status ?? run.state
    if (!(NON_TERMINAL_WORKER_STATUSES as readonly string[]).includes(status)) continue
    if (best === undefined || (run.updatedAt ?? 0) > (best.updatedAt ?? 0)
      || ((run.updatedAt ?? 0) === (best.updatedAt ?? 0) && run.workerRunId > best.workerRunId)) {
      best = run
    }
  }
  return best
}

function botByAskedBy(domain: DshBotsDomain, askedBy: string | undefined): BotRecord | undefined {
  if (typeof askedBy !== 'string') return undefined
  const needle = askedBy.trim()
  if (needle.length === 0) return undefined
  for (const [, row] of domain.table('bots').entries()) {
    const record = row as unknown as BotRecord
    if (record.id === needle) return record
  }
  for (const [, row] of domain.table('bots').entries()) {
    const record = row as unknown as BotRecord
    if (record.name === needle) return record
  }
  return undefined
}

/** Bot identity resolved from an actor id / worker runs / ask author, in fallback order. */
export interface ResolvedIssueBot {
  readonly botId: string
  readonly botName: string
}

/**
 * Resolve the owning Bot of one issue secondary state.
 * @param domain - open `dsh_bots` domain.
 * @param input - issue id, latest state `actorId`, and open-ask author.
 * @returns the Bot id and display name, each empty when nothing matches.
 */
export function resolveIssueBot(
  domain: DshBotsDomain,
  input: { readonly issueId: string; readonly actorId?: string; readonly askedBy?: string },
): ResolvedIssueBot {
  // 1. actorId `dsh:<sessionId>` → Bot Home session (current or legacy).
  const sessionId = sessionIdOfActor(input.actorId)
  if (sessionId !== undefined) {
    const bot = botForHomeSession(domain, sessionId)
    if (bot !== undefined) return { botId: bot.id, botName: bot.name }
  }
  // 2. latest worker_runs row of this issue.
  const run = latestWorkerRunForIssue(domain, input.issueId)
  if (run !== undefined && typeof run.botId === 'string' && run.botId.length > 0) {
    const row = domain.table('bots').get(run.botId)
    return { botId: run.botId, botName: row === undefined ? '' : botNameOfRow(row) }
  }
  // 3. ask.askedBy matches a Bot id or name.
  const asker = botByAskedBy(domain, input.askedBy)
  if (asker !== undefined) return { botId: asker.id, botName: asker.name }
  // 4. Nothing matched.
  return { botId: '', botName: '' }
}

/** Resolve only the Bot id (wake target) for one issue; empty string when unknown. */
export function resolveIssueBotId(
  domain: DshBotsDomain,
  input: { readonly issueId: string; readonly actorId?: string; readonly askedBy?: string },
): string {
  return resolveIssueBot(domain, input).botId
}

function askDtoOf(ask: MatterBotAskView): IssueAskDto {
  return {
    askId: ask.askId,
    question: ask.question,
    options: ask.options.map(option => ({ key: option.key, label: option.label })),
    ...(ask.recommendedKey === undefined ? {} : { recommendedKey: ask.recommendedKey }),
    ...(ask.multi === undefined ? {} : { multi: ask.multi }),
    ...(ask.askFreeText === undefined ? {} : { askFreeText: ask.askFreeText }),
    askedAt: ask.askedAt,
    ...(ask.askedBy === undefined ? {} : { askedBy: ask.askedBy }),
  }
}

function workerRefOf(run: WorkerRunRecord, issueId: string): IssueWorkerRefDto {
  const status = (run.status ?? run.state) as WorkerRunStatus
  return {
    workerRunId: run.workerRunId,
    status,
    ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
    ...(run.prUrl === undefined ? {} : { prUrl: run.prUrl }),
    issueId: run.issueId ?? issueId,
  }
}

/**
 * Compose wire rows for `dshBots/listIssueStates`, preserving Matter's order
 * (most recent bot activity first) and attaching Bot identity plus live
 * WorkerRun references from the local domain.
 * @param states - Matter `listBotStates` rows.
 * @param domain - open `dsh_bots` domain.
 * @returns wire DTOs; one per Matter row, never re-sorted.
 */
export function composeIssueSecondaryStates(
  states: readonly MatterBotStateView[],
  domain: DshBotsDomain,
): readonly IssueSecondaryStateDto[] {
  return states.map((state) => {
    const bot = resolveIssueBot(domain, {
      issueId: state.issueId,
      ...(state.actorId === undefined ? {} : { actorId: state.actorId }),
      ...(state.ask?.askedBy === undefined ? {} : { askedBy: state.ask.askedBy }),
    })
    const run = activeWorkerRunForIssue(domain, state.issueId)
    const since = state.since ?? state.ask?.askedAt ?? 0
    return {
      issueId: state.issueId,
      issueTitle: state.issueTitle,
      botId: bot.botId,
      botName: bot.botName,
      ...(state.state === undefined ? {} : { state: state.state }),
      since,
      ...(state.ask === undefined ? {} : { ask: askDtoOf(state.ask) }),
      ...(run === undefined ? {} : { worker: workerRefOf(run, state.issueId) }),
      ...(state.actorId === undefined ? {} : { actorId: state.actorId }),
    }
  })
}
