/**
 * BotTransition: the only guarded writer for Activity main status and
 * blocker sub-state. Tools and host services call `transition`, `settle`,
 * `ask`, `wait`, and `answerBlocker`; every path enforces §8.5 guards,
 * optimistic locking (`expectedRev`), and append-only audit events.
 */
import { randomUUID } from 'node:crypto'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { BOT_ERROR_CODES } from '../shared/error-codes.ts'
import type {
  ActivityBlockerDto,
  ActivityDetailDto,
  ActivityExecutionDto,
  ActivityStatus,
} from '../shared/remote-types.ts'
import type { BotActivity, ActivityActor, ActivitySidecarRecord } from './activity.ts'
import type { DshBotsDomain } from './domain.ts'
import type { ActivityExecutionReader } from './execution.ts'
import type { BoundAskInput, BoundSettleInput, BoundTransitionInput } from './matter.ts'

/** Bound-Activity write port implemented by BotMatter (S4). */
export interface MatterBindingPort {
  transitionBound(input: BoundTransitionInput): Promise<ActivityDetailDto | undefined>
  askBound(input: BoundAskInput): Promise<ActivityDetailDto | undefined>
  settleBound(input: BoundSettleInput): Promise<ActivityDetailDto | undefined>
}

/** Input accepted by the unified transition command. */
export interface ActivityTransitionCommand {
  readonly activityId: string
  readonly expectedRev: number
  readonly status?: ActivityStatus
  readonly blocker?: ActivityBlockerInput | null
  readonly requestId?: string
}

/** Blocker fields a caller may set through `activity_transition`. */
export interface ActivityBlockerInput {
  readonly kind: 'human' | 'external'
  readonly question?: string
  readonly options?: readonly string[]
  readonly reason?: string
  readonly wakeRef?: string
}

/** Input accepted by the settle command. */
export interface ActivitySettleCommand {
  readonly activityId: string
  readonly expectedRev: number
  readonly outcome: 'done' | 'canceled' | 'duplicate'
  readonly evidence?: string
  readonly requestId?: string
  /** Force a guarded close when an active Automation is still linked; requires forceReason. */
  readonly force?: boolean
  /** Reason recorded when force closes an Activity with an active Automation link. */
  readonly forceReason?: string
}

/** Optional close-guard port used by the Orca/Automation gate (§8.5). */
export interface ActivitySettleGuard {
  hasActiveForActivity(activityId: string): Promise<boolean>
}

/** Input accepted by `activity_ask`. */
export interface ActivityAskCommand {
  readonly activityId: string
  readonly expectedRev: number
  readonly question: string
  readonly options?: readonly string[]
  readonly requestId?: string
}

/** Input accepted by `activity_wait`. */
export interface ActivityWaitCommand {
  readonly activityId: string
  readonly expectedRev: number
  readonly reason: string
  readonly wakeRef?: string
  readonly requestId?: string
}

/** Task statuses allowed to carry a blocker. */
export const BLOCKABLE_STATUSES = ['todo', 'in_progress', 'in_review'] as const

/** Terminal main statuses. */
export const TERMINAL_STATUSES = ['done', 'canceled', 'duplicate'] as const

/** All main statuses in vocabulary order. */
export const ACTIVITY_STATUSES = [
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'canceled',
  'duplicate',
] as const

/** Blocker kind used by the pure guard functions. */
export type BlockerKind = 'human' | 'external' | null

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(field: string, reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.invalid, `invalid ${field}: ${reason}`, { field, reason })
}

function locked(reason: string): never {
  throw new RemoteError(BOT_ERROR_CODES.locked, `activity guard refused: ${reason}`, { reason })
}

function isStatus(value: unknown): value is ActivityStatus {
  return typeof value === 'string' && (ACTIVITY_STATUSES as readonly string[]).includes(value)
}

function isBlockerKind(value: unknown): value is 'human' | 'external' {
  return value === 'human' || value === 'external'
}

/**
 * §8.5 legal main-status × blocker combinations (13 total with no execution).
 * @param status - main status.
 * @param blockerKind - blocker kind or null.
 * @returns whether the combination is legal.
 */
export function isLegalStatusBlockerCombination(status: ActivityStatus, blockerKind: BlockerKind): boolean {
  if (blockerKind !== null && !(BLOCKABLE_STATUSES as readonly string[]).includes(status)) return false
  if (status === 'backlog' && blockerKind !== null) return false
  if ((TERMINAL_STATUSES as readonly string[]).includes(status) && blockerKind !== null) return false
  return true
}

/**
 * Full §8.5 guard including backlog/done/terminal execution constraints.
 * @param status - main status.
 * @param blockerKind - blocker kind or null.
 * @param execution - derived execution sub-state or null for none.
 * @returns whether the resulting combination is legal.
 */
export function isLegalActivityCombination(
  status: ActivityStatus,
  blockerKind: BlockerKind,
  execution: ActivityExecutionDto | null,
): boolean {
  if (!isLegalStatusBlockerCombination(status, blockerKind)) return false
  if (status === 'backlog') return execution === null
  if (status === 'done') return execution === null || execution.rollup === 'done'
  if (status === 'canceled' || status === 'duplicate') {
    return execution === null || !['active', 'paused', 'blocked'].includes(execution.rollup)
  }
  return true
}

function blockerKindOf(blocker: ActivityBlockerDto | null): BlockerKind {
  return blocker === null ? null : blocker.kind
}

export function sameBlocker(left: ActivityBlockerDto | null, right: ActivityBlockerDto | null): boolean {
  if (left === right) return true
  if (left === null || right === null) return false
  return left.kind === right.kind
    && left.question === right.question
    && left.reason === right.reason
    && left.wakeRef === right.wakeRef
    && left.askEventId === right.askEventId
    && JSON.stringify(left.options ?? null) === JSON.stringify(right.options ?? null)
}

function parseExpectedRev(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) invalid('expectedRev', 'invalid')
  return value
}

function parseActivityId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) invalid('activityId', 'invalid')
  return value
}

function parseOptionalString(raw: Record<string, unknown>, field: string, max: number): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(raw, field) || raw[field] === undefined) return undefined
  const value = raw[field]
  if (typeof value !== 'string' || value.length > max) invalid(field, 'invalid')
  return value
}

function parseRequiredString(raw: Record<string, unknown>, field: string, max: number): string {
  const value = parseOptionalString(raw, field, max)
  if (value === undefined || value.trim().length === 0) invalid(field, 'invalid')
  return value.trim()
}

function parseOptions(raw: Record<string, unknown>): readonly string[] | undefined {
  if (!Object.prototype.hasOwnProperty.call(raw, 'options') || raw.options === undefined) return undefined
  const value = raw.options
  if (!Array.isArray(value) || value.length > 20) invalid('options', 'invalid')
  const options: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || item.trim().length === 0 || item.length > 200) invalid('options', 'invalid')
    options.push(item.trim())
  }
  return options
}

function assertAllowedKeys(raw: Record<string, unknown>, allowed: readonly string[], prefix = ''): void {
  const set = new Set(allowed)
  for (const key of Object.keys(raw)) {
    if (!set.has(key)) invalid(`${prefix}${key}`, 'unknown-field')
  }
}

function normalizeRequestId(activity: BotActivity, raw: Record<string, unknown>): { readonly requestId: string; readonly explicit: boolean } {
  if (!Object.prototype.hasOwnProperty.call(raw, 'requestId') || raw.requestId === undefined) {
    return { requestId: `req_${randomUUID()}`, explicit: false }
  }
  return { requestId: activity.validateRequestId(raw.requestId), explicit: true }
}

export function buildBlockerInput(current: ActivityBlockerDto | null, raw: unknown, at: number): ActivityBlockerDto {
  if (!isRecord(raw)) invalid('blocker', 'must-be-object')
  assertAllowedKeys(raw, ['kind', 'question', 'options', 'reason', 'wakeRef'], 'blocker.')
  if (!isBlockerKind(raw.kind)) invalid('blocker.kind', 'invalid')
  const question = parseOptionalString(raw, 'question', 4000)
  const reason = parseOptionalString(raw, 'reason', 4000)
  const wakeRef = parseOptionalString(raw, 'wakeRef', 512)
  const options = parseOptions(raw)
  if (raw.kind === 'human' && (question === undefined || question.trim().length === 0)) invalid('blocker.question', 'invalid')
  if (raw.kind === 'external' && (reason === undefined || reason.trim().length === 0)) invalid('blocker.reason', 'invalid')
  const trimmedQuestion = question === undefined ? undefined : question.trim()
  const trimmedReason = reason === undefined ? undefined : reason.trim()
  const samePayload = current !== null
    && current.kind === raw.kind
    && current.question === trimmedQuestion
    && current.reason === trimmedReason
    && current.wakeRef === wakeRef
    && JSON.stringify(current.options ?? null) === JSON.stringify(options ?? null)
  const candidate: ActivityBlockerDto = {
    kind: raw.kind,
    ...(trimmedQuestion === undefined ? {} : { question: trimmedQuestion }),
    ...(options === undefined ? {} : { options }),
    ...(trimmedReason === undefined ? {} : { reason: trimmedReason }),
    ...(wakeRef === undefined ? {} : { wakeRef }),
    since: samePayload && current !== null ? current.since : at,
    ...(samePayload && current !== null && current.askEventId !== undefined ? { askEventId: current.askEventId } : {}),
  }
  return candidate
}

/** Guarded Activity state machine and write entry point. */
export class BotTransition {
  private readonly execution: ActivityExecutionReader

  /**
   * @param activity - shared Activity domain service.
   * @param execution - optional execution reader override (defaults to activity's).
   * @param matter - optional bound-Activity Matter write port.
   */
  constructor(
    private readonly activity: BotActivity,
    execution?: ActivityExecutionReader,
    private readonly matter?: MatterBindingPort,
    private readonly settleGuard?: ActivitySettleGuard,
  ) {
    this.execution = execution ?? activity.execution
  }

  /** Apply one guarded main-status and/or blocker transition. */
  async transition(command: unknown, actor?: ActivityActor): Promise<ActivityDetailDto> {
    if (!isRecord(command)) invalid('command', 'must-be-object')
    assertAllowedKeys(command, ['activityId', 'expectedRev', 'status', 'blocker', 'requestId'])
    const activityId = parseActivityId(command.activityId)
    const expectedRev = parseExpectedRev(command.expectedRev)
    const hasStatus = Object.prototype.hasOwnProperty.call(command, 'status') && command.status !== undefined
    const hasBlocker = Object.prototype.hasOwnProperty.call(command, 'blocker')
    if (!hasStatus && !hasBlocker) invalid('command', 'nothing-to-change')
    let nextStatus: ActivityStatus | undefined
    if (hasStatus) {
      if (!isStatus(command.status)) invalid('status', 'invalid')
      if ((TERMINAL_STATUSES as readonly string[]).includes(command.status)) {
        locked('terminal-requires-settle')
      }
      nextStatus = command.status
    }
    let blockerProvided = false
    let blockerValue: ActivityBlockerDto | null | undefined
    if (hasBlocker && command.blocker !== undefined) {
      blockerProvided = true
      blockerValue = command.blocker === null ? null : undefined
    }
    const { requestId, explicit } = normalizeRequestId(this.activity, command)
    const transitionFingerprint = { activityId, expectedRev, status: nextStatus ?? null, blocker: blockerProvided ? (blockerValue === null ? null : command.blocker) : undefined }
    if (this.matter !== undefined) {
      const handled = await this.matter.transitionBound({
        activityId,
        expectedRev,
        status: nextStatus,
        blockerProvided,
        blocker: blockerProvided ? (blockerValue === null ? null : command.blocker) : undefined,
        requestId,
        explicitRequestId: explicit,
        fingerprint: transitionFingerprint,
        ...(actor === undefined ? {} : { actor }),
      })
      if (handled !== undefined) return handled
    }
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.activity.ensureInitialized()
      return await this.activity.queue.run(async () => {
        const domain = await this.openDomain()
        const current = this.requireManaged(domain, activityId)
        this.assertRev(current, expectedRev)
        const now = this.activity.now()
        const status = nextStatus ?? current.status
        let nextBlocker: ActivityBlockerDto | null = current.blocker
        if (blockerProvided) {
          if (blockerValue === null) nextBlocker = null
          else if (isRecord(command.blocker)) nextBlocker = buildBlockerInput(current.blocker, command.blocker, now)
        }
        const statusChanged = status !== current.status
        const blockerChanged = !sameBlocker(current.blocker, nextBlocker)
        if (!statusChanged && !blockerChanged) invalid('command', 'nothing-to-change')
        const execution = this.execution.resolve(current)
        this.assertGuard(status, nextBlocker, execution)
        const nextRev = current.rev + 1
        const next: ActivitySidecarRecord = {
          ...current,
          status,
          blocker: nextBlocker,
          updatedAt: now,
          rev: nextRev,
          ...(statusChanged ? { statusConfirmedAt: now } : {}),
        }
        await this.activity.putSidecar(domain, next)
        const eventActor = actor ?? { kind: 'bot' as const, id: current.botId }
        if (statusChanged) {
          await this.activity.appendEvent(domain, {
            activityId,
            botId: current.botId,
            at: now,
            kind: 'activity/transition',
            actor: eventActor,
            requestId,
            baseRev: current.rev,
            rev: nextRev,
            summary: `status ${current.status} -> ${status}`,
            mail: 'none',
          })
        }
        if (blockerChanged) {
          if (current.blocker !== null && nextBlocker === null) {
            await this.activity.appendEvent(domain, {
              activityId,
              botId: current.botId,
              at: now,
              kind: 'activity/blocker-cleared',
              actor: eventActor,
              requestId,
              baseRev: current.rev,
              rev: nextRev,
              summary: `cleared ${current.blocker.kind} blocker`,
              mail: 'owed',
            })
          }
          if (nextBlocker !== null) {
            await this.activity.appendEvent(domain, {
              activityId,
              botId: current.botId,
              at: now,
              kind: 'activity/blocker-set',
              actor: eventActor,
              requestId,
              baseRev: current.rev,
              rev: nextRev,
              summary: nextBlocker.kind === 'human'
                ? `human blocker: ${nextBlocker.question ?? ''}`.trim()
                : `external blocker: ${nextBlocker.reason ?? ''}`.trim(),
              mail: nextBlocker.kind === 'human' ? 'owed' : 'none',
            })
          }
        }
        await this.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId })
        return this.activity.buildDetail(domain, next)
      })
    }
    if (explicit) {
      return await this.activity.runIdempotent('activity:transition', requestId, transitionFingerprint, operation)
    }
    return await operation()
  }

  /** Settle one Activity into a terminal status after the completion guard. */
  async settle(command: unknown, actor?: ActivityActor): Promise<ActivityDetailDto> {
    if (!isRecord(command)) invalid('command', 'must-be-object')
    assertAllowedKeys(command, ['activityId', 'expectedRev', 'outcome', 'evidence', 'requestId', 'force', 'forceReason'])
    const activityId = parseActivityId(command.activityId)
    const expectedRev = parseExpectedRev(command.expectedRev)
    const outcome = command.outcome
    if (outcome !== 'done' && outcome !== 'canceled' && outcome !== 'duplicate') invalid('outcome', 'invalid')
    const evidenceRaw = parseOptionalString(command, 'evidence', 4096)
    const evidence = evidenceRaw === undefined ? undefined : evidenceRaw.trim()
    if (command.force !== undefined && typeof command.force !== 'boolean') invalid('force', 'invalid')
    const force = command.force === true
    const forceReasonRaw = parseOptionalString(command, 'forceReason', 512)
    const forceReason = forceReasonRaw === undefined ? undefined : forceReasonRaw.trim()
    if (force && (forceReason === undefined || forceReason.length === 0)) invalid('forceReason', 'invalid')
    const { requestId, explicit } = normalizeRequestId(this.activity, command)
    const settleFingerprint = {
      activityId,
      expectedRev,
      outcome,
      evidence: evidence ?? null,
      force: force ? true : null,
      forceReason: force ? forceReason ?? null : null,
    }
    if (outcome === 'done' && (evidence === undefined || evidence.length === 0) && this.matter === undefined) {
      locked('evidence-required')
    }
    if (outcome === 'done' && this.settleGuard !== undefined && !force) {
      const blocked = await this.settleGuard.hasActiveForActivity(activityId)
      if (blocked) locked('active-automation-wait')
    }
    if (this.matter !== undefined) {
      const handled = await this.matter.settleBound({
        activityId,
        expectedRev,
        outcome,
        ...(evidence === undefined ? {} : { evidence }),
        requestId,
        explicitRequestId: explicit,
        fingerprint: settleFingerprint,
        ...(actor === undefined ? {} : { actor }),
      })
      if (handled !== undefined) return handled
    }
    if (outcome === 'done' && (evidence === undefined || evidence.length === 0)) {
      locked('evidence-required')
    }
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.activity.ensureInitialized()
      return await this.activity.queue.run(async () => {
        const domain = await this.openDomain()
        const current = this.requireManaged(domain, activityId)
        this.assertRev(current, expectedRev)
        if (current.blocker !== null) locked('blocker-not-cleared')
        const execution = this.execution.resolve(current)
        if (!isLegalActivityCombination(outcome, null, execution)) {
          locked(outcome === 'done'
            ? 'done-requires-none-or-done-execution'
            : 'terminal-requires-idle-execution')
        }
        const now = this.activity.now()
        const nextRev = current.rev + 1
        const next: ActivitySidecarRecord = {
          ...current,
          status: outcome,
          blocker: null,
          statusConfirmedAt: now,
          updatedAt: now,
          rev: nextRev,
        }
        await this.activity.putSidecar(domain, next)
        const eventActor = actor ?? { kind: 'bot' as const, id: current.botId }
        const settledSummary = evidence === undefined || evidence.length === 0
          ? `settled ${outcome}`
          : `settled ${outcome}: ${evidence}`
        await this.activity.appendEvent(domain, {
          activityId,
          botId: current.botId,
          at: now,
          kind: 'activity/settled',
          actor: eventActor,
          requestId,
          baseRev: current.rev,
          rev: nextRev,
          summary: force && forceReason !== undefined ? `${settledSummary}; forced: ${forceReason}` : settledSummary,
          mail: actor !== undefined && actor.kind !== 'bot' ? 'owed' : 'none',
        })
        await this.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId })
        return this.activity.buildDetail(domain, next)
      })
    }
    if (explicit) {
      return await this.activity.runIdempotent('activity:settle', requestId, settleFingerprint, operation)
    }
    return await operation()
  }

  /** Set a human blocker with a generated askEventId and a pending mail marker. */
  async ask(command: unknown, actor?: ActivityActor): Promise<ActivityDetailDto> {
    if (!isRecord(command)) invalid('command', 'must-be-object')
    assertAllowedKeys(command, ['activityId', 'expectedRev', 'question', 'options', 'requestId'])
    const activityId = parseActivityId(command.activityId)
    const expectedRev = parseExpectedRev(command.expectedRev)
    const question = parseRequiredString(command, 'question', 4000)
    const options = parseOptions(command)
    const { requestId, explicit } = normalizeRequestId(this.activity, command)
    const askFingerprint = { activityId, expectedRev, question, options: options ?? null }
    if (this.matter !== undefined) {
      const handled = await this.matter.askBound({
        activityId,
        expectedRev,
        question,
        ...(options === undefined ? {} : { options }),
        requestId,
        explicitRequestId: explicit,
        fingerprint: askFingerprint,
        ...(actor === undefined ? {} : { actor }),
      })
      if (handled !== undefined) return handled
    }
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.activity.ensureInitialized()
      return await this.activity.queue.run(async () => {
        const domain = await this.openDomain()
        const current = this.requireManaged(domain, activityId)
        this.assertRev(current, expectedRev)
        if (!(BLOCKABLE_STATUSES as readonly string[]).includes(current.status)) locked('status-not-blockable')
        const now = this.activity.now()
        const eventId = `evt_${randomUUID()}`
        const blocker: ActivityBlockerDto = {
          kind: 'human',
          question,
          ...(options === undefined ? {} : { options }),
          askEventId: eventId,
          since: now,
        }
        this.assertGuard(current.status, blocker, this.execution.resolve(current))
        const nextRev = current.rev + 1
        const next: ActivitySidecarRecord = {
          ...current,
          blocker,
          updatedAt: now,
          rev: nextRev,
        }
        await this.activity.putSidecar(domain, next)
        await this.activity.appendEvent(domain, {
          eventId,
          activityId,
          botId: current.botId,
          at: now,
          kind: 'activity/blocker-set',
          actor: actor ?? { kind: 'bot', id: current.botId },
          requestId,
          baseRev: current.rev,
          rev: nextRev,
          summary: `asked owner: ${question}`,
          mail: 'owed',
        })
        await this.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId })
        return this.activity.buildDetail(domain, next)
      })
    }
    if (explicit) {
      return await this.activity.runIdempotent('activity:ask', requestId, askFingerprint, operation)
    }
    return await operation()
  }

  /** Set an external blocker with a reason and optional wakeRef. */
  async wait(command: unknown, actor?: ActivityActor): Promise<ActivityDetailDto> {
    if (!isRecord(command)) invalid('command', 'must-be-object')
    assertAllowedKeys(command, ['activityId', 'expectedRev', 'reason', 'wakeRef', 'requestId'])
    const activityId = parseActivityId(command.activityId)
    const expectedRev = parseExpectedRev(command.expectedRev)
    const reason = parseRequiredString(command, 'reason', 4000)
    const wakeRef = parseOptionalString(command, 'wakeRef', 512)
    const { requestId, explicit } = normalizeRequestId(this.activity, command)
    const operation = async (): Promise<ActivityDetailDto> => {
      await this.activity.ensureInitialized()
      return await this.activity.queue.run(async () => {
        const domain = await this.openDomain()
        const current = this.requireManaged(domain, activityId)
        this.assertRev(current, expectedRev)
        if (!(BLOCKABLE_STATUSES as readonly string[]).includes(current.status)) locked('status-not-blockable')
        const now = this.activity.now()
        const blocker: ActivityBlockerDto = {
          kind: 'external',
          reason,
          ...(wakeRef === undefined || wakeRef.trim().length === 0 ? {} : { wakeRef: wakeRef.trim() }),
          since: now,
        }
        this.assertGuard(current.status, blocker, this.execution.resolve(current))
        const nextRev = current.rev + 1
        const next: ActivitySidecarRecord = {
          ...current,
          blocker,
          updatedAt: now,
          rev: nextRev,
        }
        await this.activity.putSidecar(domain, next)
        await this.activity.appendEvent(domain, {
          activityId,
          botId: current.botId,
          at: now,
          kind: 'activity/blocker-set',
          actor: actor ?? { kind: 'bot', id: current.botId },
          requestId,
          baseRev: current.rev,
          rev: nextRev,
          summary: `waiting: ${reason}`,
          mail: 'none',
        })
        await this.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId })
        return this.activity.buildDetail(domain, next)
      })
    }
    if (explicit) {
      return await this.activity.runIdempotent('activity:wait', requestId, { activityId, expectedRev, reason, wakeRef: wakeRef ?? null }, operation)
    }
    return await operation()
  }

  /** Owner-only answer for an unbound Activity's human blocker. */
  async answerBlocker(request: unknown): Promise<ActivityDetailDto> {
    if (!isRecord(request)) invalid('request', 'must-be-object')
    assertAllowedKeys(request, ['requestId', 'activityId', 'expectedRev', 'askEventId', 'answer'])
    if (request.requestId === undefined) invalid('requestId', 'invalid')
    const requestId = this.activity.validateRequestId(request.requestId)
    const activityId = parseActivityId(request.activityId)
    const expectedRev = parseExpectedRev(request.expectedRev)
    if (typeof request.askEventId !== 'string' || request.askEventId.length === 0 || request.askEventId.length > 200) {
      invalid('askEventId', 'invalid')
    }
    const askEventId = request.askEventId
    if (!isRecord(request.answer)) invalid('answer', 'must-be-object')
    assertAllowedKeys(request.answer, ['kind', 'value'], 'answer.')
    if (request.answer.kind !== 'choice' && request.answer.kind !== 'text') invalid('answer.kind', 'invalid')
    if (typeof request.answer.value !== 'string' || request.answer.value.length > 4096) invalid('answer.value', 'invalid')
    const answerKind = request.answer.kind
    const answerValue = answerKind === 'text' ? request.answer.value.trim() : request.answer.value
    if (answerKind === 'text' && answerValue.length === 0) invalid('answer.value', 'empty')
    if (answerKind === 'choice' && answerValue.length === 0) invalid('answer.value', 'empty')
    const fingerprint = { activityId, expectedRev, askEventId, answer: { kind: answerKind, value: answerValue } }
    return await this.activity.runIdempotent('answerBlocker', requestId, fingerprint, async () => {
      await this.activity.ensureInitialized()
      return await this.activity.queue.run(async () => {
        const domain = await this.openDomain()
        const current = this.requireManaged(domain, activityId)
        if (current.issueId !== undefined) {
          throw new RemoteError(BOT_ERROR_CODES.blockerInMatter, 'this Activity is bound to Matter; reply to the question comment in Matter instead', { activityId })
        }
        this.assertRev(current, expectedRev)
        if (current.blocker === null || current.blocker.kind !== 'human') locked('blocker-not-human')
        if (current.blocker.askEventId === undefined || current.blocker.askEventId !== askEventId) {
          throw new RemoteError(BOT_ERROR_CODES.conflict, 'askEventId does not match the pending question', {
            rev: current.rev,
            entity: 'activity',
          })
        }
        if (answerKind === 'choice' && current.blocker.options !== undefined && !current.blocker.options.includes(answerValue)) {
          invalid('answer.value', 'not-in-options')
        }
        const now = this.activity.now()
        const nextRev = current.rev + 1
        const next: ActivitySidecarRecord = {
          ...current,
          blocker: null,
          updatedAt: now,
          rev: nextRev,
        }
        await this.activity.putSidecar(domain, next)
        await this.activity.appendEvent(domain, {
          activityId,
          botId: current.botId,
          at: now,
          kind: 'activity/blocker-cleared',
          actor: { kind: 'owner' },
          requestId,
          baseRev: current.rev,
          rev: nextRev,
          summary: `owner answered ${askEventId}: ${answerValue}`,
          mail: 'owed',
        })
        await this.activity.touchRevision(domain, { scope: 'activity', botId: current.botId, activityId })
        return this.activity.buildDetail(domain, next)
      })
    })
  }

  private async openDomain(): Promise<DshBotsDomain> {
    try {
      return await this.activity.openDomainForWrite()
    } catch (error) {
      if (error instanceof RemoteError) throw error
      throw new RemoteError(BOT_ERROR_CODES.notReady, 'Matter Bots storage domain is not ready', { service: 'storageDomain' })
    }
  }

  private requireManaged(domain: DshBotsDomain, activityId: string): ActivitySidecarRecord {
    const record = domain.table('activity_sidecar').get(activityId) as unknown as ActivitySidecarRecord | undefined
    if (record === undefined) {
      throw new RemoteError(BOT_ERROR_CODES.notFound, `activity "${activityId}" does not exist`, { activityId })
    }
    return record
  }

  private assertRev(current: ActivitySidecarRecord, expectedRev: number): void {
    if (expectedRev !== current.rev) {
      throw new RemoteError(BOT_ERROR_CODES.conflict, 'Activity revision conflict', {
        rev: current.rev,
        entity: 'activity',
      })
    }
  }

  private assertGuard(status: ActivityStatus, blocker: ActivityBlockerDto | null, execution: ActivityExecutionDto | null): void {
    const blockerKind = blockerKindOf(blocker)
    if (!isLegalActivityCombination(status, blockerKind, execution)) {
      const reason = (TERMINAL_STATUSES as readonly string[]).includes(status)
        ? 'terminal-combination-illegal'
        : status === 'backlog'
          ? 'backlog-requires-no-blocker-or-execution'
          : 'blocker-requires-open-status'
      locked(reason)
    }
  }
}
