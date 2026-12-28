/**
 * `sidebar.panellist.trailing` needs-you badge for the `dsh-bots` entry (R2).
 *
 * Pure derivation from the Bots snapshot: renders nothing at zero, before the
 * first snapshot, or while the Remote is unavailable (never a fake zero). The
 * visible number is decorative; the row button already names the panel.
 */
import type { Translate } from '../model.ts'
import type { BotsStoreState } from '../bots-store.ts'
import css from './BotsWorkspace.module.css'

/** Bound selector hook synthesized by the DSH renderer from the injected `hooks.bots` observable. */
export type BotsSelectorHook = <Selected>(selector: (state: BotsStoreState) => Selected) => Selected

export interface NotificationsTrailingProps {
  readonly useBots: BotsSelectorHook
  readonly t: Translate
  readonly wide?: boolean
  readonly active?: boolean
}

/** Largest count spelled out; larger counts show as this number followed by `+`. */
export const TRAILING_MAX_SHOWN = 99

/**
 * Derive the trailing badge number from one store state; 0 hides the badge.
 * @param state - Bots store snapshot.
 * @returns needs-you total, or 0 when unavailable/unloaded.
 */
export function trailingCountOf(state: BotsStoreState): number {
  if (state.status !== 'ready' || state.snapshot === undefined) return 0
  let total = 0
  for (const bot of state.snapshot.bots) total += bot.counts?.needsYou ?? 0
  return total
}

/** Render the needs-you count in the `dsh-bots` sidebar row, if any. */
export function NotificationsTrailing({ useBots, t, wide }: NotificationsTrailingProps) {
  const count = useBots(trailingCountOf)
  if (count <= 0) return null
  const shown = count > TRAILING_MAX_SHOWN ? `${TRAILING_MAX_SHOWN}+` : String(count)
  return (
    <span className={css.trailing} data-needs-you-trailing={count} data-wide={wide === true ? '' : undefined}>
      <span aria-hidden="true">{shown}</span>
      <span className={css.visuallyHidden} data-visually-hidden="">{t('notify.needsYou', { count })}</span>
    </span>
  )
}
