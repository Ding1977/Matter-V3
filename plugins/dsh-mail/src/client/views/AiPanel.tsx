/**
 * Floating AI panel for the opened mail.
 *
 * It is a reusable mail-side surface: all changes to mail state stay with the
 * caller through explicit callbacks (opening a draft editor, opening settings).
 * AI output is shown here only and never applied automatically.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ClipboardCopy, FilePenLine, Settings, Sparkles, X } from 'lucide-react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { MailApi } from '../contract/api.ts'
import type {
  AiAction, AiActionResponse, AiDraftReplyResult, AiReviewIssue, AiStatus, AiTargetLanguage, AiTone,
} from '../contract/ai.ts'
import { copy as rawCopy, errorText } from '../domain/format.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import { Button, Field, IconButton, InlineNote, ProgressBar, Select, Spinner, TextArea } from './ui.tsx'
import styles from './AiPanel.module.css'

export interface AiPanelProps {
  api: MailApi
  messageId: string
  onClose: () => void
  onOpenDraft: (draft: { subject?: string; body: string; reply: boolean }) => void
  onOpenSettings: () => void
}

async function copyText(text: string): Promise<void> {
  try { await navigator.clipboard?.writeText(text) } catch { /* clipboard unavailable: user still sees the text */ }
}

function plainSummary(response: Extract<AiActionResponse, { action: 'summary' }>, todoLabel: string): string {
  const { result } = response
  return [
    result.overview,
    ...result.keyPoints.map(point => `• ${point}`),
    ...(result.todos.length ? [`${todoLabel}:`, ...result.todos.map(todo => `- ${todo}`)] : []),
  ].join('\n')
}

function responseText(response: AiActionResponse, todoLabel: string): string {
  switch (response.action) {
    case 'summary': return plainSummary(response, todoLabel)
    case 'translate': return response.result.text
    case 'draft_reply': return `${response.result.subject}\n\n${response.result.body}`
    case 'ask': return response.result.answer
    case 'review_send': return response.result.suggestions.join('\n')
  }
}

function ResultView({ response, onDraft, tr }: { response: AiActionResponse; onDraft: (result: AiDraftReplyResult) => void; tr: (key: string, fallback?: string, params?: Record<string, string | number>) => string }): ReactNode {
  const severity = (value: AiReviewIssue['severity']) => tr(`ai.severity.${value}`)
  if (response.action === 'summary') {
    const { result } = response
    return <div className={styles.resultStack}>
      <p className={styles.summaryOverview}>{rawCopy(result.overview)}</p>
      {result.keyPoints.length ? <ul className={styles.bulletList}>{result.keyPoints.map((point, index) => <li key={index}>{rawCopy(point)}</li>)}</ul> : null}
      {result.todos.length ? <div className={styles.resultSection}>
        <span className={styles.resultLabel}>{tr('ai.todos')}</span>
        <ul className={styles.bulletList}>{result.todos.map((todo, index) => <li key={index}>{rawCopy(todo)}</li>)}</ul>
      </div> : null}
      <div className={styles.badges}><Tag tone={result.needsReply ? 'info' : 'neutral'}>{result.needsReply ? tr('ai.needsReply') : tr('ai.noReplyNeeded')}</Tag></div>
    </div>
  }
  if (response.action === 'translate') {
    return <pre className={styles.resultText}>{rawCopy(response.result.text)}</pre>
  }
  if (response.action === 'draft_reply') {
    return <div className={styles.resultStack}>
      <div className={styles.resultSection}>
        <span className={styles.resultLabel}>{tr('ai.subject')}</span>
        <p className={styles.resultLine}>{rawCopy(response.result.subject)}</p>
      </div>
      <pre className={styles.resultText}>{rawCopy(response.result.body)}</pre>
      <div className={styles.resultActions}>
        <Button variant="primary" size="sm" icon={<FilePenLine size={14} aria-hidden />} onClick={() => onDraft(response.result)}>{tr('ai.openInDraft')}</Button>
      </div>
    </div>
  }
  if (response.action === 'ask') {
    return <pre className={styles.resultText}>{rawCopy(response.result.answer)}</pre>
  }
  const { result } = response
  return <div className={styles.resultStack}>
    <Tag tone={result.verdict === 'ok' ? 'success' : 'warning'}>{result.verdict === 'ok' ? tr('ai.verdict.ok') : tr('ai.verdict.revise')}</Tag>
    {result.issues.map((issue, index) => <div key={index} className={styles.issueItem}>
      <span className={styles.issueTitle}>{`[${severity(issue.severity)}] ${rawCopy(issue.title)}`}</span>
      <p className={styles.issueDetail}>{rawCopy(issue.detail)}</p>
    </div>)}
    {result.suggestions.length ? <ul className={styles.bulletList}>{result.suggestions.map((tip, index) => <li key={index}>{rawCopy(tip)}</li>)}</ul> : null}
  </div>
}

export function AiPanel({ api, messageId, onClose, onOpenDraft, onOpenSettings }: AiPanelProps): ReactNode {
  const tr = useMailTranslator()
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [statusError, setStatusError] = useState('')
  const [busy, setBusy] = useState<AiAction | null>(null)
  const [response, setResponse] = useState<AiActionResponse | null>(null)
  const [error, setError] = useState('')
  const [targetLanguage, setTargetLanguage] = useState<AiTargetLanguage>('zh')
  const [tone, setTone] = useState<AiTone>('concise')
  const [question, setQuestion] = useState('')
  const alive = useRef(true)
  const generation = useRef(0)
  const abort = useRef<AbortController | null>(null)
  const trRef = useRef(tr)
  trRef.current = tr
  useEffect(() => {
    alive.current = true
    let live = true
    const controller = new AbortController()
    abort.current = controller
    api('ai/status', {}, { signal: controller.signal }).then((value: AiStatus | undefined) => {
      if (!live || !alive.current) return
      if (value && typeof value === 'object') { setStatus(value); setStatusError('') }
    }).catch((e: unknown) => {
      if (live && alive.current) { setStatus(null); setStatusError(errorText(e, trRef.current)) }
    })
    return () => { live = false; alive.current = false; generation.current += 1; controller.abort(); if (abort.current === controller) abort.current = null }
  }, [api])

  const blocked = (status !== null && (!status.enabled || !status.available)) || statusError !== ''
  const anyBusy = busy !== null

  const run = async (action: AiAction, extra: Record<string, unknown> = {}): Promise<void> => {
    if (anyBusy || blocked) return
    const token = ++generation.current
    abort.current?.abort()
    const controller = new AbortController()
    abort.current = controller
    setBusy(action)
    setError('')
    setResponse(null)
    try {
      const value = await api('ai/action', { action, messageId, ...extra }, { signal: controller.signal }) as AiActionResponse
      if (alive.current && generation.current === token) setResponse(value)
    } catch (e) {
      if (alive.current && generation.current === token) setError(errorText(e, trRef.current))
    } finally {
      if (alive.current && generation.current === token) {
        if (abort.current === controller) abort.current = null
        setBusy(null)
      }
    }
  }

  const ask = (event: FormEvent): void => {
    event.preventDefault()
    const trimmed = question.trim()
    if (!trimmed) { setError(tr('ai.askEmpty')); return }
    void run('ask', { question: trimmed })
  }

  const openDraft = (result: AiDraftReplyResult): void => {
    onOpenDraft({ subject: result.subject, body: result.body, reply: true })
  }

  const activeLabel = busy ? tr(`ai.active.${busy}`) : ''

  return <aside className={styles.panel} aria-label={tr('ai.panel.aria')}>
    <header className={styles.head}>
      <div className={styles.headText}>
        <Sparkles size={16} aria-hidden className={styles.headIcon} />
        <h2 className={styles.title}>{tr('ai.panel.title')}</h2>
      </div>
      <IconButton label={tr('ai.panel.close')} onClick={onClose}><X size={16} aria-hidden /></IconButton>
    </header>
    <div className={styles.body}>
      {status?.enabled && status.available
        ? <p className={styles.modelLine}>{tr('ai.status.model', undefined, { model: [status.provider, status.model].filter(Boolean).join(' · ') })}</p>
        : null}
      {statusError ? <InlineNote tone="error">{tr('ai.status.error', undefined, { message: statusError })}</InlineNote> : null}
      {status && !status.enabled
        ? <InlineNote tone="warning">{tr('ai.status.disabled')}<button type="button" className={styles.inlineAction} onClick={onOpenSettings}>{tr('common.openSettings')}</button></InlineNote>
        : status && status.enabled && !status.available
          ? <InlineNote tone="warning">{tr('ai.status.noModel')}<button type="button" className={styles.inlineAction} onClick={onOpenSettings}>{tr('common.openSettings')}</button></InlineNote>
          : null}
      <div className={styles.quickGrid}>
        <Button variant="secondary" size="sm" icon={<Sparkles size={14} aria-hidden />} busy={busy === 'summary'} disabled={anyBusy || blocked} onClick={() => { void run('summary') }}>{tr('ai.quick.summary')}</Button>
        <span className={styles.quickRow}>
          <Select
            aria-label={tr('ai.translateTarget.aria')}
            value={targetLanguage}
            disabled={anyBusy || blocked}
            onChange={e => setTargetLanguage(e.currentTarget.value as AiTargetLanguage)}
          >
            <option value="zh">{tr('ai.language.zh')}</option>
            <option value="en">{tr('ai.language.en')}</option>
          </Select>
          <Button variant="secondary" size="sm" busy={busy === 'translate'} disabled={anyBusy || blocked} onClick={() => { void run('translate', { targetLanguage }) }}>{tr('ai.quick.translate')}</Button>
        </span>
        <span className={styles.quickRow}>
          <Select
            aria-label={tr('ai.tone.aria')}
            value={tone}
            disabled={anyBusy || blocked}
            onChange={e => setTone(e.currentTarget.value as AiTone)}
          >
            {(['concise', 'formal', 'friendly', 'decline', 'follow_up'] as AiTone[]).map(value => <option key={value} value={value}>{tr(`ai.tone.${value}`)}</option>)}
          </Select>
          <Button variant="secondary" size="sm" busy={busy === 'draft_reply'} disabled={anyBusy || blocked} onClick={() => { void run('draft_reply', { tone }) }}>{tr('ai.quick.draftReply')}</Button>
        </span>
      </div>
      <form className={styles.askForm} onSubmit={ask} noValidate>
        <Field label={tr('ai.ask.label')}>
          <TextArea
            rows={2}
            maxLength={2000}
            value={question}
            disabled={anyBusy || blocked}
            placeholder={tr('ai.ask.placeholder')}
            onChange={e => setQuestion(e.currentTarget.value)}
          />
        </Field>
        <Button type="submit" variant="primary" size="sm" busy={busy === 'ask'} disabled={anyBusy || blocked || question.trim() === ''}>{tr('ai.ask.submit')}</Button>
      </form>
      {activeLabel ? busy === 'summary' || busy === 'translate' || busy === 'draft_reply' || busy === 'ask'
        ? <div className={styles.busyBlock}><ProgressBar label={activeLabel} /><Spinner label={activeLabel} /></div>
        : <Spinner label={activeLabel} /> : null}
      {error ? <InlineNote tone="error">{error}</InlineNote> : null}
      {response ? <section className={styles.result} aria-label={tr('ai.result.aria')}>
        <div className={styles.resultHead}>
          <span className={styles.resultTitle}>{tr(`ai.result.${response.action}`)}</span>
          <Button variant="ghost" size="sm" icon={<ClipboardCopy size={14} aria-hidden />} onClick={() => { void copyText(responseText(response, tr('ai.todos'))) }}>{tr('common.copy')}</Button>
        </div>
        <ResultView response={response} onDraft={openDraft} tr={tr} />
        <p className={styles.provenance}>{`${response.provider} · ${response.model}`}</p>
      </section> : null}
    </div>
    <footer className={styles.foot}>
      <span className={styles.footNote}>{tr('ai.footer.note')}</span>
      <button type="button" className={styles.settingsLink} onClick={onOpenSettings}><Settings size={13} aria-hidden />{tr('common.settings')}</button>
    </footer>
  </aside>
}
