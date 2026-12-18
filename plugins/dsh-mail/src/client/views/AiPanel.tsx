/**
 * Floating AI panel for the opened mail.
 *
 * It is a reusable mail-side surface: all changes to mail state stay with the
 * caller through explicit callbacks (opening a draft editor, opening settings).
 * AI output is shown here only and never applied automatically.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ClipboardCopy, FilePenLine, Settings, Sparkles, X } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import type {
  AiAction, AiActionResponse, AiDraftReplyResult, AiReviewIssue, AiStatus, AiTargetLanguage, AiTone,
} from '../contract/ai.ts'
import { copy as rawCopy, errorText } from '../domain/format.ts'
import { Button, Field, IconButton, InlineNote, Select, Spinner, TextArea } from './ui.tsx'
import styles from './AiPanel.module.css'

export interface AiPanelProps {
  api: MailApi
  messageId: string
  onClose: () => void
  onOpenDraft: (draft: { subject?: string; body: string; reply: boolean }) => void
  onOpenSettings: () => void
}

const TONE_LABEL: Record<AiTone, string> = {
  concise: '简洁',
  formal: '正式',
  friendly: '友好',
  decline: '婉拒',
  follow_up: '追问细节',
}

const SEVERITY_LABEL: Record<AiReviewIssue['severity'], string> = {
  high: '高',
  medium: '中',
  low: '低',
}

async function copyText(text: string): Promise<void> {
  try { await navigator.clipboard?.writeText(text) } catch { /* clipboard unavailable: user still sees the text */ }
}

function plainSummary(response: Extract<AiActionResponse, { action: 'summary' }>): string {
  const { result } = response
  return [
    result.overview,
    ...result.keyPoints.map(point => `• ${point}`),
    ...(result.todos.length ? ['待办：', ...result.todos.map(todo => `- ${todo}`)] : []),
  ].join('\n')
}

function responseText(response: AiActionResponse): string {
  switch (response.action) {
    case 'summary': return plainSummary(response)
    case 'translate': return response.result.text
    case 'draft_reply': return `${response.result.subject}\n\n${response.result.body}`
    case 'ask': return response.result.answer
    case 'review_send': return response.result.suggestions.join('\n')
  }
}

function ResultView({ response, onDraft }: { response: AiActionResponse; onDraft: (result: AiDraftReplyResult) => void }): ReactNode {
  if (response.action === 'summary') {
    const { result } = response
    return <div className={styles.resultStack}>
      <p className={styles.summaryOverview}>{rawCopy(result.overview)}</p>
      {result.keyPoints.length ? <ul className={styles.bulletList}>{result.keyPoints.map((point, index) => <li key={index}>{rawCopy(point)}</li>)}</ul> : null}
      {result.todos.length ? <div className={styles.resultSection}>
        <span className={styles.resultLabel}>待办</span>
        <ul className={styles.bulletList}>{result.todos.map((todo, index) => <li key={index}>{rawCopy(todo)}</li>)}</ul>
      </div> : null}
      <div className={styles.badges}><span className={styles.badge}>{result.needsReply ? '需要回复' : '无需回复'}</span></div>
    </div>
  }
  if (response.action === 'translate') {
    return <pre className={styles.resultText}>{rawCopy(response.result.text)}</pre>
  }
  if (response.action === 'draft_reply') {
    return <div className={styles.resultStack}>
      <div className={styles.resultSection}>
        <span className={styles.resultLabel}>主题</span>
        <p className={styles.resultLine}>{rawCopy(response.result.subject)}</p>
      </div>
      <pre className={styles.resultText}>{rawCopy(response.result.body)}</pre>
      <div className={styles.resultActions}>
        <Button variant="primary" size="sm" icon={<FilePenLine size={14} aria-hidden />} onClick={() => onDraft(response.result)}>在草稿中打开</Button>
      </div>
    </div>
  }
  if (response.action === 'ask') {
    return <pre className={styles.resultText}>{rawCopy(response.result.answer)}</pre>
  }
  const { result } = response
  return <div className={styles.resultStack}>
    <span className={styles.badge}>{result.verdict === 'ok' ? '可以发送' : '建议先修改'}</span>
    {result.issues.map((issue, index) => <div key={index} className={styles.issueItem}>
      <span className={styles.issueTitle}>{`[${SEVERITY_LABEL[issue.severity]}] ${rawCopy(issue.title)}`}</span>
      <p className={styles.issueDetail}>{rawCopy(issue.detail)}</p>
    </div>)}
    {result.suggestions.length ? <ul className={styles.bulletList}>{result.suggestions.map((tip, index) => <li key={index}>{rawCopy(tip)}</li>)}</ul> : null}
  </div>
}

export function AiPanel({ api, messageId, onClose, onOpenDraft, onOpenSettings }: AiPanelProps): ReactNode {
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
  useEffect(() => {
    alive.current = true
    let live = true
    const controller = new AbortController()
    abort.current = controller
    api('ai/status', {}, { signal: controller.signal }).then((value: AiStatus | undefined) => {
      if (!live || !alive.current) return
      if (value && typeof value === 'object') { setStatus(value); setStatusError('') }
    }).catch((e: unknown) => {
      if (live && alive.current) { setStatus(null); setStatusError(errorText(e)) }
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
      if (alive.current && generation.current === token) setError(errorText(e))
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
    if (!trimmed) { setError('请输入要问 AI 的问题。'); return }
    void run('ask', { question: trimmed })
  }

  const openDraft = (result: AiDraftReplyResult): void => {
    onOpenDraft({ subject: result.subject, body: result.body, reply: true })
  }

  const activeLabel = busy === 'summary' ? '正在总结…'
    : busy === 'translate' ? '正在翻译…'
      : busy === 'draft_reply' ? '正在起草回复…'
        : busy === 'ask' ? '正在回答…'
          : ''

  return <aside className={styles.panel} aria-label="AI 助手">
    <header className={styles.head}>
      <div className={styles.headText}>
        <Sparkles size={16} aria-hidden className={styles.headIcon} />
        <h2 className={styles.title}>AI 助手</h2>
      </div>
      <IconButton label="关闭 AI 助手" onClick={onClose}><X size={16} aria-hidden /></IconButton>
    </header>
    <div className={styles.body}>
      {status?.enabled && status.available
        ? <p className={styles.modelLine}>{`当前模型：${[status.provider, status.model].filter(Boolean).join(' · ')}`}</p>
        : null}
      {statusError ? <InlineNote tone="error">{`无法读取 AI 状态：${statusError}`}</InlineNote> : null}
      {status && !status.enabled
        ? <InlineNote tone="warning">AI 辅助已在邮件插件设置中关闭。<button type="button" className={styles.inlineAction} onClick={onOpenSettings}>打开设置</button></InlineNote>
        : status && status.enabled && !status.available
          ? <InlineNote tone="warning">DSH 当前没有可用的 AI 模型。请先在 DSH 设置中配置模型。</InlineNote>
          : null}
      <div className={styles.quickGrid}>
        <Button variant="secondary" size="sm" icon={<Sparkles size={14} aria-hidden />} busy={busy === 'summary'} disabled={anyBusy || blocked} onClick={() => { void run('summary') }}>摘要</Button>
        <span className={styles.quickRow}>
          <Select
            aria-label="翻译目标语言"
            value={targetLanguage}
            disabled={anyBusy || blocked}
            onChange={e => setTargetLanguage(e.currentTarget.value as AiTargetLanguage)}
          >
            <option value="zh">中文</option>
            <option value="en">English</option>
          </Select>
          <Button variant="secondary" size="sm" busy={busy === 'translate'} disabled={anyBusy || blocked} onClick={() => { void run('translate', { targetLanguage }) }}>翻译</Button>
        </span>
        <span className={styles.quickRow}>
          <Select
            aria-label="回复语气"
            value={tone}
            disabled={anyBusy || blocked}
            onChange={e => setTone(e.currentTarget.value as AiTone)}
          >
            {Object.entries(TONE_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
          <Button variant="secondary" size="sm" busy={busy === 'draft_reply'} disabled={anyBusy || blocked} onClick={() => { void run('draft_reply', { tone }) }}>起草回复</Button>
        </span>
      </div>
      <form className={styles.askForm} onSubmit={ask} noValidate>
        <Field label="针对这封邮件提问">
          <TextArea
            rows={2}
            maxLength={2000}
            value={question}
            disabled={anyBusy || blocked}
            placeholder="例如：对方要求的截止时间是什么？"
            onChange={e => setQuestion(e.currentTarget.value)}
          />
        </Field>
        <Button type="submit" variant="primary" size="sm" busy={busy === 'ask'} disabled={anyBusy || blocked || question.trim() === ''}>提问</Button>
      </form>
      {activeLabel ? <Spinner label={activeLabel} /> : null}
      {error ? <InlineNote tone="error">{error}</InlineNote> : null}
      {response ? <section className={styles.result} aria-label="AI 结果">
        <div className={styles.resultHead}>
          <span className={styles.resultTitle}>{response.action === 'summary' ? '摘要'
            : response.action === 'translate' ? '翻译'
              : response.action === 'draft_reply' ? '回复草稿'
                : response.action === 'ask' ? '回答'
                  : '发送前检查'}</span>
          <Button variant="ghost" size="sm" icon={<ClipboardCopy size={14} aria-hidden />} onClick={() => { void copyText(responseText(response)) }}>复制</Button>
        </div>
        <ResultView response={response} onDraft={openDraft} />
        <p className={styles.provenance}>{`${response.provider} · ${response.model}`}</p>
      </section> : null}
    </div>
    <footer className={styles.foot}>
      <span className={styles.footNote}>仅在你点击时调用当前 DSH 模型；不会自动发送或修改邮件。</span>
      <button type="button" className={styles.settingsLink} onClick={onOpenSettings}><Settings size={13} aria-hidden />设置</button>
    </footer>
  </aside>
}
