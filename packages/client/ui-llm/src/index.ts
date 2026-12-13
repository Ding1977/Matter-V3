/**
 * Public entry for product LLM view models and the host loader shell.
 *
 * @module @matter/ui-llm
 */

export * from "./view.ts"
export * from "./accounting.ts"

/** Host loader name. */
export const name = "ui-llm"

/**
 * Host loader entry. The Models page is a browser plugin; this side only lets
 * the Loader validate and mount the package.
 * @param _ctx - host context, unused.
 */
export function apply(_ctx: unknown): void {
  // Browser-only section; the client half is loaded through `dsh.client`.
}
