import { describe, expect, it } from "vitest"
import { classifyWorkerCredential, executeWorkerPatBatch, isWorkerPatBatchSuccessful, summarizeWorkerPatBatch, type WorkerHealthController, type WorkerRestartObservation, type WorkerRotationAction, type WorkerRotationAgent, type WorkerRotationAgentResult, type WorkerRotationTarget, type WorkerTaskObservation } from "./worker-pat-batch.ts"

interface FakeToken { readonly id: string; revoked: boolean }
interface FakeTargetState { canonicalId: string; temporaryId?: string; config: "canonical" | "temporary" }

const AIR: WorkerRotationTarget = { id: "air-oc", userId: "USR-2", workerId: "oc-air", runtimeKind: "opencode" }
const MINI: WorkerRotationTarget = { id: "mini-dsh", userId: "USR-3", workerId: "dsh-mini", runtimeKind: "dsh" }
const THIRD: WorkerRotationTarget = { id: "extra", userId: "USR-4", workerId: "extra-worker", runtimeKind: "dsh" }

/** Deterministic in-memory model of authority revocation, canonical/temp Keychain accounts, config ref and Worker RPC status. */
class FakeWorld implements WorkerRotationAgent, WorkerHealthController {
  readonly tokens = new Map<string, FakeToken>()
  readonly states = new Map<string, FakeTargetState>()
  readonly actions: string[] = []
  readonly tasks: { readonly targetId: string; readonly stage: string; readonly marker: string; readonly ok: boolean; readonly credentialId: string }[] = []
  readonly requestIds: { readonly targetId: string; readonly stage: string; readonly requestId: string }[] = []
  private readonly cachedRequests = new Map<string, string>()
  readonly restarts: string[] = []
  readonly pids = new Map<string, number>()
  readonly revokeHook = new Map<string, (target: WorkerRotationTarget) => "fail-before" | "fail-after-swap" | "temporary-only" | undefined>()
  readonly taskFailure = new Set<string>()
  issued = 0

  constructor(targets: readonly WorkerRotationTarget[]) {
    for (const target of targets) {
      const oldId = `PAT-old-${target.id}`
      this.tokens.set(oldId, { id: oldId, revoked: false })
      this.states.set(target.id, { canonicalId: oldId, config: "canonical" })
      this.pids.set(target.id, 100)
    }
  }

  private credential(id: string | undefined) {
    if (id === undefined) return { present: false }
    const token = this.tokens.get(id)!
    const live = !token.revoked
    return { present: true, tokenId: token.id, live, scopeOk: true, rpcStatus: live ? 200 : 401 }
  }

  private active(id: string | undefined): boolean {
    return id !== undefined && this.tokens.get(id)?.revoked === false
  }

  private normalRevoke(target: WorkerRotationTarget): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
    const state = this.states.get(target.id)!
    if (state.temporaryId === undefined) return { ok: false, error: "no temporary token" }
    if (state.canonicalId !== state.temporaryId) {
      const canonical = this.tokens.get(state.canonicalId)!
      if (!canonical.revoked) canonical.revoked = true
    }
    state.canonicalId = state.temporaryId
    delete state.temporaryId
    state.config = "canonical"
    return { ok: true, data: { phase: "revoke", oldTokenId: `PAT-old-${target.id}`, newTokenId: state.canonicalId, canonicalAccount: "canonical-account", temporaryAccountDeleted: true, workerConfigAccount: "canonical-account" } }
  }

  async run(target: WorkerRotationTarget, action: WorkerRotationAction): Promise<WorkerRotationAgentResult> {
    this.actions.push(`${target.id}:${action}`)
    const state = this.states.get(target.id)!
    if (action === "status") {
      const data = {
        phase: "status",
        configAccount: state.config === "canonical" ? "canonical-account" : "temporary-account",
        configMatchesCanonical: state.config === "canonical", configMatchesTemporary: state.config === "temporary",
        canonical: this.credential(state.canonicalId), temporary: this.credential(state.temporaryId),
      }
      return { ok: true, exitCode: 0, data }
    }
    if (action === "prepare") {
      if (state.temporaryId !== undefined) return { ok: false, error: "temporary account already exists" }
      this.issued += 1
      const newId = `PAT-new-${target.id}-${String(this.issued)}`
      this.tokens.set(newId, { id: newId, revoked: false })
      state.temporaryId = newId
      state.config = "temporary"
      return {
        ok: true, exitCode: 0,
        // Token-looking fields are deliberately injected to prove the coordinator never serializes them.
        data: { phase: "prepare", oldTokenId: `PAT-old-${target.id}`, newTokenId: newId, token: "SHOULD_NOT_SERIALIZE_TOKEN", nested: { secret: "HIDDEN_SECRET_VALUE", token: "NESTED_TOKEN_VALUE", tokenId: newId }, tempAccount: "temporary-account" },
      }
    }
    if (action === "abort") {
      if (!this.active(state.canonicalId)) return { ok: false, error: "canonical credential is no longer live; already committed, refusing abort" }
      const alreadyClean = state.temporaryId === undefined
      if (state.temporaryId !== undefined) {
        const temporary = this.tokens.get(state.temporaryId)!
        if (!temporary.revoked) temporary.revoked = true
        delete state.temporaryId
      }
      state.config = "canonical"
      return { ok: true, exitCode: 0, data: { phase: "abort", oldTokenId: state.canonicalId, canonicalAccount: "canonical-account", temporaryAccountDeleted: true, alreadyClean } }
    }
    // revoke
    const hook = this.revokeHook.get(target.id)
    const outcome = hook?.(target)
    if (outcome === "fail-before") return { ok: false, exitCode: 1, error: "injected revoke failure before mutation" }
    if (outcome === "temporary-only") {
      const canonical = this.tokens.get(state.canonicalId)!
      canonical.revoked = true
      return { ok: false, exitCode: 1, error: "injected stop after old revoke before canonical promotion" }
    }
    const swapped = this.normalRevoke(target)
    if (outcome === "fail-after-swap") return { ok: false, exitCode: 1, error: "injected error after swap completed" }
    return swapped.ok ? { ok: true, exitCode: 0, data: swapped.data } : swapped
  }

  private usable(target: WorkerRotationTarget): { readonly usable: boolean; readonly credentialId: string } {
    const state = this.states.get(target.id)!
    const id = state.config === "canonical" ? state.canonicalId : state.temporaryId
    return { usable: this.active(id), credentialId: id ?? "none" }
  }

  async restartWorker(target: WorkerRotationTarget): Promise<WorkerRestartObservation> {
    this.restarts.push(target.id)
    const before = this.pids.get(target.id) ?? 0
    const after = before + 1
    this.pids.set(target.id, after)
    return { ok: true, pidBefore: String(before), pidAfter: String(after) }
  }

  async verifyRealTask(target: WorkerRotationTarget, input: { readonly marker: string; readonly stage: "prepared" | "canonical"; readonly batchId: string }): Promise<WorkerTaskObservation> {
    const requestId = `worker-pat-batch-${input.batchId}-${input.marker}`
    this.requestIds.push({ targetId: target.id, stage: input.stage, requestId })
    const cachedTarget = this.cachedRequests.get(requestId)
    if (cachedTarget !== undefined) {
      return { ok: true, handoffId: `DSP-${cachedTarget}`, resultMessageId: `MSG-${input.marker}`, attemptCount: 1 }
    }
    this.cachedRequests.set(requestId, target.id)
    const credential = this.usable(target)
    let ok = credential.usable
    if (this.taskFailure.has(`${target.id}:${input.stage}`)) {
      this.taskFailure.delete(`${target.id}:${input.stage}`)
      ok = false
    }
    this.tasks.push({ targetId: target.id, stage: input.stage, marker: input.marker, ok, credentialId: credential.credentialId })
    return ok
      ? { ok: true, handoffId: `DSP-${target.id}`, resultMessageId: `MSG-${input.marker}`, attemptCount: 1 }
      : { ok: false, error: "injected real Worker task failure" }
  }
}

describe("Worker PAT batch rotation saga", () => {
  it("prepares and verifies temporary credentials on every Worker, then commits new canonical credentials and refuses to revert them", async () => {
    const world = new FakeWorld([AIR, MINI])
    const options = { batchId: "batch-commit", nonce: "n1", targets: [AIR, MINI], agent: world, health: world }
    const prepared = await executeWorkerPatBatch("prepare", options)
    expect(prepared.outcome).toBe("prepared")
    expect(prepared.prepared).toEqual(["air-oc", "mini-dsh"])
    expect(prepared.committed).toEqual([])
    expect(world.actions).toEqual(["air-oc:prepare", "mini-dsh:prepare"])
    expect(world.restarts).toEqual(["air-oc", "mini-dsh"])
    expect(world.tasks.map(task => [task.targetId, task.stage, task.ok, task.credentialId])).toEqual([
      ["air-oc", "prepared", true, "PAT-new-air-oc-1"], ["mini-dsh", "prepared", true, "PAT-new-mini-dsh-2"],
    ])
    expect(world.tasks.every(task => task.marker.startsWith("batchrotation-n1-") && task.marker.endsWith("-prepared"))).toBe(true)
    expect(world.states.get("air-oc")).toMatchObject({ config: "temporary" })
    expect(world.states.get("mini-dsh")).toMatchObject({ config: "temporary" })
    // Intermediate prepared report is JSON-serializable evidence without credential-looking fields.
    const preparedJson = JSON.stringify(prepared)
    expect(preparedJson).not.toContain("SHOULD_NOT_SERIALIZE_TOKEN")
    expect(preparedJson).not.toContain("HIDDEN_SECRET_VALUE")
    expect(preparedJson).not.toContain("NESTED_TOKEN_VALUE")
    expect(prepared.steps.find(step => step.action === "prepare")?.data).toMatchObject({ oldTokenId: "PAT-old-air-oc", newTokenId: "PAT-new-air-oc-1", nested: { tokenId: "PAT-new-air-oc-1" } })
    expect(JSON.stringify(prepared.steps.find(step => step.action === "prepare")?.data)).not.toContain("SHOULD_NOT_SERIALIZE_TOKEN")

    const statusBefore = await executeWorkerPatBatch("status", { ...options, now: () => 999 })
    expect(statusBefore.phase).toBe("status")
    expect(statusBefore.outcome).toBe("prepared")
    expect(statusBefore.targets?.map(target => [target.id, target.state])).toEqual([["air-oc", "prepared"], ["mini-dsh", "prepared"]])
    expect(statusBefore.startedAt).toBe(999)

    const committed = await executeWorkerPatBatch("commit", { ...options, nonce: "n2", now: () => 42 })
    expect(committed.outcome).toBe("committed")
    expect(committed.committed).toEqual(["air-oc", "mini-dsh"])
    expect(committed.rolledBack).toEqual([])
    expect(committed.finishedAt).toBe(42)
    expect(world.states.get("air-oc")).toMatchObject({ canonicalId: "PAT-new-air-oc-1", config: "canonical" })
    expect(world.states.get("mini-dsh")).toMatchObject({ canonicalId: "PAT-new-mini-dsh-2", config: "canonical" })
    expect(world.tokens.get("PAT-old-air-oc")?.revoked).toBe(true)
    expect(world.tokens.get("PAT-old-mini-dsh")?.revoked).toBe(true)
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(false)
    expect(world.tokens.get("PAT-new-mini-dsh-2")?.revoked).toBe(false)
    expect(world.tasks.slice(-2).map(task => [task.targetId, task.stage, task.ok, task.credentialId])).toEqual([
      ["air-oc", "canonical", true, "PAT-new-air-oc-1"], ["mini-dsh", "canonical", true, "PAT-new-mini-dsh-2"],
    ])
    expect(JSON.stringify(committed)).not.toContain("SHOULD_NOT_SERIALIZE_TOKEN")
    expect(classifyWorkerCredential({ ok: true, data: { phase: "status", configMatchesCanonical: true, configMatchesTemporary: false, canonical: { present: true, live: true, scopeOk: true, rpcStatus: 200, tokenId: "PAT-new" }, temporary: { present: false } } })).toBe("canonical-only")

    // Explicit rollback after commit is a safe canonical no-op: it cannot resurrect revoked old PATs or revoke the surviving new ones.
    const afterCommit = await executeWorkerPatBatch("rollback", { ...options, nonce: "n3" })
    expect(afterCommit.outcome).toBe("rolled-back")
    expect(afterCommit.committed).toEqual([])
    expect(afterCommit.rolledBack).toEqual(["mini-dsh", "air-oc"])
    expect(afterCommit.steps.filter(step => step.action === "abort").every(step => step.ok && step.data?.alreadyClean === true)).toBe(true)
    expect(world.tokens.get("PAT-old-air-oc")?.revoked).toBe(true)
    expect(world.tokens.get("PAT-old-mini-dsh")?.revoked).toBe(true)
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(false)
    expect(world.tokens.get("PAT-new-mini-dsh-2")?.revoked).toBe(false)
    expect(world.states.get("air-oc")).toMatchObject({ canonicalId: "PAT-new-air-oc-1", config: "canonical" })
    expect(world.states.get("mini-dsh")).toMatchObject({ canonicalId: "PAT-new-mini-dsh-2", config: "canonical" })
    expect(world.tasks.slice(-2).every(task => task.ok && task.stage === "canonical")).toBe(true)
    const compact = summarizeWorkerPatBatch(committed)
    expect(JSON.stringify(compact)).not.toContain("SHOULD_NOT_SERIALIZE_TOKEN")
    expect(JSON.stringify(compact)).not.toContain("HIDDEN_SECRET_VALUE")
  })

  it("automatically revokes earlier temporary replacements and restores live old credentials when a later prepare fails", async () => {
    const world = new FakeWorld([AIR, MINI])
    const originalRun = world.run.bind(world)
    world.run = async (target, action) => {
      if (target.id === "mini-dsh" && action === "prepare") {
        world.actions.push(`${target.id}:prepare`)
        return { ok: false, exitCode: 1, error: "injected authority outage before temporary write" }
      }
      return await originalRun(target, action)
    }
    const report = await executeWorkerPatBatch("prepare", { batchId: "batch-prepare-fail", nonce: "p1", targets: [AIR, MINI], agent: world, health: world })
    expect(report.outcome).toBe("rolled-back")
    expect(report.failure).toMatchObject({ stage: "prepare", targetId: "mini-dsh" })
    expect(report.prepared).toEqual(["air-oc"])
    expect(report.failure?.message).toContain("injected authority outage")
    // Failing target is compensated first defensively, then the earlier prepared target in reverse order.
    expect(world.actions).toEqual(["air-oc:prepare", "mini-dsh:prepare", "mini-dsh:abort", "air-oc:abort"])
    expect(report.rolledBack).toEqual(["mini-dsh", "air-oc"])
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(true)
    expect(world.tokens.get("PAT-old-air-oc")?.revoked).toBe(false)
    expect(world.tokens.get("PAT-old-mini-dsh")?.revoked).toBe(false)
    expect(world.states.get("air-oc")).toMatchObject({ canonicalId: "PAT-old-air-oc", config: "canonical" })
    expect(world.states.get("mini-dsh")).toMatchObject({ canonicalId: "PAT-old-mini-dsh", config: "canonical" })
    expect(world.restarts).toEqual(["air-oc", "mini-dsh", "air-oc"])
    expect(report.health.map(item => [item.targetId, item.stage, item.ok])).toEqual([["air-oc", "prepared", true], ["mini-dsh", "canonical", true], ["air-oc", "canonical", true]])
    expect(world.tasks.filter(task => task.stage === "canonical").every(task => task.ok && task.credentialId.startsWith("PAT-old-"))).toBe(true)
  })

  it("rolls back all prepared Workers when the prepared credential fails a real model task", async () => {
    const world = new FakeWorld([AIR, MINI])
    world.taskFailure.add("mini-dsh:prepared")
    const report = await executeWorkerPatBatch("prepare", { batchId: "batch-task-fail", nonce: "t1", targets: [AIR, MINI], agent: world, health: world })
    expect(report.outcome).toBe("rolled-back")
    expect(report.failure).toMatchObject({ stage: "worker-verification", targetId: "mini-dsh" })
    expect(report.health[1]).toMatchObject({ targetId: "mini-dsh", stage: "prepared", ok: false, task: { ok: false, error: "injected real Worker task failure" } })
    expect(world.actions).toEqual(["air-oc:prepare", "mini-dsh:prepare", "mini-dsh:abort", "air-oc:abort"])
    expect(world.states.get("air-oc")?.canonicalId).toBe("PAT-old-air-oc")
    expect(world.states.get("mini-dsh")?.canonicalId).toBe("PAT-old-mini-dsh")
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(true)
    expect(world.tokens.get("PAT-new-mini-dsh-2")?.revoked).toBe(true)
    expect(world.tokens.get("PAT-old-air-oc")?.revoked).toBe(false)
    expect(world.tokens.get("PAT-old-mini-dsh")?.revoked).toBe(false)
    expect(world.tasks.filter(task => task.stage === "canonical")).toHaveLength(2)
    expect(world.tasks.filter(task => task.stage === "canonical").every(task => task.ok)).toBe(true)
  })

  it("refuses to revoke anything when commit preflight discovers a target is not prepared and cleans up only prepared targets", async () => {
    const world = new FakeWorld([AIR, MINI])
    const base = { batchId: "batch-preflight", targets: [AIR, MINI], agent: world, health: world }
    expect((await executeWorkerPatBatch("prepare", { ...base, nonce: "q1" })).outcome).toBe("prepared")
    // Simulate an operator or external tool having already rolled the mini target back to canonical old before commit.
    world.tokens.get("PAT-new-mini-dsh-2")!.revoked = true
    delete world.states.get("mini-dsh")!.temporaryId
    world.states.get("mini-dsh")!.config = "canonical"
    const actionsBefore = world.actions.length
    const report = await executeWorkerPatBatch("commit", { ...base, nonce: "q2" })
    expect(report.outcome).toBe("failed")
    expect(isWorkerPatBatchSuccessful("commit", report.outcome)).toBe(false)
    expect(report.failure).toMatchObject({ stage: "commit-preflight", targetId: "mini-dsh" })
    expect(report.committed).toEqual([])
    expect(report.prepared).toEqual(["air-oc"])
    expect(world.actions.slice(actionsBefore)).toEqual(["air-oc:status", "mini-dsh:status", "air-oc:abort"])
    // The ready target is rolled back; the target already in canonical-old state is left untouched and both remain usable.
    expect(world.states.get("air-oc")).toMatchObject({ canonicalId: "PAT-old-air-oc", config: "canonical" })
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(true)
    expect(world.states.get("mini-dsh")).toMatchObject({ canonicalId: "PAT-old-mini-dsh", config: "canonical" })
    expect(report.rolledBack).toEqual(["air-oc"])
    expect(world.tasks.slice(-1)[0]).toMatchObject({ targetId: "air-oc", stage: "canonical", ok: true, credentialId: "PAT-old-air-oc" })
  })

  it("keeps preflight failed when compensation is disabled and leaves prepared targets for operator recovery", async () => {
    const world = new FakeWorld([AIR, MINI])
    const base = { batchId: "batch-preflight-norollback", targets: [AIR, MINI], agent: world, health: world }
    expect((await executeWorkerPatBatch("prepare", { ...base, nonce: "nr1" })).outcome).toBe("prepared")
    world.tokens.get("PAT-new-mini-dsh-2")!.revoked = true
    delete world.states.get("mini-dsh")!.temporaryId
    world.states.get("mini-dsh")!.config = "canonical"
    const actionsBefore = world.actions.length
    const report = await executeWorkerPatBatch("commit", { ...base, nonce: "nr2", rollbackUncommittedOnCommitFailure: false })
    expect(report.outcome).toBe("recovery-required")
    expect(isWorkerPatBatchSuccessful("commit", report.outcome)).toBe(false)
    expect(report.failure).toMatchObject({ stage: "commit-preflight", targetId: "mini-dsh" })
    expect(report.prepared).toEqual(["air-oc"])
    expect(report.rolledBack).toEqual([])
    expect(world.actions.slice(actionsBefore)).toEqual(["air-oc:status", "mini-dsh:status"])
    expect(world.states.get("air-oc")).toMatchObject({ canonicalId: "PAT-old-air-oc", temporaryId: "PAT-new-air-oc-1", config: "temporary" })
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(false)
    expect(world.tokens.get("PAT-old-air-oc")?.revoked).toBe(false)
  })

  it("fails commit preflight when no target is prepared instead of reporting a clean rollback", async () => {
    const world = new FakeWorld([AIR, MINI])
    const report = await executeWorkerPatBatch("commit", { batchId: "batch-preflight-empty", nonce: "e1", targets: [AIR, MINI], agent: world, health: world })
    expect(report.outcome).toBe("failed")
    expect(isWorkerPatBatchSuccessful("commit", report.outcome)).toBe(false)
    expect(report.failure).toMatchObject({ stage: "commit-preflight", targetId: "mini-dsh" })
    expect(report.prepared).toEqual([])
    expect(report.committed).toEqual([])
    expect(report.rolledBack).toEqual([])
    expect(world.actions).toEqual(["air-oc:status", "mini-dsh:status"])
    expect(world.states.get("air-oc")).toMatchObject({ canonicalId: "PAT-old-air-oc", config: "canonical" })
  })

  it("gives ids that sanitize to the same readable slug distinct markers and real verification tasks", async () => {
    const COLLIDING: WorkerRotationTarget = { ...AIR, id: "air_oc" }
    const world = new FakeWorld([AIR, COLLIDING])
    const options = { batchId: "batch-marker-collision", nonce: "same", targets: [AIR, COLLIDING], agent: world, health: world }
    const report = await executeWorkerPatBatch("prepare", options)
    expect(report.outcome).toBe("prepared")
    const preparedTasks = world.tasks.filter(task => task.stage === "prepared")
    expect(preparedTasks.map(task => task.targetId)).toEqual(["air-oc", "air_oc"])
    expect(new Set(preparedTasks.map(task => task.marker)).size).toBe(2)
    const preparedRequests = world.requestIds.filter(item => item.stage === "prepared")
    expect(preparedRequests).toHaveLength(2)
    expect(new Set(preparedRequests.map(item => item.requestId)).size).toBe(2)
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(false)
    expect(world.tokens.get("PAT-new-air_oc-2")?.revoked).toBe(false)
  })

  it("redacts PAT-shaped text from agent errors, thrown diagnostics and persisted reports", async () => {
    const TOKEN = "cd".repeat(32)
    const world = new FakeWorld([AIR])
    world.run = async () => ({ ok: false, exitCode: 1, error: `Command failed: /usr/bin/security add-generic-password -w ${TOKEN}` })
    const statusReport = await executeWorkerPatBatch("status", { batchId: "batch-redact-status", targets: [AIR], agent: world, health: world })
    expect(statusReport.outcome).toBe("failed")
    expect(JSON.stringify(statusReport)).not.toContain(TOKEN)
    expect(JSON.stringify(statusReport)).not.toContain(TOKEN.slice(0, 32))
    expect(JSON.stringify(summarizeWorkerPatBatch(statusReport))).not.toContain(TOKEN)

    const throwing = new FakeWorld([AIR])
    throwing.run = async () => { throw new Error(`prepare failed while writing ${TOKEN}`) }
    const prepareReport = await executeWorkerPatBatch("prepare", { batchId: "batch-redact-prepare", targets: [AIR], agent: throwing, health: throwing })
    expect(prepareReport.outcome).toBe("failed")
    expect(prepareReport.failure?.message).not.toContain(TOKEN)
    expect(JSON.stringify(prepareReport)).not.toContain(TOKEN)
  })

  it("on commit failure keeps irreversibly committed targets on new credentials and automatically compensates remaining uncommitted Workers", async () => {
    const world = new FakeWorld([AIR, MINI, THIRD])
    const base = { batchId: "batch-partial", targets: [AIR, MINI, THIRD], agent: world, health: world }
    expect((await executeWorkerPatBatch("prepare", { ...base, nonce: "c1" })).outcome).toBe("prepared")
    world.revokeHook.set("mini-dsh", () => "fail-before")
    const report = await executeWorkerPatBatch("commit", { ...base, nonce: "c2" })
    expect(report.outcome).toBe("partial-rollback")
    expect(report.committed).toEqual(["air-oc"])
    expect(report.rolledBack).toEqual(["extra", "mini-dsh"])
    expect(report.failure).toMatchObject({ stage: "revoke", targetId: "mini-dsh" })
    // Revoke was attempted twice with a status read between before compensation began.
    expect(world.actions.slice(world.actions.indexOf("air-oc:revoke"))).toEqual(["air-oc:revoke", "mini-dsh:revoke", "mini-dsh:status", "mini-dsh:revoke", "mini-dsh:status", "extra:abort", "mini-dsh:abort"])
    // Committed air stays forward-fixed on its new credential; old is not resurrected.
    expect(world.states.get("air-oc")).toMatchObject({ canonicalId: "PAT-new-air-oc-1", config: "canonical" })
    expect(world.tokens.get("PAT-old-air-oc")?.revoked).toBe(true)
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(false)
    // Uncommitted mini and extra restore original credentials and revoke their unused temporary replacements.
    for (const [id, oldId, newId] of [["mini-dsh", "PAT-old-mini-dsh", "PAT-new-mini-dsh-2"], ["extra", "PAT-old-extra", "PAT-new-extra-3"]] as const) {
      expect(world.states.get(id), id).toMatchObject({ canonicalId: oldId, config: "canonical" })
      expect(world.tokens.get(oldId)?.revoked).toBe(false)
      expect(world.tokens.get(newId)?.revoked).toBe(true)
    }
    // All Workers were restarted and really completed tasks using their respective surviving credential.
    expect(world.tasks.slice(-3).map(task => [task.targetId, task.stage, task.ok, task.credentialId])).toEqual([
      ["extra", "canonical", true, "PAT-old-extra"], ["mini-dsh", "canonical", true, "PAT-old-mini-dsh"], ["air-oc", "canonical", true, "PAT-new-air-oc-1"],
    ])
    expect(report.health.every(item => item.ok)).toBe(true)
    // A later explicit rollback cannot revert the already committed target and is safe for the two old ones.
    const rollback = await executeWorkerPatBatch("rollback", { ...base, nonce: "c3" })
    expect(rollback.outcome).toBe("rolled-back")
    expect(world.states.get("air-oc")).toMatchObject({ canonicalId: "PAT-new-air-oc-1", config: "canonical" })
    expect(world.tokens.get("PAT-new-air-oc-1")?.revoked).toBe(false)
  })

  it("recovers a commit that stopped after revoking old credentials or after swapping canonical storage using status and one bounded retry", async () => {
    const stopped = new FakeWorld([AIR, MINI])
    const base = { batchId: "batch-recover", targets: [AIR, MINI], agent: stopped, health: stopped }
    expect((await executeWorkerPatBatch("prepare", { ...base, nonce: "r1" })).outcome).toBe("prepared")
    // mini stops after revoking old but before promoting new to canonical. A retry sees temporary-only and resumes.
    let firstStop = true
    stopped.revokeHook.set("mini-dsh", () => { if (!firstStop) return undefined; firstStop = false; return "temporary-only" })
    const recovered = await executeWorkerPatBatch("commit", { ...base, nonce: "r2" })
    expect(recovered.outcome).toBe("committed")
    expect(recovered.committed).toEqual(["air-oc", "mini-dsh"])
    expect(stopped.states.get("mini-dsh")).toMatchObject({ canonicalId: "PAT-new-mini-dsh-2", config: "canonical" })
    expect(stopped.tokens.get("PAT-old-mini-dsh")?.revoked).toBe(true)
    expect(stopped.tokens.get("PAT-new-mini-dsh-2")?.revoked).toBe(false)
    expect(stopped.actions.filter(action => action === "mini-dsh:revoke")).toHaveLength(2)
    expect(stopped.actions).toContain("mini-dsh:status")
    expect(recovered.health.every(item => item.ok && item.stage === "canonical")).toBe(true)

    const swapped = new FakeWorld([AIR, MINI])
    const base2 = { batchId: "batch-recover-swapped", targets: [AIR, MINI], agent: swapped, health: swapped }
    expect((await executeWorkerPatBatch("prepare", { ...base2, nonce: "s1" })).outcome).toBe("prepared")
    // mini completes the swap but reports an error. Status finds the exact expected new token already canonical: reconciled, no second revoke.
    swapped.revokeHook.set("mini-dsh", () => "fail-after-swap")
    const reconciled = await executeWorkerPatBatch("commit", { ...base2, nonce: "s2" })
    expect(reconciled.outcome).toBe("committed")
    expect(reconciled.committed).toEqual(["air-oc", "mini-dsh"])
    expect(swapped.actions.filter(action => action === "mini-dsh:revoke")).toHaveLength(1)
    expect(reconciled.steps.some(step => step.targetId === "mini-dsh" && step.data?.reconciledCommitted === true)).toBe(true)
    expect(swapped.states.get("mini-dsh")).toMatchObject({ canonicalId: "PAT-new-mini-dsh-2", config: "canonical" })
    expect(swapped.tasks.slice(-2).every(task => task.ok && task.stage === "canonical")).toBe(true)
  })

  it("rejects malformed target sets and classifies credential states conservatively", async () => {
    const world = new FakeWorld([])
    await expect(executeWorkerPatBatch("status", { targets: [], agent: world, health: world })).rejects.toThrow(/at least one target/)
    await expect(executeWorkerPatBatch("status", { targets: [AIR, AIR], agent: world, health: world })).rejects.toThrow(/duplicate/)
    await expect(executeWorkerPatBatch("status", { targets: [{ ...AIR, id: "../bad" }], agent: world, health: world })).rejects.toThrow(/invalid rotation target id/)
    expect(classifyWorkerCredential({ ok: false })).toBe("unavailable")
    expect(classifyWorkerCredential({ ok: true, data: { phase: "prepare" } })).toBe("unavailable")
    const status = (canonical: unknown, temporary: unknown, sameCanonical: boolean, sameTemporary: boolean) => ({ ok: true, data: { phase: "status", configMatchesCanonical: sameCanonical, configMatchesTemporary: sameTemporary, canonical, temporary } })
    const live = { present: true, live: true, scopeOk: true, rpcStatus: 200, tokenId: "PAT-a" }
    const liveB = { ...live, tokenId: "PAT-b" }
    expect(classifyWorkerCredential(status(live, liveB, false, true))).toBe("prepared")
    expect(classifyWorkerCredential(status(live, { ...liveB, revokedAt: 123, live: false, rpcStatus: 401 }, false, false))).toBe("unsafe")
    expect(classifyWorkerCredential(status({ present: true, tokenId: "PAT-old", live: false, rpcStatus: 401 }, liveB, false, true))).toBe("temporary-only")
    expect(classifyWorkerCredential(status(live, liveB, false, true))).not.toBe("unsafe")
    expect(classifyWorkerCredential(status({ ...live, scopeOk: false }, { present: false }, true, false))).toBe("unsafe")
    expect(classifyWorkerCredential(status(live, { present: false }, true, false))).toBe("canonical-only")
    expect(classifyWorkerCredential(status({ ...live, rpcStatus: 500 }, { present: false }, true, false))).toBe("unsafe")
    expect(isWorkerPatBatchSuccessful("prepare", "prepared")).toBe(true)
    expect(isWorkerPatBatchSuccessful("commit", "committed")).toBe(true)
    expect(isWorkerPatBatchSuccessful("rollback", "rolled-back")).toBe(true)
    expect(isWorkerPatBatchSuccessful("status", "prepared")).toBe(true)
    expect(isWorkerPatBatchSuccessful("commit", "failed")).toBe(false)
    expect(isWorkerPatBatchSuccessful("commit", "recovery-required")).toBe(false)
    expect(isWorkerPatBatchSuccessful("commit", "rollback-failed")).toBe(false)
  })
})
