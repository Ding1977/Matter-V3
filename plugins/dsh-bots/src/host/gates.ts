/**
 * Bots-side transition gates for Matter issue writes (R3).
 *
 * The gates mirror the retired Activity guards onto Matter ISS writes without
 * creating a second status machine:
 * - `evidence` / deliverable: Matter's own close gate (`issue/deliverable-required`)
 *   is authoritative; Bots only checks the local precondition where a reason is
 *   missing and a deliverable hint could be supplied, and defers the final
 *   verdict to Matter by default (`allowDeliverableDefer`).
 * - `active-worker`: a close (`done`/`canceled`/`duplicate`) while any
 *   WorkerRun for the issue is queued/starting/running/waiting needs `force` +
 *   `forceReason`.
 * - `active-automation`: same for an enabled automation linked to the issue.
 * - `forceReason`: forced closes must record a bounded reason.
 * - blocker: a human/external blocker is recorded on Matter comments/status;
 *   Bots-side blocker state is retired with the Activity sidecar, so the gate
 *   reports the degradation instead of storing a second copy.
 * - PR link: PR delivery remains a Matter link/comment fact (Timeline report
 *   `links`); Bots only checks that a close carries either a deliverable or a
 *   no-deliverable reason (Matter enforces it).
 */
import type { BotsLogger } from './metrics.ts'

/** Gate outcome with a stable machine code and human reason. */
export interface TransitionGateResult {
  readonly allowed: boolean
  /** Stable code: `ok`, `evidence-required`, `active-worker`, `active-automation`, `force-reason-required`, `active-blocker`. */
  readonly code: string
  /** Bounded human-readable explanation. */
  readonly reason: string
  /** Active worker count observed, when relevant. */
  readonly activeWorkers?: number
  /** Whether the active-automation guard tripped. */
  readonly activeAutomation?: boolean
}

/** Inputs for one transition gate evaluation. */
export interface TransitionGateInput {
  readonly issueId: string
  /** Target Matter status (any of the seven IssueStatus values). */
  readonly targetStatus: string
  /** Whether the issue currently has a deliverable document link (when known). */
  readonly hasDeliverable: boolean
  /** Reason supplied when closing without a deliverable; Matter requires one. */
  readonly noDeliverableReason?: string
  readonly force?: boolean
  readonly forceReason?: string
  /** Active WorkerRuns for the issue. */
  readonly activeWorkers?: number
  /** Whether an enabled automation is linked to the issue. */
  readonly activeAutomation?: boolean
  /**
   * When true (default), the evidence/deliverable check is left to Matter's
   * close gate (`issue/deliverable-required`) instead of Bots refusing early.
   */
  readonly allowDeliverableDefer?: boolean
}

/** Terminal statuses that close the issue and trip active-work guards. */
export const CLOSING_STATUSES = ['done', 'canceled', 'duplicate'] as const

/** Whether one status closes the issue. */
export function isClosingStatus(status: string): boolean {
  return (CLOSING_STATUSES as readonly string[]).includes(status)
}

/**
 * Evaluate the Bots gate mapping for one issue status write.
 * @param input - issue, target status, evidence facts, and active-work counts.
 * @returns the allowed/refused verdict with a stable code.
 */
export function evaluateTransitionGate(input: TransitionGateInput): TransitionGateResult {
  const closing = isClosingStatus(input.targetStatus)
  const forced = input.force === true
  if (forced && (input.forceReason === undefined || input.forceReason.trim().length === 0)) {
    return {
      allowed: false,
      code: 'force-reason-required',
      reason: 'a forced close requires a bounded forceReason',
    }
  }
  if (closing && !forced) {
    const activeWorkers = input.activeWorkers ?? 0
    if (activeWorkers > 0) {
      return {
        allowed: false,
        code: 'active-worker',
        reason: `issue ${input.issueId} still has ${String(activeWorkers)} active worker run(s)`,
        activeWorkers,
      }
    }
    if (input.activeAutomation === true) {
      return {
        allowed: false,
        code: 'active-automation',
        reason: `issue ${input.issueId} still has an enabled linked automation`,
        activeAutomation: true,
      }
    }
  }
  if (input.targetStatus === 'done' && input.allowDeliverableDefer !== true) {
    const hasReason = input.noDeliverableReason !== undefined && input.noDeliverableReason.trim().length > 0
    if (!input.hasDeliverable && !hasReason) {
      return {
        allowed: false,
        code: 'evidence-required',
        reason: 'closing an issue needs a deliverable link or a noDeliverableReason',
      }
    }
  }
  return {
    allowed: true,
    code: 'ok',
    reason: 'allowed',
    ...(input.activeWorkers === undefined ? {} : { activeWorkers: input.activeWorkers }),
    ...(input.activeAutomation === undefined ? {} : { activeAutomation: input.activeAutomation }),
  }
}

/** Gate mapping degradation notes surfaced in logs/reports. */
export const GATE_DEGRADATIONS: readonly { readonly gate: string; readonly status: string; readonly note: string }[] = [
  {
    gate: 'blocker',
    status: 'degraded',
    note: 'Bot-side blocker state is retired with the Activity sidecar; blockers are human/external Matter comments and issue status, read from Matter.',
  },
  {
    gate: 'evidence',
    status: 'mapped',
    note: 'Deliverable/noDeliverableReason close gate is enforced by Matter setStatus (issue/deliverable-required); Bots does not duplicate it.',
  },
  {
    gate: 'active-worker',
    status: 'mapped',
    note: 'Counts active worker_runs rows for the issue; a forced close needs force + forceReason.',
  },
  {
    gate: 'active-automation',
    status: 'mapped',
    note: 'Uses automations.issueId/enabled; a forced close needs force + forceReason.',
  },
  {
    gate: 'pr-link',
    status: 'degraded',
    note: 'PR evidence rides the Timeline report links and Matter comments/references; no separate Bots PR gate state exists in R3.',
  },
]

/** Optional logger hook for gate refusals (keeps gate evaluation pure). */
export function logGateRefusal(logger: BotsLogger | undefined, issueId: string, result: TransitionGateResult): void {
  if (result.allowed || logger?.warn === undefined) return
  try {
    logger.warn(`dsh-bots gate refused issue=${issueId} code=${result.code} reason=${result.reason}`)
  } catch {
    // Logging never fails a gate decision.
  }
}
