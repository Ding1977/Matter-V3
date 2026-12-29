/**
 * One Bot row for the right-column Bots list (item 164 ②).
 *
 * The whole row is a `<button>` that opens that Bot's chat (no second 「→」
 * open button); the only per-row icon button is 「⋯」, rendered through the
 * `menu` render prop so the same `BotRowMenu` serves rail rows and the chat
 * header. A running-worker dot sits beside the name (aria-label 「有任务在跑」).
 */
import type { KeyboardEvent, ReactNode } from 'react'
import type { BotSummaryDto } from '../../shared/remote-types.ts'
import {
  avatarImageSrc,
  avatarInitial,
  avatarTone,
  botRowTime,
  formatRelativeTime,
  safeCssColor,
  truncateText,
  type Translate,
} from '../model.ts'
import css from './BotsWorkspace.module.css'

export interface BotRowProps {
  readonly bot: BotSummaryDto
  readonly selected: boolean
  readonly now: number
  readonly t: Translate
  readonly onSelect: (botId: string) => void
  /** Render the row's 「⋯」 menu button (BotRowMenu). */
  readonly menu?: (props: { readonly bot: BotSummaryDto }) => ReactNode
  /** Whether a live worker run is running for this Bot (shows the running dot). */
  readonly running?: boolean
}

/** One Bot row: whole-row click opens the chat; the only icon button is 「⋯」. */
export function BotRow({ bot, selected, now, t, onSelect, menu, running = false }: BotRowProps) {
  const image = avatarImageSrc(bot.avatar)
  const color = safeCssColor(bot.avatarColor)
  const initial = avatarInitial(bot.name)
  const relative = formatRelativeTime(now, botRowTime(bot), t)
  const preview = truncateText(bot.lastMessagePreview)
  const needsYou = bot.counts?.needsYou ?? 0
  const rowKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    // A row menu owns its own arrow navigation; never let row walking steal it.
    if (event.target instanceof Element && event.target.closest('[data-bots-row-menu]') !== null) return
    const list = event.currentTarget.closest('[data-bots-list]')
    if (list === null) return
    const rows = [...list.querySelectorAll<HTMLButtonElement>('[data-dsh-bots-list-row]')]
    if (rows.length === 0) return
    const index = rows.indexOf(event.currentTarget.querySelector('[data-dsh-bots-list-row]') as HTMLButtonElement ?? rows[0]!)
    let next: HTMLButtonElement | undefined
    if (event.key === 'Home') next = rows[0]
    else if (event.key === 'End') next = rows[rows.length - 1]
    else if (event.key === 'ArrowDown') next = rows[Math.min(rows.length - 1, index + 1)]
    else next = rows[Math.max(0, index - 1)]
    if (next !== undefined) {
      event.preventDefault()
      next.focus()
    }
  }
  const toneClass = css[`avatarTone${avatarTone(bot.name)}` as keyof typeof css]
  const avatarClass = [
    css.avatar,
    color === undefined && image === undefined ? toneClass : '',
  ].filter(Boolean).join(' ')
  return (
    <li
      className={[css.listItem, selected ? css.listItemSelected : ''].filter(Boolean).join(' ')}
      data-bot-id={bot.id}
      onKeyDown={rowKeyDown}
    >
      <button
        type="button"
        className={css.listRow}
        data-dsh-bots-list-row={bot.id}
        aria-current={selected ? 'true' : undefined}
        onClick={() => { onSelect(bot.id) }}
      >
        <span
          className={avatarClass}
          role="img"
          aria-label={t('bots.avatar', { name: bot.name })}
          style={color === undefined ? undefined : { backgroundColor: color, color: 'var(--dsw-alias-label-on-color)' }}
        >
          {image === undefined ? initial : <img src={image} alt="" draggable={false} />}
        </span>
        <span className={css.listMain}>
          <span className={css.listLine}>
            <span className={css.listName} data-bot-name="">{bot.name}</span>
            {running && (
              <span className={css.runningDot} role="img" aria-label={t('bots.runningDot')} data-bot-running="" />
            )}
            {bot.paused === true && <span className={css.botPaused} data-bot-paused="">{t('bots.paused')}</span>}
            {needsYou > 0 && (
              <span className={`${css.chip} ${css.chipHuman}`} data-bot-needs-you={needsYou}>
                {t('bots.needsYouBadge', { count: needsYou })}
              </span>
            )}
          </span>
          {preview !== undefined && <span className={css.previewText} title={preview}>{preview}</span>}
          {relative !== undefined && <span className={css.time}>{relative}</span>}
        </span>
      </button>
      {menu !== undefined && <div className={css.listActions}>{menu({ bot })}</div>}
    </li>
  )
}
