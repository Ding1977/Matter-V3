/**
 * Read-only Activity detail with the §16.18 question card and answer flow.
 *
 * Unbound human blockers accept a choice or text answer through
 * `dshBots/answerBlocker` with a stable idempotency request id; bound
 * Activities never render an input and point to Matter instead. Errors stay
 * on the current revision (never optimistic writes), with `bots/conflict`
 * re-reading the latest detail while keeping the draft.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type {
  ActivityBlockerDto,
  ActivityDetailDto,
  AnswerBlockerRequestDto,
  WorkerRunDto,
} from '../../shared/remote-types.ts'
import { newRequestId, type RemoteOutcome } from '../bots-store.ts'
import {
  activityStatusLabelKey, blockerBadgeLabelKey, executionRollupKey, formatRelativeTime,
  progressPercent, truncateText, workerStatusLabelKey, type Translate,
} from '../model.ts'
import {
  IconClock, IconClose, IconCopy, IconExternal, IconQuestion, IconRetry, IconWarning,
} from '../primitives/icons.tsx'
import { useModalLayer } from '../primitives/modal-layer.ts'
import { focusWithoutRing, writeClipboard } from '../primitives/platform.ts'

export interface ActivityDetailDialogProps {
  readonly activityId: string
  readonly t: Translate
  readonly loadActivity: (activityId: string) => Promise<RemoteOutcome<ActivityDetailDto>>
  readonly loadWorkerRuns?: (activityId: string) => Promise<RemoteOutcome<readonly WorkerRunDto[]>>
  readonly answerBlocker?: (request: AnswerBlockerRequestDto) => Promise<RemoteOutcome<ActivityDetailDto>>
  readonly botNameOf?: (botId: string) => string | undefined
  readonly now?: () => number
  readonly onClose: () => void
  readonly onChanged?: () => void
  readonly onToast?: (text: string, tone?: 'success' | 'warning' | 'error') => void
}

interface AnswerErrorState {
  readonly kind: 'conflict' | 'matter' | 'validation' | 'other'
  readonly code?: string
}

function codeOf(error: { readonly code?: string } | undefined): string {
  return typeof error?.code === 'string' && error.code !== '' ? error.code : 'load-failed'
}

function answerErrorMessage(code: string, t: Translate): string {
  switch (code) {
    case 'bots/forbidden':
      return t('activity.answerForbidden')
    case 'bots/locked':
      return t('activity.answerLocked')
    case 'bots/not-ready':
    case 'remote-unavailable':
      return t('activity.answerNotReady')
    case 'bots/invalid':
      return t('activity.answerInvalid')
    case 'bots/not-found':
      return t('activity.answerNotFound')
    default:
      return t('activity.answerFailed', { code })
  }
}

function StatusChip({ children, tone }: { readonly children: string; readonly tone?: 'human' | 'external' | 'neutral' }) {
  return (
    <span
      className={`dsh-bots-chip${tone === undefined ? '' : ` dsh-bots-chip-${tone}`}`}
      data-chip-tone={tone ?? 'neutral'}
    >
      {children}
    </span>
  )
}

function BlockerBadge({ blocker, t }: { readonly blocker: ActivityBlockerDto; readonly t: Translate }) {
  const label = t(blockerBadgeLabelKey(blocker) ?? 'board.blockerExternal')
  return (
    <span className={`dsh-bots-blocker-badge dsh-bots-blocker-${blocker.kind}`} data-blocker-kind={blocker.kind}>
      {blocker.kind === 'human' ? <IconQuestion size={12} /> : <IconClock size={12} />}
      <span>{label}</span>
    </span>
  )
}

function ProgressBar({ progress, t }: { readonly progress: number; readonly t: Translate }) {
  const percent = progressPercent(progress) ?? 0
  return (
    <div
      className="dsh-bots-progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-label={t('activity.execution')}
    >
      <span className="dsh-bots-progress-fill" style={{ width: `${percent}%` }} />
      <span className="dsh-bots-progress-label">{t('activity.progress', { percent })}</span>
    </div>
  )
}

/**
 * Render the Activity detail / blocker dialog inline within the owning slot tree.
 * @param props - Activity id, Remote callbacks, and close/refresh callbacks.
 */
export function ActivityDetailDialog({
  activityId, t, loadActivity, loadWorkerRuns, answerBlocker, botNameOf, now, onClose, onChanged, onToast,
}: ActivityDetailDialogProps) {
  const titleId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const radioName = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const mountedRef = useRef(true)
  const submittingRef = useRef(false)
  const autoFocusPending = useRef(true)
  const requestRef = useRef<{ readonly key: string; readonly requestId: string } | null>(null)
  const clock = now ?? Date.now

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [detail, setDetail] = useState<ActivityDetailDto | undefined>(undefined)
  const [workerRuns, setWorkerRuns] = useState<readonly WorkerRunDto[]>([])
  const [draftText, setDraftText] = useState('')
  const [choice, setChoice] = useState<string | undefined>(undefined)
  const [submitting, setSubmitting] = useState(false)
  const [answerError, setAnswerError] = useState<AnswerErrorState | undefined>(undefined)
  const [success, setSuccess] = useState<string | undefined>(undefined)
  const [matterFallback, setMatterFallback] = useState(false)
  const [nowMs, setNowMs] = useState(() => clock())

  useEffect(() => {
    const timer = setInterval(() => { setNowMs(clock()) }, 60_000)
    return () => { clearInterval(timer) }
    // The clock function identity is stable in production and tests.
  }, [])

  const close = useCallback(() => {
    if (!submittingRef.current) onClose()
  }, [onClose])
  useModalLayer(dialogRef, true, close)
  // The dialog mounts in its loading state (focus falls on Close); once the
  // answer form renders, move initial focus to its first answer control.
  useEffect(() => {
    if (!autoFocusPending.current) return
    const target = dialogRef.current?.querySelector<HTMLElement>('[data-modal-autofocus]')
    if (target === null || target === undefined) return
    autoFocusPending.current = false
    focusWithoutRing(target)
  }, [detail, matterFallback])

  const applyDetail = useCallback((next: ActivityDetailDto) => {
    setDetail(next)
    setMatterFallback(next.issueId !== undefined || next.matter !== undefined)
    if (next.workerRuns !== undefined) setWorkerRuns(next.workerRuns)
  }, [])

  const readDetail = useCallback(async (): Promise<RemoteOutcome<ActivityDetailDto>> => {
    try {
      return await loadActivity(activityId)
    } catch (error: unknown) {
      return { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
    }
  }, [activityId, loadActivity])

  useEffect(() => {
    mountedRef.current = true
    setLoading(true)
    setLoadError(undefined)
    void (async () => {
      const outcome = await readDetail()
      if (!mountedRef.current) return
      if (!outcome.ok) {
        setLoading(false)
        setLoadError(codeOf(outcome.error))
        return
      }
      applyDetail(outcome.value)
      if (outcome.value.workerRuns === undefined && loadWorkerRuns !== undefined) {
        try {
          const runs = await loadWorkerRuns(activityId)
          if (mountedRef.current && runs.ok) setWorkerRuns(runs.value)
        } catch {
          // Worker runs are a supplementary section; the Activity detail remains authoritative.
        }
      }
      if (mountedRef.current) setLoading(false)
    })()
    return () => { mountedRef.current = false }
    // Load once per Activity; callback identities come from the stable injected face.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activityId])

  const retryLoad = (): void => {
    setLoading(true)
    setLoadError(undefined)
    void (async () => {
      const outcome = await readDetail()
      if (!mountedRef.current) return
      if (!outcome.ok) {
        setLoading(false)
        setLoadError(codeOf(outcome.error))
        return
      }
      applyDetail(outcome.value)
      setLoading(false)
    })()
  }

  /** Re-read after conflict / bound-to-Matter fallback without discarding the draft. */
  const reloadAfterFailure = async (): Promise<ActivityDetailDto | undefined> => {
    const outcome = await readDetail()
    if (outcome.ok) {
      applyDetail(outcome.value)
      return outcome.value
    }
    return undefined
  }

  const submitAnswer = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submittingRef.current || detail === undefined) return
    const blocker = detail.blocker
    if (blocker === null || blocker.kind !== 'human' || answerBlocker === undefined) return
    const text = draftText.trim()
    const answerKind: 'choice' | 'text' = text !== '' ? 'text' : 'choice'
    const value = answerKind === 'text' ? text : (choice ?? '')
    if (value === '') {
      setAnswerError({ kind: 'validation', code: 'answer-required' })
      return
    }
    const askEventId = blocker.askEventId
    if (askEventId === undefined || askEventId === '') {
      setAnswerError({ kind: 'validation', code: 'ask-event-missing' })
      return
    }
    const key = JSON.stringify([activityId, detail.rev, askEventId, answerKind, value])
    if (requestRef.current?.key !== key) requestRef.current = { key, requestId: newRequestId() }
    const request: AnswerBlockerRequestDto = {
      requestId: requestRef.current.requestId,
      activityId,
      expectedRev: detail.rev,
      askEventId,
      answer: { kind: answerKind, value },
    }
    submittingRef.current = true
    setSubmitting(true)
    setAnswerError(undefined)
    setSuccess(undefined)
    let outcome: RemoteOutcome<ActivityDetailDto>
    try {
      outcome = await answerBlocker(request)
    } catch (error: unknown) {
      outcome = { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
    }
    if (!mountedRef.current) return
    if (outcome.ok) {
      applyDetail(outcome.value)
      setDraftText('')
      setChoice(undefined)
      setAnswerError(undefined)
      setSuccess(t('activity.answerSuccess'))
      requestRef.current = null
      submittingRef.current = false
      setSubmitting(false)
      onChanged?.()
      onToast?.(t('activity.answerSuccess'), 'success')
      return
    }
    const code = codeOf(outcome.error)
    if (code === 'bots/conflict') {
      setAnswerError({ kind: 'conflict', code })
      await reloadAfterFailure()
    } else if (code === 'bots/blocker-in-matter') {
      setAnswerError({ kind: 'matter', code })
      await reloadAfterFailure()
      setMatterFallback(true)
    } else {
      setAnswerError({ kind: 'other', code })
    }
    submittingRef.current = false
    setSubmitting(false)
  }

  const copyIssue = (issueId: string): void => {
    void writeClipboard(issueId).then((ok) => {
      if (ok) onToast?.(t('activity.matterCopied', { issueId }), 'success')
    })
  }

  const requestClose = close
  const blocker = detail?.blocker ?? null
  const matterBound = detail !== undefined && (detail.issueId !== undefined || detail.matter !== undefined || matterFallback)
  const issueId = detail?.issueId ?? detail?.matter?.issueId
  const answerReady = choice !== undefined || draftText.trim() !== ''
  const nowValue = now !== undefined ? clock() : nowMs
  const dialogTitle = t('activity.title')

  return (
    <div className="dsh-bots-dialog-layer dsh-bots-activity-layer" data-activity-dialog={activityId}>
      <div className="dsh-bots-dialog-mask" aria-hidden="true" onClick={requestClose} />
      <div
        ref={dialogRef}
        className="dsh-bots-dialog dsh-bots-detail-dialog dsh-bots-activity-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="dsh-bots-dialog-head">
          <h2 id={titleId} className="dsh-bots-dialog-title">{dialogTitle}</h2>
          <button
            type="button"
            className="dsh-bots-icon-btn"
            data-detail-close=""
            aria-label={t('activity.close')}
            onClick={requestClose}
          >
            <IconClose size={14} />
          </button>
        </div>

        {loading && detail === undefined ? (
          <div className="dsh-bots-state" role="status" data-activity-state="loading">
            <span className="dsh-bots-spinner" aria-hidden="true" />
            <span>{t('activity.loading')}</span>
          </div>
        ) : loadError !== undefined && detail === undefined ? (
          <div className="dsh-bots-state dsh-bots-bots-error" role="alert" data-activity-state="error">
            <IconWarning size={14} />
            <span className="dsh-bots-state-text">
              {loadError === 'bots/not-found'
                ? t('activity.notFound')
                : loadError === 'bots/forbidden'
                  ? t('activity.loadForbidden')
                  : loadError === 'bots/not-ready'
                    ? t('activity.answerNotReady')
                    : t('activity.error')}
              <span className="dsh-bots-state-code"> {loadError}</span>
            </span>
            <button type="button" className="dsh-bots-retry" onClick={retryLoad}>
              <IconRetry size={12} /> {t('bots.retry')}
            </button>
          </div>
        ) : detail !== undefined ? (
          <div className="dsh-bots-detail-body" data-activity-state="ready">
            <div className="dsh-bots-detail-hero">
              <span className="dsh-bots-detail-id" data-detail-display-id="">{detail.displayId}</span>
              <h3 className="dsh-bots-detail-name" data-detail-title="">{detail.title}</h3>
              <div className="dsh-bots-detail-badges">
                <StatusChip>{t(activityStatusLabelKey(detail.status))}</StatusChip>
                {blocker !== null && <BlockerBadge blocker={blocker} t={t} />}
                <span className="dsh-bots-detail-rev" data-detail-rev={detail.rev}>{t('activity.rev', { rev: detail.rev })}</span>
              </div>
            </div>

            <dl className="dsh-bots-detail-meta">
              <div className="dsh-bots-detail-meta-item">
                <dt>{t('activity.bot')}</dt>
                <dd data-detail-bot={detail.botId}>{botNameOf?.(detail.botId) ?? detail.botId}</dd>
              </div>
              {detail.hostId !== undefined && (
                <div className="dsh-bots-detail-meta-item">
                  <dt>{t('activity.hostId')}</dt>
                  <dd>{detail.hostId}</dd>
                </div>
              )}
              <div className="dsh-bots-detail-meta-item">
                <dt>{t('activity.updated')}</dt>
                <dd>
                  <time dateTime={new Date(detail.updatedAt).toISOString()}>
                    {formatRelativeTime(nowValue, detail.updatedAt, t) ?? String(detail.updatedAt)}
                  </time>
                </dd>
              </div>
            </dl>

            {detail.description !== undefined && detail.description !== '' && (
              <section className="dsh-bots-detail-section" data-detail-section="description">
                <h3 className="dsh-bots-detail-heading">{t('activity.description')}</h3>
                <p className="dsh-bots-detail-text">{detail.description}</p>
              </section>
            )}

            {detail.execution !== null && (
              <section className="dsh-bots-detail-section" data-detail-section="execution">
                <h3 className="dsh-bots-detail-heading">{t('activity.execution')}</h3>
                <div className="dsh-bots-detail-row">
                  <span className="dsh-bots-chip" data-execution-rollup={detail.execution.rollup}>
                    {t(executionRollupKey(detail.execution) ?? 'board.rollup.pending')}
                  </span>
                  {detail.execution.progress !== undefined && (
                    <ProgressBar progress={detail.execution.progress} t={t} />
                  )}
                </div>
              </section>
            )}

            <section className="dsh-bots-detail-section" data-detail-section="blocker">
              <h3 className="dsh-bots-detail-heading">{t('activity.blocker')}</h3>
              {blocker === null ? (
                <p className="dsh-bots-detail-muted" data-blocker-none="">{t('activity.blockerNone')}</p>
              ) : (
                <div className={`dsh-bots-blocker-card dsh-bots-blocker-card-${blocker.kind}`} data-blocker-card={blocker.kind}>
                  <div className="dsh-bots-detail-row">
                    <BlockerBadge blocker={blocker} t={t} />
                    <span className="dsh-bots-detail-muted" data-blocker-since={blocker.since}>
                      {t('activity.blockerSince', { time: formatRelativeTime(nowValue, blocker.since, t) ?? String(blocker.since) })}
                    </span>
                  </div>
                  {blocker.kind === 'human' ? (
                    <>
                      {blocker.question !== undefined && blocker.question !== '' && (
                        <p className="dsh-bots-blocker-question" data-blocker-question="">{blocker.question}</p>
                      )}
                      {blocker.options !== undefined && blocker.options.length > 0 && (
                        <ul className="dsh-bots-blocker-options" data-blocker-options="">
                          {blocker.options.map(option => <li key={option}>{option}</li>)}
                        </ul>
                      )}
                      {matterBound ? (
                        <div className="dsh-bots-matter-prompt" data-detail-matter-prompt="">
                          <div className="dsh-bots-matter-prompt-head">
                            <IconExternal size={14} />
                            <strong>{t('activity.matterPromptTitle')}</strong>
                          </div>
                          <p>{t('activity.matterPrompt')}</p>
                          {issueId !== undefined && issueId !== '' ? (
                            <div className="dsh-bots-matter-issue">
                              <span className="dsh-bots-matter-issue-id" data-detail-matter-issue={issueId}>
                                {t('activity.matterIssue', { issueId })}
                              </span>
                              <button
                                type="button"
                                className="dsh-bots-button dsh-bots-copy-button"
                                onClick={() => { copyIssue(issueId) }}
                              >
                                <IconCopy size={12} /> {t('activity.matterCopy')}
                              </button>
                            </div>
                          ) : (
                            <p className="dsh-bots-detail-muted">{t('activity.matterPromptUnbound')}</p>
                          )}
                        </div>
                      ) : answerBlocker === undefined ? (
                        <p className="dsh-bots-detail-muted" role="status">{t('activity.answerNotReady')}</p>
                      ) : blocker.askEventId === undefined || blocker.askEventId === '' ? (
                        <p className="dsh-bots-dialog-error" role="alert">{t('activity.missingAskEvent')}</p>
                      ) : (
                        <form className="dsh-bots-answer-form" data-blocker-answer-form="" onSubmit={(event) => { void submitAnswer(event) }} noValidate>
                          {blocker.options !== undefined && blocker.options.length > 0 && (
                            <fieldset className="dsh-bots-answer-choices" disabled={submitting}>
                              <legend className="dsh-bots-field-label">{t('activity.answerOptions')}</legend>
                              {blocker.options.map((option, index) => (
                                <label key={option} className="dsh-bots-answer-choice">
                                  <input
                                    type="radio"
                                    name={radioName}
                                    value={option}
                                    checked={choice === option}
                                    data-modal-autofocus={index === 0 ? true : undefined}
                                    onChange={() => {
                                      setChoice(option)
                                      setAnswerError(undefined)
                                    }}
                                  />
                                  <span>{option}</span>
                                </label>
                              ))}
                            </fieldset>
                          )}
                          <label className="dsh-bots-field-label" htmlFor={`${titleId}-answer-text`}>
                            {blocker.options !== undefined && blocker.options.length > 0 ? t('activity.answerOther') : t('activity.answer')}
                          </label>
                          <input
                            id={`${titleId}-answer-text`}
                            className="dsh-bots-input"
                            type="text"
                            data-blocker-answer-input=""
                            data-modal-autofocus={(blocker.options === undefined || blocker.options.length === 0) ? true : undefined}
                            value={draftText}
                            placeholder={t('activity.answerPlaceholder')}
                            disabled={submitting}
                            autoComplete="off"
                            onChange={(event) => {
                              setDraftText(event.target.value)
                              setAnswerError(undefined)
                            }}
                          />
                          <div className="dsh-bots-dialog-actions">
                            <button
                              type="submit"
                              className="dsh-bots-button dsh-bots-button-primary"
                              data-blocker-submit=""
                              disabled={submitting || !answerReady}
                            >
                              {submitting ? t('activity.submitting') : t('activity.submit')}
                            </button>
                          </div>
                        </form>
                      )}
                    </>
                  ) : (
                    <>
                      {blocker.reason !== undefined && blocker.reason !== '' && (
                        <p className="dsh-bots-blocker-question" data-blocker-reason="">{blocker.reason}</p>
                      )}
                      {blocker.wakeRef !== undefined && blocker.wakeRef !== '' && (
                        <p className="dsh-bots-detail-muted">{t('activity.wakeRef')}: {blocker.wakeRef}</p>
                      )}
                    </>
                  )}
                </div>
              )}
              {answerError !== undefined && (
                <p className="dsh-bots-dialog-error" role="alert" data-answer-error={answerError.code}>
                  {answerError.kind === 'validation'
                    ? answerError.code === 'ask-event-missing'
                      ? t('activity.missingAskEvent')
                      : t('activity.answerRequired')
                    : answerError.kind === 'conflict'
                      ? t('activity.answerConflict')
                      : answerError.kind === 'matter'
                        ? (issueId !== undefined && issueId !== ''
                            ? t('activity.answerBlockedMatter', { issueId })
                            : t('activity.matterPromptUnbound'))
                        : answerErrorMessage(answerError.code ?? 'load-failed', t)}
                </p>
              )}
              {success !== undefined && (
                <p className="dsh-bots-detail-success" role="status" data-answer-success="">{success}</p>
              )}
            </section>

            <section className="dsh-bots-detail-section" data-detail-section="matter">
              <h3 className="dsh-bots-detail-heading">{t('activity.matter')}</h3>
              {issueId !== undefined && issueId !== '' ? (
                <div className="dsh-bots-detail-stack">
                  <span data-matter-binding="bound">{t('activity.matterBound', { issueId })}</span>
                  {detail.matter?.stale === true && (
                    <span className="dsh-bots-warning-text" role="status" data-matter-stale="">{t('activity.matterStale')}</span>
                  )}
                  {detail.matter?.bindingState === 'trashed' && (
                    <span className="dsh-bots-warning-text" role="status" data-matter-trashed="">{t('activity.matterTrashed')}</span>
                  )}
                </div>
              ) : (
                <p className="dsh-bots-detail-muted" data-matter-binding="unbound">{t('activity.matterUnbound')}</p>
              )}
            </section>

            {detail.links !== undefined && (
              <section className="dsh-bots-detail-section" data-detail-section="links">
                <h3 className="dsh-bots-detail-heading">{t('activity.links')}</h3>
                {detail.links.length === 0 ? (
                  <p className="dsh-bots-detail-muted">{t('activity.noLinks')}</p>
                ) : (
                  <ul className="dsh-bots-detail-list">
                    {detail.links.map(link => (
                      <li key={link.linkId} className="dsh-bots-link-row" data-link-kind={link.kind}>
                        <span className="dsh-bots-chip">{link.kind}</span>
                        <span className="dsh-bots-link-value" title={link.value}>{truncateText(link.value, 400) ?? link.value}</span>
                        {link.label !== undefined && link.label !== '' && (
                          <span className="dsh-bots-detail-muted" title={link.label}>{truncateText(link.label, 160)}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {detail.recentEvents !== undefined && (
              <section className="dsh-bots-detail-section" data-detail-section="events">
                <h3 className="dsh-bots-detail-heading">{t('activity.events')}</h3>
                {detail.recentEvents.length === 0 ? (
                  <p className="dsh-bots-detail-muted">{t('activity.noEvents')}</p>
                ) : (
                  <ul className="dsh-bots-detail-list">
                    {detail.recentEvents.map(event => (
                      <li key={event.eventId} className="dsh-bots-event-row" data-event-kind={event.kind}>
                        <span className="dsh-bots-event-kind">{event.kind}</span>
                        <span className="dsh-bots-detail-muted">
                          {formatRelativeTime(nowValue, event.at, t) ?? String(event.at)}
                        </span>
                        {event.summary !== undefined && event.summary !== '' && (
                          <span className="dsh-bots-event-summary" title={event.summary}>{truncateText(event.summary, 320)}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {workerRuns.length > 0 && (
              <section className="dsh-bots-detail-section" data-detail-section="workers">
                <h3 className="dsh-bots-detail-heading">{t('activity.workerRuns')}</h3>
                <ul className="dsh-bots-detail-list">
                  {workerRuns.map(run => (
                    <li key={run.workerRunId} className="dsh-bots-worker-run-row" data-worker-run={run.workerRunId}>
                      <span className="dsh-bots-chip" data-worker-run-status={run.status}>
                        {t(workerStatusLabelKey(run.status))}
                      </span>
                      <span className="dsh-bots-detail-muted">{run.adapter}</span>
                      <span className="dsh-bots-detail-muted">#{run.attempt}</span>
                      {run.summary !== undefined && run.summary !== '' && (
                        <span className="dsh-bots-worker-run-summary" title={run.summary}>{truncateText(run.summary, 200)}</span>
                      )}
                      {run.finishedAt !== undefined && (
                        <span className="dsh-bots-detail-muted">
                          {formatRelativeTime(nowValue, run.finishedAt, t)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        ) : null}
      </div>
    </div>
  )
}
