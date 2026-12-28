/**
 * R3 ISS detail read-only block (`dsh-bots/workers`) mounted through
 * ui-matter's `matterDetailBlocks` Cordis service.
 *
 * The block is read-only (R3 block extended in R4): it lists WorkerRuns for
 * the issue from the `dshBots/listWorkerRuns` Remote, shows Bot assignee (via
 * each run's botId joined to the Bot snapshot), status chip (derived from the
 * host-only `dsh-bots-worker` session projection), attempt count, worktree
 * adapter label, summary truncated to ≤1 KiB, terminal error, evidence links
 * (`evidence` refs, `links`, and the PR link `prUrl`), and an open-session
 * action. Loading, empty, stale, and error+retry states follow
 * `role="status"`/`role="alert"`. When ui-matter's service is not available
 * the registration degrades silently.
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { WorkerRunDto } from '../../shared/remote-types.ts'
import type { BotsStore, BotsStoreState } from '../bots-store.ts'
import { formatRelativeTime, truncateText, workerStatusLabelKey, type Translate } from '../model.ts'
import css from './BotsWorkspace.module.css'

/** Structural `matterDetailBlocks` service published by `@matter/ui-matter/client`. */
export interface DetailBlocksServiceLike {
  register(contribution: IssueDetailBlockLike): () => void
}

/** Structural issue detail block contribution accepted by ui-matter. */
export interface IssueDetailBlockLike {
  readonly id: string
  readonly scope: 'issue' | 'document'
  readonly title: (t: (key: string, params?: Readonly<Record<string, string | number>>) => string) => string
  readonly order?: number
  readonly available?: (context: IssueDetailContextLike) => boolean
  readonly render: (context: IssueDetailContextLike) => ReactNode
}

/** Structural issue detail block context passed by ui-matter's detail controller. */
export interface IssueDetailContextLike {
  readonly detail: { readonly issue: { readonly id: string; readonly title?: string; readonly assignees?: readonly string[] } }
  readonly source?: unknown
  readonly t?: (key: string, params?: Readonly<Record<string, string | number>>) => string
}

/** Host context subset needed for injection, lookup, and cleanup. */
export interface BotsDetailBlockHost {
  readonly get?: (name: string) => unknown
  readonly inject?: (deps: readonly string[], callback: (scope: {
    readonly get?: (name: string) => unknown
    readonly effect: (fn: () => (() => void) | void, label?: string) => void
  }) => void) => unknown
  readonly effect: (fn: () => (() => void) | void, label?: string) => void
}


const STATUS_CLASS: Record<string, string> = {
  starting: 'statusStarting', queued: 'statusQueued', running: 'statusRunning', succeeded: 'statusSucceeded',
  failed: 'statusFailed', canceled: 'statusCanceled', dead: 'statusDead',
}
function statusClassOf(status: string): string {
  const key = STATUS_CLASS[status]
  return key === undefined ? '' : (css as Record<string, string>)[key] ?? ''
}

/** Summary display cap (the DTO source stays ≤4 KiB; the block shows ≤1 KiB). */
export const DETAIL_SUMMARY_MAX_CHARS = 1024

/** Evidence note display cap. */
export const DETAIL_NOTE_MAX_CHARS = 256

/** Whether a DTO reference is an http(s) URL that can render as an evidence link. */
function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

/** Read-only workers block component. */
export function BotsWorkersBlock(props: {
  readonly issueId: string
  readonly store: BotsStore
  readonly t: Translate
  readonly now?: number
  readonly openSession?: (sessionId: string) => void
}): ReactNode {
  const { issueId, store, t, openSession } = props
  const state: BotsStoreState = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const [extra, setExtra] = useState<readonly WorkerRunDto[] | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>(undefined)
  const [reload, setReload] = useState(0)
  const [now, setNow] = useState(() => props.now ?? Date.now())

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(undefined)
    store.listWorkerRuns({ issueId }).then((outcome) => {
      if (!alive) return
      if (outcome.ok) {
        setExtra(outcome.value)
        setError(undefined)
      } else {
        setError(outcome.error.code ?? 'load-failed')
      }
      setLoading(false)
    }).catch(() => {
      if (!alive) return
      setError('load-failed')
      setLoading(false)
    })
    setNow(Date.now())
    return () => { alive = false }
  }, [issueId, reload, store])

  const merged = mergeWorkerRuns(state.workerRuns.filter(run => run.issueId === issueId), extra ?? [])
  const bots = state.snapshot?.bots ?? []
  const botNameOf = (botId: string): string => bots.find(bot => bot.id === botId)?.name ?? botId

  if (error !== undefined && merged.length === 0) {
    return (
      <div className={css.workersBlock} data-dsh-bots-workers-block={issueId} data-state="error">
        <p role="alert" className={css.muted}>{t('detail.workers.error')}</p>
        <button type="button" className={css.headBtn} onClick={() => { setReload(value => value + 1) }} data-bots-workers-retry="">
          {t('detail.workers.retry')}
        </button>
      </div>
    )
  }
  if (loading && merged.length === 0) {
    return (
      <div className={css.workersBlock} data-dsh-bots-workers-block={issueId} data-state="loading">
        <p role="status" className={css.muted}>{t('detail.workers.loading')}</p>
      </div>
    )
  }
  if (merged.length === 0) {
    return (
      <div className={css.workersBlock} data-dsh-bots-workers-block={issueId} data-state="empty">
        <p role="status" className={css.muted}>{t('detail.workers.empty')}</p>
      </div>
    )
  }
  return (
    <div className={css.workersBlock} data-dsh-bots-workers-block={issueId} data-state="ready">
      {error === undefined ? null : (
        <p role="status" className={css.muted} data-bots-workers-stale="">{t('detail.workers.stale')}</p>
      )}
      <ul className={css.workersList}>
        {merged.map((run) => {
          const summary = truncateText(run.summary, DETAIL_SUMMARY_MAX_CHARS)
          const time = formatRelativeTime(now, run.finishedAt ?? run.startedAt ?? run.updatedAt, t)
          const statusLabel = workerStatusLabelKey(run.status)
          return (
            <li key={run.workerRunId} className={css.workersRow} data-bots-worker-run={run.workerRunId}>
              <div className={css.workersHead}>
                <span className={css.workerBadge} data-bots-workers-bot={run.botId}>{botNameOf(run.botId)}</span>
                <span className={[css.workerStatus, statusClassOf(run.status)].filter(Boolean).join(' ')} data-bots-workers-status={run.status}>
                  {t(statusLabel)}
                </span>
                <span className={css.muted}>{t('detail.workers.attempt', { count: run.attempt })}</span>
                {time === undefined ? null : <span className={css.muted}>{time}</span>}
                {run.adapter === undefined ? null : (
                  <span className={css.muted} data-bots-workers-adapter={run.adapter}>{run.adapter}</span>
                )}
              </div>
              {run.worktree === undefined ? null : (
                <p className={[css.muted, css.workersWorktree].filter(Boolean).join(' ')} data-bots-workers-worktree="">
                  {t('detail.workers.worktree')}: {run.worktree}
                  {run.worktreeAdapter === undefined ? null : ` (${run.worktreeAdapter})`}
                </p>
              )}
              {summary === undefined ? null : <p className={css.workersSummary} data-bots-workers-summary="">{summary}</p>}
              {run.error !== undefined ? (
                <p className={[css.warningText, css.workersError].filter(Boolean).join(' ')} data-bots-workers-error={run.error.code}>{run.error.code}: {run.error.message}</p>
              ) : null}
              {run.prUrl !== undefined ? (
                <p className={css.evidenceLink} data-bots-workers-evidence-link="pr">
                  <span className={css.muted}>{t('detail.workers.pr')}</span>{' '}
                  <a href={run.prUrl} target="_blank" rel="noreferrer noopener">{run.prUrl}</a>
                </p>
              ) : null}
              {run.evidence !== undefined && run.evidence.length > 0 ? (
                <ul className={css.workersEvidence} data-bots-workers-evidence="">
                  {run.evidence.map((item, index) => (
                    <li key={`${item.kind}:${item.ref}:${String(index)}`}>
                      <span className={css.muted}>{item.kind}</span>{' '}
                      {isHttpUrl(item.ref) ? (
                        <a href={item.ref} target="_blank" rel="noreferrer noopener">{item.ref}</a>
                      ) : item.ref}
                      {item.note === undefined ? null : <span className={css.muted}> — {truncateText(item.note, DETAIL_NOTE_MAX_CHARS)}</span>}
                    </li>
                  ))}
                </ul>
              ) : null}
              {run.links !== undefined && run.links.length > 0 ? (
                <ul className={css.workersLinks} data-bots-workers-links="">
                  {run.links.map((link, index) => (
                    <li key={`${link.kind}:${link.value}:${String(index)}`}>
                      {isHttpUrl(link.value) ? (
                        <a href={link.value} target="_blank" rel="noreferrer noopener">{link.value}</a>
                      ) : (
                        <span>{link.value}</span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : null}
              {run.sessionId !== undefined && openSession !== undefined ? (
                <button
                  type="button"
                  className={css.headBtn}
                  data-bots-workers-open-session={run.sessionId}
                  onClick={() => { openSession(run.sessionId as string) }}
                >
                  {t('detail.workers.openSession')}
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Merge the store's live runs with the per-issue fetch without duplicates. */
function mergeWorkerRuns(live: readonly WorkerRunDto[], fetched: readonly WorkerRunDto[]): readonly WorkerRunDto[] {
  const byId = new Map<string, WorkerRunDto>()
  for (const run of [...fetched, ...live]) byId.set(run.workerRunId, run)
  return [...byId.values()].sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || left.workerRunId.localeCompare(right.workerRunId))
}

/**
 * Register the read-only block into ui-matter's `matterDetailBlocks` service.
 * Uses `ctx.inject(['matterDetailBlocks'], ...)` when available so the
 * registration lands once ui-matter mounts; otherwise checks `ctx.get`
 * synchronously. Returns a disposer; degrades silently when unavailable.
 * @param host - client context with get/inject/effect.
 * @param store - Bots store for worker runs and Bot names.
 * @param t - dsh-bots dictionary lookup.
 * @returns disposer of the registration (or no-op when unavailable).
 */
export function registerBotsDetailBlocks(
  host: BotsDetailBlockHost,
  store: BotsStore,
  t: Translate,
): () => void {
  let disposeRegistration: (() => void) | undefined
  let disposed = false
  const openSession = (sessionId: string): void => {
    try {
      const workspace = host.get?.('uiWorkspace') as { openSession?: (sessionId: string) => void } | undefined
      workspace?.openSession?.(sessionId)
    } catch {
      // Opening a missing session degrades without breaking the block.
    }
  }
  const contribution: IssueDetailBlockLike = {
    id: 'dsh-bots/workers',
    scope: 'issue',
    order: 70,
    title: (translate) => translate('detail.workers.title') === 'detail.workers.title'
      ? t('detail.workers.title')
      : translate('detail.workers.title'),
    render: (context) => (
      <BotsWorkersBlock
        issueId={context.detail.issue.id}
        store={store}
        t={t}
        openSession={openSession}
      />
    ),
  }
  const attach = (service: DetailBlocksServiceLike | undefined): void => {
    if (disposed || service === undefined || typeof service.register !== 'function' || disposeRegistration !== undefined) return
    try {
      disposeRegistration = service.register(contribution)
    } catch {
      disposeRegistration = undefined
    }
  }
  const existing = host.get?.('matterDetailBlocks') as DetailBlocksServiceLike | undefined
  if (typeof host.inject === 'function') {
    host.inject(['matterDetailBlocks'], (scope) => {
      const service = scope.get?.('matterDetailBlocks') as DetailBlocksServiceLike | undefined
      scope.effect(() => {
        attach(service)
        return () => {
          try {
            disposeRegistration?.()
          } catch {
            // Disposal is best-effort.
          }
          disposeRegistration = undefined
        }
      }, 'dsh-bots: ISS detail workers block')
    })
  } else {
    attach(existing)
    host.effect(() => () => {
      try {
        disposeRegistration?.()
      } catch {
        // Disposal is best-effort.
      }
      disposeRegistration = undefined
    }, 'dsh-bots: ISS detail workers block')
  }
  return () => {
    disposed = true
    try {
      disposeRegistration?.()
    } catch {
      // Disposal is best-effort.
    }
    disposeRegistration = undefined
  }
}
