/**
 * Saga orchestration for rotating several remote Worker PATs.
 *
 * Worker-side credentials, config, Keychain and authority stay with the
 * existing rotate-worker-pat bundle. This coordinator only moves non-secret
 * IDs, states and verification markers. Prepare failures roll back temporary
 * replacements. Revocation is the commit boundary: committed targets are
 * forward-fixed on their surviving replacement and never silently reverted to
 * a revoked old credential; remaining uncommitted targets are compensated.
 */
import { createHash, randomUUID } from "node:crypto"
import { redactWorkerPatText } from "./worker-pat-redact.ts"

/** Worker-side credential action executed by one target. */
export type WorkerRotationAction = "prepare" | "revoke" | "abort" | "status"
/** Coordinator phase; revoke is the commit boundary. */
export type BatchPhase = "prepare" | "commit" | "rollback" | "status"

/** Non-secret structured result from one worker-side action. */
export interface WorkerRotationAgentResult {
  readonly ok: boolean
  readonly exitCode?: number | null
  readonly data?: Readonly<Record<string, unknown>>
  readonly error?: string
}

/** Executes one worker-side credential action in that Worker account's GUI/Keychain context. */
export interface WorkerRotationAgent {
  run(target: WorkerRotationTarget, action: WorkerRotationAction): Promise<WorkerRotationAgentResult>
}

/** Stable target identifiers used in manifests and reports. */
export interface WorkerRotationTarget {
  readonly id: string
  readonly userId: string
  readonly workerId?: string
  readonly runtimeKind?: string
}

/** Before/after PIDs observed after restarting a Worker launchd job. */
export interface WorkerRestartObservation {
  readonly ok: boolean
  readonly pidBefore?: string
  readonly pidAfter?: string
  readonly error?: string
}

/** Result of a real marker task proving the selected credential can work. */
export interface WorkerTaskObservation {
  readonly ok: boolean
  readonly handoffId?: string
  readonly resultMessageId?: string
  readonly attemptCount?: number
  readonly error?: string
}

/** Restarts the real Worker daemon and proves it completed a task in the selected credential phase. */
export interface WorkerHealthController {
  restartWorker(target: WorkerRotationTarget): Promise<WorkerRestartObservation>
  verifyRealTask(target: WorkerRotationTarget, input: { readonly marker: string; readonly stage: "prepared" | "canonical"; readonly batchId: string }): Promise<WorkerTaskObservation>
}

/** Dependencies, batch identity, clock and rollback policy for one saga run. */
export interface WorkerPatBatchOptions {
  readonly batchId?: string
  readonly targets: readonly WorkerRotationTarget[]
  readonly agent: WorkerRotationAgent
  readonly health: WorkerHealthController
  readonly nonce?: string
  readonly now?: () => number
  /** Automatic rollback of temporary replacements when prepare/verification fails. Defaults true. */
  readonly rollbackOnPrepareFailure?: boolean
  /** Compensate uncommitted targets after a commit-stage failure. Defaults true. */
  readonly rollbackUncommittedOnCommitFailure?: boolean
}

/** Bounded non-secret outcome of one worker action. */
export interface BatchStepRecord {
  readonly action: WorkerRotationAction
  readonly targetId: string
  readonly ok: boolean
  readonly classification?: WorkerCredentialState
  readonly data?: Readonly<Record<string, unknown>>
  readonly error?: string
}

/** Non-secret health proof for one target and credential stage. */
export interface BatchHealthRecord {
  readonly targetId: string
  readonly stage: "prepared" | "canonical"
  readonly marker: string
  readonly restart: WorkerRestartObservation
  readonly task: WorkerTaskObservation
  readonly ok: boolean
}

/** Classified live credential location after an action. */
export type WorkerCredentialState = "prepared" | "canonical-only" | "temporary-only" | "unsafe" | "unavailable"

/** Final classification and agent result for one target. */
export interface BatchTargetRecord {
  readonly id: string
  readonly userId: string
  readonly workerId?: string
  readonly runtimeKind?: string
  readonly state: WorkerCredentialState
  readonly result: WorkerRotationAgentResult
}

/** Closed set of saga outcomes reported to operators. */
export type BatchOutcome =
  | "prepared"
  | "committed"
  | "rolled-back"
  | "rolled-back-health-failed"
  | "rollback-failed"
  | "partial-rollback"
  | "partial-rollback-health-failed"
  | "recovery-required"
  | "recovery-required-health-failed"
  | "committed-verification-failed"
  | "failed"

/** Complete non-secret batch report persisted as evidence. */
export interface WorkerPatBatchReport {
  readonly batchId: string
  readonly phase: BatchPhase
  readonly startedAt: number
  readonly finishedAt: number
  readonly outcome: BatchOutcome
  readonly steps: readonly BatchStepRecord[]
  readonly health: readonly BatchHealthRecord[]
  readonly prepared: readonly string[]
  readonly committed: readonly string[]
  readonly rolledBack: readonly string[]
  readonly failure?: { readonly stage: string; readonly targetId?: string; readonly message: string }
  readonly targets?: readonly BatchTargetRecord[]
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value)

/** Remove credential-looking fields defensively even if a future worker adapter accidentally includes them. */
function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 5) return "[truncated]"
  if (value === null || typeof value === "boolean" || typeof value === "number") return value
  if (typeof value === "string") {
    const redacted = redactWorkerPatText(value)
    return redacted.length > 300 ? `${redacted.slice(0, 300)}…` : redacted
  }
  if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitize(item, depth + 1))
  if (!isRecord(value)) return String(value)
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (/(^|_)(token|secret|password|passwd|authorization|credential)$/i.test(key) || /^(token|secret|password|authorization|credential)$/i.test(key)) continue
    if (key.toLowerCase() === "token") continue
    out[key] = sanitize(item, depth + 1)
  }
  return out
}

function sanitizedData(result: WorkerRotationAgentResult): Record<string, unknown> | undefined {
  return result.data === undefined ? undefined : sanitize(result.data) as Record<string, unknown>
}

function sanitizeError(result: WorkerRotationAgentResult): string | undefined {
  if (result.ok) return undefined
  const base = result.error?.trim() || `worker action exited ${String(result.exitCode ?? "without status")}`
  return redactWorkerPatText(base).replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]").slice(0, 500)
}

function sanitizedResult(result: WorkerRotationAgentResult): WorkerRotationAgentResult {
  const data = sanitizedData(result)
  let error: string | undefined
  if (result.error !== undefined) error = result.ok ? redactWorkerPatText(result.error).slice(0, 500) : sanitizeError(result)
  return {
    ok: result.ok,
    ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
    ...(data === undefined ? {} : { data }),
    ...(error === undefined ? {} : { error }),
  }
}

function errorText(error: unknown): string {
  return redactWorkerPatText(error instanceof Error ? error.message : String(error)).slice(0, 500)
}

function activeCredential(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && value.present === true && value.live === true && value.scopeOk !== false && value.rpcStatus === 200 && typeof value.tokenId === "string"
}

/** Project a status observation onto the batch's explicit credential states. */
export function classifyWorkerCredential(result: WorkerRotationAgentResult): WorkerCredentialState {
  if (!result.ok || result.data === undefined || result.data.phase !== "status") return "unavailable"
  const data = result.data
  const canonical = data.canonical
  const temporary = data.temporary
  if (!isRecord(canonical) || !isRecord(temporary)) return "unsafe"
  const canonicalLive = activeCredential(canonical)
  const temporaryLive = activeCredential(temporary)
  const temporaryPresent = temporary.present === true
  const sameCanonical = data.configMatchesCanonical === true
  const sameTemporary = data.configMatchesTemporary === true
  if (canonicalLive && temporaryLive && canonical.tokenId !== temporary.tokenId && sameTemporary) return "prepared"
  if (canonicalLive && !temporaryPresent && sameCanonical) return "canonical-only"
  if (!canonicalLive && temporaryLive && sameTemporary) return "temporary-only"
  return "unsafe"
}

function marker(nonce: string, targetId: string, stage: "prepared" | "canonical"): string {
  const readable = targetId.replace(/[^A-Za-z0-9]/g, "-")
  const digest = createHash("sha256").update(targetId, "utf8").digest("hex").slice(0, 16)
  return `batchrotation-${nonce}-${readable}-${digest}-${stage}`
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

/** Execute one idempotent prepare/commit/rollback/status coordinator pass and return a non-secret report. */
export async function executeWorkerPatBatch(phase: BatchPhase, options: WorkerPatBatchOptions): Promise<WorkerPatBatchReport> {
  const now = options.now ?? Date.now
  const batchId = options.batchId ?? `batch-${randomUUID()}`
  const nonce = options.nonce ?? randomUUID().slice(0, 8)
  const startedAt = now()
  const { targets, agent, health } = options
  if (targets.length === 0) throw new Error("rotation batch needs at least one target")
  const ids = new Set<string>()
  for (const target of targets) {
    if (!/^[A-Za-z0-9._-]+$/.test(target.id)) throw new Error(`invalid rotation target id ${target.id}`)
    if (ids.has(target.id)) throw new Error(`duplicate rotation target id ${target.id}`)
    ids.add(target.id)
    if (!/^USR-[A-Za-z0-9-]+$/.test(target.userId)) throw new Error(`invalid member id for ${target.id}`)
  }
  const steps: BatchStepRecord[] = []
  const healthRecords: BatchHealthRecord[] = []
  const prepared: string[] = []
  const committed: string[] = []
  const rolledBack: string[] = []
  const preparedIds = new Map<string, { readonly oldTokenId?: string; readonly newTokenId?: string }>()
  const targetRecords = new Map<string, BatchTargetRecord>()

  const call = async (target: WorkerRotationTarget, action: WorkerRotationAction): Promise<WorkerRotationAgentResult> => {
    const result = await agent.run(target, action)
    const data = sanitizedData(result)
    const classification = action === "status" ? classifyWorkerCredential(result) : undefined
    steps.push({
      action, targetId: target.id, ok: result.ok,
      ...(classification === undefined ? {} : { classification }),
      ...(data === undefined ? {} : { data }),
      ...(sanitizeError(result) === undefined ? {} : { error: sanitizeError(result) }),
    })
    return result
  }

  const probeHealth = async (target: WorkerRotationTarget, stage: "prepared" | "canonical"): Promise<BatchHealthRecord> => {
    const proofMarker = marker(nonce, target.id, stage)
    let restart: WorkerRestartObservation
    try { restart = await health.restartWorker(target) } catch (error: unknown) { restart = { ok: false, error: errorText(error) } }
    let task: WorkerTaskObservation
    if (!restart.ok) task = { ok: false, error: "worker restart failed" }
    else {
      try { task = await health.verifyRealTask(target, { marker: proofMarker, stage, batchId }) } catch (error: unknown) { task = { ok: false, error: errorText(error) } }
    }
    const safeRestart: WorkerRestartObservation = { ...restart, ...(restart.error === undefined ? {} : { error: redactWorkerPatText(restart.error).slice(0, 500) }) }
    const safeTask: WorkerTaskObservation = { ...task, ...(task.error === undefined ? {} : { error: redactWorkerPatText(task.error).slice(0, 500) }) }
    const record: BatchHealthRecord = { targetId: target.id, stage, marker: proofMarker, restart: safeRestart, task: safeTask, ok: restart.ok && task.ok }
    healthRecords.push(record)
    return record
  }

  const rollback = async (candidates: readonly WorkerRotationTarget[]): Promise<{ readonly allOk: boolean; readonly healthy: boolean }> => {
    let allOk = true
    let healthy = true
    for (const target of [...candidates].reverse()) {
      const result = await call(target, "abort")
      if (!result.ok) { allOk = false; continue }
      rolledBack.push(target.id)
      const proof = await probeHealth(target, "canonical")
      if (!proof.ok) healthy = false
    }
    return { allOk, healthy }
  }

  if (phase === "status") {
    for (const target of targets) {
      const result = await call(target, "status")
      targetRecords.set(target.id, { id: target.id, userId: target.userId, ...(target.workerId === undefined ? {} : { workerId: target.workerId }), ...(target.runtimeKind === undefined ? {} : { runtimeKind: target.runtimeKind }), state: classifyWorkerCredential(result), result: sanitizedResult(result) })
    }
    const available = [...targetRecords.values()].every(item => item.result.ok)
    return { batchId, phase, startedAt, finishedAt: now(), outcome: available ? "prepared" : "failed", steps, health: healthRecords, prepared: [], committed: [], rolledBack, ...(available ? {} : { failure: { stage: "status", message: "one or more worker credential status probes failed" } }), targets: [...targetRecords.values()] }
  }

  if (phase === "rollback") {
    const result = await rollback(targets)
    return { batchId, phase, startedAt, finishedAt: now(), outcome: result.allOk ? (result.healthy ? "rolled-back" : "rolled-back-health-failed") : "rollback-failed", steps, health: healthRecords, prepared, committed, rolledBack }
  }

  if (phase === "prepare") {
    let failure: WorkerPatBatchReport["failure"]
    try {
      for (const target of targets) {
        const preparedResult = await call(target, "prepare")
        const data = preparedResult.data
        if (!preparedResult.ok || data === undefined || typeof data.newTokenId !== "string") {
          failure = { stage: "prepare", targetId: target.id, message: sanitizeError(preparedResult) ?? "prepare returned no non-secret token evidence" }
          // The worker-side prepare self-cleans, but compensate defensively in case it partially wrote the temporary account/config.
          if (options.rollbackOnPrepareFailure !== false) {
            // Abort every earlier fully prepared target plus the failing target (which may have partially mutated before self-cleanup).
            const candidates = targets.filter(item => prepared.includes(item.id) || item.id === target.id)
            const rollbackOutcome = await rollback(candidates)
            return { batchId, phase, startedAt, finishedAt: now(), outcome: rollbackOutcome.allOk ? (rollbackOutcome.healthy ? "rolled-back" : "rolled-back-health-failed") : "rollback-failed", steps, health: healthRecords, prepared, committed, rolledBack, failure }
          }
          return { batchId, phase, startedAt, finishedAt: now(), outcome: "failed", steps, health: healthRecords, prepared, committed, rolledBack, failure }
        }
        prepared.push(target.id)
        preparedIds.set(target.id, { ...(typeof data.oldTokenId === "string" ? { oldTokenId: data.oldTokenId } : {}), newTokenId: data.newTokenId })
        const proof = await probeHealth(target, "prepared")
        if (!proof.ok) {
          failure = { stage: "worker-verification", targetId: target.id, message: proof.restart.error ?? proof.task.error ?? "prepared Worker real-task verification failed" }
          if (options.rollbackOnPrepareFailure !== false) {
            const rollbackOutcome = await rollback(prepared.map(id => targets.find(item => item.id === id)!))
            return { batchId, phase, startedAt, finishedAt: now(), outcome: rollbackOutcome.allOk ? (rollbackOutcome.healthy ? "rolled-back" : "rolled-back-health-failed") : "rollback-failed", steps, health: healthRecords, prepared, committed, rolledBack, failure }
          }
          return { batchId, phase, startedAt, finishedAt: now(), outcome: "failed", steps, health: healthRecords, prepared, committed, rolledBack, failure }
        }
      }
      return { batchId, phase, startedAt, finishedAt: now(), outcome: "prepared", steps, health: healthRecords, prepared, committed, rolledBack }
    } catch (error: unknown) {
      failure = { ...failure, stage: failure?.stage ?? "prepare", ...(failure?.targetId === undefined ? {} : { targetId: failure.targetId }), message: failure?.message ?? errorText(error) }
      if (options.rollbackOnPrepareFailure !== false && prepared.length > 0) {
        const rollbackOutcome = await rollback(prepared.map(id => targets.find(item => item.id === id)!))
        return { batchId, phase, startedAt, finishedAt: now(), outcome: rollbackOutcome.allOk ? (rollbackOutcome.healthy ? "rolled-back" : "rolled-back-health-failed") : "rollback-failed", steps, health: healthRecords, prepared, committed, rolledBack, failure }
      }
      return { batchId, phase, startedAt, finishedAt: now(), outcome: "failed", steps, health: healthRecords, prepared, committed, rolledBack, failure }
    }
  }

  // phase === "commit"
  let failedPreflight: WorkerPatBatchReport["failure"] | undefined
  const baseline = new Map<string, WorkerCredentialState>()
  for (const target of targets) {
    const result = await call(target, "status")
    const state = classifyWorkerCredential(result)
    baseline.set(target.id, state)
    if (state !== "prepared") failedPreflight = { stage: "commit-preflight", targetId: target.id, message: `target ${target.id} is ${state}, expected prepared temporary replacement` }
    else {
      // Baseline status supplies the exact non-secret token IDs for this commit process; no token material crosses machines or phases.
      const canonical = result.data?.canonical
      const temporary = result.data?.temporary
      if (isRecord(canonical) && typeof canonical.tokenId === "string" && isRecord(temporary) && typeof temporary.tokenId === "string") {
        preparedIds.set(target.id, { oldTokenId: canonical.tokenId, newTokenId: temporary.tokenId })
      }
    }
  }
  if (failedPreflight !== undefined) {
    const candidates = targets.filter(target => baseline.get(target.id) === "prepared")
    const preparedTargetIds = candidates.map(item => item.id)
    if (options.rollbackUncommittedOnCommitFailure === false) {
      // No compensation was requested: prepared targets still need operator recovery even though preflight failed.
      return { batchId, phase, startedAt, finishedAt: now(), outcome: candidates.length > 0 ? "recovery-required" : "failed", steps, health: healthRecords, prepared: preparedTargetIds, committed, rolledBack, failure: failedPreflight }
    }
    const rollbackOutcome = await rollback(candidates)
    let outcome: BatchOutcome
    if (!rollbackOutcome.allOk) outcome = "rollback-failed"
    else if (!rollbackOutcome.healthy) outcome = "rolled-back-health-failed"
    else outcome = "failed"
    return { batchId, phase, startedAt, finishedAt: now(), outcome, steps, health: healthRecords, prepared: preparedTargetIds, committed, rolledBack, failure: failedPreflight }
  }
  prepared.push(...targets.map(item => item.id))

  let failure: WorkerPatBatchReport["failure"]
  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index]!
    let result = await call(target, "revoke")
    if (result.ok) {
      committed.push(target.id)
      continue
    }
    // One bounded retry makes revoke resumable after transport failure or a crash between old revocation and canonical promotion.
    let status = await call(target, "status")
    let state = classifyWorkerCredential(status)
    if (state === "prepared" || state === "temporary-only") {
      result = await call(target, "revoke")
      if (result.ok) { committed.push(target.id); continue }
      status = await call(target, "status")
      state = classifyWorkerCredential(status)
    }
    const expectedNew = preparedIds.get(target.id)?.newTokenId
    const canonicalStatus = status.ok && status.data !== undefined && isRecord(status.data.canonical) ? status.data.canonical : undefined
    if (state === "canonical-only" && canonicalStatus?.tokenId === expectedNew) {
      // The revocation/promotion actually committed before an error was reported; the canonical credential is the expected replacement.
      committed.push(target.id)
      steps.push({ action: "status", targetId: target.id, ok: true, classification: state, data: { reconciledCommitted: true, expectedNewTokenId: expectedNew } })
      continue
    }
    failure = { stage: state === "temporary-only" ? "canonical-promotion" : "revoke", targetId: target.id, message: sanitizeError(result) ?? `revoke failed with state ${state}` }
    if (options.rollbackUncommittedOnCommitFailure === false) {
      return { batchId, phase, startedAt, finishedAt: now(), outcome: state === "temporary-only" ? "recovery-required" : "failed", steps, health: healthRecords, prepared, committed, rolledBack, failure }
    }
    // Old credentials on committed targets are irrevocably revoked; only uncommitted targets are compensated.
    const uncommitted = targets.slice(index).filter(item => !(state === "temporary-only" && item.id === target.id))
    const rolloutBack = await rollback(uncommitted)
    // Do not abort a target whose old credential is already revoked and replacement still lives in temporary storage: forward recovery must promote it.
    const forwardTargets = targets.filter(item => committed.includes(item.id) || (state === "temporary-only" && item.id === target.id))
    let forwardHealthy = true
    for (const item of forwardTargets) {
      const proof = await probeHealth(item, "canonical")
      if (!proof.ok) forwardHealthy = false
    }
    let outcome: BatchOutcome
    if (state === "temporary-only") {
      outcome = forwardHealthy ? "recovery-required" : "recovery-required-health-failed"
    } else if (committed.length > 0) {
      outcome = rolloutBack.allOk && rolloutBack.healthy && forwardHealthy ? "partial-rollback" : "partial-rollback-health-failed"
    } else if (!rolloutBack.allOk) {
      outcome = "rollback-failed"
    } else {
      outcome = rolloutBack.healthy && forwardHealthy ? "rolled-back" : "rolled-back-health-failed"
    }
    return { batchId, phase, startedAt, finishedAt: now(), outcome, steps, health: healthRecords, prepared, committed, rolledBack, failure }
  }

  let healthy = true
  for (const target of targets) {
    const proof = await probeHealth(target, "canonical")
    if (!proof.ok) healthy = false
  }
  return { batchId, phase, startedAt, finishedAt: now(), outcome: healthy ? "committed" : "committed-verification-failed", steps, health: healthRecords, prepared, committed, rolledBack, ...(healthy ? {} : { failure: { stage: "canonical-verification", message: "new canonical credentials committed but one or more real Worker tasks failed" } }) }
}

/** Compact non-secret report suitable for evidence files and CLI stdout. */
export function summarizeWorkerPatBatch(report: WorkerPatBatchReport): Record<string, unknown> {
  return {
    batchId: report.batchId, phase: report.phase, startedAt: report.startedAt, finishedAt: report.finishedAt, outcome: report.outcome,
    prepared: report.prepared, committed: report.committed, rolledBack: sortedUnique(report.rolledBack),
    ...(report.failure === undefined ? {} : { failure: report.failure }),
    steps: report.steps.map(step => ({ action: step.action, targetId: step.targetId, ok: step.ok, ...(step.classification === undefined ? {} : { classification: step.classification }), ...(step.error === undefined ? {} : { error: step.error }) })),
    health: report.health.map(item => ({ targetId: item.targetId, stage: item.stage, marker: item.marker, ok: item.ok, restart: item.restart, task: item.task })),
    ...(report.targets === undefined ? {} : { targets: report.targets.map(item => ({ id: item.id, userId: item.userId, ...(item.workerId === undefined ? {} : { workerId: item.workerId }), ...(item.runtimeKind === undefined ? {} : { runtimeKind: item.runtimeKind }), state: item.state })) }),
  }
}

/** CLI success predicate: only a fully prepared, committed or cleanly rolled back batch exits 0. */
export function isWorkerPatBatchSuccessful(phase: BatchPhase, outcome: BatchOutcome): boolean {
  if (phase === "status") return outcome === "prepared"
  return outcome === "prepared" || outcome === "committed" || outcome === "rolled-back"
}
