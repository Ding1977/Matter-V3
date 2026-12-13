/**
 * Typed pricing failures. Callers route by `code`, not by parsing messages.
 *
 * @module @matter/llm-pricing/errors
 */

/** Stable pricing failure codes. */
export type PricingErrorCode =
  | "INVALID_PRICE_BOOK"
  | "PRICE_WINDOW_OVERLAP"
  | "STACK_POLICY_NOT_IMPLEMENTED"

/** Raised when a price book cannot be resolved deterministically. */
export class PricingError extends Error {
  /** Stable machine code. */
  readonly code: PricingErrorCode

  /**
   * @param code - stable failure code.
   * @param message - non-empty human-readable summary.
   */
  constructor(code: PricingErrorCode, message: string) {
    super(message)
    this.name = "PricingError"
    this.code = code
  }
}
