/**
 * OrcaAdapter (`orca-orcad`): Matter Channel Handoff mode (default when
 * enabled) delegates to the shared channel handoff adapter and existing
 * `orca-bridge-worker`; `orcad` mode calls the local Orca runtime RPC
 * (`orchestration.workerStart` / `workerShow` / `workerRead` / `workerStop`)
 * over the WebSocket NDJSON transport.
 *
 * `disabled` reports unavailable. Credentials come only from
 * `ctx.credentials` through `credentialRef`; tokens never enter logs or errors.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { BotActivity } from './activity.ts'
import type { BotsLogger } from './metrics.ts'
import type { Config } from './config.ts'
import { resolveCredentialRef } from './credentials.ts'
import type { MatterChannelClient } from './matter-channel-client.ts'
import { MatterChannelAdapter, extractResultReferences } from './matter-channel-adapter.ts'
import {
  OrcadRpcError,
  WebSocketOrcadTransport,
  normalizeOrcadWsUrl,
  type OrcadRpcTransport,
} from './orcad-rpc.ts'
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

/** Dependencies for OrcaAdapter. */
export interface OrcaAdapterDeps {
  readonly ctx?: Context
  readonly config: Config
  readonly resolveCredential?: (ref: string) => Promise<string | undefined> | string | undefined
  readonly fetch?: typeof globalThis.fetch
  readonly channelClient?: MatterChannelClient
  readonly orcadTransport?: OrcadRpcTransport
  readonly activity?: Pick<BotActivity, 'link' | 'getSidecar' | 'appendUsage' | 'listUsage'>
  readonly now?: () => number
  readonly logger?: BotsLogger
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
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

function sanitizeCode(code: string): string {
  const cleaned = code.replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 70)
  return cleaned.length === 0 ? 'orca_error' : cleaned
}

const TERMINAL_ORCA_STATES = new Set(['succeeded', 'failed', 'canceled', 'cancelled', 'stopped', 'lost', 'settled'])
const CANCELED_ORCA_STATES = new Set(['canceled', 'cancelled'])

/** Extract last assistant text from an Orca worker transcript payload. */
export function lastAssistantText(transcript: unknown): string {
  if (!isRecord(transcript)) return ''
  const messages = Array.isArray(transcript.messages) ? transcript.messages : []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!isRecord(message) || message.role !== 'assistant') continue
    const blocks = Array.isArray(message.blocks) ? message.blocks : []
    let last = ''
    for (const block of blocks) {
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string' && block.text.trim().length > 0) {
        last = block.text.trim()
      }
    }
    if (last.length > 0) return last
  }
  return ''
}

/** Build one bounded `WorkerResult` from Orca dispatch transcript text. */
export function workerResultFromOrcad(dispatchId: string, text: string): WorkerResult {
  const summary = truncate(text.trim().length > 0 ? text.trim() : `Orca worker ${dispatchId} succeeded`, 4096)
  const extracted = extractResultReferences(summary)
  const links: WorkerLink[] = [{ kind: 'dispatch', value: `dispatch:${dispatchId}` }, ...extracted.links]
  const evidence: WorkerEvidence[] = [
    { kind: 'dispatch', ref: `dispatch:${dispatchId}`, note: 'orca worker dispatch' },
    ...extracted.evidence,
  ]
  return normalizeWorkerResult({ status: 'succeeded', summary, evidence, links })
}

interface OrcadWorkerShowShape {
  readonly state?: string
  readonly dispatchStatus?: string
  readonly workspace?: string
}

function parseWorkerShow(raw: unknown): OrcadWorkerShowShape {
  if (!isRecord(raw)) throw new WorkerFailure('orca_invalid_response', 'Orca workerShow returned a malformed response', false)
  const dispatch = isRecord(raw.dispatch) ? raw.dispatch : undefined
  const worker = isRecord(raw.worker) ? raw.worker : undefined
  const state = stringOrUndefined(worker?.state) ?? stringOrUndefined(raw.state)
  const dispatchStatus = stringOrUndefined(dispatch?.status) ?? stringOrUndefined(raw.status)
  const workspace = stringOrUndefined(raw.workspace)
    ?? stringOrUndefined(worker?.workspace)
    ?? (isRecord(worker?.worktree) ? stringOrUndefined(worker.worktree.path) : undefined)
    ?? (isRecord(raw.dispatch) && isRecord(raw.dispatch.worktree) ? stringOrUndefined(raw.dispatch.worktree.path) : undefined)
  return {
    ...(state === undefined ? {} : { state }),
    ...(dispatchStatus === undefined ? {} : { dispatchStatus }),
    ...(workspace === undefined ? {} : { workspace }),
  }
}

/** Orca execution adapter (`orca-orcad`) for matter-handoff and orcad modes. */
export class OrcaAdapter implements WorkerAdapter {
  readonly kind: WorkerAdapterKind = 'orca-orcad'
  private readonly channel: MatterChannelAdapter
  private transport: OrcadRpcTransport | undefined
  private readonly now: () => number
  private readonly logger?: BotsLogger

  /**
   * @param deps - resolved config, credential resolver, optional injected transports.
   */
  constructor(private readonly deps: OrcaAdapterDeps) {
    this.now = deps.now ?? (() => Date.now())
    this.logger = deps.logger
    this.channel = new MatterChannelAdapter({
      ...(deps.ctx === undefined ? {} : { ctx: deps.ctx }),
      kind: 'orca-orcad',
      options: {
        channelId: deps.config.orca.channelId || deps.config.matter.channelId,
        assigneeId: deps.config.orca.assigneeId || deps.config.matter.assigneeId,
        baseUrl: deps.config.matter.baseUrl ?? '',
        credentialRef: deps.config.matter.credentialRef,
        pollMs: deps.config.orca.pollMs,
        requestTimeoutMs: deps.config.orca.requestTimeoutMs,
      },
      ...(deps.resolveCredential === undefined ? {} : { resolveCredential: deps.resolveCredential }),
      ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }),
      ...(deps.channelClient === undefined ? {} : { client: deps.channelClient }),
      ...(deps.activity === undefined ? {} : { activity: deps.activity }),
      now: this.now,
      ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    })
  }

  private mode(): Config['orca']['mode'] {
    return this.deps.config.orca.mode
  }

  private log(event: string, fields: { readonly workerRunId?: string; readonly activityId?: string; readonly dispatchId?: string; readonly code?: string }): void {
    const parts = [`dsh-bots orca-orcad ${event}`]
    for (const key of ['workerRunId', 'activityId', 'dispatchId', 'code'] as const) {
      const value = fields[key]
      if (value !== undefined) parts.push(`${key}=${value}`)
    }
    try {
      this.logger?.info?.(parts.join(' '))
    } catch {
      // Logging must never fail an Orca operation.
    }
  }

  private async resolveOrcadToken(): Promise<string | undefined> {
    return await resolveCredentialRef(this.deps.ctx, this.deps.config.orca.credentialRef ?? 'ORCA_ORCAD_TOKEN', this.deps.resolveCredential)
  }

  private getTransport(): OrcadRpcTransport {
    if (this.transport !== undefined) return this.transport
    if (this.deps.orcadTransport !== undefined) {
      this.transport = this.deps.orcadTransport
      return this.transport
    }
    const url = this.deps.config.orca.orcadUrl ?? 'http://127.0.0.1:6768'
    this.transport = new WebSocketOrcadTransport({
      url,
      authToken: async () => {
        const token = await this.resolveOrcadToken()
        if (token === undefined) {
          throw new OrcadRpcError('orca_credential_missing', 'Orca runtime credential is not available', false)
        }
        return token
      },
      requestTimeoutMs: this.deps.config.orca.requestTimeoutMs,
    })
    return this.transport
  }

  private mapOrcadError(error: unknown, context: { readonly workerRunId?: string; readonly activityId?: string; readonly dispatchId?: string } = {}): WorkerFailure {
    if (error instanceof WorkerFailure) return error
    if (error instanceof OrcadRpcError) {
      const lower = error.code.toLowerCase()
      let mapped: WorkerFailure
      if (lower.includes('credential') || lower.includes('unauthorized') || lower.includes('forbidden') || lower.includes('auth')) {
        mapped = new WorkerFailure('orca_auth_failed', error.message, false, { causeCode: error.code })
      } else if (lower.includes('timeout') || error.retryable) {
        mapped = new WorkerFailure('orca_upstream_unavailable', error.message, true, { causeCode: error.code })
      } else if (lower.includes('not_found') || lower.includes('never_started')) {
        mapped = new WorkerFailure('orca_dispatch_not_found', error.message, false, { causeCode: error.code })
      } else if (lower.includes('invalid')) {
        mapped = new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, error.message, false, { causeCode: error.code })
      } else {
        mapped = new WorkerFailure(sanitizeCode(`orca_${error.code}`), error.message, error.retryable, { causeCode: error.code })
      }
      this.log('error', { ...context, code: mapped.code })
      return mapped
    }
    const classified = classifyFailure(error)
    return new WorkerFailure(classified.code, error instanceof Error ? error.message : 'orca operation failed', classified.retryable)
  }

  private orcadConfigurationProblem(): string | undefined {
    if ((this.deps.config.orca.repo ?? '').trim().length === 0) return 'orca-repo-not-configured'
    try {
      normalizeOrcadWsUrl(this.deps.config.orca.orcadUrl ?? '')
    } catch {
      return 'orca-invalid-url'
    }
    if ((this.deps.config.orca.credentialRef ?? '').trim().length === 0) return 'credential-ref-missing'
    return undefined
  }

  async detect(): Promise<WorkerDetectResult> {
    try {
      const mode = this.mode()
      if (mode === 'disabled') return { available: false, detail: 'orca-disabled' }
      if (mode === 'matter-handoff') {
        const result = await this.channel.detect()
        if (!result.available) {
          const detail = result.detail ?? 'unavailable'
          return { available: false, detail: detail.startsWith('orca-') ? detail : `orca-matter-handoff:${detail}` }
        }
        return { available: true, command: 'orca-orcad', detail: `orca-matter-handoff:${result.detail ?? 'ready'}` }
      }
      const problem = this.orcadConfigurationProblem()
      if (problem !== undefined) return { available: false, detail: problem }
      const token = await this.resolveOrcadToken()
      if (token === undefined) return { available: false, detail: 'credential-missing' }
      const transport = this.getTransport()
      try {
        await transport.call('status.get', {}, { timeoutMs: Math.min(this.deps.config.orca.requestTimeoutMs, 5000) })
      } catch (error) {
        if (error instanceof OrcadRpcError) {
          const lower = error.code.toLowerCase()
          if (lower.includes('unauthorized') || lower.includes('forbidden') || lower.includes('credential') || lower.includes('auth')) {
            return { available: false, detail: 'orca-auth-failed' }
          }
          if (error.retryable) return { available: false, detail: 'orca-unreachable' }
          return { available: false, detail: `orcad-probe-failed:${sanitizeCode(error.code)}` }
        }
        return { available: false, detail: 'orcad-detect-failed' }
      }
      return { available: true, command: 'orcad', detail: 'orcad-rpc' }
    } catch {
      return { available: false, detail: 'orca-detect-failed' }
    }
  }

  async start(spec: WorkerSpec, ctx: WorkerAdapterStartContext): Promise<WorkerHandle> {
    const mode = this.mode()
    if (mode === 'matter-handoff') return await this.channel.start(spec, ctx)
    if (mode === 'disabled') {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, 'Orca integration is disabled', false, { reason: 'orca-disabled' })
    }
    return await this.startOrcad(spec, ctx)
  }

  private async startOrcad(spec: WorkerSpec, ctx: WorkerAdapterStartContext): Promise<WorkerHandle> {
    const problem = this.orcadConfigurationProblem()
    if (problem !== undefined) {
      throw new WorkerFailure(WORKER_ERROR_CODES.agentUnavailable, `orca-orcad is unavailable: ${problem}`, false, { reason: problem })
    }
    const transport = this.getTransport()
    const revision = this.deps.config.orca
    const attempt = Math.max(1, Math.trunc(ctx.attempt ?? 1))
    const workerRunId = ctx.workerRunId
    const prior = ctx.previousHandle?.dispatchId
    if (prior !== undefined && prior.length > 0) {
      try {
        const shown = parseWorkerShow(await transport.call('orchestration.workerShow', { dispatch: prior }, { signal: ctx.signal, timeoutMs: revision.requestTimeoutMs }))
        return {
          externalId: prior,
          dispatchId: prior,
          workerRunId,
          activityId: spec.activityId,
          botId: ctx.botId,
          ...(shown.workspace === undefined ? {} : { worktree: shown.workspace }),
        }
      } catch (error) {
        if (!(error instanceof OrcadRpcError && /not_found|never_started/i.test(error.code))) {
          throw this.mapOrcadError(error, { workerRunId, activityId: spec.activityId, dispatchId: prior })
        }
      }
    }
    const prompt = buildWorkerTaskPrompt(spec)
    const taskTitle = truncate(`${revision.taskTitlePrefix || 'Matter Bot'} ${spec.activityId}`, 120)
    const name = truncate(`matter-bot-${workerRunId.replace(/[^a-zA-Z0-9-]/g, '').slice(-8)}`, 60)
    const terminal = (revision.terminalHandle ?? '').trim()
    const params: Record<string, unknown> = {
      spec: prompt,
      taskTitle,
      worktree: revision.worktree || 'new-child',
      repo: revision.repo,
      setup: revision.setup || 'skip',
      name,
      ...(terminal.length > 0
        ? { terminal }
        : { agent: revision.agent || 'opencode' }),
      ...((revision.model ?? '').trim().length > 0 ? { model: revision.model } : {}),
    }
    let raw: unknown
    try {
      raw = await transport.call('orchestration.workerStart', params, {
        signal: ctx.signal,
        timeoutMs: Math.max(revision.requestTimeoutMs, 60_000),
      })
    } catch (error) {
      throw this.mapOrcadError(error, { workerRunId, activityId: spec.activityId })
    }
    if (!isRecord(raw)) {
      throw new WorkerFailure('orca_invalid_response', 'Orca workerStart returned a malformed response', false)
    }
    const result = isRecord(raw.result) ? raw.result : raw
    const receipt = isRecord(result.receipt) ? result.receipt : undefined
    const dispatchId = stringOrUndefined(result.dispatchId)
      ?? stringOrUndefined(receipt?.dispatchId)
      ?? (isRecord(result.dispatch) ? stringOrUndefined(result.dispatch.id) : undefined)
    const state = stringOrUndefined(result.state) ?? 'ready'
    if (dispatchId === undefined) {
      throw new WorkerFailure(
        'orca_start_failed',
        truncate(`orca workerStart did not return a dispatchId (state=${state})`, 512),
        true,
        { stage: state },
      )
    }
    const workspace = stringOrUndefined(result.workspace)
      ?? (isRecord(result.worktree) ? stringOrUndefined(result.worktree.path) : undefined)
      ?? stringOrUndefined(result.worktree)
    const sessionId = stringOrUndefined(result.sessionId)
    const handle: WorkerHandle = {
      externalId: dispatchId,
      dispatchId,
      workerRunId,
      activityId: spec.activityId,
      botId: ctx.botId,
      ...(workspace === undefined ? {} : { worktree: workspace }),
      ...(sessionId === undefined ? {} : { sessionId }),
    }
    await this.linkDispatch(spec.activityId, ctx.botId, dispatchId, taskTitle, workspace, workerRunId)
    this.log('started', { workerRunId, activityId: spec.activityId, dispatchId })
    void attempt
    return handle
  }

  private async linkDispatch(
    activityId: string,
    botId: string,
    dispatchId: string,
    taskTitle: string,
    workspace: string | undefined,
    workerRunId: string,
  ): Promise<void> {
    const activity = this.deps.activity
    if (activity === undefined || activity.link === undefined) return
    try {
      await activity.link({
        activityId,
        kind: 'dispatch',
        value: `dispatch:${dispatchId}`,
        label: taskTitle,
        createdBy: botId,
        requestId: `worker:${workerRunId}:dispatch-link:${dispatchId}`,
      })
      if (workspace !== undefined && workspace.length > 0 && workspace.length <= 1024) {
        await activity.link({
          activityId,
          kind: 'file',
          value: workspace,
          label: 'orca worktree',
          createdBy: botId,
          requestId: `worker:${workerRunId}:worktree-link:${dispatchId}`,
        })
      }
    } catch (error) {
      this.log('link-failed', { workerRunId, activityId, dispatchId, code: isRecord(error) && typeof error.code === 'string' ? error.code : 'link-failed' })
    }
  }

  private dispatchIdOf(handle: WorkerHandle): string {
    if (handle.dispatchId !== undefined && handle.dispatchId.length > 0) return handle.dispatchId
    if (handle.externalId.length > 0 && !handle.externalId.startsWith('DSP-')) return handle.externalId
    throw new WorkerFailure(WORKER_ERROR_CODES.invalidArgs, 'Orca handle has no dispatchId', false)
  }

  private async readTranscript(transport: OrcadRpcTransport, dispatchId: string): Promise<string> {
    try {
      const raw = await transport.call('orchestration.workerRead', {
        dispatch: dispatchId,
        source: 'transcript',
      }, { timeoutMs: this.deps.config.orca.requestTimeoutMs })
      if (!isRecord(raw)) return ''
      const direct = raw.transcript
      if (isRecord(direct)) return lastAssistantText(direct)
      if (isRecord(raw.result) && isRecord(raw.result.transcript)) return lastAssistantText(raw.result.transcript)
      if (typeof raw.text === 'string') return raw.text
      return ''
    } catch (error) {
      this.log('transcript-read-failed', { dispatchId, code: error instanceof OrcadRpcError ? error.code : 'read-failed' })
      return ''
    }
  }

  private async statusOrcad(handle: WorkerHandle): Promise<WorkerStatus> {
    const dispatchId = this.dispatchIdOf(handle)
    const transport = this.getTransport()
    let raw: unknown
    try {
      raw = await transport.call('orchestration.workerShow', { dispatch: dispatchId }, { timeoutMs: this.deps.config.orca.requestTimeoutMs })
    } catch (error) {
      throw this.mapOrcadError(error, { workerRunId: handle.workerRunId, activityId: handle.activityId, dispatchId })
    }
    const shown = parseWorkerShow(raw)
    const state = shown.state
    const dispatchStatus = shown.dispatchStatus
    const terminal = (state !== undefined && TERMINAL_ORCA_STATES.has(state))
      || (dispatchStatus !== undefined && TERMINAL_ORCA_STATES.has(dispatchStatus))
      || state === 'settled'
    if (!terminal) {
      if (state === 'waiting' || dispatchStatus === 'waiting' || state === 'needs_you') {
        return { state: 'waiting', detail: `orca dispatch ${dispatchId} ${state ?? dispatchStatus ?? 'waiting'}` }
      }
      return { state: 'running', detail: `orca dispatch ${dispatchId} ${state ?? dispatchStatus ?? 'running'}` }
    }
    const succeeded = state === 'succeeded' || (state === undefined && dispatchStatus === 'succeeded')
    if (succeeded) {
      const text = await this.readTranscript(transport, dispatchId)
      return {
        state: 'succeeded',
        detail: `orca dispatch ${dispatchId} succeeded`,
        result: workerResultFromOrcad(dispatchId, text),
      }
    }
    if ((state !== undefined && CANCELED_ORCA_STATES.has(state)) || (state === undefined && dispatchStatus !== undefined && CANCELED_ORCA_STATES.has(dispatchStatus))) {
      return { state: 'canceled', detail: `orca dispatch ${dispatchId} canceled` }
    }
    const finalState = state ?? dispatchStatus ?? 'failed'
    return {
      state: 'failed',
      detail: `orca dispatch ${dispatchId} ${finalState}`,
      error: {
        code: `orca_worker_${sanitizeCode(finalState)}`,
        message: `Orca worker ${dispatchId} ended with state=${finalState}`,
        retryable: false,
      },
    }
  }

  async status(handle: WorkerHandle): Promise<WorkerStatus> {
    const mode = this.mode()
    if (mode === 'matter-handoff') return await this.channel.status(handle)
    if (mode === 'disabled') {
      return { state: 'failed', error: { code: WORKER_ERROR_CODES.agentUnavailable, message: 'Orca integration is disabled', retryable: false } }
    }
    return await this.statusOrcad(handle)
  }

  async wait(handle: WorkerHandle, options: WorkerWaitOptions): Promise<WorkerStatus> {
    const mode = this.mode()
    if (mode === 'matter-handoff') return await this.channel.wait(handle, options)
    if (mode === 'disabled') {
      return { state: 'failed', error: { code: WORKER_ERROR_CODES.agentUnavailable, message: 'Orca integration is disabled', retryable: false } }
    }
    const pollMs = Math.max(20, Math.min(60_000, Math.trunc(this.deps.config.orca.pollMs)))
    const deadline = Date.now() + Math.max(1, options.timeoutMs)
    let consecutiveErrors = 0
    while (!options.signal.aborted) {
      try {
        const status = await this.statusOrcad(handle)
        consecutiveErrors = 0
        if (status.state === 'succeeded' || status.state === 'failed' || status.state === 'canceled' || status.state === 'dead') return status
      } catch (error) {
        const failure = error instanceof WorkerFailure ? error : this.mapOrcadError(error)
        consecutiveErrors += 1
        if (!failure.retryable || consecutiveErrors >= this.deps.config.orca.maxPollErrors) {
          return {
            state: 'failed',
            error: { code: failure.code, message: truncate(failure.message, 512), retryable: failure.retryable },
          }
        }
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        return { state: 'failed', error: { code: WORKER_ERROR_CODES.timeout, message: 'Orca dispatch timed out', retryable: true } }
      }
      await this.sleep(Math.min(pollMs, remaining), options.signal)
    }
    return { state: 'canceled', detail: 'orca dispatch wait aborted' }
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
    const mode = this.mode()
    if (mode === 'matter-handoff') return await this.channel.stop(handle, reason)
    if (mode === 'disabled') return
    const dispatchId = this.dispatchIdOf(handle)
    try {
      await this.getTransport().call('orchestration.workerStop', { dispatch: dispatchId }, {
        timeoutMs: Math.max(this.deps.config.orca.requestTimeoutMs, 30_000),
      })
      this.log('stopped', { workerRunId: handle.workerRunId, activityId: handle.activityId, dispatchId })
    } catch (error) {
      if (error instanceof OrcadRpcError && /not_found/i.test(error.code)) return
      const failure = this.mapOrcadError(error, { workerRunId: handle.workerRunId, activityId: handle.activityId, dispatchId })
      this.log('stop-failed', { workerRunId: handle.workerRunId, activityId: handle.activityId, dispatchId, code: failure.code })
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
    const mode = this.mode()
    if (mode === 'matter-handoff') return await this.channel.attach(ref)
    if (mode === 'disabled') return undefined
    const candidate = ref.dispatchId ?? (ref.handoffId === undefined ? ref.workerId : undefined)
    if (candidate === undefined || candidate.length === 0) return undefined
    const transport = this.getTransport()
    try {
      const shown = parseWorkerShow(await transport.call('orchestration.workerShow', { dispatch: candidate }, { timeoutMs: this.deps.config.orca.requestTimeoutMs }))
      return {
        externalId: candidate,
        dispatchId: candidate,
        ...(shown.workspace === undefined ? {} : { worktree: shown.workspace }),
      }
    } catch (error) {
      if (error instanceof OrcadRpcError && /not_found|never_started/i.test(error.code)) return undefined
      throw this.mapOrcadError(error, { dispatchId: candidate })
    }
  }
}
