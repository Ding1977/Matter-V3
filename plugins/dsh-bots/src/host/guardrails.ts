/**
 * Loop/idle guard constants shared by the Host surface and documentation.
 *
 * `dsh-repeat-tool-reminder` is mounted by the installed DSH base bundle for
 * every Agent; the S0 `cordis.patch.yml` pins the §6.2 baseline on that row
 * (thresholds 3/5/8, bookkeeping exclusions, and state-change resets) instead
 * of mounting a second per-preset detector. `interrupt_agent` stays off in the
 * coordinator preset and absent from the worker preset.
 */

/** Exact quiet reply marker that ends a wake turn without user-visible output. */
export const QUIET_REPLY_MARKER = 'NO_REPLY'

/** §6.2 repeat-tool-reminder baseline verified against DSH 0.4.0-alpha.1. */
export const LOOP_GUARD_BASELINE = {
  thresholds: [3, 5, 8] as const,
  exclude: ['todo_write', 'team_task_update', 'update_goal'] as const,
  restartCountAfter: ['wait_agent', 'job_output', 'ask_user_question'] as const,
  argumentsPreviewChars: 500,
} as const

/** Bot-to-bot hop cap reserved for S6 group requests (Hermes bot_loop_guard default). */
export const BOT_TO_BOT_HOP_LIMIT = 4

/**
 * Whether a wake turn reported nothing worth surfacing.
 * @param text - final visible assistant text.
 * @returns true only when the trimmed text is exactly the quiet marker.
 */
export function isQuietReply(text: string): boolean {
  return text.trim() === QUIET_REPLY_MARKER
}

/**
 * Whether a bot-to-bot request chain exceeds the reserved hop cap.
 * @param hops - number of bot-to-bot hops already taken.
 * @param limit - hop cap; defaults to {@link BOT_TO_BOT_HOP_LIMIT}.
 * @returns true when the chain must be rejected.
 */
export function isBotHopLimitExceeded(hops: number, limit: number = BOT_TO_BOT_HOP_LIMIT): boolean {
  if (!Number.isFinite(hops)) return true
  return hops > limit
}
