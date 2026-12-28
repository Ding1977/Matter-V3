/**
 * Bots list (R2, R6): avatar, name, paused state, needs-you count, last-message
 * preview, local search, and row actions (open Home chat, open settings).
 *
 * Every value comes from the Host snapshot; states are explicit (loading,
 * error with retry, empty, stale) and never fabricate rows. Styling uses the
 * CSS Modules sheet; icons come from the official DSH primitives baseline.
 */
import type { KeyboardEvent } from 'react'
import {
  IconPlusOutlineRegular, IconRefreshOutlineRegular, IconSearchOutlineRegular, IconSettingsOutlineRegular,
  IconWarningOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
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
import type { BotsUiState } from '../ui-store.ts'
import css from './BotsWorkspace.module.css'

export interface BotsListProps {
  readonly bots: readonly BotSummaryDto[]
  readonly ui: BotsUiState
  readonly status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
  readonly error?: string
  readonly refreshing?: boolean
  readonly updatedAt?: number
  readonly now: number
  readonly t: Translate
  readonly onQuery: (query: string) => void
  readonly onSelect: (botId: string) => void
  readonly onCreate: () => void
  readonly onRefresh: () => void
  readonly onOpenChat: (bot: BotSummaryDto) => void
  readonly onOpenSettings: (botId: string) => void
}

function statusErrorMessage(code: string | undefined, t: Translate): string {
  switch (code) {
    case 'bots/forbidden':
      return t('bots.forbidden')
    case 'bots/not-ready':
      return t('bot.detail.notReady')
    case 'remote-unavailable':
      return t('board.unavailable')
    default:
      return t('bots.error')
  }
}

/** One Bot row (shared by the Bots panel list and the rail list column). */
export function BotRow({
  bot, selected, now, t, onSelect, onOpenChat, onOpenSettings,
}: {
  readonly bot: BotSummaryDto
  readonly selected: boolean
  readonly now: number
  readonly t: Translate
  readonly onSelect: (botId: string) => void
  readonly onOpenChat: (bot: BotSummaryDto) => void
  readonly onOpenSettings: (botId: string) => void
}) {
  const image = avatarImageSrc(bot.avatar)
  const color = safeCssColor(bot.avatarColor)
  const initial = avatarInitial(bot.name)
  const relative = formatRelativeTime(now, botRowTime(bot), t)
  const preview = truncateText(bot.lastMessagePreview)
  const needsYou = bot.counts?.needsYou ?? 0
  const rowKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    const list = event.currentTarget.closest('[data-bots-list]')
    if (list === null) return
    const rows = [...list.querySelectorAll<HTMLButtonElement>('[data-dsh-bots-list-row]')]
    if (rows.length === 0) return
    const index = rows.indexOf(event.currentTarget)
    let next: HTMLButtonElement | undefined
    if (event.key === 'Home') next = rows[0]
    else if (event.key === 'End') next = rows[rows.length - 1]
    else if (event.key === 'ArrowDown') next = rows[Math.min(rows.length - 1, index + 1)]
    else next = rows[Math.max(0, index - 1)]
    if (next !== undefined && next !== event.currentTarget) {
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
    <li className={[css.listItem, selected ? css.listItemSelected : ''].filter(Boolean).join(' ')} data-bot-id={bot.id}>
      <button
        type="button"
        className={css.listRow}
        data-dsh-bots-list-row={bot.id}
        aria-current={selected ? 'true' : undefined}
        onClick={() => { onSelect(bot.id) }}
        onKeyDown={rowKeyDown}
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
            {bot.paused === true && <span className={css.botPaused} data-bot-paused="">{t('bots.paused')}</span>}
            {needsYou > 0 && (
              <span className={`${css.chip} ${css.chipHuman}`} data-bot-needs-you={needsYou}>
                {t('board.needsYouBadge', { count: needsYou })}
              </span>
            )}
          </span>
          {preview !== undefined && <span className={css.previewText} title={preview}>{preview}</span>}
          {relative !== undefined && <span className={css.time}>{relative}</span>}
        </span>
      </button>
      <div className={css.listActions}>
        <button
          type="button"
          className={css.iconBtn}
          data-dsh-bots-open-chat={bot.id}
          aria-label={t('bots.openChat', { name: bot.name })}
          title={t('bots.openChat', { name: bot.name })}
          onClick={() => { onOpenChat(bot) }}
        >
          <span aria-hidden="true">→</span>
        </button>
        <button
          type="button"
          className={css.iconBtn}
          data-dsh-bots-bot-settings={bot.id}
          aria-label={t('bot.detail.open', { name: bot.name })}
          title={t('bot.detail.open', { name: bot.name })}
          onClick={() => { onOpenSettings(bot.id) }}
        >
          <IconSettingsOutlineRegular size={14} />
        </button>
      </div>
    </li>
  )
}

/** Render the searchable Bot list with explicit loading/error/empty states. */
export function BotsList({
  bots, ui, status, error, refreshing, updatedAt, now, t, onQuery, onSelect, onCreate, onRefresh, onOpenChat, onOpenSettings,
}: BotsListProps) {
  const unavailable = status === 'unavailable'
  const loading = status === 'loading' || status === 'idle'
  return (
    <section className={css.list} data-bots-panel-list="" aria-label={t('bots.title')}>
      <header className={css.listHead}>
        <div className={css.listHeadRow}>
          <h1 className={css.title}>{t('bots.title')}</h1>
          <button type="button" className={`${css.button} ${css.buttonPrimary}`} data-dsh-bots-create-button="" onClick={onCreate}>
            <IconPlusOutlineRegular size={13} /> {t('bots.create')}
          </button>
        </div>
        <div className={css.searchBox} role="search">
          <span className={css.searchIcon} aria-hidden="true"><IconSearchOutlineRegular size={13} /></span>
          <input
            className={css.searchInput}
            data-dsh-bots-list-search=""
            type="text"
            value={ui.query}
            placeholder={t('bots.search')}
            aria-label={t('bots.search')}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => { onQuery(event.target.value) }}
          />
        </div>
      </header>

      {unavailable ? (
        <div className={`${css.state} ${css.stateError}`} role="alert" data-bots-state="unavailable">
          <IconWarningOutlineRegular size={14} />
          <span className={css.stateText}>{t('board.unavailable')}</span>
          <button type="button" className={css.retry} onClick={onRefresh}>
            <IconRefreshOutlineRegular size={12} /> {t('bots.retry')}
          </button>
        </div>
      ) : loading && bots.length === 0 ? (
        <div className={css.state} role="status" data-bots-state="loading">
          <span className={css.spinner} aria-hidden="true" />
          <span>{t('bots.loading')}</span>
        </div>
      ) : error !== undefined && bots.length === 0 ? (
        <div className={`${css.state} ${css.stateError}`} role="alert" data-bots-state="error">
          <IconWarningOutlineRegular size={14} />
          <span className={css.stateText}>
            {statusErrorMessage(error, t)}
            <span className={css.stateCode}> {error}</span>
          </span>
          <button type="button" className={css.retry} onClick={onRefresh}>
            <IconRefreshOutlineRegular size={12} /> {t('bots.retry')}
          </button>
        </div>
      ) : (
        <>
          {error !== undefined && (
            <div className={css.staleBanner} role="status" data-bots-stale="">
              {t('bots.staleError')}
              <button type="button" className={css.retry} onClick={onRefresh}>
                <IconRefreshOutlineRegular size={12} /> {t('bots.retry')}
              </button>
            </div>
          )}
          {bots.length === 0 ? (
            <div className={css.state} role="status" data-bots-state="empty">
              <span className={css.stateText}>{t('bots.empty')}</span>
              <span className={css.muted}>{t('bots.emptyHint')}</span>
            </div>
          ) : (
            <>
              {ui.query.trim() !== '' && (
                <p className={css.muted} role="status" data-bots-count={bots.length}>
                  {bots.length === 0 ? t('bots.noResults') : t('bots.resultCount', { count: bots.length })}
                </p>
              )}
              <ul className={css.listItems} role="list" data-bots-list="">
                {bots.map(bot => (
                  <BotRow
                    key={bot.id}
                    bot={bot}
                    selected={ui.selectedBotId === bot.id}
                    now={now}
                    t={t}
                    onSelect={onSelect}
                    onOpenChat={onOpenChat}
                    onOpenSettings={onOpenSettings}
                  />
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {refreshing === true && (
        <p className={css.muted} role="status" data-bots-refreshing="">{t('board.refresh')}…</p>
      )}
      {updatedAt !== undefined && <span className={css.visuallyHidden} data-bots-updated-at={updatedAt} />}
    </section>
  )
}
