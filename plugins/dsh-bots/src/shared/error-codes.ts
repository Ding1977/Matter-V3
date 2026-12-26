/** Stable Remote failure codes owned by the `dshBots` namespace. */
export const BOT_ERROR_CODES = {
  invalid: 'bots/invalid',
  notFound: 'bots/not-found',
  conflict: 'bots/conflict',
  forbidden: 'bots/forbidden',
  locked: 'bots/locked',
  blockerInMatter: 'bots/blocker-in-matter',
  notReady: 'bots/not-ready',
  homeSessionUnavailable: 'bots/home-session-unavailable',
  limitExceeded: 'bots/limit-exceeded',
  budgetExceeded: 'bots/budget-exceeded',
  upstreamUnavailable: 'bots/upstream-unavailable',
  deadLetter: 'bots/dead-letter',
} as const

/** Union of the stable Remote failure codes. */
export type BotErrorCode = (typeof BOT_ERROR_CODES)[keyof typeof BOT_ERROR_CODES]
