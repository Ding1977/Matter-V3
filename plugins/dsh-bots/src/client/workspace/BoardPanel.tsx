/**
 * Bots Board main panel (S7b / §16.18).
 *
 * A read-only seven-column board derived from Activity status + blocker. All
 * data comes from `dshBots/getBoard`; this panel never mutates Activity state
 * (only opens the detail / answer dialog and the Bot settings dialog). Bot
 * filtering, cursor pagination, stale refresh, empty/error/unavailable states,
 * and Create Bot are surfaced without invented rows.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ActivityDetailDto,
  ActivitySummaryDto,
  AnswerBlockerRequestDto,
  BotDetailDto,
  UpdateBotRequestDto,
  WorkerRunDto,
} from '../../shared/remote-types.ts'
import type { BotsStoreState, RemoteOutcome } from '../bots-store.ts'
import type { BoardState } from '../workspace-store.ts'
import { BOARD_LOADED_CAP } from '../workspace-store.ts'
import { BOTS_PANEL_ID } from '../panel.ts'
import {
  blockerBadgeLabelKey, botDisplayName, botNameMap, executionRollupKey, formatRelativeTime,
  latestWorkerRun, needsYouCountOf, progressPercent, truncateText, workerRunsForActivity,
  workerStatusLabelKey, type Translate,
} from '../model.ts'
import type { HostObservable, RenderOpts, SelectorHook } from '../shell/types.ts'
import type { CreateBotResult } from '../shell/types.ts'
import {
  IconBoard, IconClock, IconPlus, IconQuestion, IconRetry, IconSettings, IconWarning,
} from '../primitives/icons.tsx'
import { CreateBotDialog } from '../shell/CreateBotDialog.tsx'
import { Toast } from '../primitives/Toast.tsx'
import { Tooltip } from '../primitives/Tooltip.tsx'
import { ActivityDetailDialog } from './ActivityDetail.tsx'
import { BotDetailDialog } from './BotDetail.tsx'

/** Injected Remote-backed callbacks and observable hooks for the board panel. */
export interface BoardPanelInjected {
  readonly loadBoard: () => Promise<void> | void
  readonly refreshBoard: () => Promise<void> | void
  readonly setBoardFilter: (botId?: string) => Promise<void> | void
  readonly loadMoreBoard: () => Promise<void> | void
  readonly readActivity: (activityId: string) => Promise<RemoteOutcome<ActivityDetailDto>>
  readonly loadWorkerRuns: (activityId: string) => Promise<RemoteOutcome<readonly WorkerRunDto[]>>
  readonly answerBlocker: (request: AnswerBlockerRequestDto) => Promise<RemoteOutcome<ActivityDetailDto>>
  readonly readBotDetail: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  readonly saveBot: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly createBot: (name: string, folder?: string) => Promise<CreateBotResult>
  readonly refreshBots: () => void
  readonly hooks: {
    readonly bots: HostObservable<BotsStoreState>
    readonly board: HostObservable<BoardState>
  }
}

/** Full component props: standard locale/renderer faces plus injected callbacks and hooks. */
export interface BoardPanelProps extends BoardPanelInjected {
  readonly useBots: SelectorHook<BotsStoreState>
  readonly useBoard: SelectorHook<BoardState>
  readonly t: Translate
  readonly renderSlot?: (key: string, owner: Record<string, unknown>, opts?: RenderOpts) => unknown
}

type ToastTone = 'success' | 'warning' | 'error'
interface ToastState {
  readonly seq: number
  readonly text: string
  readonly tone: ToastTone
}

function BoardCard({
  activity, columnKey, botName, workerRuns, now, t, onOpen, onOpenBot,
}: {
  readonly activity: ActivitySummaryDto
  readonly columnKey: string
  readonly botName: string
  readonly workerRuns: readonly WorkerRunDto[]
  readonly now: number
  readonly t: Translate
  readonly onOpen: (activityId: string) => void
  readonly onOpenBot: (botId: string) => void
}) {
  const latestRun = latestWorkerRun(workerRuns, activity.activityId)
  const activityRuns = workerRunsForActivity(workerRuns, activity.activityId)
  const rollup = activity.execution === null ? undefined : t(executionRollupKey(activity.execution) ?? 'board.rollup.pending')
  const percent = activity.execution === null ? undefined : progressPercent(activity.execution.progress)
  const updated = formatRelativeTime(now, activity.updatedAt, t)
  const blockerLabel = blockerBadgeLabelKey(activity.blocker)
  return (
    <div className="dsh-bots-board-card-wrap" data-board-card-wrap={activity.activityId}>
      <button
        type="button"
        className="dsh-bots-board-card"
        data-board-card={activity.activityId}
        data-column={columnKey}
        data-status={activity.status}
        aria-label={t('board.cardOpen', { displayId: activity.displayId, title: activity.title })}
        onClick={() => { onOpen(activity.activityId) }}
      >
        <span className="dsh-bots-board-card-top">
          <span className="dsh-bots-board-card-id" data-card-display-id="">{activity.displayId}</span>
          <span className="dsh-bots-board-card-badges">
            {activity.blocker !== null && blockerLabel !== undefined && (
              <span
                className={`dsh-bots-blocker-badge dsh-bots-blocker-${activity.blocker.kind}`}
                data-card-blocker={activity.blocker.kind}
              >
                {activity.blocker.kind === 'human' ? <IconQuestion size={11} /> : <IconClock size={11} />}
                <span>{t(blockerLabel)}</span>
              </span>
            )}
          </span>
        </span>
        <span className="dsh-bots-board-card-title" data-card-title="" title={activity.title}>
          {truncateText(activity.title, 160) ?? activity.title}
        </span>
        {activity.execution !== null && (
          <span className="dsh-bots-board-card-exec" data-card-rollup={activity.execution.rollup}>
            <span className="dsh-bots-board-card-rollup">{rollup}</span>
            {percent !== undefined && (
              <span
                className="dsh-bots-progress dsh-bots-board-card-progress"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                aria-label={t('board.execution')}
              >
                <span className="dsh-bots-progress-fill" style={{ width: `${percent}%` }} />
                <span className="dsh-bots-progress-label">{t('activity.progress', { percent })}</span>
              </span>
            )}
          </span>
        )}
        <span className="dsh-bots-board-card-meta">
          <span className="dsh-bots-board-card-bot" data-card-bot="">{botName}</span>
          {latestRun !== undefined && (
            <span
              className="dsh-bots-chip dsh-bots-chip-small"
              data-card-worker-status={latestRun.status}
              title={activityRuns.length > 1 ? t('board.workerCount', { count: activityRuns.length }) : undefined}
            >
              {t(workerStatusLabelKey(latestRun.status))}
              {activityRuns.length > 1 ? ` · ${activityRuns.length}` : ''}
            </span>
          )}
        </span>
        {(activity.linkKinds !== undefined && activity.linkKinds.length > 0) && (
          <span className="dsh-bots-board-card-links" data-card-links="">
            {activity.linkKinds.map(kind => (
              <span key={kind} className="dsh-bots-chip dsh-bots-chip-small" data-card-link-kind={kind}>{kind}</span>
            ))}
          </span>
        )}
        <span className="dsh-bots-board-card-foot">
          {updated !== undefined && (
            <time className="dsh-bots-time" dateTime={new Date(activity.updatedAt).toISOString()} data-card-updated={activity.updatedAt}>
              {updated}
            </time>
          )}
        </span>
      </button>
      <Tooltip label={t('bot.detail.open', { name: botName })} side="bottom" delayMs={400}>
        <button
          type="button"
          className="dsh-bots-board-card-settings"
          data-board-card-settings={activity.botId}
          aria-label={t('bot.detail.open', { name: botName })}
          onClick={() => { onOpenBot(activity.botId) }}
        >
          <IconSettings size={12} />
        </button>
      </Tooltip>
    </div>
  )
}

/**
 * Render the Bots Board whole-panel view.
 * @param props - Injected Remote callbacks, selector hooks, and locale translator.
 */
export function BotsBoardPanel({
  loadBoard, refreshBoard, setBoardFilter, loadMoreBoard, readActivity, loadWorkerRuns,
  answerBlocker, readBotDetail, saveBot, createBot, refreshBots, useBots, useBoard, t,
}: BoardPanelProps) {
  const botsState = useBots(snapshot => snapshot)
  const boardState = useBoard(snapshot => snapshot)
  const [selectedActivityId, setSelectedActivityId] = useState<string | undefined>(undefined)
  const [detailBotId, setDetailBotId] = useState<string | undefined>(undefined)
  const [createOpen, setCreateOpen] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastSeq = useRef(0)
  const [now, setNow] = useState(() => Date.now())
  const previousUpdatedAt = useRef<number | undefined>(undefined)
  const refreshRef = useRef(refreshBoard)
  refreshRef.current = refreshBoard

  const showToast = useCallback((text: string, tone: ToastTone = 'success'): void => {
    toastSeq.current += 1
    setToast({ seq: toastSeq.current, text, tone })
  }, [])

  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()) }, 60_000)
    return () => { clearInterval(timer) }
  }, [])

  useEffect(() => {
    void loadBoard()
    // Load once on mount; filter changes go through the filter control.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const updated = botsState.updatedAt
    if (updated === undefined) return
    if (previousUpdatedAt.current === undefined) {
      previousUpdatedAt.current = updated
      return
    }
    if (updated !== previousUpdatedAt.current) {
      previousUpdatedAt.current = updated
      void refreshRef.current()
    }
  }, [botsState.updatedAt])

  const bots = botsState.snapshot?.bots ?? []
  const names = useMemo(() => botNameMap(bots), [botsState.snapshot])
  const needsYou = needsYouCountOf(botsState.snapshot)
  const needsYouLabel = t(needsYou === 1 ? 'board.needsYouBadgeOne' : 'board.needsYouBadge', { count: needsYou })
  const unavailable = botsState.status === 'unavailable' || boardState.status === 'unavailable'
  const canCreate = botsState.status === 'ready' && !unavailable
  const columns = boardState.columns ?? []
  const totalActivities = boardState.loaded
  const hasActivity = totalActivities > 0
  const filterValue = boardState.botId ?? ''
  const filterOptions = useMemo(() => {
    const options = bots.map(bot => ({ value: bot.id, label: bot.name }))
    if (boardState.botId !== undefined && !options.some(option => option.value === boardState.botId)) {
      options.push({ value: boardState.botId, label: boardState.botId })
    }
    return options
  }, [botsState.snapshot, boardState.botId])

  const openActivity = useCallback((activityId: string) => { setSelectedActivityId(activityId) }, [])
  const openBot = useCallback((botId: string) => { setDetailBotId(botId) }, [])
  const onCreated = (name: string): void => {
    setCreateOpen(false)
    showToast(t('bots.created', { name }), 'success')
    refreshBots()
    void refreshBoard()
  }

  return (
    <div className="dsh-bots-board" data-dsh-bots-board="" data-panel-id={BOTS_PANEL_ID}>
      <header className="dsh-bots-board-head">
        <div className="dsh-bots-board-heading">
          <span className="dsh-bots-board-icon" aria-hidden="true"><IconBoard size={18} /></span>
          <div className="dsh-bots-board-title-wrap">
            <h1 className="dsh-bots-board-title">{t('board.title')}</h1>
            <p className="dsh-bots-board-subtitle">{t('board.subtitle')}</p>
          </div>
          {needsYou > 0 && (
            <span
              className="dsh-bots-needs-badge"
              data-board-needs-you={needsYou}
              aria-label={needsYouLabel}
            >
              <IconQuestion size={12} />
              <span>{needsYouLabel}</span>
            </span>
          )}
        </div>
        <div className="dsh-bots-board-controls">
          <label className="dsh-bots-board-filter">
            <span className="dsh-bots-field-label">{t('board.filter')}</span>
            <select
              className="dsh-bots-select"
              data-board-filter=""
              aria-label={t('board.filter')}
              value={filterValue}
              disabled={botsState.status !== 'ready' || unavailable}
              onChange={(event) => {
                const next = event.target.value
                void setBoardFilter(next === '' ? undefined : next)
              }}
            >
              <option value="">{t('board.filterAll')}</option>
              {filterOptions.map(option => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          <Tooltip label={t('board.refresh')} side="bottom" delayMs={400}>
            <button
              type="button"
              className="dsh-bots-button dsh-bots-board-refresh"
              data-board-refresh=""
              aria-label={t('board.refresh')}
              disabled={unavailable || boardState.refreshing || boardState.status === 'loading'}
              onClick={() => { void refreshBoard() }}
            >
              <IconRetry size={13} />
              <span>{t('board.refresh')}</span>
            </button>
          </Tooltip>
          <button
            type="button"
            className="dsh-bots-button dsh-bots-button-primary"
            data-board-create=""
            disabled={!canCreate}
            onClick={() => { setCreateOpen(true) }}
          >
            <IconPlus size={13} />
            <span>{t('bots.create')}</span>
          </button>
        </div>
      </header>

      {unavailable ? (
        <div className="dsh-bots-board-state dsh-bots-bots-error" role="alert" data-board-state="unavailable">
          <IconWarning size={16} />
          <span className="dsh-bots-state-text">{t('board.unavailable')}</span>
        </div>
      ) : (boardState.status === 'loading' || boardState.status === 'idle') && boardState.columns === undefined ? (
        <div className="dsh-bots-board-state" role="status" aria-live="polite" data-board-state="loading">
          <span className="dsh-bots-spinner" aria-hidden="true" />
          <span>{t('board.loading')}</span>
        </div>
      ) : boardState.status === 'error' && boardState.columns === undefined ? (
        <div className="dsh-bots-board-state dsh-bots-bots-error" role="alert" data-board-state="error">
          <IconWarning size={16} />
          <span className="dsh-bots-state-text">
            {t('board.error')}
            {boardState.error !== undefined && <span className="dsh-bots-state-code"> {boardState.error}</span>}
          </span>
          <button type="button" className="dsh-bots-retry" onClick={() => { void refreshBoard() }}>
            <IconRetry size={12} /> {t('bots.retry')}
          </button>
        </div>
      ) : (
        <>
          {boardState.staleError !== undefined && (
            <div className="dsh-bots-stale-row" role="status" data-board-state="stale">
              <span>{t('board.staleError')}</span>
              <button type="button" className="dsh-bots-retry" onClick={() => { void refreshBoard() }}>
                <IconRetry size={12} /> {t('bots.retry')}
              </button>
            </div>
          )}
          {!hasActivity ? (
            <div className="dsh-bots-board-state dsh-bots-board-empty" role="status" data-board-state="empty">
              <span className="dsh-bots-empty-title">
                {boardState.botId !== undefined ? t('board.filteredEmpty') : t('board.empty')}
              </span>
              <span className="dsh-bots-empty-hint">{t('board.emptyHint')}</span>
              <div className="dsh-bots-board-empty-actions">
                {boardState.botId !== undefined && (
                  <button
                    type="button"
                    className="dsh-bots-button"
                    data-board-clear-filter=""
                    onClick={() => { void setBoardFilter(undefined) }}
                  >
                    {t('board.clearFilter')}
                  </button>
                )}
                {canCreate && boardState.botId === undefined && (
                  <button
                    type="button"
                    className="dsh-bots-button dsh-bots-button-primary"
                    data-board-empty-create=""
                    onClick={() => { setCreateOpen(true) }}
                  >
                    <IconPlus size={13} />
                    <span>{t('bots.create')}</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div
              className="dsh-bots-board-grid"
              data-board-grid=""
              role="region"
              aria-label={t('board.title')}
              tabIndex={0}
            >
              {columns.map(column => {
                const label = t(column.labelKey)
                return (
                  <section
                    key={column.key}
                    className="dsh-bots-board-col"
                    data-board-column={column.key}
                    aria-label={t('board.columnAria', { label, count: column.activities.length })}
                  >
                    <header className="dsh-bots-board-col-head">
                      <h2 className="dsh-bots-board-col-title">{label}</h2>
                      <span className="dsh-bots-board-col-count" data-column-count={column.activities.length}>
                        {column.activities.length}
                      </span>
                    </header>
                    <div className="dsh-bots-board-col-body">
                      {column.activities.length === 0 ? (
                        <p className="dsh-bots-board-col-empty">{t('board.emptyColumn')}</p>
                      ) : column.activities.map(activity => (
                        <BoardCard
                          key={activity.activityId}
                          activity={activity}
                          columnKey={column.key}
                          botName={botDisplayName(names, activity.botId)}
                          workerRuns={botsState.workerRuns}
                          now={now}
                          t={t}
                          onOpen={openActivity}
                          onOpenBot={openBot}
                        />
                      ))}
                    </div>
                  </section>
                )
              })}
            </div>
          )}
          <footer className="dsh-bots-board-foot">
            <span className="dsh-bots-detail-muted" data-board-total={boardState.total}>
              {t('board.total', { count: boardState.total })}
            </span>
            {boardState.moreError !== undefined && (
              <span className="dsh-bots-dialog-error" role="alert" data-board-more-error={boardState.moreError}>
                {t('board.moreError', { code: boardState.moreError })}
              </span>
            )}
            {boardState.nextCursor !== undefined && (
              boardState.loaded >= BOARD_LOADED_CAP ? (
                <span className="dsh-bots-detail-muted" data-board-cap={boardState.loaded}>
                  {t('board.capReached', { count: boardState.loaded })}
                </span>
              ) : (
                <button
                  type="button"
                  className="dsh-bots-button"
                  data-board-load-more=""
                  disabled={boardState.loadingMore}
                  onClick={() => { void loadMoreBoard() }}
                >
                  {boardState.loadingMore ? t('board.loadingMore') : t('board.loadMore')}
                </button>
              )
            )}
          </footer>
        </>
      )}

      {toast !== null && (
        <Toast
          key={toast.seq}
          seq={toast.seq}
          tone={toast.tone}
          text={toast.text}
          onDone={() => { setToast(null) }}
        />
      )}

      {createOpen && (
        <CreateBotDialog
          t={t}
          onSubmit={createBot}
          onClose={() => { setCreateOpen(false) }}
          onCreated={onCreated}
        />
      )}

      {selectedActivityId !== undefined && (
        <ActivityDetailDialog
          activityId={selectedActivityId}
          t={t}
          loadActivity={readActivity}
          loadWorkerRuns={loadWorkerRuns}
          answerBlocker={answerBlocker}
          botNameOf={botId => names.get(botId)}
          onClose={() => { setSelectedActivityId(undefined) }}
          onChanged={() => {
            refreshBots()
            void refreshBoard()
          }}
          onToast={showToast}
        />
      )}

      {detailBotId !== undefined && (
        <BotDetailDialog
          botId={detailBotId}
          t={t}
          loadBotDetail={readBotDetail}
          saveBot={saveBot}
          onClose={() => { setDetailBotId(undefined) }}
          onChanged={() => {
            refreshBots()
            void refreshBoard()
          }}
          onToast={showToast}
        />
      )}
    </div>
  )
}
