import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, ChevronUp, Database, RefreshCw, Settings2 } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import { copy, errorText, stamp } from '../domain/format.ts'
import { Button, Checkbox, Empty, Field, Input, Notify, Panel, Select, Spinner, Submit, useBusyReport } from './ui.tsx'
import ui from './ui.module.css'
import styles from './Activity.module.css'

type RemoteImagePolicy = 'block' | 'allow'
type Settings = { retentionDays: number; maxAttachmentBytes: number; maxBodyChars: number; remoteImagePolicy: RemoteImagePolicy; aiEnabled: boolean }
type Operation = { seq?: number; actorKind?: string; actorId?: string; accountId?: string; action?: string; kind?: string; targetType?: string; targetId?: string; summary?: unknown; createdAt?: string; at?: string }
type OperationPage = { items?: Operation[]; nextSeq?: number | null }

/** The two reads are independent. Each one owns its errors, loading state and late responses. */
export function Activity({ api, onBusy }: { api: MailApi; onBusy?: (busy: boolean) => void }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [retention, setRetention] = useState('')
  const [maxAtt, setMaxAtt] = useState('')
  const [remotePolicy, setRemotePolicy] = useState<RemoteImagePolicy>('block')
  const [aiEnabled, setAiEnabled] = useState(true)
  const [settingsBusy, setSettingsBusy] = useState(false)
  const [settingsLoading, setSettingsLoading] = useState(true)
  const [settingsError, setSettingsError] = useState('')
  const [settingsNotice, setSettingsNotice] = useState('')
  const [operations, setOperations] = useState<Operation[]>([])
  const [nextSeq, setNextSeq] = useState<number | null>(null)
  const [opsOpen, setOpsOpen] = useState(false)
  const [opsLoaded, setOpsLoaded] = useState(false)
  const [opsBusy, setOpsBusy] = useState(false)
  const [opsLoading, setOpsLoading] = useState(true)
  const [opsError, setOpsError] = useState('')
  const [opsNotice, setOpsNotice] = useState('')
  const settingsBusyRef = useRef(false)
  const opsBusyRef = useRef(false)
  const settingsGen = useRef(0)
  const opsGen = useRef(0)
  const cursor = useRef(0)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const [savingSettings, setSavingSettings] = useState(false)
  useBusyReport(onBusy, savingSettings)
  const useSettings = (value: Settings) => {
    if (!alive.current) return
    setSettings(value); setRetention(String(value.retentionDays)); setMaxAtt(String(Math.round(value.maxAttachmentBytes / 1024)))
    setRemotePolicy(value.remoteImagePolicy === 'allow' ? 'allow' : 'block')
    setAiEnabled(value.aiEnabled !== false)
  }
  const readSettings = async (announce = false): Promise<void> => {
    if (settingsBusyRef.current) return
    const token = ++settingsGen.current
    settingsBusyRef.current = true; setSettingsBusy(true); setSettingsLoading(true); setSettingsError(''); if (announce) setSettingsNotice('')
    try { const value: Settings = await api('settings/get', {}); if (alive.current && token === settingsGen.current) { useSettings(value); if (announce) setSettingsNotice('已从宿主重新读取设置。') } }
    catch (e) { if (alive.current && token === settingsGen.current) setSettingsError(errorText(e)) }
    finally { if (alive.current && token === settingsGen.current) { settingsBusyRef.current = false; setSettingsBusy(false); setSettingsLoading(false) } }
  }
  const readOperations = async (cursorValue: number, announce = false): Promise<void> => {
    if (opsBusyRef.current) return
    const token = ++opsGen.current
    opsBusyRef.current = true; setOpsBusy(true); setOpsLoading(true); setOpsError(''); if (announce) setOpsNotice('')
    try {
      const page: OperationPage = await api('operations/list', { afterSeq: cursorValue, limit: 50 })
      if (!alive.current || token !== opsGen.current) return
      const items = Array.isArray(page?.items) ? page.items : []
      setOperations(old => cursorValue === 0 ? items : [...old, ...items.filter(item => !old.some(previous => previous.seq !== undefined && previous.seq === item.seq))])
      if (announce) setOpsNotice(cursorValue === 0 ? '操作记录已刷新。' : '已加载后续记录。')
      const last = items[items.length - 1]
      cursor.current = page?.nextSeq ?? (last?.seq !== undefined ? last.seq + 1 : cursorValue)
      setNextSeq(page?.nextSeq ?? null)
    } catch (e) { if (alive.current && token === opsGen.current) setOpsError(errorText(e)) }
    finally { if (alive.current && token === opsGen.current) { opsBusyRef.current = false; setOpsBusy(false); setOpsLoading(false) } }
  }
  useEffect(() => { void readSettings() }, [api])
  useEffect(() => {
    if (!opsOpen || opsLoaded) return
    setOpsLoaded(true)
    void readOperations(0)
    // Operations load on first expand; collapsing keeps the already loaded page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opsOpen, opsLoaded, api])

  const saveSettings = async (event: FormEvent) => {
    event.preventDefault()
    if (settingsBusyRef.current) return
    const days = Number(retention); const kib = Number(maxAtt)
    if (!retention.trim() || !Number.isInteger(days) || days < 0 || days > 3650) { setSettingsError('保留天数必须是 0–3650 的整数。'); return }
    if (!maxAtt.trim() || !Number.isInteger(kib) || kib < 1 || kib > 32768) { setSettingsError('附件上限必须在 1 KB 到 32768 KB（32 MB）之间，按整数 KB 填写。'); return }
    if (remotePolicy !== 'block' && remotePolicy !== 'allow') { setSettingsError('远程图片策略无效。'); return }
    const token = ++settingsGen.current
    settingsBusyRef.current = true; setSettingsBusy(true); setSettingsError(''); setSettingsNotice('')
    setSavingSettings(true)
    try { const updated: Settings = await api('settings/set', { retentionDays: days, maxAttachmentBytes: kib * 1024, remoteImagePolicy: remotePolicy, aiEnabled }); if (alive.current && token === settingsGen.current) { useSettings(updated); setSettingsNotice('本地缓存设置已更新。') } }
    catch (e) { if (alive.current && token === settingsGen.current) setSettingsError(errorText(e)) }
    finally { if (alive.current && token === settingsGen.current) { settingsBusyRef.current = false; setSettingsBusy(false); setSettingsLoading(false); setSavingSettings(false) } }
  }

  return <div className={styles.root}>
    <Panel title="本地缓存设置" id="mail-settings-title">
      <Notify error={settingsError} notice={settingsNotice} onClose={() => { setSettingsError(''); setSettingsNotice('') }} />
      {settingsLoading && !settings ? <Spinner label="正在读取本地设置…" /> : settings ? <form onSubmit={saveSettings} className={ui.form} noValidate>
        <Field label="远程图片显示" hint="可在插件管理 → 邮件设置区或邮件页设置弹窗调整；邮件正文内不提供解除阻止的按钮。始终阻止：不显示也不请求；允许显示：仅通过本机内存代理读取，图片只留在内存、不写本地缓存。">
          <Select value={remotePolicy} onChange={e => setRemotePolicy(e.currentTarget.value as RemoteImagePolicy)}>
            <option value="block">始终阻止</option>
            <option value="allow">允许通过本机代理显示</option>
          </Select>
        </Field>
        <div className={ui.field}>
          <span className={ui.fieldLabel}>AI 辅助</span>
          <Checkbox checked={aiEnabled} onChange={e => setAiEnabled(e.currentTarget.checked)} label="启用邮件 AI 辅助" />
          <small className={ui.fieldHint}>仅在点击 AI 按钮时调用 DSH 默认模型；关闭后邮件页 AI 请求会被拒绝。不会自动分析、不保存 AI 结果，也不会把附件字节发给模型。</small>
        </div>
        <Field label="保留邮件缓存的天数" hint="0 表示不保留历史缓存；不会删除账户或已保存草稿。"><Input type="number" min={0} max={3650} value={retention} onChange={e => setRetention(e.currentTarget.value)} autoComplete="off" /></Field>
        <Field label="单封附件上限（KB）" hint="仅调整宿主本地缓存和附件上限。单次请求还受宿主请求大小限制。"><Input type="number" min={1} max={32768} value={maxAtt} onChange={e => setMaxAtt(e.currentTarget.value)} autoComplete="off" /></Field>
        <p className={styles.typeHint}>{`宿主当前最多保留正文 ${settings.maxBodyChars} 字符。`}</p>
        <div className={ui.actions}>
          <Submit busy={settingsBusy} disabled={settingsBusy} icon={<Settings2 size={15} aria-hidden />}>保存本地设置</Submit>
          <Button variant="secondary" icon={<RefreshCw size={15} aria-hidden />} busy={settingsBusy} disabled={settingsBusy} onClick={() => { void readSettings(true) }}>重新读取设置</Button>
        </div>
      </form> : <div className={ui.actions}><Empty>未能读取本地设置。</Empty><Button variant="secondary" size="sm" disabled={settingsBusy} onClick={() => { void readSettings(true) }}>重新读取设置</Button></div>}
    </Panel>
    <Panel
      title="操作记录"
      id="mail-ops-title"
      className={styles.opsPanel}
      aside={<span className={styles.opsActions}>
        {opsOpen ? <Button variant="secondary" size="sm" icon={<RefreshCw size={14} aria-hidden />} busy={opsBusy} disabled={opsBusy} onClick={() => { void readOperations(0, true) }}>刷新</Button> : null}
        <Button
          variant="secondary"
          size="sm"
          icon={opsOpen ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
          aria-expanded={opsOpen}
          onClick={() => setOpsOpen(open => !open)}
        >{opsOpen ? '收起' : '展开'}</Button>
      </span>}
    >
      {!opsOpen
        ? <p className={styles.help}>记录宿主本地执行过的账户、草稿与发送操作。默认收起，点击「展开」查看最近记录；这里不会触发任何邮件操作。</p>
        : <>
          <p className={styles.help}>记录宿主本地执行过的账户、草稿与发送操作。这里不会触发任何邮件操作。</p>
          <Notify error={opsError} notice={opsNotice} onClose={() => { setOpsError(''); setOpsNotice('') }} />
          {opsLoading && !operations.length ? <Spinner label="正在读取操作记录…" /> : !operations.length ? <Empty>还没有操作记录。</Empty> : <ol className={styles.opsList}>{operations.map((op, index) => <li key={op.seq ?? index} className={styles.opsItem}>
            <span className={styles.seq}>{`#${op.seq ?? '?'}`}</span>
            <div className={ui.min0}>
              <span className={styles.opTitle}>{copy(op.action || op.kind || '操作')}</span>
              <p className={styles.opMeta}>{[op.actorKind, op.actorId, op.accountId, op.targetType, op.targetId, stamp(op.createdAt || op.at)].filter(Boolean).join(' · ')}</p>
              {op.summary ? <pre className={styles.opSummary}>{copy(op.summary)}</pre> : null}
            </div>
          </li>)}</ol>}
          <div className={styles.opsFoot}>
            <p className={styles.tail}>{nextSeq != null ? `还有后续记录，可从序位 ${nextSeq} 继续。` : '当前已读到最新记录。'}</p>
            <div><Button variant="secondary" size="sm" icon={<Database size={14} aria-hidden />} busy={opsBusy} disabled={opsBusy || nextSeq == null} onClick={() => { void readOperations(nextSeq as number, true) }}>加载后续记录</Button></div>
          </div>
        </>}
    </Panel>
  </div>
}
