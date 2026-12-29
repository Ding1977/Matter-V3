/**
 * Bot detail and settings (R2): inline panel detail or modal dialog sharing
 * one form. Reads `dshBots/getBot` and writes only through `dshBots/updateBot`
 * with optimistic `expectedRev` and idempotent `requestId`. Missing DTO fields
 * hide their whole section; SOUL/MEMORY, skills, whoCanAsk, member binding,
 * permission mode, folder, and legacy Home stay read-only projections.
 * Home session actions: open native conversation, create/repair Home, and
 * archive/restore, each through the injected owner-only Remote callbacks.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { createPortal } from 'react-dom'
import type {
  ArchiveBotRequestDto,
  BotDetailDto,
  BotLaunchDto,
  RestoreBotRequestDto,
  UpdateBotPatchDto,
  UpdateBotRequestDto,
} from '../../shared/remote-types.ts'
import { newRequestId, type RemoteOutcome } from '../bots-store.ts'
import { truncateText, type Translate } from '../model.ts'
import {
  IconCloseOutlineRegular, IconRefreshOutlineRegular, IconWarningOutlineRegular, Switch, focusWithoutRing, useModalLayer,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './BotsWorkspace.module.css'

export interface BotDetailDialogProps {
  readonly botId: string
  readonly t: Translate
  readonly loadBotDetail: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  readonly saveBot: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly onClose: () => void
  readonly onChanged?: () => void
  readonly onToast?: (text: string, tone?: 'success' | 'warning' | 'error') => void
  /**
   * Presentation: `drawer` (default, item 164 ②) slides in from the right as
   * a 420px settings drawer; `inline` keeps the legacy in-panel card.
   */
  readonly mode?: 'drawer' | 'inline'
  /** Open a native DSH session (Bot Home / legacy read-only Home / Home repair). */
  readonly onOpenSession?: (sessionId: string) => void
  /** Create or repair the Bot's `matter-bot` Home session. */
  readonly onEnsureHome?: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  /** Archive the Bot (owner-only, expectedRev). */
  readonly onArchive?: (request: ArchiveBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  /** Restore an archived Bot (owner-only, expectedRev). */
  readonly onRestore?: (request: RestoreBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
}

interface SaveErrorState {
  readonly kind: 'conflict' | 'validation' | 'other'
  readonly code?: string
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/

function codeOf(error: { readonly code?: string } | undefined): string {
  return typeof error?.code === 'string' && error.code !== '' ? error.code : 'load-failed'
}

function saveErrorMessage(code: string, t: Translate): string {
  switch (code) {
    case 'bots/forbidden':
      return t('bot.detail.forbidden')
    case 'bots/locked':
      return t('bot.detail.locked')
    case 'bots/not-ready':
    case 'remote-unavailable':
      return t('bot.detail.notReady')
    case 'bots/not-found':
      return t('bot.detail.notFound')
    default:
      return t('bot.detail.saveFailed', { code })
  }
}

function launchWithModel(base: BotLaunchDto | undefined, model: string): BotLaunchDto {
  const options = base?.options
  const nextModel = model.trim()
  if (nextModel === '') {
    if (options === undefined || Object.keys(options).length === 0) return {}
    return { options }
  }
  return { model: nextModel, ...(options === undefined ? {} : { options }) }
}

function JsonValue({ value }: { readonly value: unknown }) {
  const text = typeof value === 'string'
    ? value
    : (() => {
        try {
          return JSON.stringify(value)
        } catch {
          return String(value)
        }
      })()
  return <code className={css.settingsJson} title={text}>{truncateText(text, 160) ?? text}</code>
}

/**
 * Render the Bot detail/settings dialog inline within the owning slot tree.
 * @param props - Bot id, Remote callbacks, and close/refresh/toast callbacks.
 */
export function BotDetailDialog({
  botId, t, loadBotDetail, saveBot, onClose, onChanged, onToast,
  mode = 'drawer', onOpenSession, onEnsureHome, onArchive, onRestore,
}: BotDetailDialogProps) {
  const titleId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const nameId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const modelId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  const mountedRef = useRef(true)
  const autoFocusPending = useRef(true)
  const savingRef = useRef(false)
  const requestRef = useRef<{ readonly key: string; readonly requestId: string } | null>(null)

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [detail, setDetail] = useState<BotDetailDto | undefined>(undefined)
  const [name, setName] = useState('')
  const [model, setModel] = useState('')
  const [paused, setPaused] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<SaveErrorState | undefined>(undefined)
  const [savedInfo, setSavedInfo] = useState<string | undefined>(undefined)
  const [homeBusy, setHomeBusy] = useState(false)
  const [homeError, setHomeError] = useState<string | undefined>(undefined)

  const close = useCallback(() => {
    if (!savingRef.current) onClose()
  }, [onClose])
  // Drawer mode: official modal-layer ownership (Escape, Tab trap, focus restore).
  useModalLayer(dialogRef, mode === 'drawer', close)
  // Move initial focus from the loading-state Close button to the name field once rendered
  // (the official modal layer owns Escape/Tab/return focus for the drawer).
  useEffect(() => {
    if (!autoFocusPending.current) return
    const target = dialogRef.current?.querySelector<HTMLElement>('[data-modal-autofocus]')
    if (target === null || target === undefined) return
    autoFocusPending.current = false
    focusWithoutRing(target)
  }, [detail])

  const initForm = useCallback((next: BotDetailDto) => {
    setName(next.name)
    setModel(next.launch?.model ?? next.model ?? '')
    setPaused(next.paused === true)
  }, [])

  const readDetail = useCallback(async (): Promise<RemoteOutcome<BotDetailDto>> => {
    try {
      return await loadBotDetail(botId)
    } catch (error: unknown) {
      return { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
    }
  }, [botId, loadBotDetail])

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
      setDetail(outcome.value)
      initForm(outcome.value)
      setLoading(false)
    })()
    return () => { mountedRef.current = false }
    // Load once per Bot; callback identities are stable in the injected face.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botId])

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
      setDetail(outcome.value)
      initForm(outcome.value)
      setLoading(false)
    })()
  }

  const reloadAfterConflict = async (): Promise<void> => {
    const outcome = await readDetail()
    if (outcome.ok && mountedRef.current) {
      // Update the authoritative baseline/revision but keep the user's draft form values.
      setDetail(outcome.value)
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (savingRef.current || detail === undefined) return
    const trimmedName = name.trim()
    const trimmedModel = model.trim()
    if (trimmedName === '') {
      setSaveError({ kind: 'validation', code: 'name-empty' })
      nameInputRef.current?.focus()
      return
    }
    if (Array.from(trimmedName).length > 64) {
      setSaveError({ kind: 'validation', code: 'name-too-long' })
      nameInputRef.current?.focus()
      return
    }
    if (CONTROL_CHARS.test(trimmedName)) {
      setSaveError({ kind: 'validation', code: 'name-control' })
      nameInputRef.current?.focus()
      return
    }
    if (trimmedModel !== '' && (trimmedModel.length > 256 || CONTROL_CHARS.test(trimmedModel))) {
      setSaveError({ kind: 'validation', code: 'model-invalid' })
      return
    }

    const patch: {
      name?: string
      paused?: boolean
      launch?: BotLaunchDto | undefined
    } = {}
    if (trimmedName !== detail.name) patch.name = trimmedName
    if (paused !== (detail.paused === true)) patch.paused = paused
    const baselineModel = detail.launch?.model ?? detail.model ?? ''
    if (trimmedModel !== baselineModel) patch.launch = launchWithModel(detail.launch, trimmedModel)

    const patchDto: UpdateBotPatchDto = {
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.paused === undefined ? {} : { paused: patch.paused }),
      ...(Object.prototype.hasOwnProperty.call(patch, 'launch') ? { launch: patch.launch } : {}),
    }
    if (Object.keys(patchDto).length === 0) {
      setSaveError(undefined)
      setSavedInfo(t('bot.detail.unchanged'))
      return
    }

    const key = JSON.stringify([botId, detail.rev, patchDto])
    if (requestRef.current?.key !== key) requestRef.current = { key, requestId: newRequestId() }
    const request: UpdateBotRequestDto = {
      requestId: requestRef.current.requestId,
      botId,
      patch: patchDto,
      expectedRev: detail.rev,
    }
    savingRef.current = true
    setSaving(true)
    setSaveError(undefined)
    setSavedInfo(undefined)
    let outcome: RemoteOutcome<BotDetailDto>
    try {
      outcome = await saveBot(request)
    } catch (error: unknown) {
      outcome = { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
    }
    if (!mountedRef.current) return
    if (outcome.ok) {
      setDetail(outcome.value)
      initForm(outcome.value)
      setSaveError(undefined)
      setSavedInfo(t('bot.detail.saved'))
      requestRef.current = null
      savingRef.current = false
      setSaving(false)
      onChanged?.()
      onToast?.(t('bot.detail.saved'), 'success')
      return
    }
    const code = codeOf(outcome.error)
    if (code === 'bots/conflict') {
      setSaveError({ kind: 'conflict', code })
      await reloadAfterConflict()
    } else {
      setSaveError({ kind: 'other', code })
    }
    savingRef.current = false
    setSaving(false)
  }

  const runHomeAction = async (
    action: (() => Promise<RemoteOutcome<BotDetailDto>>) | undefined,
  ): Promise<void> => {
    if (action === undefined || homeBusy) return
    setHomeBusy(true)
    setHomeError(undefined)
    let outcome: RemoteOutcome<BotDetailDto>
    try {
      outcome = await action()
    } catch (error: unknown) {
      outcome = { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
    }
    if (!mountedRef.current) return
    setHomeBusy(false)
    if (outcome.ok) {
      setDetail(outcome.value)
      initForm(outcome.value)
      setSaveError(undefined)
      onChanged?.()
    } else {
      setHomeError(codeOf(outcome.error))
    }
  }

  const ensureHome = (): void => {
    void runHomeAction(onEnsureHome === undefined ? undefined : () => onEnsureHome(botId))
  }
  const archive = (): void => {
    if (detail === undefined) return
    void runHomeAction(onArchive === undefined
      ? undefined
      : () => onArchive({ requestId: newRequestId(), botId, expectedRev: detail.rev }))
  }
  const restore = (): void => {
    if (detail === undefined) return
    void runHomeAction(onRestore === undefined
      ? undefined
      : () => onRestore({ requestId: newRequestId(), botId, expectedRev: detail.rev }))
  }

  const dialogTitle = t('bot.detail.title')
  const agentPreset = detail?.agentPreset ?? detail?.agent
  const showAgent = detail !== undefined && (
    detail.agentPreset !== undefined
    || detail.agent !== undefined
    || detail.model !== undefined
    || detail.launch !== undefined
    || detail.permissionMode !== undefined
  )
  const showModel = detail !== undefined && (detail.model !== undefined || detail.launch !== undefined)
  const launchOptions = detail?.launch?.options
  const launchOptionEntries = launchOptions === undefined ? [] : Object.entries(launchOptions)
  const showSoul = detail !== undefined && (detail.soulPreview !== undefined || detail.memoryTopicCount !== undefined)
  const showAccess = detail !== undefined && (
    detail.whoCanAsk !== undefined
    || detail.whoCanAskCount !== undefined
    || detail.skills !== undefined
    || detail.skillsCount !== undefined
  )
  const soulPreview = detail?.soulPreview === undefined
    ? undefined
    : truncateText(detail.soulPreview, 600) ?? detail.soulPreview
  const metaRows = detail === undefined
    ? []
    : [
        detail.hostId === undefined ? undefined : { key: 'hostId', label: t('bot.detail.hostId'), value: detail.hostId },
        detail.folder === undefined ? undefined : { key: 'folder', label: t('bot.detail.folder'), value: detail.folder },
        detail.homeDir === undefined ? undefined : { key: 'homeDir', label: t('bot.detail.homeDir'), value: detail.homeDir },
        detail.homeSessionId === undefined ? undefined : { key: 'homeSession', label: t('bot.detail.homeSession'), value: detail.homeSessionId },
        detail.legacyHomeSessionId === undefined ? undefined : { key: 'legacyHomeSession', label: t('bot.detail.legacyHomeSession'), value: detail.legacyHomeSessionId },
        detail.homeSessionState === undefined ? undefined : { key: 'homeSessionState', label: t('bot.detail.homeSessionState'), value: detail.homeSessionState },
        detail.matterMemberId === undefined ? undefined : { key: 'matterMemberId', label: t('bot.detail.matterMemberId'), value: detail.matterMemberId },
        detail.channelName === undefined && detail.channelId === undefined
          ? undefined
          : {
              key: 'channel',
              label: t('bot.detail.channel'),
              value: [detail.channelName, detail.channelId].filter((part): part is string => part !== undefined && part !== '').join(' · '),
            },
      ].filter((row): row is { key: string; label: string; value: string } => row !== undefined)

  const inline = mode === 'inline'
  const head = (
    <div className={css.drawerHead}>
      <h2 id={titleId} className={css.dialogTitle} data-bot-detail-title="">{detail?.name ?? dialogTitle}</h2>
      <button
        type="button"
        className={css.iconBtn}
        data-bot-detail-close=""
        aria-label={t('bots.drawer.close')}
        disabled={saving}
        onClick={close}
      >
        <IconCloseOutlineRegular size={14} />
      </button>
    </div>
  )
  const body = (
    <>
        {!inline && head}

        {loading && detail === undefined ? (
          <div className={css.state} role="status" data-bot-state="loading">
            <span className={css.spinner} aria-hidden="true" />
            <span>{t('bot.detail.loading')}</span>
          </div>
        ) : loadError !== undefined && detail === undefined ? (
          <div className={[css.state, css.stateError].filter(Boolean).join(' ')} role="alert" data-bot-state="error">
            <IconWarningOutlineRegular size={14} />
            <span className={css.stateText}>
              {loadError === 'bots/not-found'
                ? t('bot.detail.notFound')
                : loadError === 'bots/forbidden'
                  ? t('bot.detail.loadForbidden')
                  : loadError === 'bots/not-ready'
                    ? t('bot.detail.notReady')
                    : t('bot.detail.error')}
              <span className={css.stateCode}> {loadError}</span>
            </span>
            <button type="button" className={css.retry} data-bot-retry="" onClick={retryLoad}>
              <IconRefreshOutlineRegular size={12} /> {t('bots.retry')}
            </button>
          </div>
        ) : detail !== undefined ? (
          <form
            className={css.settingsForm}
            data-bot-state="ready"
            onSubmit={(event) => { void submit(event) }}
            noValidate
          >
            <div className={css.settingsBody}>
              <section className={css.detailSection} data-settings-section="general">
                <h3 className={css.detailHeading}>{t('bot.detail.sectionGeneral')}</h3>
                <div className={css.settingsField}>
                  <label className={css.fieldLabel} htmlFor={nameId}>{t('bot.detail.name')}</label>
                  <input
                    ref={nameInputRef}
                    id={nameId}
                    className={css.input}
                    data-bot-name-input=""
                    data-modal-autofocus
                    type="text"
                    value={name}
                    disabled={saving}
                    autoComplete="off"
                    onChange={(event) => {
                      setName(event.target.value)
                      if (saveError?.kind === 'validation') setSaveError(undefined)
                    }}
                  />
                </div>
                <div className={[css.settingsField, css.switchRow].filter(Boolean).join(' ')}>
                  <div className={css.switchText}>
                    <span className={css.switchLabel}>{t('bot.detail.paused')}</span>
                    <span className={css.muted}>{t('bot.detail.pausedHint')}</span>
                  </div>
                  <span className={css.switchRowEnd} data-bot-paused-switch="">
                    <Switch
                      checked={paused}
                      onChange={(next) => {
                        setPaused(next)
                        setSaveError(undefined)
                      }}
                      disabled={saving}
                      label={t('bot.detail.paused')}
                    />
                    <span className={css.switchText}>
                      {paused ? t('bot.detail.pausedOn') : t('bot.detail.pausedOff')}
                    </span>
                  </span>
                </div>
                {metaRows.length > 0 && (
                  <dl className={css.meta}>
                    {metaRows.map(row => (
                      <div key={row.key} className={css.metaRow} data-settings-meta={row.key}>
                        <dt>{row.label}</dt>
                        <dd title={row.value}>{truncateText(row.value, 200) ?? row.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {(detail.channelName !== undefined || detail.channelId !== undefined) && (
                  <p className={css.muted}>{t('bot.detail.matterNote')}</p>
                )}
              </section>

              {showAgent && (
                <section className={css.detailSection} data-settings-section="agent">
                  <h3 className={css.detailHeading}>{t('bot.detail.sectionAgent')}</h3>
                  {agentPreset !== undefined && (
                    <div className={css.readonly} data-settings-readonly="agentPreset">
                      <span className={css.fieldLabel}>{t('bot.detail.agentPreset')}</span>
                      <span className={css.value} data-settings-value="" title={agentPreset}>{truncateText(agentPreset, 160) ?? agentPreset}</span>
                      <span className={css.muted} data-agent-preset-hint="">{t('bot.detail.agentPresetLocked')}</span>
                    </div>
                  )}
                  {showModel && (
                    <div className={css.settingsField}>
                      <label className={css.fieldLabel} htmlFor={modelId}>{t('bot.detail.model')}</label>
                      <input
                        id={modelId}
                        className={css.input}
                        data-bot-model-input=""
                        type="text"
                        value={model}
                        placeholder={t('bot.detail.modelPlaceholder')}
                        disabled={saving}
                        autoComplete="off"
                        onChange={(event) => {
                          setModel(event.target.value)
                          if (saveError?.kind === 'validation') setSaveError(undefined)
                        }}
                      />
                    </div>
                  )}
                  {launchOptionEntries.length > 0 && (
                    <div className={css.readonly} data-settings-readonly="launchOptions">
                      <span className={css.fieldLabel}>{t('bot.detail.launchOptions')}</span>
                      <ul className={css.settingsOptions}>
                        {launchOptionEntries.map(([key, value]) => (
                          <li key={key}>
                            <span className={css.settingsOptionKey}>{key}</span>
                            <JsonValue value={value} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {detail.permissionMode !== undefined && (
                    <div className={css.readonly} data-settings-readonly="permissionMode">
                      <span className={css.fieldLabel}>{t('bot.detail.permissionMode')}</span>
                      <span className={css.value} data-settings-value="" title={detail.permissionMode}>{detail.permissionMode}</span>
                      <span className={css.muted}>{t('bot.detail.permissionHint')}</span>
                    </div>
                  )}
                </section>
              )}

              {showSoul && (
                <section className={css.detailSection} data-settings-section="soul">
                  <h3 className={css.detailHeading}>{t('bot.detail.sectionSoul')}</h3>
                  {soulPreview !== undefined && (
                    <div className={css.readonly} data-settings-readonly="soulPreview">
                      <span className={css.fieldLabel}>{t('bot.detail.soulPreview')}</span>
                      <p className={css.soulPreview} data-bot-soul-preview="" title={detail.soulPreview}>{soulPreview}</p>
                    </div>
                  )}
                  {detail.memoryTopicCount !== undefined && (
                    <div className={css.readonly} data-settings-readonly="memoryTopicCount">
                      <span className={css.fieldLabel}>{t('bot.detail.memoryTopics')}</span>
                      <span className={css.value} data-settings-value="">
                        {t('bot.detail.memoryCount', { count: detail.memoryTopicCount })}
                      </span>
                    </div>
                  )}
                </section>
              )}

              {showAccess && (
                <section className={css.detailSection} data-settings-section="access">
                  <h3 className={css.detailHeading}>{t('bot.detail.sectionAccess')}</h3>
                  {(detail.whoCanAsk !== undefined || detail.whoCanAskCount !== undefined) && (
                    <div className={css.readonly} data-settings-readonly="whoCanAsk">
                      <span className={css.fieldLabel}>{t('bot.detail.whoCanAsk')}</span>
                      {detail.whoCanAsk !== undefined ? (
                        detail.whoCanAsk.length === 0 ? (
                          <span className={css.muted}>{t('bot.detail.whoCanAskEmpty')}</span>
                        ) : (
                          <ul className={css.detailList}>
                            {detail.whoCanAsk.map((entry, index) => (
                              <li key={`${entry.kind}:${entry.name}:${index}`} data-who-can-ask={entry.kind}>
                                <span className={css.chip}>{entry.kind}</span>
                                <span>{truncateText(entry.name, 120) ?? entry.name}</span>
                                {entry.source !== undefined && <span className={css.muted}>{entry.source}</span>}
                              </li>
                            ))}
                          </ul>
                        )
                      ) : (
                        <span className={css.value} data-settings-value="">
                          {t('bot.detail.whoCanAskCount', { count: detail.whoCanAskCount ?? 0 })}
                        </span>
                      )}
                    </div>
                  )}
                  {(detail.skills !== undefined || detail.skillsCount !== undefined) && (
                    <div className={css.readonly} data-settings-readonly="skills">
                      <span className={css.fieldLabel}>{t('bot.detail.skills')}</span>
                      {detail.skills !== undefined ? (
                        detail.skills.length === 0 ? (
                          <span className={css.muted}>{t('bot.detail.skillsEmpty')}</span>
                        ) : (
                          <ul className={css.detailList}>
                            {detail.skills.map((skill, index) => (
                              <li key={`${skill.name}:${index}`} data-skill={skill.name}>
                                <span>{truncateText(skill.name, 120) ?? skill.name}</span>
                                <span className={css.muted}>{truncateText(skill.source, 120) ?? skill.source}</span>
                              </li>
                            ))}
                          </ul>
                        )
                      ) : (
                        <span className={css.value} data-settings-value="">
                          {t('bot.detail.skillsCount', { count: detail.skillsCount ?? 0 })}
                        </span>
                      )}
                    </div>
                  )}
                </section>
              )}

              {detail !== undefined && (
                <section className={css.detailSection} data-settings-section="home">
                  <h3 className={css.detailHeading}>{t('bot.detail.sectionHome')}</h3>
                  <div className={css.readonly} data-settings-readonly="homeSession">
                    {detail.homeSessionId !== undefined ? (
                      <span className={css.value} data-settings-value="" data-home-session-id={detail.homeSessionId}>
                        {detail.homeSessionId}
                      </span>
                    ) : (
                      <span className={css.muted}>{t('bot.detail.homeMissing')}</span>
                    )}
                    {detail.homeSessionState !== undefined && (
                      <span className={css.muted} data-home-session-state={detail.homeSessionState}>
                        {t('bot.detail.homeSessionStateValue', { state: detail.homeSessionState })}
                      </span>
                    )}
                  </div>
                  {detail.legacyHomeSessionId !== undefined && (
                    <div className={css.readonly} data-settings-readonly="legacyHomeSession">
                      <span className={css.fieldLabel}>{t('bot.detail.legacyHomeSession')}</span>
                      <span className={css.value} data-settings-value="" data-legacy-home-session-id={detail.legacyHomeSessionId}>
                        {detail.legacyHomeSessionId}
                      </span>
                      <span className={css.muted}>{t('bot.detail.legacyHomeReadOnly')}</span>
                      {onOpenSession !== undefined && (
                        <button
                          type="button"
                          className={css.button}
                          data-bot-open-legacy-home=""
                          onClick={() => { onOpenSession(detail.legacyHomeSessionId as string) }}
                        >
                          {t('bot.detail.openLegacyHome')}
                        </button>
                      )}
                    </div>
                  )}
                  <div className={css.settingsActionsRow}>
                    <button
                      type="button"
                      className={css.button}
                      data-bot-open-home=""
                      disabled={detail.homeSessionId === undefined || onOpenSession === undefined}
                      onClick={() => { if (detail.homeSessionId !== undefined) onOpenSession?.(detail.homeSessionId) }}
                    >
                      {t('bot.detail.openHome')}
                    </button>
                    <button
                      type="button"
                      className={css.button}
                      data-bot-ensure-home=""
                      disabled={homeBusy || saving || onEnsureHome === undefined}
                      onClick={ensureHome}
                    >
                      {detail.homeSessionId === undefined ? t('bot.detail.createHome') : t('bot.detail.repairHome')}
                    </button>
                  </div>
                  {homeError !== undefined && (
                    <p className={css.dialogError} role="alert" data-bot-home-error={homeError}>
                      {saveErrorMessage(homeError, t)}
                    </p>
                  )}
                  {detail.archivedAt !== undefined ? (
                    <div className={css.readonly} data-settings-readonly="archived">
                      <span className={css.muted}>{t('bot.detail.archivedHint')}</span>
                      <button
                        type="button"
                        className={css.button}
                        data-bot-restore=""
                        disabled={homeBusy || saving || onRestore === undefined}
                        onClick={restore}
                      >
                        {t('bot.detail.restore')}
                      </button>
                    </div>
                  ) : (
                    onArchive !== undefined && (
                      <div className={css.readonly} data-settings-readonly="archive">
                        <span className={css.muted}>{t('bot.detail.archiveHint')}</span>
                        <button
                          type="button"
                          className={css.button}
                          data-bot-archive=""
                          disabled={homeBusy || saving}
                          onClick={archive}
                        >
                          {t('bot.detail.archive')}
                        </button>
                      </div>
                    )
                  )}
                </section>
              )}

              {saveError !== undefined && (
                <p className={css.dialogError} role="alert" data-bot-save-error={saveError.code ?? 'error'}>
                  {saveError.kind === 'validation'
                    ? saveError.code === 'name-empty'
                      ? t('bot.detail.nameRequired')
                      : saveError.code === 'name-too-long'
                        ? t('bot.detail.nameTooLong')
                        : saveError.code === 'name-control'
                          ? t('bot.detail.nameControl')
                          : t('bot.detail.modelInvalid')
                    : saveError.kind === 'conflict'
                      ? t('bot.detail.conflict')
                      : saveErrorMessage(saveError.code ?? 'load-failed', t)}
                </p>
              )}
              {savedInfo !== undefined && (
                <p className={css.detailSuccess} role="status" data-bot-save-status="">{savedInfo}</p>
              )}
            </div>
            <div className={[css.dialogActions, css.settingsActions].filter(Boolean).join(' ')}>
              <button
                type="submit"
                className={[css.button, css.buttonPrimary].filter(Boolean).join(' ')}
                data-bot-save=""
                disabled={saving}
                aria-busy={saving || undefined}
              >
                {saving ? t('bot.detail.saving') : t('bot.detail.save')}
              </button>
            </div>
          </form>
        ) : null}
    </>
  )
  if (inline) {
    return (
      <div className={css.botPanelInline} data-bot-detail={botId} data-bot-detail-mode="inline">
        <div
          ref={dialogRef}
          className={[css.detailDialog, css.botDialog].filter(Boolean).join(' ')}
          role="region"
          aria-labelledby={titleId}
        >
          {head}
          {body}
        </div>
      </div>
    )
  }
  const drawer = (
    <div className={css.drawerRoot} data-bots-drawer-overlay="">
      <div className={css.drawerMask} aria-hidden="true" data-bots-drawer-mask="" onClick={close} />
      <div
        ref={dialogRef}
        className={css.drawer}
        role="dialog"
        aria-modal="true"
        aria-label={dialogTitle}
        data-bot-detail={botId}
        data-bot-detail-mode="drawer"
      >
        {body}
      </div>
    </div>
  )
  return typeof document === 'undefined' ? drawer : createPortal(drawer, document.body)
}
