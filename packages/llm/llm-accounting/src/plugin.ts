/**
 * Service wiring for the accounting facade.
 *
 * @module @matter/llm-accounting/plugin
 */

import { LlmEventBus } from "@matter/llm-catalog-kit"
import type { LedgerRepository } from "@matter/llm-ledger"
import { LlmAccounting } from "./accounting.ts"
import type { AccountingStore } from "./store.ts"

/** Plugin name. */
export const name = "llm-accounting"

/** Options accepted by the accounting plugin. */
export interface AccountingPluginOptions {
  /** Durable or in-memory accounting store. */
  readonly store: AccountingStore
  /** Usage and balance ledger. */
  readonly ledger: LedgerRepository
  /** Clock. */
  readonly now?: () => Date
  /** Shared event bus. */
  readonly events?: LlmEventBus
}

/** Minimal service context. */
export interface AccountingPluginContext {
  /** Publish the accounting service. */
  provide(key: "llmAccounting", value: LlmAccounting): void
}

/** Create the facade and publish `ctx.llmAccounting`. */
export function apply(ctx: AccountingPluginContext, options: AccountingPluginOptions): LlmAccounting {
  const accounting = new LlmAccounting(options.store, options.ledger, {
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.events === undefined ? {} : { events: options.events }),
  })
  ctx.provide("llmAccounting", accounting)
  return accounting
}
