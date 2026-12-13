/**
 * Event names shared by catalog, serving, pricing, ledger, and surfaces.
 * Consumers import the constant instead of writing string literals.
 *
 * @module @matter/llm-catalog-kit/events
 */

/** Every LLM-domain event the catalog and accounting tracks publish. */
export const LLM_EVENTS = {
  /** One sync wrote catalog state. */
  catalogChanged: "llm/catalog-changed",
  /** A catalog version changed and membership may need recomputation. */
  catalogUpgraded: "llm/catalog-upgraded",
  /** A price book or FX rate changed. */
  priceChanged: "llm/price-changed",
  /** A provider account or plan changed. */
  accountChanged: "llm/account-changed",
  /** One usage row was written. */
  usageRecorded: "llm/usage-recorded",
  /** A balance refresh succeeded or failed. */
  balanceChanged: "llm/balance-changed",
} as const

/** Union of every shared LLM event name. */
export type LlmEventName = (typeof LLM_EVENTS)[keyof typeof LLM_EVENTS]

/** Listener invoked with an event payload. */
export type LlmEventListener = (payload: unknown) => void

/** Minimal synchronous event bus shared by catalog and accounting services. */
export class LlmEventBus {
  private readonly listeners = new Map<string, Set<LlmEventListener>>()
  private readonly listenerErrors: unknown[] = []
  private static readonly MAX_ERRORS = 100

  /**
   * Subscribe to one event.
   * @param name - event name.
   * @param listener - callback.
   * @returns an unsubscribe function.
   */
  public on(name: LlmEventName, listener: LlmEventListener): () => void {
    const set = this.listeners.get(name) ?? new Set<LlmEventListener>()
    set.add(listener)
    this.listeners.set(name, set)
    return () => {
      set.delete(listener)
    }
  }

  /**
   * Publish one payload. A failing listener does not stop the others.
   * @param name - event name.
   * @param payload - event payload.
   */
  public emit(name: LlmEventName, payload: unknown): void {
    for (const listener of this.listeners.get(name) ?? []) {
      try {
        listener(payload)
      } catch (error) {
        this.listenerErrors.push(error)
        if (this.listenerErrors.length > LlmEventBus.MAX_ERRORS) this.listenerErrors.shift()
      }
    }
  }

  /** Listener failures collected since construction, keeping the newest 100. */
  public errors(): readonly unknown[] {
    return [...this.listenerErrors]
  }
}
