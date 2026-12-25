/**
 * MatterAdapter (`matter-channel`) and shared Matter Channel handoff behaviour
 * for OrcaAdapter matter-handoff mode.
 *
 * A WorkerRun creates a Matter Channel request (`matter_channel/request`) with
 * a stable attempt-scoped `requestId`, optionally links the bound Matter issue
 * (`ISS-n`), records a `dsp` Activity link, and polls the Handoff until a
 * terminal state. `completed` reads the result message and maps it to a bounded
 * `WorkerResult` plus `ChannelUsageRecord` usage rows; `failed`/`dead` map to
 * WorkerRun failure classification/retry/dead-letter; `canceled` maps to the
 * canceled state. Runtime approvals (`APR-n`) stay in the Matter channel panel
 * and are never written into the Activity blocker.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { BotActivity } from './activity.ts'
import type { BotsLogger } from './metrics.ts'
import { resolveCredentialRef } from './credentials.ts'
import {
  HttpMatterChannelClient,
  type MatterChannelClient,
  type MatterChannelDetailView,
  type MatterChannelMessageView,
  type MatterHandoffView,
  type MatterRequestHandoffResult,
  type MatterChannelUsageView,
} from './matter-channel-client.ts'
import { MatterClientError, normalizeMatterBaseUrl } from './matter-client.ts'
import { classifyFailure } from './retry.ts'
import {
  WorkerFailure,
  buildWorkerTaskPrompt,
  normalizeWorkerResult,
  WORKER_ERROR_CODES,
  type WorkerAdapter,
  type WorkerAdapterKind,
  type WorkerAdapterStartContext,
  type WorkerDetectResult,
  type WorkerEvidence,
  type WorkerHandle,
  type WorkerLink,
  type WorkerResult,
  type WorkerSpec,
  type WorkerStatus,
  type WorkerWaitOptions,
} from './worker-types.ts'

/** Channel adapter connection settings resolved from Config. */
export interface MatterChannelAdapterOptions {
  readonly channelId: string
  readonly assigneeId: string
  readonly baseUrl: string
  readonly credentialRef: string
  readonly pollMs: number
  readonly requestTimeoutMs?: number
}

/** Dependencies injected into a channel handoff adapter. */
export interface MatterChannelAdapterDeps {
  readonly ctx?: Context
  readonly kind?: 'matter-channel' | 'orca-orcad'
  readonly options: MatterChannelAdapterOptions
  readonly resolveCredential?: (ref: string) => Promise<string | undefined> | string | undefined
  readonly fetch?: typeof globalThis.fetch
  readonly client?: MatterChannelClient
  readonly activity?: Pick<BotActivity, 'link' | 'getSidecar' | 'appendUsage' | 'listUsage'>
  readonly now?: () => number
  readonly logger?: BotsLogger
}

const TERMINAL_HANDOFF_STATUSES = ['completed', 'failed', 'dead', 'canceled'] as const

function isTerminalStatus(status: WorkerStatus): boolean {
  return status.state === 'succeeded' || status.state === 'failed' || status.state === 'canceled' || status.state === 'dead'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function truncate(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text
  let out = ''
  for (const ch of text) {
    if (Buffer.byteLength(out + ch, 'utf8') > maxBytes) break
    out += ch
  }
  return out
}

/**
 * Extract bounded URL/PR references from a Matter result message. Never copies
 * transcripts, tool arguments, or body beyond the caller's summary cap.
 */
export function extractResultReferences(text: string): {
  readonly links: readonly WorkerLink[]
  readonly evidence: readonly WorkerEvidence[]
} {
  const links: WorkerLink[] = []
  const evidence: WorkerEvidence[] = []
  const seen = new Set<string>()
  const urlPattern = /https?:\/\/[^\s)>\]"'`]+/g
  let match: RegExpExecArray | null
  while ((match = urlPattern.exec(text)) !== null && links.length < 10) {
    const raw = match[0].replace(/[.,;:!?]+$/, '')
    if (raw.length === 0 || seen.has(raw)) continue
    seen.add(raw)
    const url = truncate(raw, 1024)
    const isPr = /github\.com\/[^\s/]+\/[^\s/]+\/pull\/\d+|gitlab\.com\/.+\/merge_requests\/\d+/i.test(url)
    links.push({ kind: isPr ? 'pr' : 'url', value: url })
    evidence.push({ kind: isPr ? 'pr' : 'url', ref: url })
  }
  return { links, evidence }
}

/**
 * Build one bounded `WorkerResult` from a completed Matter handoff and its
 * result message. The summary is capped at 4 KiB; bodies/transcripts are never
 * copied beyond that summary.
 */
export function workerResultFromHandoff(
  handoff: MatterHandoffView,
  message: MatterChannelMessageView | undefined,
): WorkerResult {
  const body = message?.bodyMd.trim() ?? ''
  const summaryText = body.length > 0 ? body : `Matter handoff ${handoff.id} completed`
  const summary = truncate(summaryText, 4096)
  const extracted = message === undefined ? { links: [], evidence: [] } : extractResultReferences(summary)
  const links: WorkerLink[] = [{ kind: 'dsp', value: handoff.id }, ...extracted.links]
  const handoffEvidence: WorkerEvidence = {
    kind: 'dispatch',
    ref: handoff.id,
    note: handoff.linkedIssueId === undefined ? 'matter handoff' : `linked ${handoff.linkedIssueId}`,
  }
  return normalizeWorkerResult({
    status: 'succeeded',
    summary,
    evidence: [handoffEvidence, ...extracted.evidence],
    links,
  })
}

/** Shared Matter Channel handoff adapter implementation. */
export class MatterChannelAdapter implements WorkerAdapter {
  readonly kind: WorkerAdapterKind
  private client: MatterChannelClient | undefined
  private readonly now: () => number
  private readonly logger?: BotsLogger

  /**
   * @param deps - channel options, credential resolver, optional client/activity injection.
   */
  constructor(private readonly deps: MatterChannelAdapterDeps) {
    this.kind = deps.kind ?? 'matter-channel'
    this.client = deps.client
    this.now = deps.now ?? (() => Date.now())
    this.logger = deps.logger
  }

  private log(event: string, fields: { readonly workerRunId?: string; readonly activityId?: string; readonly handoffId?: string; readonly code?: string }): void {
    const parts = [`dsh-bots ${this.kind} ${event}`]
    for (const key of ['workerRunId', 'activityId', 'handoffId', 'code'] as const) {
      const value = fields[key]
      if (value !== undefined) parts.push(`${key}=${value}`)
    }
    try {
      this.logger?.info?.(parts.join(' '))
    } catch {
      // Logging must never fail a handoff operation.
    }
  }

  private async resolveToken(): Promise<string | undefined> {
    return await resolveCredentialRef(this.deps.ctx, this.deps.options.credentialRef, this.deps.resolveCredential)
  }

  private async getClient(): Promise<MatterChannelClient> {
    if (this.client !== undefined) return this.client
    const baseUrl = (this.deps.options.baseUrl ?? '').trim()
    if (baseUrl.length === 0) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'Matter base URL is not configured', false, { reason: 'matter-not-configured' })
    }
    try {
      normalizeMatterBaseUrl(baseUrl)
    } catch (error) {
      const failure = this.mapError(error)
      throw failure
    }
    this.client = new HttpMatterChannelClient({
      baseUrl,
      token: async () => {
        const token = await this.resolveToken()
        if (token === undefined) {
          throw new MatterClientError('matter/not-ready', 'Matter Bot credential is not available', { retryable: false })
        }
        return token
      },
      ...(this.deps.fetch === undefined ? {} : { fetch: this.deps.fetch }),
      ...(this.deps.options.requestTimeoutMs === undefined ? {} : { requestTimeoutMs: this.deps.options.requestTimeoutMs }),
    })
    return this.client
  }

  private mapError(error: unknown, context: { readonly workerRunId?: string; readonly activityId?: string; readonly handoffId?: string } = {}): WorkerFailure {
    if (error instanceof WorkerFailure) return error
    if (error instanceof MatterClientError) {
      const mapped: WorkerFailure = (() => {
        switch (error.code) {
          case 'matter/unavailable':
            return new WorkerFailure('upstream_unavailable', error.message, true, { causeCode: error.causeCode ?? 'matter/unavailable' })
          case 'matter/not-ready':
            return new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, error.message, false, { reason: 'credential-missing' })
          case 'matter/conflict':
            return new WorkerFailure('matter_conflict', error.message, false, { causeCode: error.causeCode ?? 'matter/conflict' })
          case 'matter/forbidden':
            return new WorkerFailure('matter_forbidden', error.message, false, { causeCode: error.causeCode ?? 'matter/forbidden' })
          case 'matter/unauthorized':
            return new WorkerFailure('matter_unauthorized', error.message, false, { causeCode: error.causeCode ?? 'matter/unauthorized' })
          case 'matter/not-found':
            return new WorkerFailure('matter_not_found', error.message, false, { causeCode: error.causeCode ?? 'matter/not-found' })
          case 'matter/unsupported':
            return new WorkerFailure('matter_unsupported', error.message, false, { causeCode: error.causeCode ?? 'matter/unsupported' })
          case 'matter/gate':
            return new WorkerFailure('matter_policy_refused', error.message, false, { causeCode: error.causeCode ?? 'matter/gate' })
          case 'matter/invalid':
            return new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, error.message, false, { causeCode: error.causeCode ?? 'matter/invalid' })
          case 'matter/tool':
            return new WorkerFailure('matter_tool_failed', error.message, false, { causeCode: error.causeCode ?? 'matter/tool' })
        }
      })()
      this.log('error', { ...context, code: mapped.code })
      return mapped
    }
    const classified = classifyFailure(error)
    return new WorkerFailure(classified.code, error instanceof Error ? error.message : 'matter operation failed', classified.retryable)
  }

  /** Check configuration, credential availability, and protocol client readiness. */
  async detect(): Promise<WorkerDetectResult> {
    try {
      const { channelId, assigneeId, baseUrl } = this.deps.options
      if (channelId.trim().length === 0 || assigneeId.trim().length === 0) {
        return {
          available: false,
          detail: this.kind === 'orca-orcad' ? 'orca-channel-not-configured' : 'matter-channel-not-configured',
        }
      }
      if (this.client === undefined) {
        const trimmed = (baseUrl ?? '').trim()
        if (trimmed.length === 0) return { available: false, detail: 'matter-not-configured' }
        try {
          normalizeMatterBaseUrl(trimmed)
        } catch {
          return { available: false, detail: 'matter-invalid-url' }
        }
      }
      if (this.client !== undefined) {
        return { available: true, command: 'matter-channel', detail: `channel=${channelId} assignee=${assigneeId}` }
      }
      const token = await this.resolveToken()
      if (token === undefined) {
        return { available: false, detail: 'credential-missing' }
      }
      return { available: true, command: 'matter-channel', detail: `channel=${channelId} assignee=${assigneeId}` }
    } catch {
      return { available: false, detail: 'detect-failed' }
    }
  }

  private handleFor(
    handoff: MatterHandoffView,
    owner: { readonly workerRunId?: string; readonly activityId?: string; readonly botId?: string; readonly externalId?: string },
  ): WorkerHandle {
    return {
      externalId: owner.externalId ?? handoff.id,
      handoffId: handoff.id,
      channelId: handoff.channelId,
      requestMessageId: handoff.requestMessageId,
      ...(owner.workerRunId === undefined ? {} : { workerRunId: owner.workerRunId }),
      ...(owner.activityId === undefined ? {} : { activityId: owner.activityId }),
      ...(owner.botId === undefined ? {} : { botId: owner.botId }),
    }
  }

  private async issueIdFor(activityId: string): Promise<string | undefined> {
    const activity = this.deps.activity
    if (activity === undefined || activity.getSidecar === undefined) return undefined
    try {
      const sidecar = await activity.getSidecar(activityId)
      return typeof sidecar?.issueId === 'string' && sidecar.issueId.length > 0 ? sidecar.issueId : undefined
    } catch {
      return undefined
    }
  }

  private async linkActivity(activityId: string, botId: string, handoff: MatterHandoffView): Promise<void> {
    const activity = this.deps.activity
    if (activity === undefined || activity.link === undefined) return
    try {
      await activity.link({
        activityId,
        kind: 'dsp',
        value: handoff.id,
        label: `matter channel ${handoff.channelId}`,
        createdBy: botId,
      })
    } catch (error) {
      this.log('link-failed', { activityId, handoffId: handoff.id, code: error instanceof MatterClientError ? error.code : 'link-failed' })
    }
  }

  private async linkIssueBestEffort(client: MatterChannelClient, handoff: MatterHandoffView, activityId: string, workerRunId: string): Promise<MatterHandoffView> {
    if (handoff.linkedIssueId !== undefined) return handoff
    const issueId = await this.issueIdFor(activityId)
    if (issueId === undefined) return handoff
    try {
      const linked = await client.linkIssue(handoff.id, issueId)
      this.log('issue-linked', { workerRunId, activityId, handoffId: handoff.id })
      return linked
    } catch (error) {
      const failure = this.mapError(error, { workerRunId, activityId, handoffId: handoff.id })
      // A failed issue link never loses the created handoff; it is recorded and left for audit.
      this.log('issue-link-failed', { workerRunId, activityId, handoffId: handoff.id, code: failure.code })
      return handoff
    }
  }

  async start(spec: WorkerSpec, ctx: WorkerAdapterStartContext): Promise<WorkerHandle> {
    const { channelId, assigneeId } = this.deps.options
    if (channelId.trim().length === 0 || assigneeId.trim().length === 0) {
      throw new WorkerFailure(
        WORKER_ERROR_CODES.agentUnavailable,
        `${this.kind} channel is not configured`,
        false,
        { reason: this.kind === 'orca-orcad' ? 'orca-channel-not-configured' : 'matter-channel-not-configured' },
      )
    }
    const client = await this.getClient().catch((error: unknown) => { throw this.mapError(error) })
    const workerRunId = ctx.workerRunId
    const attempt = Math.max(1, Math.trunc(ctx.attempt ?? 1))
    const bodyMd = buildWorkerTaskPrompt(spec)
    const prev = ctx.previousHandle
    let handoff: MatterHandoffView | undefined
    if (prev?.handoffId !== undefined) {
      try {
        const existing = await client.getHandoff(prev.handoffId)
        if (existing.status === 'failed' || existing.status === 'dead') {
          const retried: MatterRequestHandoffResult = await client.retryHandoff({
            handoffId: existing.id,
            requestId: `worker:${workerRunId}:handoff:${attempt}:retry`,
            bodyMd,
          })
          handoff = retried.handoff
        } else if (existing.status === 'queued' || existing.status === 'leased' || existing.status === 'retry_wait' || existing.status === 'completed') {
          handoff = existing
        }
      } catch (error) {
        if (error instanceof MatterClientError && error.code === 'matter/not-found') {
          handoff = undefined
        } else if (error instanceof MatterClientError && error.code === 'matter/conflict') {
          handoff = undefined
        } else {
          throw this.mapError(error, { workerRunId, activityId: spec.activityId, handoffId: prev.handoffId })
        }
      }
    }
    if (handoff === undefined) {
      try {
        const created = await client.requestHandoff({
          channelId,
          assigneeId,
          bodyMd,
          requestId: `worker:${workerRunId}:handoff:${attempt}`,
        })
        handoff = created.handoff
      } catch (error) {
        throw this.mapError(error, { workerRunId, activityId: spec.activityId })
      }
    }
    handoff = await this.linkIssueBestEffort(client, handoff, spec.activityId, workerRunId)
    await this.linkActivity(spec.activityId, ctx.botId, handoff)
    this.log('started', { workerRunId, activityId: spec.activityId, handoffId: handoff.id })
    return this.handleFor(handoff, {
      workerRunId,
      activityId: spec.activityId,
      botId: ctx.botId,
    })
  }

  private async findMessageById(client: MatterChannelClient, channelId: string, messageId: string): Promise<MatterChannelMessageView | undefined> {
    let since = 0
    for (let page = 0; page < 30; page += 1) {
      const result = await client.readMessages({ channelId, since, limit: 100 })
      const hit = result.messages.find(message => message.id === messageId)
      if (hit !== undefined) return hit
      if (result.messages.length === 0 || result.nextSeq <= since) return undefined
      since = result.nextSeq
    }
    return undefined
  }

  private async recordUsageBestEffort(client: MatterChannelClient, handoff: MatterHandoffView, handle: WorkerHandle): Promise<void> {
    const activity = this.deps.activity
    if (activity === undefined || activity.appendUsage === undefined || activity.listUsage === undefined) return
    if (handle.workerRunId === undefined || handle.activityId === undefined || handle.botId === undefined) return
    let detail: MatterChannelDetailView
    try {
      detail = await client.getChannelDetail(handoff.channelId)
    } catch (error) {
      const code = error instanceof MatterClientError ? error.code : 'usage-read-failed'
      this.log('usage-read-failed', { workerRunId: handle.workerRunId, activityId: handle.activityId, handoffId: handoff.id, code })
      return
    }
    const rows = detail.usage.filter(row => row.handoffId === handoff.id)
    if (rows.length === 0) return
    const sorted = [...rows].sort((left, right) => left.attemptCount - right.attemptCount || (left.recordedAt ?? 0) - (right.recordedAt ?? 0))
    const usage: MatterChannelUsageView | undefined = sorted.find(row => row.attemptCount === handoff.attemptCount) ?? sorted[sorted.length - 1]
    if (usage === undefined) return
    if (usage.tokenUnits === undefined && usage.toolCalls === undefined && usage.costMicros === undefined) return
    const turnId = `matter:${handoff.id}:${usage.attemptCount}`
    try {
      const existing = await activity.listUsage({ activityId: handle.activityId })
      if (existing.some(row => row.workerRunId === handle.workerRunId && row.turnId === turnId)) return
      await activity.appendUsage({
        activityId: handle.activityId,
        botId: handle.botId,
        workerRunId: handle.workerRunId,
        turnId,
        at: this.now(),
        // Matter exposes one total tokenUnits bucket with no input/output split;
        // it maps to `input` and the remaining split columns stay zero because
        // the local usage row requires numeric values.
        input: usage.tokenUnits ?? 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        toolCalls: usage.toolCalls ?? 0,
        ...(usage.costMicros === undefined ? {} : { costMicros: usage.costMicros, currency: 'USD' }),
      })
    } catch (error) {
      this.log('usage-write-failed', {
        workerRunId: handle.workerRunId,
        activityId: handle.activityId,
        handoffId: handoff.id,
        code: error instanceof MatterClientError ? error.code : 'usage-write-failed',
      })
    }
  }

  private async completedStatus(client: MatterChannelClient, handoff: MatterHandoffView, handle: WorkerHandle): Promise<WorkerStatus> {
    let message: MatterChannelMessageView | undefined
    if (handoff.resultMessageId !== undefined) {
      try {
        message = await this.findMessageById(client, handoff.channelId, handoff.resultMessageId)
      } catch (error) {
        const failure = this.mapError(error, { workerRunId: handle.workerRunId, activityId: handle.activityId, handoffId: handoff.id })
        // A completed handoff still settles; a missing result read falls back to a bounded summary.
        this.log('result-read-failed', { workerRunId: handle.workerRunId, activityId: handle.activityId, handoffId: handoff.id, code: failure.code })
      }
    }
    const result = workerResultFromHandoff(handoff, message)
    await this.recordUsageBestEffort(client, handoff, handle)
    return { state: 'succeeded', result }
  }

  private handoffStatus(handoff: MatterHandoffView): WorkerStatus {
    switch (handoff.status) {
      case 'completed':
        return { state: 'succeeded', result: { status: 'succeeded', summary: `Matter handoff ${handoff.id} completed` } }
      case 'queued':
      case 'leased':
        return { state: 'running', detail: `matter handoff ${handoff.id} ${handoff.status} attempt=${handoff.attemptCount}/${handoff.maxAttempts}` }
      case 'retry_wait':
        return { state: 'waiting', detail: `matter handoff ${handoff.id} retry_wait attempt=${handoff.attemptCount}/${handoff.maxAttempts}` }
      case 'failed':
        return {
          state: 'failed',
          error: {
            code: handoff.errorCode ?? 'matter_handoff_failed',
            message: truncate(handoff.errorMessage ?? `Matter handoff ${handoff.id} failed`, 512),
            retryable: false,
          },
        }
      case 'dead':
        return {
          state: 'dead',
          error: {
            code: handoff.errorCode ?? 'matter_handoff_dead',
            message: truncate(handoff.errorMessage ?? `Matter handoff ${handoff.id} exhausted retries`, 512),
            retryable: false,
          },
        }
      case 'canceled':
        return { state: 'canceled', detail: `matter handoff ${handoff.id} canceled` }
    }
  }

  async status(handle: WorkerHandle): Promise<WorkerStatus> {
    if (handle.handoffId === undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, 'matter handle has no handoffId', false)
    }
    const client = await this.getClient().catch((error: unknown) => { throw this.mapError(error) })
    let handoff: MatterHandoffView
    try {
      handoff = await client.getHandoff(handle.handoffId)
    } catch (error) {
      throw this.mapError(error, { workerRunId: handle.workerRunId, activityId: handle.activityId, handoffId: handle.handoffId })
    }
    if (handoff.status === 'completed') return await this.completedStatus(client, handoff, handle)
    return this.handoffStatus(handoff)
  }

  async wait(handle: WorkerHandle, options: WorkerWaitOptions): Promise<WorkerStatus> {
    const pollMs = Math.max(20, Math.min(60_000, Math.trunc(this.deps.options.pollMs)))
    const deadline = Date.now() + Math.max(1, options.timeoutMs)
    while (!options.signal.aborted) {
      let status: WorkerStatus | undefined
      try {
        status = await this.status(handle)
        if (isTerminalStatus(status)) return status
      } catch (error) {
        const failure = error instanceof WorkerFailure ? error : this.mapError(error)
        if (!failure.retryable) {
          return {
            state: 'failed',
            error: { code: failure.code, message: truncate(failure.message, 512), retryable: false },
          }
        }
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        return {
          state: 'failed',
          error: { code: WORKER_ERROR_CODES.timeout, message: 'Matter handoff timed out', retryable: true },
        }
      }
      await this.sleep(Math.min(pollMs, remaining), options.signal)
    }
    return { state: 'canceled', detail: 'matter handoff wait aborted' }
  }

  private async sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted || ms <= 0) return
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, Math.max(1, ms))
      timer.unref?.()
      function done(): void {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve()
      }
      function onAbort(): void {
        done()
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  async stop(handle: WorkerHandle, reason: string): Promise<void> {
    if (handle.handoffId === undefined) return
    const client = await this.getClient().catch((error: unknown) => { throw this.mapError(error) })
    try {
      await client.cancelHandoff({
        handoffId: handle.handoffId,
        requestId: `worker:${handle.workerRunId ?? 'unknown'}:${handle.handoffId}:cancel`,
      })
      this.log('canceled', { workerRunId: handle.workerRunId, activityId: handle.activityId, handoffId: handle.handoffId })
    } catch (error) {
      if (error instanceof MatterClientError && (error.code === 'matter/conflict' || error.code === 'matter/not-found')) return
      const failure = this.mapError(error, { workerRunId: handle.workerRunId, activityId: handle.activityId, handoffId: handle.handoffId })
      this.log('cancel-failed', { workerRunId: handle.workerRunId, activityId: handle.activityId, handoffId: handle.handoffId, code: failure.code })
      throw failure
    }
    void reason
  }

  async attach(ref: {
    readonly sessionId?: string
    readonly workerId?: string
    readonly handoffId?: string
    readonly dispatchId?: string
  }): Promise<WorkerHandle | undefined> {
    const handoffId = ref.handoffId ?? (ref.workerId?.startsWith('DSP-') === true ? ref.workerId : undefined)
    if (handoffId === undefined) return undefined
    const client = await this.getClient().catch((error: unknown) => { throw this.mapError(error) })
    try {
      const handoff = await client.getHandoff(handoffId)
      return this.handleFor(handoff, { externalId: ref.workerId ?? handoff.id })
    } catch (error) {
      if (error instanceof MatterClientError && (error.code === 'matter/not-found' || error.code === 'matter/forbidden')) return undefined
      throw this.mapError(error, { handoffId })
    }
  }
}

/** Re-export status list for tests. */
export { TERMINAL_HANDOFF_STATUSES }

/** Helper for callers needing to know whether a value is a record. */
export function isHandoffRecord(value: unknown): value is Record<string, unknown> {
  return isRecord(value)
}
