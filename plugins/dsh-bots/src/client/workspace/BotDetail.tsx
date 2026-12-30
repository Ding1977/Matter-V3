/**
 * Bot settings view aligned with Orca's bot settings: a root screen (top card,
 * grouped inset cards, disabled gap placeholders) plus drill-in subpages
 * (`agent`, `permissions`, `computer`, `soul`, `memory`, `who-can-ask`,
 * `skills`). Saves are immediate through `dshBots/updateBot` with optimistic
 * `expectedRev` and idempotent `requestId`; a conflict re-reads the latest
 * DTO and reports "版本冲突，已重新读取". Missing backend capabilities render
 * as disabled `data-settings-gap` rows instead of fake controls.
 *
 * Home session actions (open Home, create/repair Home, open legacy Home) and
 * archive/restore go through the injected owner-only Remote callbacks.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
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
import {
  agentModelLabel,
  avatarImageSrc,
  avatarInitial,
  avatarPaint,
  avatarTone,
  computerLabel,
  parseSoulPreview,
  permissionModeLabel,
  truncateText,
  type SoulBlock,
  type Translate,
} from '../model.ts'
import {
  IconAgentPresetOutlineRegular, IconAlarmClockOutlineRegular, IconArchiveOutlineRegular,
  IconCheckCircleOutlineRegular, IconChevronLeftOutlineRegular, IconClockOutlineRegular, IconCloseOutlineRegular,
  IconCopyOutlineRegular, IconDatabaseOutlineRegular, IconFolderOpenRegular, IconGlobeOutlineRegular,
  IconLinkOutlineRegular, IconPlayOutlineRegular, IconQuestionOutlineRegular, IconRefreshOutlineRegular,
  IconShareOutlineRegular, IconShieldOutlineRegular,
  IconSkillOutlineRegular, IconSlidersTwoOutlineRegular, IconSparkleRegular, IconSpeakerOutlineRegular,
  IconTerminalOutlineRegular, IconTrashOutlineRegular, IconUnarchiveOutlineRegular, IconUsersOutlineRegular,
  IconWarningOutlineRegular, IconWarningTriangleOutlineRegular, IconWindowOutlineRegular,
  Modal, Switch, Tooltip, focusWithoutRing, useModalLayer, writeClipboard,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { SettingsGroup, SettingsRow } from './BotSettingsRows.tsx'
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

type SettingsPage = 'agent' | 'permissions' | 'computer' | 'soul' | 'memory' | 'who-can-ask' | 'skills'

type Screen = 'root' | SettingsPage

const SCREENS: readonly SettingsPage[] = ['agent', 'permissions', 'computer', 'soul', 'memory', 'who-can-ask', 'skills']

function isSettingsPage(value: string | undefined): value is SettingsPage {
  return value !== undefined && (SCREENS as readonly string[]).includes(value)
}

const PAGE_TITLE_KEYS: Readonly<Record<SettingsPage, string>> = {
  agent: 'bots.settings.page.agent',
  permissions: 'bots.settings.page.permissions',
  computer: 'bots.settings.page.computer',
  soul: 'bots.settings.page.soul',
  memory: 'bots.settings.page.memory',
  'who-can-ask': 'bots.settings.page.whoCanAsk',
  skills: 'bots.settings.page.skills',
}

interface ProblemState {
  readonly scope: string
  readonly kind: 'conflict' | 'validation' | 'other'
  readonly code: string
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/

function codeOf(error: { readonly code?: string } | undefined): string {
  return typeof error?.code === 'string' && error.code !== '' ? error.code : 'load-failed'
}

function saveErrorMessage(code: string, t: Translate): string {
  switch (code) {
    case 'bots/forbidden':
      return t('bots.settings.forbidden')
    case 'bots/locked':
      return t('bots.settings.locked')
    case 'bots/not-ready':
    case 'remote-unavailable':
      return t('bots.settings.notReady')
    case 'bots/not-found':
      return t('bots.settings.notFound')
    default:
      return t('bots.settings.saveFailed', { code })
  }
}

function problemMessage(problem: ProblemState, t: Translate): string {
  if (problem.kind === 'conflict') return t('bots.settings.conflict')
  if (problem.kind === 'validation') {
    switch (problem.code) {
      case 'name-empty':
        return t('bots.settings.nameRequired')
      case 'name-too-long':
        return t('bots.settings.nameTooLong')
      case 'name-control':
        return t('bots.settings.nameControl')
      default:
        return t('bots.settings.modelInvalid')
    }
  }
  return saveErrorMessage(problem.code, t)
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

function baselineModelOf(detail: BotDetailDto): string {
  return detail.launch?.model ?? detail.model ?? ''
}

function validateName(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return 'name-empty'
  if (Array.from(trimmed).length > 64) return 'name-too-long'
  if (CONTROL_CHARS.test(trimmed)) return 'name-control'
  return undefined
}

function validateModel(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (trimmed !== '' && (trimmed.length > 256 || CONTROL_CHARS.test(trimmed))) return 'model-invalid'
  return undefined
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

const SOUL_PREVIEW_LIMIT = 600

/** Truncate a raw preview while preserving line breaks for the block parser. */
function truncateSoulPreview(raw: string): string {
  const chars = Array.from(raw)
  if (chars.length <= SOUL_PREVIEW_LIMIT) return raw
  return `${chars.slice(0, SOUL_PREVIEW_LIMIT - 1).join('')}…`
}

function SoulBlockView({ block }: { readonly block: SoulBlock }) {
  if (block.kind === 'heading') {
    let className = css.soulHeading3
    if (block.level === 1) className = css.soulHeading1
    else if (block.level === 2) className = css.soulHeading2
    return <h3 className={className}>{block.text}</h3>
  }
  if (block.kind === 'paragraph') return <p className={css.soulParagraph}>{block.text}</p>
  if (block.ordered) {
    return (
      <ol className={css.soulList}>
        {block.items.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}
      </ol>
    )
  }
  return (
    <ul className={css.soulList}>
      {block.items.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}
    </ul>
  )
}

function BotAvatar({ detail }: { readonly detail: BotDetailDto }) {
  const image = avatarImageSrc(detail.avatar)
  const paint = image === undefined ? avatarPaint(detail.avatarColor) : undefined
  const tone = avatarTone(detail.name)
  return (
    <span
      className={css.settingsTopAvatar}
      data-bot-avatar=""
      style={paint}
      aria-hidden="true"
      data-avatar-tone={tone}
    >
      {image === undefined ? avatarInitial(detail.name) : <img src={image} alt="" draggable={false} />}
    </span>
  )
}

/**
 * Render the Bot settings view (root + subpages) inline or as a modal drawer.
 * @param props - Bot id, Remote callbacks, and close/refresh/toast callbacks.
 */
export function BotDetailDialog({
  botId, t, loadBotDetail, saveBot, onClose, onChanged, onToast,
  mode = 'drawer', onOpenSession, onEnsureHome, onArchive, onRestore,
}: BotDetailDialogProps) {
  const titleId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const nameInputId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const modelInputId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const screenRef = useRef<HTMLDivElement | null>(null)
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  const nameButtonRef = useRef<HTMLButtonElement | null>(null)
  const modelInputRef = useRef<HTMLInputElement | null>(null)
  const archiveButtonRef = useRef<HTMLButtonElement | null>(null)
  const mountedRef = useRef(true)
  const autoFocusPending = useRef(true)
  const savingRef = useRef(false)
  const pendingRef = useRef<string | null>(null)
  const requestRef = useRef<{ readonly key: string; readonly requestId: string } | null>(null)
  const rootScrollTop = useRef<number | null>(null)
  const returnFocusPage = useRef<SettingsPage | null>(null)
  const archiveWasOpen = useRef(false)

  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | undefined>(undefined)
  const [detail, setDetail] = useState<BotDetailDto | undefined>(undefined)
  const [screen, setScreen] = useState<Screen>('root')
  const [pending, setPending] = useState<string | null>(null)
  const [problem, setProblem] = useState<ProblemState | undefined>(undefined)
  const [editingName, setEditingName] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const [nameError, setNameError] = useState<ProblemState | undefined>(undefined)
  const [modelDraft, setModelDraft] = useState('')
  const [modelError, setModelError] = useState<ProblemState | undefined>(undefined)
  const [modelSaved, setModelSaved] = useState(false)
  const [homeBusy, setHomeBusy] = useState(false)
  const [homeError, setHomeError] = useState<string | undefined>(undefined)
  const [dangerError, setDangerError] = useState<string | undefined>(undefined)
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  const syncDrafts = useCallback((next: BotDetailDto) => {
    setNameDraft(next.name)
    setModelDraft(baselineModelOf(next))
  }, [])

  const openPage = (next: SettingsPage): void => {
    if (screen === 'root') rootScrollTop.current = screenRef.current?.scrollTop ?? null
    setScreen(next)
    setProblem(undefined)
  }

  const goRoot = useCallback(() => {
    if (screen === 'root') return
    returnFocusPage.current = screen
    setScreen('root')
    setProblem(undefined)
  }, [screen])

  const focusEl = (el: HTMLElement | null): void => {
    if (el !== null) focusWithoutRing(el, { preventScroll: true })
  }

  const close = useCallback(() => {
    if (savingRef.current) return
    if (screen !== 'root') {
      goRoot()
      return
    }
    onClose()
  }, [goRoot, onClose, screen])
  // Drawer mode: official modal-layer ownership (Escape, Tab trap, focus restore).
  useModalLayer(dialogRef, mode === 'drawer', close)

  // Move initial focus from the loading-state Close button to the name control once rendered
  // (the official modal layer owns Escape/Tab/return focus for the drawer).
  useEffect(() => {
    if (!autoFocusPending.current || detail === undefined) return
    const target = dialogRef.current?.querySelector<HTMLElement>('[data-modal-autofocus]')
    if (target === null || target === undefined) return
    autoFocusPending.current = false
    focusWithoutRing(target)
  }, [detail])

  // After a screen change: restore the root scroll position and hand focus back to the row
  // Back came from; a subpage starts at its top with focus on the screen region itself.
  useLayoutEffect(() => {
    const scroller = screenRef.current
    if (scroller === null) return
    if (screen === 'root') {
      if (rootScrollTop.current !== null) {
        scroller.scrollTop = rootScrollTop.current
        rootScrollTop.current = null
      }
      const page = returnFocusPage.current
      returnFocusPage.current = null
      if (page !== null) {
        const row = dialogRef.current?.querySelector<HTMLElement>(`[data-settings-page="${page}"]`)
        if (row !== null && row !== undefined) focusWithoutRing(row, { preventScroll: true })
      }
      return
    }
    scroller.scrollTop = 0
    focusWithoutRing(scroller, { preventScroll: true })
  }, [screen])

  // Archive confirm closed: return focus to the archive button that opened it.
  useEffect(() => {
    if (archiveConfirmOpen) {
      archiveWasOpen.current = true
      return
    }
    if (archiveWasOpen.current) {
      archiveWasOpen.current = false
      const button = archiveButtonRef.current
      if (button !== null && button.isConnected) focusWithoutRing(button, { preventScroll: true })
    }
  }, [archiveConfirmOpen])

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
      syncDrafts(outcome.value)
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
      syncDrafts(outcome.value)
      setLoading(false)
    })()
  }

  type PatchResult =
    | { readonly ok: true; readonly value: BotDetailDto }
    | { readonly ok: false; readonly kind: 'conflict' | 'other'; readonly code: string }

  /**
   * Send one immediate `updateBot` patch with optimistic `expectedRev` and idempotent
   * `requestId`. Success replaces the local DTO; a conflict re-reads the latest DTO.
   */
  const patchBot = useCallback(async (
    base: BotDetailDto,
    patch: UpdateBotPatchDto,
  ): Promise<PatchResult> => {
    const key = JSON.stringify([botId, base.rev, patch])
    if (requestRef.current?.key !== key) requestRef.current = { key, requestId: newRequestId() }
    const request: UpdateBotRequestDto = {
      requestId: requestRef.current.requestId,
      botId,
      patch,
      expectedRev: base.rev,
    }
    let outcome: RemoteOutcome<BotDetailDto>
    try {
      outcome = await saveBot(request)
    } catch (error: unknown) {
      outcome = { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
    }
    if (!mountedRef.current) return { ok: false, kind: 'other', code: 'load-failed' }
    if (outcome.ok) {
      requestRef.current = null
      setDetail(outcome.value)
      syncDrafts(outcome.value)
      onChanged?.()
      return { ok: true, value: outcome.value }
    }
    const code = codeOf(outcome.error)
    if (code === 'bots/conflict') {
      // Re-read the authoritative revision; keep the user's draft so a retry can re-apply it.
      const latest = await readDetail()
      if (latest.ok && mountedRef.current) setDetail(latest.value)
      return { ok: false, kind: 'conflict', code }
    }
    return { ok: false, kind: 'other', code }
  }, [botId, onChanged, readDetail, saveBot, syncDrafts])

  const beginPending = (key: string): boolean => {
    if (savingRef.current || pendingRef.current !== null) return false
    savingRef.current = true
    pendingRef.current = key
    setPending(key)
    return true
  }

  const endPending = (): void => {
    savingRef.current = false
    pendingRef.current = null
    setPending(null)
  }

  const showProblemBanner = (next: ProblemState): void => {
    setProblem(next)
    if (next.kind === 'conflict' && screenRef.current !== null) screenRef.current.scrollTop = 0
  }

  const reportPatchProblem = (scope: string, result: Extract<PatchResult, { ok: false }>): void => {
    const next: ProblemState = { scope, kind: result.kind, code: result.code }
    showProblemBanner(next)
    if (result.kind === 'conflict') {
      onToast?.(t('bots.settings.conflict'), 'warning')
      return
    }
    onToast?.(problemMessage(next, t), 'error')
  }

  // ------------------------------------------------ inline name editing

  const startNameEdit = (): void => {
    if (detail === undefined || savingRef.current) return
    setNameDraft(detail.name)
    setNameError(undefined)
    setEditingName(true)
    requestAnimationFrame(() => {
      nameInputRef.current?.focus()
      nameInputRef.current?.select()
    })
  }

  const cancelNameEdit = (): void => {
    setEditingName(false)
    setNameError(undefined)
    setNameDraft(detail?.name ?? '')
    requestAnimationFrame(() => { focusEl(nameButtonRef.current) })
  }

  const commitName = async (): Promise<void> => {
    if (detail === undefined || !editingName) return
    const invalid = validateName(nameDraft)
    if (invalid !== undefined) {
      setNameError({ scope: 'name', kind: 'validation', code: invalid })
      nameInputRef.current?.focus()
      return
    }
    const trimmed = nameDraft.trim()
    if (trimmed === detail.name) {
      setEditingName(false)
      setNameError(undefined)
      focusEl(nameButtonRef.current)
      return
    }
    if (!beginPending('name')) return
    setProblem(undefined)
    setNameError(undefined)
    const result = await patchBot(detail, { name: trimmed })
    endPending()
    if (!mountedRef.current) return
    if (result.ok) {
      setEditingName(false)
      focusEl(nameButtonRef.current)
      onToast?.(t('bots.settings.saved'), 'success')
      return
    }
    if (result.kind === 'conflict') {
      const next: ProblemState = { scope: 'name', kind: 'conflict', code: result.code }
      showProblemBanner(next)
      setNameError(next)
      onToast?.(t('bots.settings.conflict'), 'warning')
      return
    }
    // Roll back to the authoritative name and report the failure.
    setEditingName(false)
    const next: ProblemState = { scope: 'name', kind: 'other', code: result.code }
    setProblem(next)
    onToast?.(problemMessage(next, t), 'error')
    focusEl(nameButtonRef.current)
  }

  // ------------------------------------------------ immediate controls

  const togglePaused = async (next: boolean): Promise<void> => {
    if (detail === undefined || !beginPending('paused')) return
    setProblem(undefined)
    const result = await patchBot(detail, { paused: next })
    endPending()
    if (!mountedRef.current) return
    if (result.ok) {
      onToast?.(t('bots.settings.saved'), 'success')
      return
    }
    reportPatchProblem('paused', result)
  }

  const commitModel = async (): Promise<void> => {
    if (detail === undefined) return
    const invalid = validateModel(modelDraft)
    if (invalid !== undefined) {
      setModelError({ scope: 'model', kind: 'validation', code: invalid })
      setModelSaved(false)
      modelInputRef.current?.focus()
      return
    }
    const trimmed = modelDraft.trim()
    if (trimmed === baselineModelOf(detail)) {
      setModelError(undefined)
      return
    }
    if (!beginPending('model')) return
    setProblem(undefined)
    setModelError(undefined)
    setModelSaved(false)
    const result = await patchBot(detail, { launch: launchWithModel(detail.launch, trimmed) })
    endPending()
    if (!mountedRef.current) return
    if (result.ok) {
      setModelSaved(true)
      onToast?.(t('bots.settings.saved'), 'success')
      return
    }
    if (result.kind === 'conflict') {
      const next: ProblemState = { scope: 'model', kind: 'conflict', code: result.code }
      showProblemBanner(next)
      setModelError(next)
      onToast?.(t('bots.settings.conflict'), 'warning')
      return
    }
    // Roll back the draft to the authoritative model.
    setModelDraft(baselineModelOf(detail))
    const next: ProblemState = { scope: 'model', kind: 'other', code: result.code }
    setModelError(next)
    onToast?.(problemMessage(next, t), 'error')
  }

  const copyHomeDir = async (): Promise<void> => {
    if (detail?.homeDir === undefined) return
    const ok = await writeClipboard(detail.homeDir)
    if (!mountedRef.current) return
    if (ok) {
      setCopied(true)
      onToast?.(t('bots.settings.copied'), 'success')
    } else {
      onToast?.(t('bots.settings.copyFailed'), 'error')
    }
  }

  // ------------------------------------------------ home / archive actions

  const runHomeAction = async (
    action: (() => Promise<RemoteOutcome<BotDetailDto>>) | undefined,
    scope: 'home' | 'danger',
  ): Promise<RemoteOutcome<BotDetailDto> | undefined> => {
    if (action === undefined || homeBusy) return undefined
    setHomeBusy(true)
    if (scope === 'home') setHomeError(undefined)
    else setDangerError(undefined)
    let outcome: RemoteOutcome<BotDetailDto>
    try {
      outcome = await action()
    } catch (error: unknown) {
      outcome = { ok: false, error: { code: 'load-failed', message: error instanceof Error ? error.message : String(error) } }
    }
    if (!mountedRef.current) return undefined
    setHomeBusy(false)
    if (outcome.ok) {
      setDetail(outcome.value)
      syncDrafts(outcome.value)
      onChanged?.()
    } else if (scope === 'home') {
      setHomeError(codeOf(outcome.error))
    } else {
      setDangerError(codeOf(outcome.error))
    }
    return outcome
  }

  const ensureHome = (): void => {
    void runHomeAction(onEnsureHome === undefined ? undefined : () => onEnsureHome(botId), 'home')
  }
  const restore = (): void => {
    if (detail === undefined) return
    void runHomeAction(
      onRestore === undefined ? undefined : () => onRestore({ requestId: newRequestId(), botId, expectedRev: detail.rev }),
      'danger',
    )
  }
  const confirmArchive = async (): Promise<void> => {
    if (detail === undefined) return
    const outcome = await runHomeAction(
      onArchive === undefined ? undefined : () => onArchive({ requestId: newRequestId(), botId, expectedRev: detail.rev }),
      'danger',
    )
    if (outcome?.ok === true) setArchiveConfirmOpen(false)
  }

  // ------------------------------------------------ render helpers

  const dialogTitle = t('bots.settings.title')
  const inline = mode === 'inline'
  const busy = pending !== null || homeBusy

  const screenLabel = screen === 'root'
    ? dialogTitle
    : t(PAGE_TITLE_KEYS[screen])

  const subhead = screen !== 'root'
    ? (
        <div className={css.settingsSubhead}>
          <button
            type="button"
            className={css.iconBtn}
            data-settings-back=""
            aria-label={t('bots.settings.backToSettings')}
            title={t('bots.settings.backToSettings')}
            onClick={goRoot}
          >
            <IconChevronLeftOutlineRegular size={16} />
          </button>
          <h2 className={css.settingsSubheadTitle} data-settings-page-title="">{screenLabel}</h2>
        </div>
      )
    : null

  const problemBlock = problem !== undefined
    ? (
        <p
          className={problem.kind === 'conflict' ? css.settingsBanner : css.settingsError}
          role={problem.kind === 'conflict' ? 'status' : 'alert'}
          data-bot-action-error={problem.code}
          data-settings-problem={problem.scope}
        >
          {problemMessage(problem, t)}
        </p>
      )
    : null

  const renderRoot = (bot: BotDetailDto) => {
    const sharesCount = bot.sharesCount
    const memoryCount = bot.memoryTopicCount
    const whoCanAskCount = bot.whoCanAsk?.length ?? bot.whoCanAskCount ?? 0
    const skillsCount = bot.skills?.length ?? bot.skillsCount ?? 0
    const nameErrorText = nameError === undefined ? undefined : problemMessage(nameError, t)
    return (
      <>
        <div className={css.settingsTopCard} data-bot-settings-top="">
          <BotAvatar detail={bot} />
          <div className={css.settingsTopMain}>
            {editingName ? (
              <input
                ref={nameInputRef}
                id={nameInputId}
                className={css.settingsNameInput}
                data-bot-name-input=""
                data-bot-name-field=""
                aria-label={t('bots.settings.name')}
                aria-invalid={nameError !== undefined ? true : undefined}
                type="text"
                value={nameDraft}
                disabled={busy}
                autoComplete="off"
                onChange={(event) => {
                  setNameDraft(event.target.value)
                  if (nameError !== undefined) setNameError(undefined)
                }}
                onBlur={() => { void commitName() }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    event.stopPropagation()
                    void commitName()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    event.stopPropagation()
                    cancelNameEdit()
                  }
                }}
              />
            ) : (
              <button
                ref={nameButtonRef}
                type="button"
                className={css.settingsNameBtn}
                data-bot-name-input=""
                data-bot-name-btn=""
                data-modal-autofocus
                aria-label={t('bots.settings.rename', { name: bot.name })}
                disabled={busy}
                onClick={startNameEdit}
              >
                {bot.name}
              </button>
            )}
            {nameErrorText !== undefined && (
              <p className={css.settingsTopHint} role="alert" data-bot-name-error={nameError?.code ?? 'error'}>
                {nameErrorText}
              </p>
            )}
          </div>
          <Tooltip label={t('bots.settings.shareUnavailable')} side="bottom" portal>
            <span className={css.settingsShareWrap}>
              <button
                type="button"
                className={css.iconBtn}
                data-settings-gap="share"
                aria-label={t('bots.settings.share')}
                title={t('bots.settings.shareUnavailable')}
                disabled
              >
                <IconShareOutlineRegular size={16} />
              </button>
            </span>
          </Tooltip>
        </div>

        <SettingsGroup title={t('bots.settings.group.agent')}>
          <SettingsRow
            icon={<IconAgentPresetOutlineRegular size={16} />}
            title={t('bots.settings.row.agent')}
            value={agentModelLabel(bot, t)}
            page="agent"
            onOpen={() => { openPage('agent') }}
          />
          <SettingsRow
            icon={<IconShieldOutlineRegular size={16} />}
            title={t('bots.settings.row.permissions')}
            value={permissionModeLabel(bot.permissionMode, t) ?? t('bots.settings.default')}
            page="permissions"
            onOpen={() => { openPage('permissions') }}
          />
          <SettingsRow
            icon={bot.hostId === undefined || bot.hostId === 'local'
              ? <IconWindowOutlineRegular size={16} />
              : <IconGlobeOutlineRegular size={16} />}
            title={t('bots.settings.row.computer')}
            value={computerLabel(bot.hostId, t)}
            page="computer"
            onOpen={() => { openPage('computer') }}
          />
          <SettingsRow
            icon={<IconPlayOutlineRegular size={16} />}
            title={t('bots.settings.row.active')}
            end={(
              <span data-bot-paused-switch="">
                <Switch
                  checked={bot.paused !== true}
                  onChange={(next) => { void togglePaused(!next) }}
                  disabled={busy}
                  label={t('bots.settings.row.active')}
                />
              </span>
            )}
          />
        </SettingsGroup>

        <SettingsGroup title={t('bots.settings.group.project')}>
          <SettingsRow
            icon={<IconFolderOpenRegular size={16} />}
            title={t('bots.settings.row.project')}
            detail={t('bots.settings.projectGap')}
            gap="project"
            wrapEnd
            end={(
              <select className={css.settingsSelect} aria-label={t('bots.settings.row.project')} disabled>
                <option value="standalone">{t('bots.settings.standalone')}</option>
              </select>
            )}
          />
        </SettingsGroup>

        <SettingsGroup title={t('bots.settings.group.schedule')}>
          <SettingsRow
            icon={<IconAlarmClockOutlineRegular size={16} />}
            title={t('bots.settings.row.tidyUp')}
            detail={t('bots.settings.tidyUpGap')}
            value={t('bots.settings.tidyUpValue')}
            gap="tidyUp"
            end={<Switch checked={false} onChange={() => {}} disabled label={t('bots.settings.row.tidyUp')} />}
          />
          <SettingsRow
            icon={<IconClockOutlineRegular size={16} />}
            title={t('bots.settings.row.itemsStale')}
            gap="itemsStale"
            wrapEnd
            end={(
              <select className={css.settingsSelect} aria-label={t('bots.settings.row.itemsStale')} disabled>
                <option value="5">{t('bots.settings.itemsStaleValue')}</option>
              </select>
            )}
          />
        </SettingsGroup>

        <SettingsGroup title={t('bots.settings.group.soulAndMemory')}>
          <SettingsRow
            icon={<IconSparkleRegular size={16} />}
            title={t('bots.settings.row.soul')}
            page="soul"
            onOpen={() => { openPage('soul') }}
          />
          <SettingsRow
            icon={<IconDatabaseOutlineRegular size={16} />}
            title={t('bots.settings.row.memory')}
            value={memoryCount === undefined
              ? undefined
              : memoryCount === 0
                ? t('bots.settings.memoryEmpty')
                : t('bots.settings.memoryCount', { count: memoryCount })}
            page="memory"
            onOpen={() => { openPage('memory') }}
          />
        </SettingsGroup>

        <SettingsGroup title={t('bots.settings.group.access')}>
          <SettingsRow
            icon={<IconLinkOutlineRegular size={16} />}
            title={t('bots.settings.row.connectors')}
            detail={t('bots.settings.connectorsGap')}
            value={t('bots.settings.connectorsOff')}
            gap="connectors"
          />
          <SettingsRow
            icon={<IconUsersOutlineRegular size={16} />}
            title={t('bots.settings.row.whoCanAsk')}
            value={whoCanAskCount > 0
              ? t('bots.settings.whoCanAskCount', { count: whoCanAskCount })
              : t('bots.settings.whoCanAskOwnerOnly')}
            page="who-can-ask"
            onOpen={() => { openPage('who-can-ask') }}
          />
          <SettingsRow
            icon={<IconSlidersTwoOutlineRegular size={16} />}
            title={t('bots.settings.row.tools')}
            detail={t('bots.settings.toolsGap')}
            value={t('bots.settings.toolsOff')}
            gap="tools"
          />
          <SettingsRow
            icon={<IconSkillOutlineRegular size={16} />}
            title={t('bots.settings.row.skills')}
            value={t('bots.settings.skillsCount', { count: skillsCount })}
            page="skills"
            onOpen={() => { openPage('skills') }}
          />
        </SettingsGroup>

        <SettingsGroup title={t('bots.settings.group.sharing')}>
          <SettingsRow
            icon={<IconShareOutlineRegular size={16} />}
            title={t('bots.settings.row.share')}
            detail={t('bots.settings.shareGap')}
            value={sharesCount !== undefined && sharesCount > 0
              ? t('bots.settings.shareOn', { count: sharesCount })
              : t('bots.settings.shareOff')}
            gap="sharing"
            end={(
              <button type="button" className={css.button} disabled>
                {t('bots.settings.share')}…
              </button>
            )}
          />
        </SettingsGroup>

        <SettingsGroup title={t('bots.settings.group.notifications')}>
          <SettingsRow
            icon={<IconSpeakerOutlineRegular size={16} />}
            title={t('bots.settings.row.mute')}
            detail={t('bots.settings.muteDesc')}
            gap="notifications"
            end={<Switch checked={false} onChange={() => {}} disabled label={t('bots.settings.row.mute')} />}
          />
          <SettingsRow
            icon={<IconQuestionOutlineRegular size={16} />}
            title={t('bots.settings.row.needsPermission')}
            detail={t('bots.settings.needsPermissionDesc')}
            gap="notifications"
            end={<Switch checked={false} onChange={() => {}} disabled label={t('bots.settings.row.needsPermission')} />}
          />
          <SettingsRow
            icon={<IconCheckCircleOutlineRegular size={16} />}
            title={t('bots.settings.row.taskComplete')}
            detail={t('bots.settings.taskCompleteDesc')}
            gap="notifications"
            end={<Switch checked={false} onChange={() => {}} disabled label={t('bots.settings.row.taskComplete')} />}
          />
          <SettingsRow
            icon={<IconWarningTriangleOutlineRegular size={16} />}
            title={t('bots.settings.row.couldNotFinish')}
            detail={t('bots.settings.couldNotFinishDesc')}
            gap="notifications"
            end={<Switch checked={false} onChange={() => {}} disabled label={t('bots.settings.row.couldNotFinish')} />}
          />
        </SettingsGroup>

        <SettingsGroup title={t('bots.settings.group.danger')} tone="danger">
          {bot.archivedAt !== undefined ? (
            <SettingsRow
              icon={<IconUnarchiveOutlineRegular size={16} />}
              title={t('bots.settings.restore')}
              detail={t('bots.settings.archivedHint')}
              actionAttr="data-bot-restore"
              onOpen={onRestore === undefined || busy ? undefined : restore}
              end={onRestore === undefined || busy
                ? <span className={css.buttonDisabled}>{t('bots.settings.restore')}</span>
                : undefined}
            />
          ) : onArchive !== undefined ? (
            <SettingsRow
              icon={<IconArchiveOutlineRegular size={16} />}
              title={t('bots.settings.archive')}
              detail={t('bots.settings.archiveConfirmDesc')}
              actionAttr="data-bot-archive"
              tone="danger"
              onOpen={() => { setDangerError(undefined); setArchiveConfirmOpen(true) }}
            />
          ) : null}
          <SettingsRow
            icon={<IconTrashOutlineRegular size={16} />}
            title={t('bots.settings.delete')}
            detail={t('bots.settings.deleteGap')}
            gap="delete"
          />
          {dangerError !== undefined && (
            <p className={css.settingsError} role="alert" data-bot-home-error={dangerError}>
              {saveErrorMessage(dangerError, t)}
            </p>
          )}
        </SettingsGroup>
      </>
    )
  }

  const renderAgent = (bot: BotDetailDto) => {
    const preset = bot.agentPreset ?? bot.agent
    const launchOptions = bot.launch?.options
    const launchOptionEntries = launchOptions === undefined ? [] : Object.entries(launchOptions)
    const hasAgent = bot.agentPreset !== undefined || bot.agent !== undefined || bot.model !== undefined || bot.launch !== undefined
    const modelErrorText = modelError === undefined ? undefined : problemMessage(modelError, t)
    const showModel = bot.model !== undefined || bot.launch !== undefined || bot.agentPreset !== undefined || bot.agent !== undefined
    return (
      <>
        <SettingsGroup>
          {preset !== undefined ? (
            <div className={css.settingsBodyLabel} data-settings-readonly="agentPreset">
              {t('bots.settings.agentPreset')}
              <span className={css.settingsValue} data-settings-value="" title={preset}>{preset}</span>
              <span className={css.settingsRowDetail} data-agent-preset-hint="">{t('bots.settings.agentPresetLocked')}</span>
            </div>
          ) : null}
          {!hasAgent && (
            <p className={css.settingsEmpty} data-settings-empty="agent">{t('bots.settings.agentDefaultHint')}</p>
          )}
          {showModel && (
            <div className={`${css.settingsPadding} ${css.settingsModelField}`} data-settings-readonly="model">
              <label className={css.fieldLabel} htmlFor={modelInputId}>{t('bots.settings.model')}</label>
              <div className={css.settingsInlineRow}>
                <input
                  ref={modelInputRef}
                  id={modelInputId}
                  className={css.input}
                  data-bot-model-input=""
                  type="text"
                  value={modelDraft}
                  placeholder={t('bots.settings.modelPlaceholder')}
                  aria-label={t('bots.settings.model')}
                  aria-invalid={modelError !== undefined ? true : undefined}
                  disabled={busy}
                  autoComplete="off"
                  onChange={(event) => {
                    setModelDraft(event.target.value)
                    setModelSaved(false)
                    if (modelError !== undefined) setModelError(undefined)
                  }}
                  onBlur={() => { void commitModel() }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      void commitModel()
                    }
                  }}
                />
                <button
                  type="button"
                  className={`${css.button} ${css.buttonPrimary}`}
                  data-bot-model-save=""
                  disabled={busy}
                  onClick={() => { void commitModel() }}
                >
                  {pending === 'model' ? t('bots.settings.saving') : t('bots.settings.save')}
                </button>
              </div>
              {modelErrorText !== undefined && (
                <p className={css.dialogError} role="alert" data-bot-save-error={modelError?.code ?? 'error'}>
                  {modelErrorText}
                </p>
              )}
              {modelSaved && modelError === undefined && (
                <p className={css.settingsSuccess} role="status" data-bot-model-status="">
                  {t('bots.settings.saved')}
                </p>
              )}
            </div>
          )}
          {launchOptionEntries.length > 0 && (
            <div data-settings-readonly="launchOptions">
              <span className={css.settingsBodyLabel}>{t('bots.settings.launchOptions')}</span>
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
        </SettingsGroup>
      </>
    )
  }

  const renderPermissions = (bot: BotDetailDto) => {
    const mode = permissionModeLabel(bot.permissionMode, t)
    return (
      <>
        <SettingsGroup>
          <div className={css.settingsPadding} data-settings-readonly="permissionMode" data-settings-gap="permissionMode">
            <span className={css.fieldLabel}>{t('bots.settings.permissionMode')}</span>
            <span className={css.settingsValue} data-settings-value="" title={bot.permissionMode}>
              {mode ?? t('bots.settings.permissionUnset')}
            </span>
            <p className={css.settingsNotice} data-settings-gap-note="permissionMode">{t('bots.settings.permissionGap')}</p>
          </div>
        </SettingsGroup>
        <SettingsGroup>
          <p className={css.settingsBodyText}>{t('bots.settings.permissionHint')}</p>
        </SettingsGroup>
      </>
    )
  }

  const renderComputer = (bot: BotDetailDto) => {
    const channel = [bot.channelName, bot.channelId]
      .filter((part): part is string => part !== undefined && part !== '')
      .join(' · ')
    return (
      <>
        <SettingsGroup foot={t('bots.settings.computerFoot')}>
          <SettingsRow
            icon={<IconWindowOutlineRegular size={16} />}
            title={t('bots.settings.hostId')}
            value={computerLabel(bot.hostId, t)}
            valueTitle={bot.hostId}
          />
          {bot.homeDir !== undefined && (
            <SettingsRow
              icon={<IconFolderOpenRegular size={16} />}
              title={t('bots.settings.homeDir')}
              detail={bot.homeDir}
              end={(
                <button
                  type="button"
                  className={`${css.iconBtn} ${css.iconBtnStrong}`}
                  data-bot-copy-home-dir=""
                  aria-label={t('bots.settings.copyPath')}
                  title={t('bots.settings.copyPath')}
                  onClick={() => { void copyHomeDir() }}
                >
                  <IconCopyOutlineRegular size={16} />
                </button>
              )}
            />
          )}
          {copied && (
            <p className={css.settingsSuccess} role="status" data-bot-copy-status="">
              {t('bots.settings.copied')}
            </p>
          )}
          {bot.folder !== undefined && (
            <SettingsRow
              icon={<IconTerminalOutlineRegular size={16} />}
              title={t('bots.settings.folder')}
              value={bot.folder}
            />
          )}
        </SettingsGroup>

        <SettingsGroup title={t('bots.settings.homeSession')}>
          <div className={css.settingsPadding} data-settings-readonly="homeSession">
            {bot.homeSessionId !== undefined ? (
              <span className={css.settingsValue} data-settings-value="" data-home-session-id={bot.homeSessionId}>
                {bot.homeSessionId}
              </span>
            ) : (
              <span className={css.settingsEmpty} data-bot-home-missing="">{t('bots.settings.homeMissing')}</span>
            )}
            {bot.homeSessionState !== undefined && (
              <span className={css.settingsRowDetail} data-home-session-state={bot.homeSessionState}>
                {t('bots.settings.homeSessionStateValue', { state: bot.homeSessionState })}
              </span>
            )}
          </div>
          <div className={css.settingsActionsRow}>
            <button
              type="button"
              className={`${css.button} ${css.buttonPrimary}`}
              data-bot-open-home=""
              disabled={bot.homeSessionId === undefined || onOpenSession === undefined}
              onClick={() => { if (bot.homeSessionId !== undefined) onOpenSession?.(bot.homeSessionId) }}
            >
              {t('bots.settings.openHome')}
            </button>
            <button
              type="button"
              className={css.button}
              data-bot-ensure-home=""
              disabled={homeBusy || busy || onEnsureHome === undefined}
              onClick={ensureHome}
            >
              {bot.homeSessionId === undefined ? t('bots.settings.createHome') : t('bots.settings.repairHome')}
            </button>
          </div>
          {homeError !== undefined && (
            <p className={css.dialogError} role="alert" data-bot-home-error={homeError}>
              {saveErrorMessage(homeError, t)}
            </p>
          )}
        </SettingsGroup>

        {bot.legacyHomeSessionId !== undefined && (
          <SettingsGroup title={t('bots.settings.legacyHomeSession')}>
            <div className={css.settingsPadding} data-settings-readonly="legacyHomeSession">
              <span className={css.settingsValue} data-settings-value="" data-legacy-home-session-id={bot.legacyHomeSessionId}>
                {bot.legacyHomeSessionId}
              </span>
              <span className={css.settingsRowDetail}>{t('bots.settings.legacyHomeReadOnly')}</span>
              {onOpenSession !== undefined && (
                <div className={css.settingsActionsRow}>
                  <button
                    type="button"
                    className={css.button}
                    data-bot-open-legacy-home=""
                    onClick={() => { onOpenSession(bot.legacyHomeSessionId as string) }}
                  >
                    {t('bots.settings.openLegacyHome')}
                  </button>
                </div>
              )}
            </div>
          </SettingsGroup>
        )}

        {(channel !== '' || bot.matterMemberId !== undefined) && (
          <SettingsGroup title={t('bots.settings.channel')} foot={t('bots.settings.matterNote')}>
            {channel !== '' && (
              <SettingsRow
                icon={<IconLinkOutlineRegular size={16} />}
                title={t('bots.settings.channel')}
                value={channel}
                valueTitle={channel}
              />
            )}
            {bot.matterMemberId !== undefined && (
              <SettingsRow
                icon={<IconUsersOutlineRegular size={16} />}
                title={t('bots.settings.matterMemberId')}
                value={bot.matterMemberId}
                valueTitle={bot.matterMemberId}
              />
            )}
          </SettingsGroup>
        )}
      </>
    )
  }

  const renderSoul = (bot: BotDetailDto) => {
    const preview = bot.soulPreview === undefined ? undefined : truncateSoulPreview(bot.soulPreview)
    const blocks = parseSoulPreview(preview)
    return (
      <>
        <SettingsGroup>
          {blocks !== undefined ? (
            <div className={css.soulPreview} data-bot-soul-preview="" title={bot.soulPreview}>
              {blocks.map((block, index) => <SoulBlockView key={`${block.kind}:${index}`} block={block} />)}
            </div>
          ) : (
            <p className={css.settingsEmpty} data-settings-empty="soul">{t('bots.settings.soulEmpty')}</p>
          )}
        </SettingsGroup>
        <p className={css.settingsNotice} data-settings-gap-note="soulEdit" data-settings-gap="soulEdit">
          {t('bots.settings.soulEditGap')}
        </p>
      </>
    )
  }

  const renderMemory = (bot: BotDetailDto) => {
    const count = bot.memoryTopicCount
    return (
      <>
        <SettingsGroup>
          {count !== undefined && count > 0 ? (
            <div className={css.settingsPadding}>
              <span className={css.settingsMemoryCount} data-settings-memory-count={count}>
                {t('bots.settings.memoryCount', { count })}
              </span>
            </div>
          ) : (
            <p className={css.settingsEmpty} data-settings-empty="memory">{t('bots.settings.memoryEmpty')}</p>
          )}
        </SettingsGroup>
        <p className={css.settingsNotice} data-settings-gap-note="memoryFiles" data-settings-gap="memoryFiles">
          {t('bots.settings.memoryFilesGap')}
        </p>
      </>
    )
  }

  const renderWhoCanAsk = (bot: BotDetailDto) => {
    const entries = bot.whoCanAsk ?? []
    return (
      <>
        <SettingsGroup>
          {entries.length > 0 ? (
            <ul className={css.detailList}>
              {entries.map((entry, index) => {
                const meta = [entry.kind, entry.source]
                  .filter((part): part is string => part !== undefined && part !== '')
                  .join(' · ')
                return (
                  <li key={`${entry.kind}:${entry.name}:${index}`} data-who-can-ask={entry.kind} className={css.detailListItem}>
                    <span className={css.detailListName}>{truncateText(entry.name, 120) ?? entry.name}</span>
                    <span className={css.detailListMeta}>{meta}</span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className={css.settingsEmpty} data-settings-empty="who-can-ask">{t('bots.settings.whoCanAskEmpty')}</p>
          )}
        </SettingsGroup>
        <p className={css.settingsNotice} data-settings-gap-note="whoCanAskEdit" data-settings-gap="whoCanAskEdit">
          {t('bots.settings.whoCanAskEditGap')}
        </p>
      </>
    )
  }

  const renderSkills = (bot: BotDetailDto) => {
    const skills = bot.skills ?? []
    return (
      <>
        <SettingsGroup>
          {skills.length > 0 ? (
            <ul className={css.detailList}>
              {skills.map((skill, index) => (
                <li key={`${skill.name}:${index}`} data-skill={skill.name} className={css.detailListItem}>
                  <span className={css.detailListName}>{truncateText(skill.name, 120) ?? skill.name}</span>
                  <span className={css.detailListMeta}>{truncateText(skill.source, 120) ?? skill.source}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={css.settingsEmpty} data-settings-empty="skills">{t('bots.settings.skillsEmpty')}</p>
          )}
        </SettingsGroup>
        <p className={css.settingsNotice} data-settings-gap-note="skillsEdit" data-settings-gap="skillsEdit">
          {t('bots.settings.skillsEditGap')}
        </p>
      </>
    )
  }

  const renderScreen = (bot: BotDetailDto) => {
    if (!isSettingsPage(screen)) return renderRoot(bot)
    switch (screen) {
      case 'agent':
        return renderAgent(bot)
      case 'permissions':
        return renderPermissions(bot)
      case 'computer':
        return renderComputer(bot)
      case 'soul':
        return renderSoul(bot)
      case 'memory':
        return renderMemory(bot)
      case 'who-can-ask':
        return renderWhoCanAsk(bot)
      case 'skills':
        return renderSkills(bot)
    }
  }

  const head = (
    <div className={css.drawerHead}>
      <h2 id={titleId} className={css.dialogTitle} data-bot-detail-title="">{detail?.name ?? dialogTitle}</h2>
      <button
        type="button"
        className={css.iconBtn}
        data-bot-detail-close=""
        aria-label={t('bots.drawer.close')}
        disabled={busy}
        onClick={close}
      >
        <IconCloseOutlineRegular size={14} />
      </button>
    </div>
  )

  const archiveDialog = archiveConfirmOpen && detail !== undefined && onArchive !== undefined
    ? (
        <Modal
          open
          onClose={() => { if (!homeBusy) setArchiveConfirmOpen(false) }}
          title={t('bots.settings.archiveTitle')}
          closeLabel={t('bots.settings.archiveCancel')}
          description={t('bots.settings.archiveConfirmDesc')}
          tone="warning"
          className={css.confirmDialog}
          footer={(
            <>
              <button
                type="button"
                className={css.button}
                data-bot-archive-cancel=""
                disabled={homeBusy}
                onClick={() => { setArchiveConfirmOpen(false) }}
              >
                {t('bots.settings.archiveCancel')}
              </button>
              <button
                type="button"
                className={`${css.button} ${css.buttonDangerFilled}`}
                data-bot-archive-confirm=""
                disabled={homeBusy}
                onClick={() => { void confirmArchive() }}
              >
                {t('bots.settings.archiveConfirm')}
              </button>
            </>
          )}
        >
          {null}
        </Modal>
      )
    : null

  const body = (
    <>
      {!inline && head}
      {archiveDialog}
      {loading && detail === undefined ? (
        <div className={css.state} role="status" data-bot-state="loading">
          <span className={css.spinner} aria-hidden="true" />
          <span>{t('bots.settings.loading')}</span>
        </div>
      ) : loadError !== undefined && detail === undefined ? (
        <div className={[css.state, css.stateError].filter(Boolean).join(' ')} role="alert" data-bot-state="error">
          <IconWarningOutlineRegular size={14} />
          <span className={css.stateText}>
            {loadError === 'bots/not-found'
              ? t('bots.settings.notFound')
              : loadError === 'bots/forbidden'
                ? t('bots.settings.loadForbidden')
                : loadError === 'bots/not-ready'
                  ? t('bots.settings.notReady')
                  : t('bots.settings.error')}
            <span className={css.stateCode}> {loadError}</span>
          </span>
          <button type="button" className={css.retry} data-bot-retry="" onClick={retryLoad}>
            <IconRefreshOutlineRegular size={12} /> {t('bots.retry')}
          </button>
        </div>
      ) : detail !== undefined ? (
        <div
          ref={screenRef}
          className={css.settingsScreen}
          role="region"
          tabIndex={-1}
          aria-label={screenLabel}
          data-bot-state="ready"
          data-settings-screen={screen}
          onKeyDown={(event) => {
            if (inline && event.key === 'Escape' && screen !== 'root' && !event.defaultPrevented) {
              event.preventDefault()
              goRoot()
            }
          }}
        >
          {subhead}
          {problemBlock}
          {renderScreen(detail)}
        </div>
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
