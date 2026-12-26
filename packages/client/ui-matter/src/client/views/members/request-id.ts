/**
 * Client-side idempotency request ids for member management dialogs.
 *
 * @module @matter/ui-matter/client/views/members/request-id
 */

/**
 * Generate a fresh request id for one identity write.
 * @returns a request id unique per call.
 */
export function newMemberRequestId(): string {
  return `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
