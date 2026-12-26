import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, ChevronUp, Database, RefreshCw, Settings2 } from 'lucide-react'
import type { MailApi } from '../contract/api.ts'
import { copy, errorText, stamp } from '../domain/format.ts'
import { useMailTranslator } from '../domain/i18n.tsx'
import { Button, Empty, Field, Input, Notify, Panel, Select, Spinner, Submit, Switch, useBusyReport } from './ui.tsx'
import ui from './ui.module.css'
import styles from './Activity.module.css'

type RemoteImagePolicy = 'block' | 'allow'
type Settings = { retentionDays: number; maxAttachmentBytes: number; maxBodyChars: number; remoteImagePolicy: RemoteImagePolicy; aiEnabled: boolean; maxRequestBytes?: number }
type Operation = { seq?: number; actorKind?: string; actorId?: string; accountId?: string; action?: string; kind?: string; targetType?: string; targetId?: string; summary?: unknown; createdAt?: string; at?: string }
type OperationPage = { items?: Operation[]; nextSeq?: number | null }

/** The two reads are independent. Each one owns its errors, loading state and late responses. */
export function Activity({ api, onBusy }: { api: MailApi; onBusy?: (busy: boolean) => void }) {
  const tr = useMailTranslator()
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
  const trRef = useRef(tr)
  trRef.current = tr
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
    try {
      const value: Settings = await api('settings/get', {})
      if (alive.current && token === settingsGen.current) { useSettings(value); if (announce) setSettingsNotice(trRef.current('activity.settings.rereadNotice')) }
    } catch (e) { if (alive.current && token === settingsGen.current) setSettingsError(errorText(e, trRef.current)) }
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
      if (announce) setOpsNotice(trRef.current(cursorValue === 0 ? 'activity.ops.refreshed' : 'activity.ops.loadedMore'))
      const last = items[items.length - 1]
      cursor.current = page?.nextSeq ?? (last?.seq !== undefined ? last.seq + 1 : cursorValue)
      setNextSeq(page?.nextSeq ?? null)
    } catch (e) { if (alive.current && token === opsGen.current) setOpsError(errorText(e, trRef.current)) }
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
    if (!retention.trim() || !Number.isInteger(days) || days < 0 || days > 3650) { setSettingsError(tr('activity.settings.error.retention')); return }
    if (!maxAtt.trim() || !Number.isInteger(kib) || kib < 1 || kib > 32768) { setSettingsError(tr('activity.settings.error.attachment')); return }
    if (remotePolicy !== 'block' && remotePolicy !== 'allow') { setSettingsError(tr('activity.settings.error.policy')); return }
    const token = ++settingsGen.current
    settingsBusyRef.current = true; setSettingsBusy(true); setSettingsError(''); setSettingsNotice('')
    setSavingSettings(true)
    try { const updated: Settings = await api('settings/set', { retentionDays: days, maxAttachmentBytes: kib * 1024, remoteImagePolicy: remotePolicy, aiEnabled }); if (alive.current && token === settingsGen.current) { useSettings(updated); setSettingsNotice(tr('activity.settings.savedNotice')) } }
    catch (e) { if (alive.current && token === settingsGen.current) setSettingsError(errorText(e, tr)) }
    finally { if (alive.current && token === settingsGen.current) { settingsBusyRef.current = false; setSettingsBusy(false); setSettingsLoading(false); setSavingSettings(false) } }
  }

  return <div className={styles.root}>
    <Panel title={tr('activity.settings.title')} id="mail-settings-title">
      <Notify error={settingsError} notice={settingsNotice} onClose={() => { setSettingsError(''); setSettingsNotice('') }} />
      {settingsLoading && !settings ? <Spinner label={tr('activity.settings.reading')} /> : settings ? <form onSubmit={saveSettings} className={ui.form} noValidate>
        <Field label={tr('activity.settings.remote')} hint={tr('activity.settings.remoteHint')}>
          <Select value={remotePolicy} onChange={e => setRemotePolicy(e.currentTarget.value as RemoteImagePolicy)}>
            <option value="block">{tr('activity.settings.remote.block')}</option>
            <option value="allow">{tr('activity.settings.remote.allow')}</option>
          </Select>
        </Field>
        <div className={ui.field}>
          <span className={ui.fieldLabel}>{tr('activity.settings.ai.label')}</span>
          <Switch checked={aiEnabled} onChange={setAiEnabled} label={tr('activity.settings.ai.switch')} />
          <small className={ui.fieldHint}>{tr('activity.settings.ai.hint')}</small>
        </div>
        <Field label={tr('activity.settings.retention.label')} hint={tr('activity.settings.retention.hint')}><Input type="number" min={0} max={3650} value={retention} onChange={e => setRetention(e.currentTarget.value)} autoComplete="off" /></Field>
        <Field label={tr('activity.settings.attachment.label')} hint={tr('activity.settings.attachment.hint')}><Input type="number" min={1} max={32768} value={maxAtt} onChange={e => setMaxAtt(e.currentTarget.value)} autoComplete="off" /></Field>
        <p className={styles.typeHint}>{tr('activity.settings.maxBody', undefined, { chars: settings.maxBodyChars })}</p>
        {typeof settings.maxRequestBytes === 'number'
          ? <p className={styles.typeHint}>{tr('activity.settings.maxRequest', undefined, { bytes: settings.maxRequestBytes })}</p>
          : null}
        <div className={ui.actions}>
          <Submit busy={settingsBusy} disabled={settingsBusy} icon={<Settings2 size={15} aria-hidden />}>{tr('activity.settings.save')}</Submit>
          <Button variant="secondary" icon={<RefreshCw size={15} aria-hidden />} busy={settingsBusy} disabled={settingsBusy} onClick={() => { void readSettings(true) }}>{tr('activity.settings.reread')}</Button>
        </div>
      </form> : <div className={ui.actions}><Empty>{tr('activity.settings.unreadable')}</Empty><Button variant="secondary" size="sm" disabled={settingsBusy} onClick={() => { void readSettings(true) }}>{tr('activity.settings.reread')}</Button></div>}
    </Panel>
    <Panel
      title={tr('activity.ops.title')}
      id="mail-ops-title"
      className={styles.opsPanel}
      aside={<span className={styles.opsActions}>
        {opsOpen ? <Button variant="secondary" size="sm" icon={<RefreshCw size={14} aria-hidden />} busy={opsBusy} disabled={opsBusy} onClick={() => { void readOperations(0, true) }}>{tr('common.refresh')}</Button> : null}
        <Button
          variant="secondary"
          size="sm"
          icon={opsOpen ? <ChevronUp size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />}
          aria-expanded={opsOpen}
          onClick={() => setOpsOpen(open => !open)}
        >{opsOpen ? tr('common.collapse') : tr('common.expand')}</Button>
      </span>}
    >
      {!opsOpen
        ? <p className={styles.help}>{tr('activity.ops.help')}</p>
        : <>
          <p className={styles.help}>{tr('activity.ops.help')}</p>
          <Notify error={opsError} notice={opsNotice} onClose={() => { setOpsError(''); setOpsNotice('') }} />
          {opsLoading && !operations.length ? <Spinner label={tr('activity.ops.reading')} /> : !operations.length ? <Empty>{tr('activity.ops.empty')}</Empty> : <ol className={styles.opsList}>{operations.map((op, index) => <li key={op.seq ?? index} className={styles.opsItem}>
            <span className={styles.seq}>{`#${op.seq ?? '?'}`}</span>
            <div className={ui.min0}>
              <span className={styles.opTitle}>{copy(op.action || op.kind || tr('activity.ops.operation'))}</span>
              <p className={styles.opMeta}>{[op.actorKind, op.actorId, op.accountId, op.targetType, op.targetId, stamp(op.createdAt || op.at)].filter(Boolean).join(' · ')}</p>
              {op.summary ? <pre className={styles.opSummary}>{copy(op.summary)}</pre> : null}
            </div>
          </li>)}</ol>}
          <div className={styles.opsFoot}>
            <p className={styles.tail}>{nextSeq != null ? tr('activity.ops.more', undefined, { seq: nextSeq }) : tr('activity.ops.latest')}</p>
            <div><Button variant="secondary" size="sm" icon={<Database size={14} aria-hidden />} busy={opsBusy} disabled={opsBusy || nextSeq == null} onClick={() => { void readOperations(nextSeq as number, true) }}>{tr('activity.ops.loadMore')}</Button></div>
          </div>
        </>}
    </Panel>
  </div>
}
