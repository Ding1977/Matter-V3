/**
 * 「在跑」(running) panel inside the Bots main column (spec §3.3).
 *
 * Lists issue secondary states that are `working` or carry a non-terminal
 * worker (`queued|starting|running|waiting`), merged with live `workerRuns`
 * when a state row lacks a worker reference. Each row shows: Bot name, issue
 * link, secondary-state chip, localized worker status (never a raw key),
 * relative start time, the PR link when present, and a jump into the issue.
 */
import { useMemo } from 'react'
import type { IssueSecondaryStateDto, WorkerRunDto } from '../../shared/remote-types.ts'
import { formatRelativeTime, workerStatusLabelKey, type Translate } from '../model.ts'
import { deriveRunningItems } from '../ui-store.ts'
import css from './BotsWorkspace.module.css'

export interface RunningPanelProps {
  readonly items: readonly IssueSecondaryStateDto[]
  readonly workerRuns?: readonly WorkerRunDto[]
  readonly now: number
  readonly t: Translate
  readonly onBack: () => void
  readonly onOpenIssue: (issueId: string) => void
  readonly onOpenBot?: (botId: string) => void
  readonly onRefresh?: () => void
  readonly refreshing?: boolean
}

/** A row merged from an issue state and the latest matching worker run. */
export interface RunningRow {
  readonly issueId: string
  readonly issueTitle: string
  readonly botId: string
  readonly botName: string
  readonly state: 'working' | 'waiting' | 'reviewing' | 'needs_you' | undefined
  readonly workerStatus?: string
  readonly startedAt?: number
  readonly prUrl?: string
}

const TERMINAL = new Set(['succeeded', 'failed', 'canceled', 'dead'])

/** Safe external link check for a PR URL. */
export function safeExternalUrl(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return /^https?:\/\//i.test(trimmed) ? trimmed : undefined
}

/** Merge running issue states with live worker runs (latest non-terminal per issue). */
export function deriveRunningRows(
  items: readonly IssueSecondaryStateDto[],
  workerRuns: readonly WorkerRunDto[] = [],
): readonly RunningRow[] {
  const liveByIssue = new Map<string, WorkerRunDto>()
  for (const run of workerRuns) {
    if (run.issueId === undefined || TERMINAL.has(run.status)) continue
    const existing = liveByIssue.get(run.issueId)
    const at = (candidate: WorkerRunDto): number => candidate.updatedAt ?? candidate.startedAt ?? 0
    if (existing === undefined || at(run) > at(existing)) liveByIssue.set(run.issueId, run)
  }
  const rows: RunningRow[] = []
  const seen = new Set<string>()
  for (const item of deriveRunningItems(items)) {
    seen.add(item.issueId)
    const live = item.worker === undefined ? liveByIssue.get(item.issueId) : undefined
    rows.push({
      issueId: item.issueId,
      issueTitle: item.issueTitle,
      botId: item.botId,
      botName: item.botName,
      state: item.state,
      ...(item.worker?.status !== undefined
        ? { workerStatus: item.worker.status }
        : live === undefined ? {} : { workerStatus: live.status }),
      ...(item.worker?.startedAt !== undefined
        ? { startedAt: item.worker.startedAt }
        : live?.startedAt !== undefined ? { startedAt: live.startedAt } : {}),
      ...(item.worker?.prUrl !== undefined
        ? { prUrl: item.worker.prUrl }
        : live?.prUrl !== undefined ? { prUrl: live.prUrl } : {}),
    })
  }
  for (const [issueId, run] of liveByIssue) {
    if (seen.has(issueId)) continue
    rows.push({
      issueId,
      issueTitle: run.summary ?? issueId,
      botId: run.botId,
      botName: run.botId,
      state: undefined,
      workerStatus: run.status,
      ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
      ...(run.prUrl === undefined ? {} : { prUrl: run.prUrl }),
    })
  }
  return rows
}

/** Secondary-state chip label for one row (omitted when no secondary state exists). */
export function secondaryStateLabelKey(state: RunningRow['state']): string | undefined {
  return state === undefined ? undefined : `bots.secondary.${state}`
}

/** Render the 「在跑」 panel. */
export function RunningPanel({
  items, workerRuns, now, t, onBack, onOpenIssue, onOpenBot, onRefresh, refreshing,
}: RunningPanelProps) {
  const rows = useMemo(() => deriveRunningRows(items, workerRuns), [items, workerRuns])
  return (
    <section className={css.panelView} data-bots-running-panel="" aria-label={t('bots.running.title')}>
      <header className={css.viewHead}>
        <button type="button" className={css.backBtn} data-bots-back="" onClick={onBack}>
          ‹ {t('bots.panel.back')}
        </button>
        <h2 className={css.viewTitle} data-bots-panel-title="">{t('bots.running.title')}</h2>
        {onRefresh !== undefined && (
          <button type="button" className={css.headBtn} data-bots-panel-refresh="" disabled={refreshing === true} onClick={onRefresh}>
            {t('bots.retry')}
          </button>
        )}
      </header>
      {rows.length === 0 ? (
        <div className={css.emptyState} role="status" data-running-empty="">
          <p className={css.emptyTitle}>{t('bots.running.empty')}</p>
          <button type="button" className={`${css.button} ${css.buttonPrimary}`} onClick={onBack}>
            {t('bots.backToChat')}
          </button>
        </div>
      ) : (
        <ul className={css.runningList} role="list">
          {rows.map((row) => {
            const prUrl = safeExternalUrl(row.prUrl)
            const stateKey = secondaryStateLabelKey(row.state)
            const started = formatRelativeTime(now, row.startedAt, t)
            const workerLabel = row.workerStatus === undefined ? undefined : t(workerStatusLabelKey(row.workerStatus as WorkerRunDto['status']))
            return (
              <li key={row.issueId} className={css.runningItem} data-running-row={row.issueId}>
                <div className={css.runningTop}>
                  <button
                    type="button"
                    className={css.askBot}
                    data-running-bot={row.botId}
                    onClick={() => { onOpenBot?.(row.botId) }}
                  >
                    {row.botName}
                  </button>
                  <span className={css.runningDot} aria-hidden="true" />
                  <button
                    type="button"
                    className={css.runningIssue}
                    data-running-issue={row.issueId}
                    onClick={() => { onOpenIssue(row.issueId) }}
                  >
                    {row.issueId} · {row.issueTitle}
                  </button>
                  {stateKey !== undefined && (
                    <span
                      className={`${css.chip} ${css[`chipState_${row.state}` as keyof typeof css] ?? ''}`}
                      data-running-state={row.state}
                    >
                      {t(stateKey)}
                    </span>
                  )}
                </div>
                <div className={css.runningMeta}>
                  {workerLabel !== undefined && (
                    <span className={css.runningMetaItem} data-running-worker={row.workerStatus}>
                      {t('bots.running.worker', { label: workerLabel })}
                    </span>
                  )}
                  {started !== undefined && (
                    <span className={css.runningMetaItem} data-running-started="">
                      {t('bots.running.started', { label: started })}
                    </span>
                  )}
                  {prUrl !== undefined && (
                    <a
                      className={css.runningLink}
                      href={prUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      data-running-pr={prUrl}
                    >
                      {t('detail.workers.pr')}
                    </a>
                  )}
                  <button
                    type="button"
                    className={css.askIssueLink}
                    data-running-open-issue={row.issueId}
                    onClick={() => { onOpenIssue(row.issueId) }}
                  >
                    {t('bots.running.openIssue')}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
