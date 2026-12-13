/**
 * Single-account pool used until the multi-account milestone.
 *
 * The contract already carries the pool, so adding rotation later does not
 * change any vendor package or the adapter signature.
 *
 * @module @matter/llm-agent/pool
 */

import type { AgentAccount, AgentAccountPool, AgentAttemptOutcome, AgentChatRequest } from "./contract.ts"

/** Options for one single-account pool. */
export interface SingleAccountPoolOptions {
  /** Account every request dispatches with. */
  readonly account: AgentAccount
}

/** Pool of exactly one account. */
export class SingleAccountPool implements AgentAccountPool {
  /** Pool size; always one. */
  readonly size = 1
  private readonly account: AgentAccount
  private last: AgentAttemptOutcome | undefined

  /**
   * @param options - the one account this pool exposes.
   */
  constructor(options: SingleAccountPoolOptions) {
    this.account = options.account
  }

  /** The one account, in selection order. */
  accounts(): readonly AgentAccount[] {
    return [this.account]
  }

  /**
   * Select the one account.
   * @param _request - request being dispatched.
   * @returns the only account.
   */
  async acquire(_request: AgentChatRequest): Promise<AgentAccount> {
    return this.account
  }

  /**
   * Record the latest attempt outcome.
   * @param _account - account the attempt used.
   * @param outcome - classified attempt result.
   */
  report(_account: AgentAccount, outcome: AgentAttemptOutcome): void {
    this.last = outcome
  }

  /**
   * Release the account.
   * @param _account - account the attempt used.
   */
  release(_account: AgentAccount): void {
    // A single account has no lease to release.
  }

  /** Most recent reported outcome, when a caller observed one. */
  get lastOutcome(): AgentAttemptOutcome | undefined {
    return this.last
  }
}
