/**
 * Bot detail and settings dialog (S7b / §16.18).
 *
 * Reads `dshBots/getBot` and writes only through `dshBots/updateBot` with
 * optimistic `expectedRev` and idempotent `requestId`. Missing DTO fields hide
 * their whole section; SOUL/MEMORY, skills, whoCanAsk, permission mode and
 * Matter bindings stay read-only projections.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type {
  BotDetailDto,
  BotLaunchDto,
  UpdateBotPatchDto,
  UpdateBotRequestDto,
} from '../../shared/remote-types.ts'
import { newRequestId, type RemoteOutcome } from '../bots-store.ts'
import { truncateText, type Translate } from '../model.ts'
import { IconClose, IconRetry, IconWarning } from '../primitives/icons.tsx'
import { useModalLayer } from '../primitives/modal-layer.ts'
import { focusWithoutRing } from '../primitives/platform.ts'

export interface BotDetailDialogProps {
  readonly botId: string
  readonly t: Translate
  readonly loadBotDetail: (botId: string) => Promise<RemoteOutcome<BotDetailDto>>
  readonly saveBot: (request: UpdateBotRequestDto) => Promise<RemoteOutcome<BotDetailDto>>
  readonly onClose: () => void
  readonly onChanged?: () => void
  readonly onToast?: (text: string, tone?: 'success' | 'warning' | 'error') => void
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
  return <code className="dsh-bots-settings-json" title={text}>{truncateText(text, 160) ?? text}</code>
}

/**
 * Render the Bot detail/settings dialog inline within the owning slot tree.
 * @param props - Bot id, Remote callbacks, and close/refresh/toast callbacks.
 */
export function BotDetailDialog({
  botId, t, loadBotDetail, saveBot, onClose, onChanged, onToast,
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

  const close = useCallback(() => {
    if (!savingRef.current) onClose()
  }, [onClose])
  useModalLayer(dialogRef, true, close)
  // Move initial focus from the loading-state Close button to the name field once rendered.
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
        detail.homeDir === undefined ? undefined : { key: 'homeDir', label: t('bot.detail.homeDir'), value: detail.homeDir },
        detail.homeSessionId === undefined ? undefined : { key: 'homeSession', label: t('bot.detail.homeSession'), value: detail.homeSessionId },
        detail.homeSessionState === undefined ? undefined : { key: 'homeSessionState', label: t('bot.detail.homeSessionState'), value: detail.homeSessionState },
        detail.channelName === undefined && detail.channelId === undefined
          ? undefined
          : {
              key: 'channel',
              label: t('bot.detail.channel'),
              value: [detail.channelName, detail.channelId].filter((part): part is string => part !== undefined && part !== '').join(' · '),
            },
      ].filter((row): row is { key: string; label: string; value: string } => row !== undefined)

  return (
    <div className="dsh-bots-dialog-layer dsh-bots-bot-layer" data-bot-detail={botId}>
      <div className="dsh-bots-dialog-mask" aria-hidden="true" onClick={close} />
      <div
        ref={dialogRef}
        className="dsh-bots-dialog dsh-bots-detail-dialog dsh-bots-bot-dialog"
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
            data-bot-detail-close=""
            aria-label={t('bot.detail.close')}
            disabled={saving}
            onClick={close}
          >
            <IconClose size={14} />
          </button>
        </div>

        {loading && detail === undefined ? (
          <div className="dsh-bots-state" role="status" data-bot-state="loading">
            <span className="dsh-bots-spinner" aria-hidden="true" />
            <span>{t('bot.detail.loading')}</span>
          </div>
        ) : loadError !== undefined && detail === undefined ? (
          <div className="dsh-bots-state dsh-bots-bots-error" role="alert" data-bot-state="error">
            <IconWarning size={14} />
            <span className="dsh-bots-state-text">
              {loadError === 'bots/not-found'
                ? t('bot.detail.notFound')
                : loadError === 'bots/forbidden'
                  ? t('bot.detail.loadForbidden')
                  : loadError === 'bots/not-ready'
                    ? t('bot.detail.notReady')
                    : t('bot.detail.error')}
              <span className="dsh-bots-state-code"> {loadError}</span>
            </span>
            <button type="button" className="dsh-bots-retry" onClick={retryLoad}>
              <IconRetry size={12} /> {t('bots.retry')}
            </button>
          </div>
        ) : detail !== undefined ? (
          <form
            className="dsh-bots-settings-form"
            data-bot-state="ready"
            onSubmit={(event) => { void submit(event) }}
            noValidate
          >
            <div className="dsh-bots-settings-body">
              <section className="dsh-bots-detail-section" data-settings-section="general">
                <h3 className="dsh-bots-detail-heading">{t('bot.detail.sectionGeneral')}</h3>
                <div className="dsh-bots-settings-field">
                  <label className="dsh-bots-field-label" htmlFor={nameId}>{t('bot.detail.name')}</label>
                  <input
                    ref={nameInputRef}
                    id={nameId}
                    className="dsh-bots-input"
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
                <div className="dsh-bots-settings-field dsh-bots-settings-switch-row">
                  <div className="dsh-bots-settings-switch-text">
                    <span className="dsh-bots-settings-switch-label">{t('bot.detail.paused')}</span>
                    <span className="dsh-bots-detail-muted">{t('bot.detail.pausedHint')}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={paused}
                    data-bot-paused-switch=""
                    className={`dsh-bots-switch${paused ? ' is-checked' : ''}`}
                    disabled={saving}
                    aria-label={t('bot.detail.paused')}
                    onClick={() => {
                      setPaused(value => !value)
                      setSaveError(undefined)
                    }}
                  >
                    <span className="dsh-bots-switch-thumb" aria-hidden="true" />
                    <span className="dsh-bots-switch-text">
                      {paused ? t('bot.detail.pausedOn') : t('bot.detail.pausedOff')}
                    </span>
                  </button>
                </div>
                {metaRows.length > 0 && (
                  <dl className="dsh-bots-settings-meta">
                    {metaRows.map(row => (
                      <div key={row.key} className="dsh-bots-settings-meta-row" data-settings-meta={row.key}>
                        <dt>{row.label}</dt>
                        <dd title={row.value}>{truncateText(row.value, 200) ?? row.value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {(detail.channelName !== undefined || detail.channelId !== undefined) && (
                  <p className="dsh-bots-detail-muted">{t('bot.detail.matterNote')}</p>
                )}
              </section>

              {showAgent && (
                <section className="dsh-bots-detail-section" data-settings-section="agent">
                  <h3 className="dsh-bots-detail-heading">{t('bot.detail.sectionAgent')}</h3>
                  {agentPreset !== undefined && (
                    <div className="dsh-bots-settings-readonly" data-settings-readonly="agentPreset">
                      <span className="dsh-bots-field-label">{t('bot.detail.agentPreset')}</span>
                      <span className="dsh-bots-settings-value" title={agentPreset}>{truncateText(agentPreset, 160) ?? agentPreset}</span>
                      <span className="dsh-bots-detail-muted" data-agent-preset-hint="">{t('bot.detail.agentPresetLocked')}</span>
                    </div>
                  )}
                  {showModel && (
                    <div className="dsh-bots-settings-field">
                      <label className="dsh-bots-field-label" htmlFor={modelId}>{t('bot.detail.model')}</label>
                      <input
                        id={modelId}
                        className="dsh-bots-input"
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
                    <div className="dsh-bots-settings-readonly" data-settings-readonly="launchOptions">
                      <span className="dsh-bots-field-label">{t('bot.detail.launchOptions')}</span>
                      <ul className="dsh-bots-settings-options">
                        {launchOptionEntries.map(([key, value]) => (
                          <li key={key}>
                            <span className="dsh-bots-settings-option-key">{key}</span>
                            <JsonValue value={value} />
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {detail.permissionMode !== undefined && (
                    <div className="dsh-bots-settings-readonly" data-settings-readonly="permissionMode">
                      <span className="dsh-bots-field-label">{t('bot.detail.permissionMode')}</span>
                      <span className="dsh-bots-settings-value" title={detail.permissionMode}>{detail.permissionMode}</span>
                      <span className="dsh-bots-detail-muted">{t('bot.detail.permissionHint')}</span>
                    </div>
                  )}
                </section>
              )}

              {showSoul && (
                <section className="dsh-bots-detail-section" data-settings-section="soul">
                  <h3 className="dsh-bots-detail-heading">{t('bot.detail.sectionSoul')}</h3>
                  {soulPreview !== undefined && (
                    <div className="dsh-bots-settings-readonly" data-settings-readonly="soulPreview">
                      <span className="dsh-bots-field-label">{t('bot.detail.soulPreview')}</span>
                      <p className="dsh-bots-soul-preview" title={detail.soulPreview}>{soulPreview}</p>
                    </div>
                  )}
                  {detail.memoryTopicCount !== undefined && (
                    <div className="dsh-bots-settings-readonly" data-settings-readonly="memoryTopicCount">
                      <span className="dsh-bots-field-label">{t('bot.detail.memoryTopics')}</span>
                      <span className="dsh-bots-settings-value">
                        {t('bot.detail.memoryCount', { count: detail.memoryTopicCount })}
                      </span>
                    </div>
                  )}
                </section>
              )}

              {showAccess && (
                <section className="dsh-bots-detail-section" data-settings-section="access">
                  <h3 className="dsh-bots-detail-heading">{t('bot.detail.sectionAccess')}</h3>
                  {(detail.whoCanAsk !== undefined || detail.whoCanAskCount !== undefined) && (
                    <div className="dsh-bots-settings-readonly" data-settings-readonly="whoCanAsk">
                      <span className="dsh-bots-field-label">{t('bot.detail.whoCanAsk')}</span>
                      {detail.whoCanAsk !== undefined ? (
                        detail.whoCanAsk.length === 0 ? (
                          <span className="dsh-bots-detail-muted">{t('bot.detail.whoCanAskEmpty')}</span>
                        ) : (
                          <ul className="dsh-bots-detail-list">
                            {detail.whoCanAsk.map((entry, index) => (
                              <li key={`${entry.kind}:${entry.name}:${index}`} data-who-can-ask={entry.kind}>
                                <span className="dsh-bots-chip">{entry.kind}</span>
                                <span>{truncateText(entry.name, 120) ?? entry.name}</span>
                                {entry.source !== undefined && <span className="dsh-bots-detail-muted">{entry.source}</span>}
                              </li>
                            ))}
                          </ul>
                        )
                      ) : (
                        <span className="dsh-bots-settings-value">
                          {t('bot.detail.whoCanAskCount', { count: detail.whoCanAskCount ?? 0 })}
                        </span>
                      )}
                    </div>
                  )}
                  {(detail.skills !== undefined || detail.skillsCount !== undefined) && (
                    <div className="dsh-bots-settings-readonly" data-settings-readonly="skills">
                      <span className="dsh-bots-field-label">{t('bot.detail.skills')}</span>
                      {detail.skills !== undefined ? (
                        detail.skills.length === 0 ? (
                          <span className="dsh-bots-detail-muted">{t('bot.detail.skillsEmpty')}</span>
                        ) : (
                          <ul className="dsh-bots-detail-list">
                            {detail.skills.map((skill, index) => (
                              <li key={`${skill.name}:${index}`} data-skill={skill.name}>
                                <span>{truncateText(skill.name, 120) ?? skill.name}</span>
                                <span className="dsh-bots-detail-muted">{truncateText(skill.source, 120) ?? skill.source}</span>
                              </li>
                            ))}
                          </ul>
                        )
                      ) : (
                        <span className="dsh-bots-settings-value">
                          {t('bot.detail.skillsCount', { count: detail.skillsCount ?? 0 })}
                        </span>
                      )}
                    </div>
                  )}
                </section>
              )}

              {saveError !== undefined && (
                <p className="dsh-bots-dialog-error" role="alert" data-bot-save-error={saveError.code ?? 'error'}>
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
                <p className="dsh-bots-detail-success" role="status" data-bot-save-status="">{savedInfo}</p>
              )}
            </div>
            <div className="dsh-bots-dialog-actions dsh-bots-settings-actions">
              <button
                type="submit"
                className="dsh-bots-button dsh-bots-button-primary"
                data-bot-save=""
                disabled={saving}
                aria-busy={saving || undefined}
              >
                {saving ? t('bot.detail.saving') : t('bot.detail.save')}
              </button>
            </div>
          </form>
        ) : null}
      </div>
    </div>
  )
}
