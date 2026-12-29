/**
 * 「等我拍板」(needs-you) panel inside the Bots main column (spec §3.2).
 *
 * Lists every `needs_you` issue state newest first. Each row shows the Bot
 * name, the secondary-state chip, the pending question with option buttons
 * (`aria-pressed`, single/multi, a 「推荐」 mark on the recommended option),
 * an optional free-text 「其他…」 field, Submit (`data-ask-submit`), waiting
 * time, and a deep link into the issue. Rows with `needs_you` but no pending
 * ask show 「等你在工单里回复」 and jump to the issue instead.
 *
 * Submitting calls `answerAsk` (optimistic remove, rollback + retry notice on
 * failure; `ask-already-answered` removes the row with a dedicated toast).
 */
import { useEffect, useMemo, useState } from 'react'
import type { AnswerAskRequestDto, AnswerAskResultDto, IssueSecondaryStateDto } from '../../shared/remote-types.ts'
import type { RemoteOutcome } from '../bots-store.ts'
import { formatRelativeTime, type Translate } from '../model.ts'
import css from './BotsWorkspace.module.css'

export interface NeedsYouPanelProps {
  readonly items: readonly IssueSecondaryStateDto[]
  readonly now: number
  readonly t: Translate
  readonly onAnswer: (request: AnswerAskRequestDto) => Promise<RemoteOutcome<AnswerAskResultDto>>
  readonly onBack: () => void
  readonly onOpenBot?: (botId: string) => void
  readonly onOpenIssue: (issueId: string) => void
  readonly onToast: (text: string, tone?: 'success' | 'warning' | 'error') => void
  readonly onRefresh?: () => void
  readonly refreshing?: boolean
}

/** Days after which a pending ask shows the 「已等 3 天」 reminder (no auto-downgrade). */
export const WAITED_REMINDER_DAYS = 3
/** Choose a stable request id per (ask, payload) so a retry is idempotent. */
export function answerRequestId(askId: string, choices: readonly string[], text: string): string {
  return `ask_${askId}_${JSON.stringify([...choices].sort())}_${text.trim()}`
}

interface RowDraft {
  readonly choices: readonly string[]
  readonly text: string
  readonly submitting: boolean
  readonly error?: string
}

/** Pure selection toggle: single-select replaces, multi toggles membership. */
export function toggleChoice(current: readonly string[], key: string, multi: boolean): readonly string[] {
  if (!multi) return current.includes(key) && current.length === 1 ? [] : [key]
  return current.includes(key) ? current.filter(item => item !== key) : [...current, key]
}

/** One pending ask row. */
function AskRow({
  item, now, t, onAnswer, onOpenIssue, onToast, onOpenBot,
}: {
  readonly item: IssueSecondaryStateDto
  readonly now: number
  readonly t: Translate
  readonly onAnswer: NeedsYouPanelProps['onAnswer']
  readonly onOpenIssue: NeedsYouPanelProps['onOpenIssue']
  readonly onToast: NeedsYouPanelProps['onToast']
  readonly onOpenBot?: NeedsYouPanelProps['onOpenBot']
}) {
  const [draft, setDraft] = useState<RowDraft>({ choices: [], text: '', submitting: false })
  // Reset the draft when the pending ask changes under the same row key.
  useEffect(() => {
    setDraft({ choices: [], text: '', submitting: false })
  }, [item.issueId, item.ask?.askId])

  const ask = item.ask
  if (ask === undefined) return null
  const multi = ask.multi === true
  const freeText = ask.askFreeText !== false
  const options = ask.options ?? []
  const waitedAt = ask.askedAt
  const waitedMs = Math.max(0, now - waitedAt)
  const waitedLabel = formatRelativeTime(now, waitedAt, t) ?? ''
  const waitedDays = Math.floor(waitedMs / 86_400_000)
  const showReminder = waitedDays >= WAITED_REMINDER_DAYS
  const submitDisabled = draft.submitting || (draft.choices.length === 0 && draft.text.trim() === '')

  const submit = async (): Promise<void> => {
    if (draft.submitting) return
    const text = draft.text.trim()
    if (draft.choices.length === 0 && text === '') {
      setDraft(current => ({ ...current, error: t('bots.needsYou.selectOne') }))
      return
    }
    const request: AnswerAskRequestDto = {
      requestId: answerRequestId(ask.askId, draft.choices, text),
      issueId: item.issueId,
      askId: ask.askId,
      ...(draft.choices.length === 0 ? {} : { choices: draft.choices }),
      ...(text === '' ? {} : { text }),
    }
    setDraft(current => ({ ...current, submitting: true, error: undefined }))
    let outcome: RemoteOutcome<AnswerAskResultDto>
    try {
      outcome = await onAnswer(request)
    } catch (error: unknown) {
      outcome = { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
    }
    if (outcome.ok) {
      if (outcome.value.ok) {
        onToast(t('bots.needsYou.submitted'), 'success')
        return
      }
      if (outcome.value.code === 'ask-already-answered') {
        onToast(t('bots.needsYou.alreadyAnswered'), 'warning')
        return
      }
    }
    setDraft(current => ({ ...current, submitting: false, error: t('bots.needsYou.failed') }))
    onToast(t('bots.needsYou.failed'), 'error')
  }

  return (
    <li className={css.askItem} data-needs-you-row={item.issueId} data-ask-id={ask.askId}>
      <div className={css.askTop}>
        <button
          type="button"
          className={css.askBot}
          data-needs-you-bot={item.botId}
          onClick={() => { onOpenBot?.(item.botId) }}
        >
          {item.botName}
        </button>
        <span className={`${css.chip} ${css.chipNeedsYou}`} data-needs-you-chip="">
          {t('bots.secondary.needs_you')}
        </span>
        <span className={css.askWaited} data-needs-you-waited={waitedDays}>
          {t('bots.needsYou.waited', { label: waitedLabel })}
        </span>
      </div>
      <p className={css.askQuestion} data-needs-you-question="">{ask.question}</p>
      {options.length > 0 && (
        <div className={css.askOptions} role="group" aria-label={ask.question}>
          {options.map(option => {
            const pressed = draft.choices.includes(option.key)
            const recommended = ask.recommendedKey !== undefined && ask.recommendedKey === option.key
            return (
              <button
                key={option.key}
                type="button"
                className={[css.askOption, pressed ? css.askOptionPressed : ''].filter(Boolean).join(' ')}
                data-ask-option={option.key}
                aria-pressed={pressed}
                disabled={draft.submitting}
                onClick={() => {
                  setDraft(current => ({
                    ...current,
                    choices: toggleChoice(current.choices, option.key, multi),
                    error: undefined,
                  }))
                }}
              >
                <span className={css.askOptionLabel}>{option.label}</span>
                {recommended && (
                  <span className={css.askRecommended} data-ask-recommended="true">
                    {t('bots.needsYou.recommended')}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}
      {freeText && (
        <label className={css.askFreeText}>
          <span className={css.visuallyHidden}>{t('bots.needsYou.freeText')}</span>
          <input
            type="text"
            className={css.askInput}
            data-ask-freetext=""
            value={draft.text}
            placeholder={t('bots.needsYou.freeText')}
            disabled={draft.submitting}
            onChange={(event) => {
              const text = event.target.value
              setDraft(current => ({ ...current, text, error: undefined }))
            }}
          />
        </label>
      )}
      <div className={css.askFoot}>
        <button
          type="button"
          className={`${css.button} ${css.buttonPrimary}`}
          data-ask-submit=""
          disabled={submitDisabled}
          onClick={() => { void submit() }}
        >
          {draft.submitting ? t('bots.needsYou.submitting') : t('bots.needsYou.submit')}
        </button>
        <button
          type="button"
          className={css.askIssueLink}
          data-needs-you-issue={item.issueId}
          onClick={() => { onOpenIssue(item.issueId) }}
        >
          {t('bots.needsYou.issueLink', { id: item.issueId, title: item.issueTitle })}
        </button>
      </div>
      {draft.error !== undefined && (
        <p className={css.dialogError} role="alert" data-ask-error="">{draft.error}</p>
      )}
      <span className={css.visuallyHidden} data-needs-you-reminder={showReminder ? 'true' : 'false'} />
    </li>
  )
}

/** One `needs_you` row without a pending ask: jump into the issue instead. */
function IssueOnlyRow({ item, t, onOpenIssue }: {
  readonly item: IssueSecondaryStateDto
  readonly t: Translate
  readonly onOpenIssue: (issueId: string) => void
}) {
  return (
    <li className={css.askItem} data-needs-you-row={item.issueId} data-needs-you-issue-only="">
      <div className={css.askTop}>
        <span className={css.askBotStatic}>{item.botName}</span>
        <span className={`${css.chip} ${css.chipNeedsYou}`} data-needs-you-chip="">{t('bots.secondary.needs_you')}</span>
      </div>
      <p className={css.askQuestion}>{t('bots.needsYou.askIssueOnly')}</p>
      <div className={css.askFoot}>
        <button
          type="button"
          className={css.askIssueLink}
          data-needs-you-issue={item.issueId}
          onClick={() => { onOpenIssue(item.issueId) }}
        >
          {t('bots.needsYou.issueLink', { id: item.issueId, title: item.issueTitle })}
        </button>
      </div>
    </li>
  )
}

/** Render the 「等我拍板」 panel for all needs-you issue states. */
export function NeedsYouPanel({
  items, now, t, onAnswer, onBack, onOpenBot, onOpenIssue, onToast, onRefresh, refreshing,
}: NeedsYouPanelProps) {
  // Optimistically hidden rows after a successful answer (cleared when the store drops the item).
  const [answered, setAnswered] = useState<ReadonlySet<string>>(new Set())
  const visible = useMemo(() => items.filter(item => !(item.state === 'needs_you' && answered.has(item.issueId))), [items, answered])
  const needsYouRows = useMemo(() => visible
    .filter(item => item.state === 'needs_you')
    .sort((left, right) => right.since - left.since || (right.ask?.askedAt ?? 0) - (left.ask?.askedAt ?? 0)), [visible])

  const handleAnswer = async (request: AnswerAskRequestDto): Promise<RemoteOutcome<AnswerAskResultDto>> => {
    const outcome = await onAnswer(request)
    if (outcome.ok && (outcome.value.ok || outcome.value.code === 'ask-already-answered')) {
      setAnswered(current => new Set([...current, request.issueId]))
    }
    return outcome
  }

  return (
    <section className={css.panelView} data-bots-needs-you-panel="" aria-label={t('bots.needsYou.title')}>
      <header className={css.viewHead}>
        <button type="button" className={css.backBtn} data-bots-back="" onClick={onBack}>
          ‹ {t('bots.panel.back')}
        </button>
        <h2 className={css.viewTitle} data-bots-panel-title="">{t('bots.needsYou.title')}</h2>
        {onRefresh !== undefined && (
          <button type="button" className={css.headBtn} data-bots-panel-refresh="" disabled={refreshing === true} onClick={onRefresh}>
            {t('bots.retry')}
          </button>
        )}
      </header>
      {needsYouRows.length === 0 ? (
        <div className={css.emptyState} role="status" data-needs-you-empty="">
          <p className={css.emptyTitle}>{t('bots.needsYou.empty')}</p>
          <button type="button" className={`${css.button} ${css.buttonPrimary}`} onClick={onBack}>
            {t('bots.backToChat')}
          </button>
        </div>
      ) : (
        <ul className={css.askList} role="list">
          {needsYouRows.map(item => (
            item.ask === undefined
              ? <IssueOnlyRow key={item.issueId} item={item} t={t} onOpenIssue={onOpenIssue} />
              : (
                <AskRow
                  key={`${item.issueId}:${item.ask.askId}`}
                  item={item}
                  now={now}
                  t={t}
                  onAnswer={handleAnswer}
                  onOpenIssue={onOpenIssue}
                  onToast={onToast}
                  {...(onOpenBot === undefined ? {} : { onOpenBot })}
                />
              )
          ))}
        </ul>
      )}
    </section>
  )
}
