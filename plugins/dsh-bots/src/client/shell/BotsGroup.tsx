/**
 * The Orca-style “Bots” section of the Matter sidebar.
 *
 * Renders only Host-derived read-model data: Bot rows with avatar, name,
 * relative time, and last-message preview; expanded main chat and worker
 * subrows; explicit loading/empty/error/stale states; and local search
 * filtering. Interaction callbacks delegate all navigation and creation to
 * the callers' DSH API-backed handlers.
 */
import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import type { BotSummaryDto } from '../../shared/remote-types.ts'
import type { BotsStoreState } from '../bots-store.ts'
import {
  avatarImageSrc, avatarInitial, avatarTone, botChatTime, botRowTime, filterBots, formatRelativeTime,
  needsYouCountOf, safeCssColor, truncateText, visibleWorkers, WORKER_DISPLAY_LIMIT,
  type BotsView, type Translate, type WorkerRow,
} from '../model.ts'
import {
  IconBoard, IconChevronDown, IconChevronRight, IconDocument, IconEllipsis, IconHome, IconMessage, IconPlus, IconRetry, IconSearch, IconWarning,
} from '../primitives/icons.tsx'
import { Tooltip } from '../primitives/Tooltip.tsx'
import type {
  ChatOpenResult, SelectorHook, SessionListShape, WorkerOpenResult,
} from './types.ts'

const NO_SESSIONS: SessionListShape = { ids: [], byId: {} }
const fallbackUseSessions: SelectorHook<SessionListShape> = (selector) => selector(NO_SESSIONS)

/** Select the current main-view Session id from the global Session list shape. */
export function currentMainSessionId(list: SessionListShape): string | undefined {
  for (const id of list.ids) {
    const row = list.byId[id]
    if (row !== undefined && (row.retainedBy?.mainView ?? 0) > 0) return id
  }
  return undefined
}

export interface BotsGroupProps {
  readonly state: BotsStoreState
  readonly view: BotsView
  readonly query: string
  readonly now: number
  readonly t: Translate
  readonly useSessions?: SelectorHook<SessionListShape>
  readonly onSearch: () => void
  readonly onCreate: () => void
  readonly onRetry: () => void
  readonly onOpenBoard?: () => void
  readonly onOpenBotDetail?: (botId: string) => void
  readonly onOpenActivity?: (activityId: string) => void
  readonly onChat: (bot: BotSummaryDto) => Promise<ChatOpenResult>
  readonly onWorker: (worker: WorkerRow) => WorkerOpenResult
  readonly onToast: (text: string, tone?: 'success' | 'warning' | 'error') => void
}

type ActiveItem =
  | { readonly kind: 'chat'; readonly botId: string }
  | { readonly kind: 'worker'; readonly workerRunId: string }
  | null

interface BotRowProps {
  readonly bot: BotSummaryDto
  readonly workers: readonly WorkerRow[]
  readonly expanded: boolean
  readonly showAllWorkers: boolean
  readonly now: number
  readonly query: string
  readonly t: Translate
  readonly useSessions: SelectorHook<SessionListShape>
  readonly activeItem: ActiveItem
  readonly onSetActive: (item: ActiveItem) => void
  readonly onToggle: () => void
  readonly onToggleWorkers: () => void
  readonly onOpenBotDetail?: (botId: string) => void
  readonly onOpenActivity?: (activityId: string) => void
  readonly onChat: (bot: BotSummaryDto) => Promise<ChatOpenResult>
  readonly onWorker: (worker: WorkerRow) => WorkerOpenResult
  readonly onToast: (text: string, tone?: 'success' | 'warning' | 'error') => void
}

function BotAvatar({ bot, t }: { readonly bot: BotSummaryDto; readonly t: Translate }) {
  const image = avatarImageSrc(bot.avatar)
  const initial = avatarInitial(bot.name)
  const color = safeCssColor(bot.avatarColor)
  if (image !== undefined) {
    return (
      <span className="dsh-bots-bot-avatar" data-avatar="image" aria-label={t('bots.avatar', { name: bot.name })} role="img">
        <img src={image} alt="" draggable={false} />
      </span>
    )
  }
  const style = color === undefined ? undefined : { backgroundColor: color, color: 'var(--dsw-alias-label-on-color)' }
  return (
    <span
      className={`dsh-bots-bot-avatar${color === undefined ? ` dsh-bots-avatar-tone-${avatarTone(bot.name)}` : ''}`}
      data-avatar="initial"
      role="img"
      aria-label={t('bots.avatar', { name: bot.name })}
      style={style}
    >
      {initial}
    </span>
  )
}

function TimeLabel({ at, text }: { readonly at: number | undefined; readonly text: string | undefined }) {
  if (at === undefined || text === undefined) return null
  return (
    <time className="dsh-bots-time" dateTime={new Date(at).toISOString()} data-time={at}>
      {text}
    </time>
  )
}

function BotRow({
  bot, workers, expanded, showAllWorkers, now, t, useSessions, activeItem, onSetActive, onToggle,
  onToggleWorkers, onOpenBotDetail, onOpenActivity, onChat, onWorker, onToast,
}: BotRowProps) {
  const sessionsId = `dsh-bots-chat-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const liveSessionId = useSessions(currentMainSessionId)
  const currentSessionKnown = liveSessionId !== undefined
  const preview = truncateText(bot.lastMessagePreview)
  const rowTime = formatRelativeTime(now, botRowTime(bot), t)
  const rowAt = botRowTime(bot)
  const chatTime = formatRelativeTime(now, botChatTime(bot), t)
  const chatAt = botChatTime(bot)
  const { visible, hiddenCount } = visibleWorkers(workers, showAllWorkers, WORKER_DISPLAY_LIMIT)

  const chatSelected = currentSessionKnown
    ? bot.homeSessionId !== undefined && bot.homeSessionId === liveSessionId
    : activeItem?.kind === 'chat' && activeItem.botId === bot.id

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowRight' && !expanded) {
      event.preventDefault()
      onToggle()
      return
    }
    if (event.key === 'ArrowLeft' && expanded) {
      event.preventDefault()
      onToggle()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
    const group = event.currentTarget.closest('[data-bots-group]')
    if (group === null) return
    const rows = [...group.querySelectorAll<HTMLButtonElement>('[data-dsh-bots-bot-row]')]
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

  const openChat = (): void => {
    void onChat(bot).then((result) => {
      if (result.ok) onSetActive({ kind: 'chat', botId: bot.id })
      else onToast(result.reason === 'missing' ? t('bots.chatMissing') : t('bots.chatOpenFailed'), 'error')
    }).catch(() => {
      onToast(t('bots.chatOpenFailed'), 'error')
    })
  }

  const openWorker = (row: WorkerRow): void => {
    try {
      const result = onWorker(row)
      if (result === 'opened') onSetActive({ kind: 'worker', workerRunId: row.workerRunId })
      else onToast(result === 'no-session' ? t('bots.workerNoSession') : t('bots.workerOpenFailed'), 'error')
    } catch {
      onToast(t('bots.workerOpenFailed'), 'error')
    }
  }

  const chatRow = (
    <button
      type="button"
      className={`dsh-bots-session-row dsh-bots-chat-row${chatSelected ? ' is-selected' : ''}`}
      data-dsh-bots-chat-row={bot.id}
      aria-current={chatSelected ? 'page' : undefined}
      aria-label={t('bots.openChat', { name: bot.name })}
      onClick={openChat}
    >
      <span className="dsh-bots-row-icon" aria-hidden="true"><IconHome size={14} /></span>
      <span className="dsh-bots-row-title">{t('bots.chat')}</span>
      <TimeLabel at={chatAt} text={chatTime} />
    </button>
  )

  const workerRows: ReactNode = (
    <>
      {visible.map((row) => {
        const selected = currentSessionKnown
          ? row.sessionId !== undefined && row.sessionId === liveSessionId
          : activeItem?.kind === 'worker' && activeItem.workerRunId === row.workerRunId
        const time = formatRelativeTime(now, row.timeAt, t)
        return (
          <div key={row.workerRunId} className="dsh-bots-worker-line">
            <button
              type="button"
              className={`dsh-bots-session-row dsh-bots-worker-row${selected ? ' is-selected' : ''}`}
              data-dsh-bots-worker-row={row.workerRunId}
              data-status={row.status}
              aria-current={selected ? 'page' : undefined}
              aria-label={t('bots.openWorker', { title: row.title })}
              title={row.title}
              onClick={() => { openWorker(row) }}
            >
              <span className="dsh-bots-row-icon" aria-hidden="true"><IconDocument size={14} /></span>
              <span className="dsh-bots-row-title">{row.title}</span>
              <TimeLabel at={row.timeAt} text={time} />
            </button>
            {onOpenActivity !== undefined && (
              <Tooltip label={t('bots.workerDetail', { title: row.title })} side="bottom" delayMs={400}>
                <button
                  type="button"
                  className="dsh-bots-row-detail"
                  data-dsh-bots-worker-detail={row.workerRunId}
                  aria-label={t('bots.workerDetail', { title: row.title })}
                  onClick={() => { onOpenActivity(row.activityId) }}
                >
                  <IconBoard size={12} />
                </button>
              </Tooltip>
            )}
          </div>
        )
      })}
      {hiddenCount > 0 && (
        <button type="button" className="dsh-bots-workers-more" onClick={onToggleWorkers}>
          {t('bots.showMoreWorkers', { count: hiddenCount })}
        </button>
      )}
      {showAllWorkers && workers.length > WORKER_DISPLAY_LIMIT && (
        <button type="button" className="dsh-bots-workers-more" onClick={onToggleWorkers}>
          {t('bots.showLessWorkers')}
        </button>
      )}
    </>
  )

  return (
    <li className="dsh-bots-bot" data-bot-id={bot.id} data-expanded={expanded ? 'true' : 'false'}>
      <div className="dsh-bots-bot-head">
        <button
          type="button"
          className={`dsh-bots-bot-row${expanded ? ' is-expanded' : ''}`}
          data-dsh-bots-bot-row=""
          data-bot-id={bot.id}
          aria-expanded={expanded}
          aria-controls={expanded ? sessionsId : undefined}
          aria-label={expanded ? t('bots.collapse', { name: bot.name }) : t('bots.expand', { name: bot.name })}
          onClick={onToggle}
          onKeyDown={onKeyDown}
        >
          <BotAvatar bot={bot} t={t} />
          <span className="dsh-bots-bot-main">
            <span className="dsh-bots-bot-line">
              <span className="dsh-bots-bot-name">{bot.name}</span>
              {bot.paused === true && <span className="dsh-bots-bot-paused">{t('bots.paused')}</span>}
              <TimeLabel at={rowAt} text={rowTime} />
              <span className="dsh-bots-bot-chevron" aria-hidden="true">
                {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
              </span>
            </span>
            {preview !== undefined && (
              <span className="dsh-bots-bot-preview">
                <IconMessage size={12} className="dsh-bots-preview-icon" />
                <span className="dsh-bots-bot-preview-text" title={preview}>{preview}</span>
              </span>
            )}
          </span>
        </button>
        {onOpenBotDetail !== undefined && (
          <Tooltip label={t('bot.detail.open', { name: bot.name })} side="bottom" delayMs={400}>
            <button
              type="button"
              className="dsh-bots-bot-menu"
              data-dsh-bots-bot-menu={bot.id}
              aria-label={t('bot.detail.open', { name: bot.name })}
              onClick={() => { onOpenBotDetail(bot.id) }}
            >
              <IconEllipsis size={14} />
            </button>
          </Tooltip>
        )}
      </div>
      {expanded && (
        <div id={sessionsId} className="dsh-bots-bot-sessions" role="group" aria-label={t('bots.workersAria', { name: bot.name })}>
          {chatRow}
          {workerRows}
        </div>
      )}
    </li>
  )
}

/**
 * Render the Bots section with header actions, states, and rows.
 * @param props - Host store snapshot, joined view, search query and callbacks.
 */
export function BotsGroup({
  state, view, query, now, t, useSessions, onSearch, onCreate, onRetry, onOpenBoard,
  onOpenBotDetail, onOpenActivity, onChat, onWorker, onToast,
}: BotsGroupProps) {
  const sessionsHook = useSessions ?? fallbackUseSessions
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set())
  const [activeItem, setActiveItem] = useState<ActiveItem>(null)
  const initialised = useRef(false)

  useEffect(() => {
    if (initialised.current || view.bots.length === 0) return
    initialised.current = true
    const first = view.bots[0]
    if (first !== undefined) setExpanded(new Set([first.id]))
  }, [view.bots])

  // Keep the invariant that an expanded Bot only existed for the previous query when it still matches.
  useEffect(() => {
    if (query === '') return
    const matching = new Set(filterBots(view, query).map(bot => bot.id))
    setExpanded(previous => {
      if (previous.size === 0) return previous
      const next = new Set([...previous].filter(id => matching.has(id)))
      return next.size === previous.size ? previous : next
    })
    // Only the query needs to react to narrowed results; view identity changes with Host refreshes too.
  }, [query, view])

  if (state.status === 'unavailable') return null

  const bots = state.snapshot?.bots ?? view.bots
  const hasSnapshot = state.snapshot !== undefined
  const loading = state.status === 'loading' || state.status === 'idle'
  const canCreate = state.status === 'ready'
  const filtered = filterBots(view, query)
  const title = t('bots.title')
  const searchLabel = t('bots.search')
  const createLabel = t('bots.create')
  const needsYou = needsYouCountOf(state.snapshot)
  const needsYouLabel = t(needsYou === 1 ? 'board.needsYouBadgeOne' : 'board.needsYouBadge', { count: needsYou })

  const toggle = (id: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const toggleAll = (id: string): void => {
    setShowAll((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  let body: ReactNode
  if (loading && !hasSnapshot) {
    body = (
      <div className="dsh-bots-bots-state" role="status" aria-live="polite" data-bots-state="loading">
        <span className="dsh-bots-spinner" aria-hidden="true" />
        <span>{t('bots.loading')}</span>
      </div>
    )
  } else if (state.status === 'error' && (!hasSnapshot || bots.length === 0)) {
    body = (
      <div className="dsh-bots-bots-state dsh-bots-bots-error" role="alert" data-bots-state="error">
        <IconWarning size={14} />
        <span className="dsh-bots-state-text">
          {t('bots.error')}
          {state.error !== undefined && <span className="dsh-bots-state-code"> {state.error}</span>}
        </span>
        <button type="button" className="dsh-bots-retry" onClick={onRetry}>
          <IconRetry size={12} /> {t('bots.retry')}
        </button>
      </div>
    )
  } else if (hasSnapshot && bots.length === 0) {
    body = (
      <div className="dsh-bots-bots-state" role="status" data-bots-state="empty">
        <span className="dsh-bots-empty-title">{t('bots.empty')}</span>
        <span className="dsh-bots-empty-hint">{t('bots.emptyHint')}</span>
      </div>
    )
  } else if (filtered.length === 0) {
    body = (
      <div className="dsh-bots-bots-state" role="status" data-bots-state="no-results">
        {t('bots.noResults')}
      </div>
    )
  } else {
    body = (
      <ul className="dsh-bots-bot-list" aria-label={title}>
        {filtered.map((bot, index) => (
          <BotRow
            key={bot.id !== '' ? bot.id : `bot-${index}`}
            bot={bot}
            workers={view.workersByBot.get(bot.id) ?? []}
            expanded={expanded.has(bot.id)}
            showAllWorkers={showAll.has(bot.id)}
            now={now}
            query={query}
            t={t}
            useSessions={sessionsHook}
            activeItem={activeItem}
            onSetActive={setActiveItem}
            onToggle={() => { toggle(bot.id) }}
            onToggleWorkers={() => { toggleAll(bot.id) }}
            onOpenBotDetail={onOpenBotDetail}
            onOpenActivity={onOpenActivity}
            onChat={onChat}
            onWorker={onWorker}
            onToast={onToast}
          />
        ))}
      </ul>
    )
  }

  return (
    <section className="dsh-bots-bots" aria-label={title} data-bots-group="" data-bots-status={state.status}>
      <div className="dsh-bots-section-head">
        <h2 className="dsh-bots-section-title">{title}</h2>
        {needsYou > 0 && (
          <span
            className="dsh-bots-section-badge"
            data-needs-you-badge={needsYou}
            aria-label={needsYouLabel}
            title={needsYouLabel}
          >
            {needsYou}
          </span>
        )}
        <div className="dsh-bots-section-actions">
          {onOpenBoard !== undefined && (
            <Tooltip label={t('board.open')} side="bottom" delayMs={400}>
              <button
                type="button"
                className="dsh-bots-head-btn"
                data-dsh-bots-board-button=""
                aria-label={t('board.open')}
                onClick={onOpenBoard}
              >
                <IconBoard size={14} />
              </button>
            </Tooltip>
          )}
          <Tooltip label={searchLabel} side="bottom" delayMs={400}>
            <button
              type="button"
              className="dsh-bots-head-btn"
              data-dsh-bots-search-button=""
              aria-label={searchLabel}
              onClick={onSearch}
            >
              <IconSearch size={13} />
            </button>
          </Tooltip>
          <Tooltip label={createLabel} side="bottom" delayMs={400}>
            <button
              type="button"
              className="dsh-bots-head-btn"
              data-dsh-bots-create-button=""
              aria-label={createLabel}
              disabled={!canCreate}
              onClick={onCreate}
            >
              <IconPlus size={14} />
            </button>
          </Tooltip>
        </div>
      </div>
      {state.status === 'error' && hasSnapshot && (
        <div className="dsh-bots-stale-row" role="status">
          <span>{t('bots.staleError')}</span>
          <button type="button" className="dsh-bots-retry" onClick={onRetry}>
            <IconRetry size={12} /> {t('bots.retry')}
          </button>
        </div>
      )}
      {body}
    </section>
  )
}
