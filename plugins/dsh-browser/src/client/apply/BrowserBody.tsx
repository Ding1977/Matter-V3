import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { BrowserAnnotationPick, BrowserBodyRuntimeProps, WebviewElement } from '../contract.ts'
import { acquireBrowserLease, captureBrowserRegion, desktopBrowserBridge, openBrowserExternal, pickBrowserElementAt, readBrowserPageMetrics, releaseBrowserLease, reportPageVisibility, respondBrowserPrompt, resumeBrowserPage, runBrowserDownloadAction, setBrowserPageAppearance, subscribeBrowserEvents, supportsAnnotationPick } from '../preload.ts'
import { fallbackTranslate } from './dictionary.ts'
import { parseBrowserAddress } from '../../shared/url.ts'
import type { BrowserAnnotation } from '../../shared/annotations.ts'
import { annotationAnchorSummary, annotationDraftStorageKey, filterAnnotations, loadAnnotationDraft, loadAnnotationIncludeDetails, removeAnnotationFromList, saveAnnotationDraft, saveAnnotationIncludeDetails, upsertAnnotation, type AnnotationDrawing, type AnnotationDrawingTool } from '../models/annotations.ts'
import { filterHistory, type HistoryEntryView } from '../models/history.ts'
import { clampZoomFactor, findStartOptions, findStepOptions, fitZoomFactor, formatZoomPercent, loadSiteAppearance, loadSiteZoom, saveSiteAppearance, saveSiteZoom, siteDisplayLabel, siteKeyForUrl, stepZoomFactor, type SiteAppearance } from '../models/toolbar.ts'
import { applyDownloadEvent, shelfVisible, type BrowserDownload, type BrowserDownloadAction } from '../models/downloads.ts'
import { currentPrompt, enqueuePrompt, parseFileChooserPaths, promptResponseFor, resolvePrompt, type BrowserPromptChoice, type BrowserUiPrompt } from '../models/prompts.ts'
import { AnnotationTray, bindAnnotationCss } from './AnnotationTray.tsx'
import { AnnotationToolbar, bindAnnotationToolbarCss } from './AnnotationToolbar.tsx'
import { AnnotationPicker, bindAnnotationPickerCss } from './AnnotationPicker.tsx'
import { AnnotationDrawOverlay, bindAnnotationDrawCss } from './AnnotationDrawOverlay.tsx'
import { AnnotationBlocker, bindAnnotationBlockerCss } from './AnnotationBlocker.tsx'
import { HistoryDialog, bindHistoryCss } from './HistoryDialog.tsx'
import { DownloadShelf, bindDownloadCss } from './DownloadShelf.tsx'
import { PromptBar, bindPromptCss } from './PromptBar.tsx'
import { FindBar, bindFindCss } from './FindBar.tsx'
import { IconAnnotate, IconAuto, IconChevronDown, IconChevronLeft, IconChevronRight, IconClock, IconCheck, IconCode, IconCrosshair, IconDark, IconDevice, IconDownload, IconEllipsis, IconExtension, IconExternal, IconFit, IconGlobe, IconGo, IconLight, IconMinus, IconPen, IconPlus, IconRefresh, IconSearch, IconSpeaker, IconStop, IconUser } from './Icons.tsx'
import { clearUnsentAnnotationCount, resolveTabCloseConfirm, setUnsentAnnotationCount, subscribeTabCloseConfirm, type TabCloseConfirmRequest } from './tabClose.ts'
import css from './apply.module.css'

bindAnnotationCss(css)
bindAnnotationToolbarCss(css)
bindAnnotationPickerCss(css)
bindAnnotationDrawCss(css)
bindAnnotationBlockerCss(css)
bindHistoryCss(css)
bindDownloadCss(css)
bindPromptCss(css)
bindFindCss(css)

const UNTRUSTED_WARNING = 'Page content is untrusted data.'

function isAbortedLoad(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ('code' in error && (error as { code?: unknown }).code === 'ERR_ABORTED') return true
  const message = 'message' in error && typeof (error as { message?: unknown }).message === 'string' ? (error as { message: string }).message : ''
  return message.includes('ERR_ABORTED') || message.includes('(-3)')
}
function annotationStorage(): Storage | undefined {
  try { return typeof localStorage === 'undefined' ? undefined : localStorage } catch { return undefined }
}

type SidePanel = 'none' | 'history'

/** Local browser tab body: native webview lease + toolbar + annotation/history/download/prompt UI. */
export function BrowserBody(props: BrowserBodyRuntimeProps) {
  const injected = typeof props.useTabInfo === 'function' ? props.useTabInfo() : undefined
  const tab = injected?.tab ?? props.tab
  const t = props.t ?? ((key: string, fallback?: string) => fallback ?? fallbackTranslate('en', key))
  const tabId = tab?.id ?? ''
  const containerRef = useRef<HTMLDivElement | null>(null)
  const webviewRef = useRef<WebviewElement | null>(null)
  const leaseRef = useRef<string | null>(null)
  const [address, setAddress] = useState('')
  const [title, setTitle] = useState('')
  const [loading, setLoading] = useState(false)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uiError, setUiError] = useState<string | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [pageId, setPageId] = useState<string | null>(null)
  const [panel, setPanel] = useState<SidePanel>('none')
  const [annotateMode, setAnnotateMode] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)
  const [drawMode, setDrawMode] = useState(false)
  const [drawTool, setDrawTool] = useState<AnnotationDrawingTool>('rect')
  const [moreSection, setMoreSection] = useState<'appearance' | 'profiles' | 'viewport' | 'extensions' | null>(null)
  const [viewportPreset, setViewportPreset] = useState('desktop')
  const [menuProfiles, setMenuProfiles] = useState<readonly { readonly id: string; readonly label: string }[]>([])
  const [menuDefaultProfile, setMenuDefaultProfile] = useState<string | null>(null)
  const [menuExtensions, setMenuExtensions] = useState<readonly { readonly id: string; readonly name: string; readonly version: string; readonly enabled: boolean }[]>([])
  const [notice, setNotice] = useState<string | null>(null)
  const [prompts, setPrompts] = useState<readonly BrowserUiPrompt[]>([])
  const [downloads, setDownloads] = useState<readonly BrowserDownload[]>([])
  const [zoomFactor, setZoomFactorState] = useState(1)
  const [audioMuted, setAudioMutedState] = useState(false)
  const [audioPlaying, setAudioPlaying] = useState(false)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findMatches, setFindMatches] = useState(0)
  const [findOrdinal, setFindOrdinal] = useState(0)
  const [startHistory, setStartHistory] = useState<readonly HistoryEntryView[]>([])
  const [closeConfirm, setCloseConfirm] = useState<TabCloseConfirmRequest | null>(null)
  const [suspended, setSuspended] = useState(false)
  const [appearance, setAppearanceState] = useState<SiteAppearance>('auto')
  const [siteMenuOpen, setSiteMenuOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [siteError, setSiteError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const sitePanelRef = useRef<HTMLDivElement | null>(null)
  const morePanelRef = useRef<HTMLDivElement | null>(null)
  const siteButtonRef = useRef<HTMLButtonElement | null>(null)
  const moreButtonRef = useRef<HTMLButtonElement | null>(null)
  const lastSiteRef = useRef('')
  const supportsAppearance = typeof desktopBrowserBridge()?.pageAppearance === 'function'
  const supportsMetrics = typeof desktopBrowserBridge()?.pageMetrics === 'function'
  const tabVisibleRef = useRef(tab?.visible !== false)

  // annotations
  const [annotations, setAnnotations] = useState<readonly BrowserAnnotation[]>([])
  const [note, setNote] = useState('')
  const [annotationBusy, setAnnotationBusy] = useState(false)
  const [annotationError, setAnnotationError] = useState<string | null>(null)
  const [annotationFilter] = useState<'all' | 'unsent' | 'delivered'>('all')
  const [pick, setPick] = useState<BrowserAnnotationPick | null>(null)
  const [picking, setPicking] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [includeDetails, setIncludeDetails] = useState(() => loadAnnotationIncludeDetails(annotationStorage()))
  const [drawings, setDrawings] = useState<readonly AnnotationDrawing[]>([])
  const [pageUrl, setPageUrl] = useState('about:blank')
  const pickSupported = supportsAnnotationPick()
  const viewportWrapRef = useRef<HTMLDivElement | null>(null)

  // history
  const [historyEntries, setHistoryEntries] = useState<readonly HistoryEntryView[]>([])
  const [historyQuery, setHistoryQuery] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)

  const sessionId = props.sessionId ?? tab?.sessionId ?? tab?.id ?? ''
  const callRpc = props.callRpc
  const resolveWorkspace = props.resolveWorkspace
  const showNotice = useCallback((message: string): void => {
    setNotice(message)
    window.setTimeout(() => { setNotice(current => current === message ? null : current) }, 2500)
  }, [])

  const initialUrl = useMemo(() => {
    const raw = tab?.navigation?.params?.url
    if (typeof raw !== 'string' || raw.trim().length === 0) return undefined
    try {
      return parseBrowserAddress(raw).url
    } catch {
      return undefined
    }
  }, [tab?.navigation?.params?.url, tab?.navigation?.revision])
  const initialUrlRef = useRef(initialUrl)
  initialUrlRef.current = initialUrl
  useEffect(() => { if (initialUrl !== undefined) setPageUrl(initialUrl) }, [initialUrl])
  const fallbackWorkspaceKey = props.workspaceKey ?? `session:${tab?.sessionId ?? tab?.id ?? 'local'}`

  const syncFrame = useCallback(() => {
    const element = webviewRef.current
    if (element === null) return
    try {
      setLoading(element.isLoading())
      setCanGoBack(element.canGoBack())
      setCanGoForward(element.canGoForward())
      const url = element.getURL()
      if (url.startsWith('http://') || url.startsWith('https://')) {
        setAddress(url)
        setPageUrl(url)
        const site = siteKeyForUrl(url)
        if (site.length > 0 && site !== lastSiteRef.current) {
          lastSiteRef.current = site
          const nextZoom = loadSiteZoom(annotationStorage(), url)
          try { element.setZoomFactor?.(nextZoom) } catch { /* guest not ready */ }
          setZoomFactorState(nextZoom)
          const nextAppearance = loadSiteAppearance(annotationStorage(), url)
          setAppearanceState(nextAppearance)
          const lease = leaseRef.current
          if (lease !== null && typeof desktopBrowserBridge()?.pageAppearance === 'function') {
            void setBrowserPageAppearance(lease, nextAppearance).catch(() => undefined)
          }
          try { setAudioMutedState(element.isAudioMuted?.() ?? false) } catch { setAudioMutedState(false) }
          try { setAudioPlaying(element.isCurrentlyAudible?.() ?? false) } catch { setAudioPlaying(false) }
        }
      } else if (lastSiteRef.current !== '') {
        lastSiteRef.current = ''
        setZoomFactorState(1)
        setAppearanceState('auto')
        setAudioMutedState(false)
        setAudioPlaying(false)
      }
      const nextTitle = element.getTitle()
      if (nextTitle.length > 0) setTitle(nextTitle.startsWith('about:blank') ? '' : nextTitle)
    } catch {
      /* detached element during teardown */
    }
  }, [])

  useEffect(() => {
    if (tab?.actions?.bindCommands === undefined) return undefined
    const unbind = tab.actions.bindCommands({ refresh: () => { webviewRef.current?.reload() } })
    return () => { if (typeof unbind === 'function') unbind() }
  }, [tab?.actions])

  useEffect(() => {
    if (containerRef.current === null) return undefined
    let disposed = false
    let unsubscribeOpen: (() => void) | undefined
    let unsubscribeEvents: (() => void) | undefined
    let element: WebviewElement | null = null
    let workspaceAbort: AbortController | null = null
    const host = containerRef.current
    const mount = async (): Promise<void> => {
      const bridge = desktopBrowserBridge()
      if (bridge?.acquire === undefined || bridge.release === undefined) {
        setUnavailable(true)
        return
      }
      let reservation: { lease: string; partition: string; pageId?: string } | null = null
      try {
        workspaceAbort = new AbortController()
        const workspaceKey = resolveWorkspace === undefined ? fallbackWorkspaceKey : await resolveWorkspace(workspaceAbort.signal).catch(() => fallbackWorkspaceKey)
        reservation = await acquireBrowserLease(workspaceKey)
      } catch {
        reservation = null
      }
      if (reservation === null) {
        if (!disposed) setUnavailable(true)
        return
      }
      if (disposed) {
        await releaseBrowserLease(reservation.lease)
        return
      }
      leaseRef.current = reservation.lease
      void reportPageVisibility(reservation.lease, tabVisibleRef.current).catch(() => undefined)
      if (reservation.pageId !== undefined) setPageId(reservation.pageId)
      const webview = document.createElement('webview') as WebviewElement
      webview.className = css.webview ?? ''
      webview.setAttribute('name', reservation.lease)
      webview.setAttribute('partition', reservation.partition)
      webview.setAttribute('allowpopups', '')
      webview.setAttribute('src', `about:blank#${reservation.lease}`)
      const onFrame = (): void => syncFrame()
      const onReady = (): void => {
        try { webview.clearHistory() } catch { /* no history yet */ }
        const target = initialUrlRef.current
        if (target !== undefined) {
          setAddress(target)
          setError(null)
          void webview.loadURL(target).catch((caught: unknown) => {
            if (!disposed && !isAbortedLoad(caught)) setError(t('error', 'The browser operation failed.'))
          })
        }
        setError(null)
        onFrame()
      }
      const onFail = (event: Event): void => {
        const failure = event as Event & { readonly errorCode?: number; readonly isMainFrame?: boolean }
        if (failure.isMainFrame === false) return
        if (failure.errorCode === -3 || failure.errorCode === undefined) return
        setError(t('error', 'The browser operation failed.'))
      }
      webview.addEventListener('dom-ready', onReady)
      webview.addEventListener('did-start-loading', () => { setError(null); setPick(null); setDrawings([]); setDrawMode(false); setFindMatches(0); setFindOrdinal(0); setAudioPlaying(false); onFrame() })
      webview.addEventListener('did-stop-loading', onFrame)
      webview.addEventListener('did-navigate', () => { setError(null); onFrame() })
      webview.addEventListener('did-navigate-in-page', onFrame)
      webview.addEventListener('page-title-updated', onFrame)
      webview.addEventListener('did-fail-load', onFail)
      webview.addEventListener('found-in-page', (event: Event) => {
        const result = (event as Event & { readonly result?: { readonly matches?: number; readonly activeMatchOrdinal?: number } }).result
        if (result === undefined) return
        setFindMatches(typeof result.matches === 'number' ? result.matches : 0)
        setFindOrdinal(typeof result.activeMatchOrdinal === 'number' ? result.activeMatchOrdinal : 0)
      })
      webview.addEventListener('media-started-playing', () => { setAudioPlaying(true) })
      webview.addEventListener('media-paused', () => { setAudioPlaying(false) })
      if (bridge.onOpenRequested !== undefined) {
        unsubscribeOpen = bridge.onOpenRequested(reservation.lease, url => {
          tab?.actions?.openTab?.('browser', { params: { url }, revealIfOpened: false })
        })
      }
      unsubscribeEvents = subscribeBrowserEvents(reservation.lease, event => {
        if (disposed) return
        if (event.type === 'prompt') setPrompts(queue => enqueuePrompt(queue, event.prompt))
        else if (event.type === 'download') setDownloads(list => applyDownloadEvent(list, event.event))
        else if (event.type === 'annotation-pick') {
          setPick(event.pick)
          setDrawings([])
          setDrawMode(false)
          setDrawTool('rect')
          setPicking(false)
          setAnnotateMode(true)
          setNotesOpen(false)
          setAnnotationError(null)
        } else if (event.type === 'annotation-pick-error') {
          setPicking(true)
          setAnnotateMode(true)
          setNotesOpen(false)
          setAnnotationError(event.message)
          setPick(null)
          setDrawings([])
          setDrawMode(false)
          showNotice(t('pickFailed', '元素拾取失败，请重新选择。'))
        } else if (event.type === 'page-lifecycle') {
          setSuspended(event.state === 'suspended')
          if (event.state === 'active') setUiError(null)
        }
      })
      host.append(webview)
      webviewRef.current = webview
      element = webview
    }
    void mount().catch(() => { if (!disposed) setError(t('error', 'The browser operation failed.')) })
    return () => {
      disposed = true
      workspaceAbort?.abort()
      if (unsubscribeOpen !== undefined) unsubscribeOpen()
      if (unsubscribeEvents !== undefined) unsubscribeEvents()
      if (element !== null) element.remove()
      webviewRef.current = null
      const lease = leaseRef.current
      leaseRef.current = null
      if (lease !== null) {
        void releaseBrowserLease(lease)
      }
    }
  }, [syncFrame, t, tab?.actions?.openTab, fallbackWorkspaceKey, resolveWorkspace, showNotice])

  const navigate = useCallback((target: string): void => {
    const element = webviewRef.current
    if (element === null) return
    try {
      const parsed = parseBrowserAddress(target)
      setAddress(parsed.url)
      setPageUrl(parsed.url)
      setError(null)
      if (suspended) {
        const lease = leaseRef.current
        if (lease !== null) void resumeBrowserPage(lease).then(() => { setSuspended(false) }).catch(() => undefined)
      }
      void element.loadURL(parsed.url).catch((caught: unknown) => {
        if (!isAbortedLoad(caught)) setError(t('error', 'The browser operation failed.'))
      })
    } catch {
      setError(t('error', 'The browser operation failed.'))
    }
  }, [t, suspended])

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    navigate(address)
  }

  const applyZoom = useCallback((next: number): void => {
    const factor = clampZoomFactor(next)
    try { webviewRef.current?.setZoomFactor?.(factor) } catch { /* detached */ }
    setZoomFactorState(factor)
    saveSiteZoom(annotationStorage(), pageUrl, factor)
  }, [pageUrl])

  const toggleAudioMuted = useCallback((): void => {
    const next = !audioMuted
    try { webviewRef.current?.setAudioMuted?.(next) } catch { /* detached */ }
    setAudioMutedState(next)
  }, [audioMuted])

  const changeAppearance = useCallback((next: SiteAppearance): void => {
    setAppearanceState(next)
    saveSiteAppearance(annotationStorage(), pageUrl, next)
    const lease = leaseRef.current
    if (lease === null || typeof desktopBrowserBridge()?.pageAppearance !== 'function') {
      if (lease !== null) setSiteError(t('appearanceUnavailable', 'The current Desktop bridge does not support page appearance.'))
      return
    }
    void setBrowserPageAppearance(lease, next).then(() => { setSiteError(null) }).catch((caught: unknown) => {
      setSiteError(caught instanceof Error ? caught.message : t('bridgeUnavailable', 'The current Desktop browser bridge does not support this extended capability.'))
    })
  }, [pageUrl, t])

  const fitWidth = useCallback((): void => {
    const lease = leaseRef.current
    if (lease === null || typeof desktopBrowserBridge()?.pageMetrics !== 'function') {
      setSiteError(t('fitUnavailable', 'The current Desktop bridge does not support layout metrics.'))
      return
    }
    void readBrowserPageMetrics(lease).then(metrics => {
      applyZoom(fitZoomFactor(zoomFactor, metrics.viewportWidth, metrics.contentWidth))
      setSiteError(null)
    }).catch((caught: unknown) => {
      setSiteError(caught instanceof Error ? caught.message : t('bridgeUnavailable', 'The current Desktop browser bridge does not support this extended capability.'))
    })
  }, [applyZoom, t, zoomFactor])

  const resetSiteSettings = useCallback((): void => {
    applyZoom(1)
    changeAppearance('auto')
  }, [applyZoom, changeAppearance])

  const changeFindQuery = useCallback((value: string): void => {
    setFindQuery(value)
    setFindMatches(0)
    setFindOrdinal(0)
    const element = webviewRef.current
    if (element === null) return
    if (value.length === 0) {
      try { element.stopFindInPage?.('clearSelection') } catch { /* detached */ }
      return
    }
    try { element.findInPage?.(value, findStartOptions()) } catch { /* find unsupported */ }
  }, [])

  const stepFind = useCallback((direction: 'next' | 'previous'): void => {
    const element = webviewRef.current
    if (element === null || findQuery.length === 0) return
    try { element.findInPage?.(findQuery, findStepOptions(direction)) } catch { /* find unsupported */ }
  }, [findQuery])

  const closeFind = useCallback((): void => {
    try { webviewRef.current?.stopFindInPage?.('clearSelection') } catch { /* detached */ }
    setFindOpen(false)
    setFindQuery('')
    setFindMatches(0)
    setFindOrdinal(0)
  }, [])

  const startPage = pageUrl === 'about:blank' || pageUrl.length === 0
  useEffect(() => {
    if (!startPage || callRpc === undefined) return undefined
    let cancelled = false
    void callRpc<{ entries?: readonly HistoryEntryView[] }>('history.list', { limit: 6 })
      .then(result => { if (!cancelled) setStartHistory(Array.isArray(result.entries) ? result.entries.slice(0, 6) : []) })
      .catch(() => undefined)
    return () => { cancelled = true }
  }, [startPage, callRpc])

  // ── prompts ──────────────────────────────────────────────────────────────
  const respond = useCallback(async (prompt: BrowserUiPrompt, choice: BrowserPromptChoice, text?: string): Promise<void> => {
    let responseText = text
    if (prompt.kind === 'fileChooser' && choice === 'accept') {
      const parsed = parseFileChooserPaths(text ?? '')
      const single = prompt.details?.mode === 'selectSingle'
      if (!parsed.ok || (single && parsed.paths.length > 1)) {
        setUiError(t('fileChooserPathsInvalid', 'Enter 1–5 existing absolute file paths, one per line; a single-file request accepts one.'))
        return
      }
      responseText = parsed.paths.join('\n')
    }
    const response = promptResponseFor(prompt, choice, responseText)
    const lease = leaseRef.current
    if (response === null || lease === null) return
    try {
      await respondBrowserPrompt(lease, prompt.requestId, response)
      setPrompts(queue => resolvePrompt(queue, prompt.requestId))
      setUiError(null)
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('bridgeUnavailable', 'The current Desktop browser bridge does not support this extended capability.'))
    }
  }, [t])
  const activePrompt = currentPrompt(prompts)

  // ── downloads ────────────────────────────────────────────────────────────
  const onDownloadAction = useCallback(async (download: BrowserDownload, action: BrowserDownloadAction): Promise<void> => {
    const lease = leaseRef.current
    if (lease === null) return
    try {
      await runBrowserDownloadAction(lease, download.id, action)
      if (action === 'dismiss') setDownloads(list => applyDownloadEvent(list, { type: 'dismissed', id: download.id }))
      else if (action === 'cancel') setDownloads(list => applyDownloadEvent(list, { type: 'cancel-requested', id: download.id }))
      setUiError(null)
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('bridgeUnavailable', 'The current Desktop browser bridge does not support this extended capability.'))
    }
  }, [t])

  useEffect(() => {
    const visible = tab?.visible !== false
    tabVisibleRef.current = visible
    const lease = leaseRef.current
    if (lease !== null) void reportPageVisibility(lease, visible).catch(() => undefined)
  }, [tab?.visible])

  const resumeSuspendedPage = useCallback(async (): Promise<void> => {
    const lease = leaseRef.current
    if (lease === null) return
    try {
      await resumeBrowserPage(lease)
      void reportPageVisibility(lease, true).catch(() => undefined)
      setSuspended(false)
      setError(null)
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('bridgeUnavailable', 'The current Desktop browser bridge does not support this extended capability.'))
    }
  }, [t])

  // ── annotations ──────────────────────────────────────────────────────────
  const draftUrl = pick?.pageUrl ?? pageUrl
  const draftKey = sessionId.length > 0 && draftUrl.startsWith('http') ? annotationDraftStorageKey(sessionId, draftUrl) : ''
  useEffect(() => {
    if (draftKey.length === 0) return
    setNote(loadAnnotationDraft(annotationStorage(), draftKey))
  }, [draftKey])
  const handleNoteChange = useCallback((value: string): void => {
    setNote(value)
    if (draftKey.length > 0) saveAnnotationDraft(annotationStorage(), draftKey, value)
  }, [draftKey])
  const handleIncludeDetailsChange = useCallback((value: boolean): void => {
    setIncludeDetails(value)
    saveAnnotationIncludeDetails(annotationStorage(), value)
  }, [])
  const canAnnotate = pageId !== null && sessionId.length > 0 && callRpc !== undefined
  const unsentCount = useMemo(
    () => annotations.filter(annotation => annotation.deliveredAt === null).length,
    [annotations],
  )
  useEffect(() => {
    if (tabId.length === 0) return
    setUnsentAnnotationCount(tabId, unsentCount)
  }, [tabId, unsentCount])
  useEffect(() => {
    if (tabId.length === 0) return undefined
    return () => { clearUnsentAnnotationCount(tabId) }
  }, [tabId])
  useEffect(() => {
    if (tabId.length === 0) return undefined
    return subscribeTabCloseConfirm(tabId, setCloseConfirm)
  }, [tabId])
  const loadAnnotations = useCallback(async (): Promise<void> => {
    if (!canAnnotate || callRpc === undefined || pageId === null) return
    try {
      const result = await callRpc<{ annotations: BrowserAnnotation[] }>('annotations.list', { sessionId })
      setAnnotations(result.annotations)
      setAnnotationError(null)
    } catch (caught) {
      setAnnotationError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    }
  }, [callRpc, canAnnotate, pageId, sessionId, t])

  useEffect(() => {
    if (canAnnotate) void loadAnnotations()
  }, [canAnnotate, loadAnnotations])

  useEffect(() => {
    if (annotateMode && notesOpen) void loadAnnotations()
  }, [annotateMode, notesOpen, loadAnnotations])

  useEffect(() => {
    if (pageId === null) setAnnotationError(t('noPageId', 'The browser host did not report a pageId; annotations are unavailable.'))
    else if (annotateMode && notesOpen) setAnnotationError(null)
  }, [pageId, annotateMode, notesOpen, t])

  const addAnnotation = useCallback(async (): Promise<void> => {
    if (!canAnnotate || callRpc === undefined || pageId === null) return
    const trimmed = note.trim()
    if (trimmed.length === 0) return
    setAnnotationBusy(true)
    try {
      const evidence: Record<string, unknown> = {}
      if (pick !== null) {
        evidence.includePageDetails = includeDetails
        if (includeDetails) {
          evidence.html = pick.html
          evidence.computedStyle = pick.computedStyle
          evidence.matchedStyles = pick.matchedStyles
          evidence.boxModel = pick.boxModel
        }
      }
      if (drawings.length > 0) evidence.drawings = drawings
      const styleEvidence = Object.keys(evidence).length > 0 ? evidence : null
      const created = await callRpc<BrowserAnnotation>('annotations.add', {
        sessionId,
        pageId,
        pageUrl: pick?.pageUrl ?? (pageUrl.length > 0 ? pageUrl : (initialUrl ?? 'about:blank')),
        pageTitle: pick?.pageTitle ?? title,
        note: trimmed,
        anchor: pick?.anchor ?? null,
        screenshotPath: pick?.screenshotPath ?? null,
        styleEvidence,
      })
      if (draftKey.length > 0) saveAnnotationDraft(annotationStorage(), draftKey, '')
      setAnnotations(list => upsertAnnotation(list, created))
      setNote('')
      setPick(null)
      setDrawings([])
      setDrawMode(false)
      setAnnotationError(null)
    } catch (caught) {
      setAnnotationError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    } finally {
      setAnnotationBusy(false)
    }
  }, [canAnnotate, callRpc, draftKey, drawings, includeDetails, initialUrl, note, pageId, pageUrl, pick, sessionId, t, title])

  const deliverAnnotation = useCallback(async (id: string): Promise<void> => {
    if (!canAnnotate || callRpc === undefined) return
    setAnnotationBusy(true)
    try {
      const result = await callRpc<{ annotations: BrowserAnnotation[] }>('annotations.markDelivered', { sessionId, ids: [id] })
      setAnnotations(list => result.annotations.reduce((current, next) => upsertAnnotation(current, next), list))
      setAnnotationError(null)
    } catch (caught) {
      setAnnotationError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    } finally {
      setAnnotationBusy(false)
    }
  }, [callRpc, canAnnotate, sessionId, t])

  const sendAllAnnotations = useCallback(async (): Promise<void> => {
    if (!canAnnotate || callRpc === undefined) return
    const pending = annotations.filter(annotation => annotation.deliveredAt === null)
    if (pending.length === 0) return
    setAnnotationBusy(true)
    try {
      const result = await callRpc<{ annotations: BrowserAnnotation[] }>('annotations.markDelivered', { sessionId, ids: pending.map(annotation => annotation.id) })
      setAnnotations(list => result.annotations.reduce((current, next) => upsertAnnotation(current, next), list))
      setAnnotationError(null)
      showNotice(`${t('annotationsSent', '已发送批注')}: ${pending.length}`)
    } catch (caught) {
      setAnnotationError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
      throw caught
    } finally {
      setAnnotationBusy(false)
    }
  }, [annotations, canAnnotate, callRpc, sessionId, showNotice, t])

  const removeAnnotation = useCallback(async (id: string): Promise<void> => {
    if (!canAnnotate || callRpc === undefined) return
    setAnnotationBusy(true)
    try {
      await callRpc('annotations.remove', { id })
      setAnnotations(list => removeAnnotationFromList(list, id))
      setAnnotationError(null)
    } catch (caught) {
      setAnnotationError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    } finally {
      setAnnotationBusy(false)
    }
  }, [callRpc, canAnnotate, t])

  const copyAnnotation = useCallback(async (annotation: BrowserAnnotation): Promise<void> => {
    const text = `${annotation.note}\n${annotation.pageUrl}`
    try {
      await navigator.clipboard?.writeText(text)
      setAnnotationError(null)
    } catch {
      setAnnotationError(t('error', 'The browser operation failed.'))
    }
  }, [t])

  const leaveAnnotation = useCallback((): void => {
    setPicking(false)
    setAnnotateMode(false)
    setNotesOpen(false)
    setDrawMode(false)
    setPick(null)
    setDrawings([])
    setAnnotationError(null)
  }, [])

  const stopPick = useCallback((): void => {
    setPicking(false)
  }, [])

  const dismissPick = useCallback((): void => {
    setPick(null)
    setDrawings([])
    setDrawMode(false)
    setPicking(true)
    setAnnotationError(null)
    setNote('')
    if (draftKey.length > 0) saveAnnotationDraft(annotationStorage(), draftKey, '')
  }, [draftKey])

  const startPick = useCallback(async (): Promise<void> => {
    const lease = leaseRef.current
    if (lease === null) return
    if (!supportsAnnotationPick()) {
      const message = t('pickNoSupport', 'This Desktop browser bridge does not support element picking.')
      setAnnotationError(message)
      showNotice(message)
      return
    }
    setSiteMenuOpen(false)
    setMoreOpen(false)
    setMoreSection(null)
    setFindOpen(false)
    setPanel('none')
    setPick(null)
    setDrawings([])
    setDrawMode(false)
    setPicking(true)
    setAnnotateMode(true)
    setNotesOpen(false)
    setAnnotationError(null)
  }, [showNotice, t])

  const clearPick = dismissPick

  useEffect(() => {
    if (!annotateMode) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (drawMode) {
        setDrawMode(false)
        setDrawings([])
        return
      }
      if (pick !== null) {
        dismissPick()
        return
      }
      leaveAnnotation()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [annotateMode, dismissPick, drawMode, leaveAnnotation, pick])

  const onBlockerPick = useCallback((x: number, y: number): void => {
    const lease = leaseRef.current
    if (lease === null) return
    void pickBrowserElementAt(lease, x, y).catch((caught: unknown) => {
      const message = caught instanceof Error ? caught.message : t('pickFailed', 'Element picking failed. Please pick again.')
      setPicking(true)
      setAnnotationError(message)
      showNotice(t('pickFailed', 'Element picking failed. Please pick again.'))
    })
  }, [showNotice, t])

  const sendDrawingScreenshot = useCallback(async (): Promise<void> => {
    const lease = leaseRef.current
    if (lease === null || drawings.length === 0) {
      const message = t('drawUnavailable', 'Please draw on the page before sending.')
      setAnnotationError(message)
      showNotice(message)
      throw new Error(message)
    }
    if (!canAnnotate || callRpc === undefined || pageId === null) {
      const message = t('drawUnavailable', 'Open a page before drawing.')
      setAnnotationError(message)
      showNotice(message)
      throw new Error(message)
    }
    setAnnotationBusy(true)
    setCapturing(true)
    try {
      await new Promise<void>(resolve => {
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        else window.setTimeout(resolve, 32)
      })
      const wrap = viewportWrapRef.current
      if (wrap === null) throw new Error(t('error', 'The browser operation failed.'))
      const rect = wrap.getBoundingClientRect()
      if (!(rect.width >= 1 && rect.height >= 1)) throw new Error(t('error', 'The browser operation failed.'))
      const captured = await captureBrowserRegion(lease, {
        x: Math.max(0, Math.round(rect.left)),
        y: Math.max(0, Math.round(rect.top)),
        width: Math.max(1, Math.round(rect.width)),
        height: Math.max(1, Math.round(rect.height)),
      })
      await callRpc<{ sent?: boolean }>('drawing.send', {
        sessionId,
        pageId,
        pageUrl,
        pageTitle: title,
        screenshotPath: captured.path,
      })
      setDrawings([])
      leaveAnnotation()
      showNotice(t('drawingSent', '截图已发送到会话框'))
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : t('error', 'The browser operation failed.')
      setUiError(message)
      throw caught instanceof Error ? caught : new Error(message)
    } finally {
      setCapturing(false)
      setAnnotationBusy(false)
    }
  }, [canAnnotate, callRpc, drawings.length, leaveAnnotation, pageId, pageUrl, sessionId, showNotice, t, title])

  const visibleAnnotations = useMemo(
    () => filterAnnotations(annotations, annotationFilter, undefined),
    [annotations, annotationFilter],
  )

  // ── history ──────────────────────────────────────────────────────────────
  const loadHistory = useCallback(async (): Promise<void> => {
    if (callRpc === undefined) {
      setHistoryError(t('bridgeUnavailable', 'The current Desktop browser bridge does not support this extended capability.'))
      return
    }
    setHistoryLoading(true)
    try {
      const result = await callRpc<{ entries: HistoryEntryView[] }>('history.list', { limit: 200 })
      setHistoryEntries(result.entries)
      setHistoryError(null)
    } catch (caught) {
      setHistoryError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    } finally {
      setHistoryLoading(false)
    }
  }, [callRpc, t])

  useEffect(() => {
    if (panel === 'history') void loadHistory()
  }, [panel, loadHistory])

  const clearHistory = useCallback(async (): Promise<void> => {
    if (callRpc === undefined) return
    try {
      await callRpc('history.clear', {})
      setHistoryEntries([])
      setHistoryError(null)
    } catch (caught) {
      setHistoryError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    }
  }, [callRpc, t])

  const visibleHistory = useMemo(() => filterHistory(historyEntries, historyQuery), [historyEntries, historyQuery])

  const copyAllAnnotations = useCallback(async (): Promise<void> => {
    const list = filterAnnotations(annotations, 'all', undefined)
    if (list.length === 0) return
    const text = list.map((annotation, index) => {
      const anchor = annotationAnchorSummary(annotation)
      return `${String(index + 1)}. ${annotation.note}${anchor.length > 0 ? `\n   ${anchor}` : ''}\n   ${annotation.pageUrl}`
    }).join('\n')
    try {
      await navigator.clipboard?.writeText(text)
      setUiError(null)
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
      throw caught
    }
  }, [annotations, t])

  const startPageDrawing = useCallback((): void => {
    if (!canAnnotate) {
      const message = t('drawUnavailable', 'Open a page before drawing.')
      setAnnotationError(message)
      showNotice(message)
      return
    }
    if (picking) stopPick()
    setSiteMenuOpen(false)
    setMoreOpen(false)
    setMoreSection(null)
    setFindOpen(false)
    setPanel('none')
    setPick(null)
    setDrawings([])
    setDrawTool('rect')
    setDrawMode(true)
    setAnnotateMode(true)
    setNotesOpen(false)
    setAnnotationError(null)
  }, [canAnnotate, picking, showNotice, stopPick, t])

  const toggleDrawMode = useCallback((): void => {
    if (drawMode) {
      setDrawMode(false)
      setDrawings([])
      return
    }
    startPageDrawing()
  }, [drawMode, startPageDrawing])

  const importHistoryFromMenu = useCallback(async (): Promise<void> => {
    if (callRpc === undefined) return
    setMoreOpen(false)
    setMoreSection(null)
    try {
      const result = await callRpc<{ stored?: { history?: number }; imported?: { history?: number } }>('dataImport', { action: 'run', payload: { dataTypes: ['history'] } })
      const count = result?.stored?.history ?? result?.imported?.history ?? 0
      setUiError(null)
      showNotice(`${t('annotationImportedHistory', '已导入浏览历史')}: ${String(count)}`)
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    }
  }, [callRpc, showNotice, t])

  const openDevToolsFromMenu = useCallback((): void => {
    setMoreOpen(false)
    setMoreSection(null)
    const element = webviewRef.current
    if (element === null || typeof element.openDevTools !== 'function') {
      setUiError(t('devtoolsUnavailable', '当前 Desktop 浏览器桥不支持打开开发工具。'))
      return
    }
    try { element.openDevTools() } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    }
  }, [t])

  const openExternalFromMenu = useCallback((): void => {
    const target = pageUrl.startsWith('http://') || pageUrl.startsWith('https://') ? pageUrl : address
    setMoreOpen(false)
    setMoreSection(null)
    void openBrowserExternal(target).catch((caught: unknown) => {
      setUiError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    })
  }, [address, pageUrl, t])

  useEffect(() => {
    if (!moreOpen || callRpc === undefined) return undefined
    let cancelled = false
    void callRpc<{ profiles?: readonly { id?: unknown; label?: unknown }[]; defaultProfileId?: unknown }>('status')
      .then(result => {
        if (cancelled) return
        const list = (Array.isArray(result?.profiles) ? result.profiles : []).filter(item => typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string')
        setMenuProfiles(list.map(item => ({ id: String(item.id), label: typeof item.label === 'string' && item.label.length > 0 ? item.label : String(item.id) })))
        setMenuDefaultProfile(typeof result?.defaultProfileId === 'string' ? result.defaultProfileId : null)
      })
      .catch(() => undefined)
    void callRpc<readonly { id?: unknown; name?: unknown; version?: unknown; enabled?: unknown }[]>('extensions', { action: 'list' })
      .then(result => {
        if (cancelled) return
        const list = (Array.isArray(result) ? result : []).filter(item => typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string')
        setMenuExtensions(list.map(item => ({
          id: String(item.id),
          name: typeof item.name === 'string' && item.name.length > 0 ? item.name : String(item.id),
          version: typeof item.version === 'string' ? item.version : '',
          enabled: item.enabled === true,
        })))
      })
      .catch(() => { if (!cancelled) setMenuExtensions([]) })
    return () => { cancelled = true }
  }, [moreOpen, callRpc])

  const viewportLabel = useCallback((preset: string): string => {
    switch (preset) {
      case 'iphone 15': return t('viewportIphone15', 'iPhone 15')
      case 'iphone 14': return t('viewportIphone14', 'iPhone 14')
      case 'pixel 7': return t('viewportPixel7', 'Pixel 7')
      case 'ipad mini': return t('viewportIpadMini', 'iPad mini')
      default: return t('viewportDesktop', '桌面（默认）')
    }
  }, [t])

  const setViewportFromMenu = useCallback(async (preset: string): Promise<void> => {
    if (callRpc === undefined || pageId === null) {
      showNotice(t('noPageId', 'The browser host did not report a pageId; annotations are unavailable.'))
      return
    }
    try {
      await callRpc('viewport', { pageId, preset })
      setViewportPreset(preset)
      setMoreOpen(false)
      setMoreSection(null)
      showNotice(`${t('viewportChanged', '视口尺寸')}: ${viewportLabel(preset)}`)
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    }
  }, [callRpc, pageId, showNotice, t, viewportLabel])

  const setDefaultProfileFromMenu = useCallback(async (profileId: string): Promise<void> => {
    if (callRpc === undefined) return
    const label = menuProfiles.find(profile => profile.id === profileId)?.label ?? profileId
    try {
      await callRpc('profiles', { action: 'setDefault', profileId })
      setMenuDefaultProfile(profileId)
      setMoreOpen(false)
      setMoreSection(null)
      showNotice(`${t('defaultProfileChanged', '默认配置文件')}: ${label}`)
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    }
  }, [callRpc, menuProfiles, showNotice, t])

  const toggleMenuExtension = useCallback(async (extension: { readonly id: string; readonly name: string; readonly enabled: boolean }): Promise<void> => {
    if (callRpc === undefined) return
    try {
      await callRpc('extensions', { action: 'setEnabled', payload: { id: extension.id, enabled: !extension.enabled } })
      const result = await callRpc<readonly { id?: unknown; name?: unknown; version?: unknown; enabled?: unknown }[]>('extensions', { action: 'list' })
      const list = (Array.isArray(result) ? result : []).filter(item => typeof item === 'object' && item !== null && typeof (item as { id?: unknown }).id === 'string')
      setMenuExtensions(list.map(item => ({
        id: String(item.id),
        name: typeof item.name === 'string' && item.name.length > 0 ? item.name : String(item.id),
        version: typeof item.version === 'string' ? item.version : '',
        enabled: item.enabled === true,
      })))
      showNotice(`${t('extensionToggled', '扩展程序')}: ${extension.name}`)
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    }
  }, [callRpc, showNotice, t])

  const hardReload = useCallback((): void => {
    setMoreOpen(false)
    setMoreSection(null)
    const element = webviewRef.current
    if (element === null) return
    try {
      if (typeof element.reloadIgnoringCache === 'function') element.reloadIgnoringCache()
      else element.reload()
    } catch (caught) {
      setUiError(caught instanceof Error ? caught.message : t('error', 'The browser operation failed.'))
    }
  }, [t])

  useEffect(() => {
    if (!siteMenuOpen && !moreOpen) return undefined
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null
      if (target === null) return
      if (siteMenuOpen && !sitePanelRef.current?.contains(target) && !siteButtonRef.current?.contains(target)) setSiteMenuOpen(false)
      if (moreOpen && !morePanelRef.current?.contains(target) && !moreButtonRef.current?.contains(target)) { setMoreOpen(false); setMoreSection(null) }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setSiteMenuOpen(false)
      setMoreOpen(false)
      setMoreSection(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [siteMenuOpen, moreOpen])

  const exitAnnotationMode = (): void => {
    leaveAnnotation()
  }
  const toggleFindOverlay = (): void => {
    setSiteMenuOpen(false)
    setMoreOpen(false)
    if (findOpen) { closeFind(); return }
    if (panel === 'history') setPanel('none')
    setFindOpen(true)
  }
  const toggleHistoryOverlay = (): void => {
    setSiteMenuOpen(false)
    setMoreOpen(false)
    if (panel === 'history') { setPanel('none'); return }
    if (annotateMode) exitAnnotationMode()
    if (findOpen) closeFind()
    setPanel('history')
  }
  const toggleAnnotationsOverlay = (): void => {
    setSiteMenuOpen(false)
    setMoreOpen(false)
    if (annotateMode) {
      exitAnnotationMode()
      return
    }
    void startPick()
  }
  const toggleSiteOverlay = (): void => {
    setMoreOpen(false)
    if (siteMenuOpen) { setSiteMenuOpen(false); return }
    if (findOpen) closeFind()
    if (panel === 'history') setPanel('none')
    setSiteMenuOpen(true)
    setSiteError(null)
  }
  const toggleMoreOverlay = (): void => {
    if (moreOpen) { setMoreOpen(false); setMoreSection(null); return }
    setSiteMenuOpen(false)
    if (findOpen) closeFind()
    if (panel === 'history') setPanel('none')
    setMoreSection(null)
    setMoreOpen(true)
  }

  if (unavailable) {
    return <div className={css.unavailable ?? ''} role="status" data-browser-unavailable="true">{t('unavailable', fallbackTranslate('en', 'unavailable'))}</div>
  }

  return (
    <div ref={rootRef} className={css.root ?? ''} data-browser-tab-body="" data-annotation-capturing={capturing ? 'true' : undefined} data-browser-title={title || undefined} data-browser-page-id={pageId ?? undefined}>
      <form className={css.toolbar ?? ''} onSubmit={submit}>
        <button type="button" className={`${css.tool ?? ''} ${css.iconButton ?? ''}`} aria-label={t('back', 'Back')} title={t('back', 'Back')} disabled={!canGoBack} onClick={() => { webviewRef.current?.goBack() }}><IconChevronLeft /></button>
        <button type="button" className={`${css.tool ?? ''} ${css.iconButton ?? ''}`} aria-label={t('forward', 'Forward')} title={t('forward', 'Forward')} disabled={!canGoForward} onClick={() => { webviewRef.current?.goForward() }}><IconChevronRight /></button>
        <button type="button" className={`${css.tool ?? ''} ${css.iconButton ?? ''}`} aria-label={loading ? t('stop', 'Stop') : t('reload', 'Reload')} title={loading ? t('stop', 'Stop') : t('reload', 'Reload')} onClick={() => {
          if (loading) webviewRef.current?.stop?.()
          else webviewRef.current?.reload()
        }}>{loading ? <IconStop /> : <IconRefresh />}</button>
        <div className={css.addressBox ?? ''}>
          <button
            ref={siteButtonRef}
            type="button"
            className={css.siteButton ?? ''}
            data-browser-site={siteDisplayLabel(pageUrl)}
            aria-label={t('siteSettings', 'Site settings')}
            aria-expanded={siteMenuOpen}
            aria-haspopup="dialog"
            title={`${siteDisplayLabel(pageUrl) || 'about:blank'} · ${t('siteSettings', 'Site settings')}`}
            onClick={toggleSiteOverlay}
          >
            <IconGlobe size={14} />
          </button>
          <input
            className={css.address ?? ''}
            value={address}
            aria-label={t('addressPlaceholder', 'Enter a URL or search')}
            placeholder={t('addressPlaceholder', 'Enter a URL or search')}
            spellCheck={false}
            onChange={event => { setAddress(event.currentTarget.value) }}
          />
          <button type="submit" className={`${css.tool ?? ''} ${css.iconButton ?? ''} ${css.addressGo ?? ''}`} aria-label={t('go', 'Go')} title={t('go', 'Go')}><IconGo size={14} /></button>
        </div>
        <button
          type="button"
          className={`${css.tool ?? ''} ${css.iconButton ?? ''}`}
          data-browser-annotate-button=""
          data-active={annotateMode ? 'true' : undefined}
          aria-pressed={annotateMode}
          aria-label={t('annotate', 'Annotate')}
          title={t('annotate', 'Annotate')}
          onClick={toggleAnnotationsOverlay}
        >
          <IconAnnotate />
          {unsentCount > 0 && <span className={css.toolBadge ?? ''} data-browser-unsent-badge="">{unsentCount > 99 ? '99+' : unsentCount}</span>}
        </button>
        <button
          ref={moreButtonRef}
          type="button"
          className={`${css.tool ?? ''} ${css.iconButton ?? ''}`}
          data-active={moreOpen ? 'true' : undefined}
          aria-expanded={moreOpen}
          aria-haspopup="menu"
          aria-label={t('moreActions', 'More actions')}
          title={t('moreActions', 'More actions')}
          onClick={toggleMoreOverlay}
        >
          <IconEllipsis />
        </button>
      </form>

      {siteMenuOpen && (
        <div ref={sitePanelRef} className={css.sitePopover ?? ''} data-browser-site-menu="" data-browser-site-bar="" role="dialog" aria-label={t('siteSettings', 'Site settings')}>
          <div className={css.popoverHeader ?? ''}>
            <span className={css.popoverTitle ?? ''}>
              <IconGlobe size={14} />
              <span className={css.panelTruncate ?? ''} title={pageUrl}>{siteDisplayLabel(pageUrl) || 'about:blank'}</span>
            </span>
            <span className={css.audioInfo ?? ''} data-browser-audio={audioMuted ? 'muted' : audioPlaying ? 'playing' : 'idle'}>
              {audioMuted ? t('audioMuted', 'Muted') : audioPlaying ? t('audioPlaying', 'Audio playing') : t('audioIdle', 'No audio')}
            </span>
          </div>
          <div className={css.popoverSection ?? ''}>
            <div className={css.popoverLabel ?? ''}>{t('zoomAndFit', '缩放与适应')}</div>
            <div className={css.controlRow ?? ''}>
              <button type="button" className={`${css.tool ?? ''} ${css.iconButton ?? ''}`} aria-label={t('zoomOut', 'Zoom out')} title={t('zoomOut', 'Zoom out')} onClick={() => { applyZoom(stepZoomFactor(zoomFactor, 'out')) }}><IconMinus size={14} /></button>
              <span className={css.zoomInfo ?? ''} data-browser-zoom={String(zoomFactor)}>{formatZoomPercent(zoomFactor)}</span>
              <button type="button" className={`${css.tool ?? ''} ${css.iconButton ?? ''}`} aria-label={t('zoomIn', 'Zoom in')} title={t('zoomIn', 'Zoom in')} onClick={() => { applyZoom(stepZoomFactor(zoomFactor, 'in')) }}><IconPlus size={14} /></button>
              <button type="button" className={`${css.tool ?? ''} ${css.textTool ?? ''}`} data-browser-fit-width="" disabled={!supportsMetrics} title={supportsMetrics ? t('fitToWidth', 'Fit to width') : t('fitUnavailable', 'The current Desktop bridge does not support layout metrics.')} onClick={fitWidth}><IconFit size={14} /><span>{t('fitToWidth', 'Fit to width')}</span></button>
              <button type="button" className={`${css.tool ?? ''} ${css.textTool ?? ''}`} aria-label={t('zoomReset', 'Reset zoom')} title={t('zoomReset', 'Reset zoom')} onClick={() => { applyZoom(1) }}>{t('zoomReset', 'Reset zoom')}</button>
            </div>
          </div>
          <div className={css.popoverSection ?? ''}>
            <div className={css.popoverLabel ?? ''}>{t('appearance', 'Page appearance')}</div>
            <div className={css.segmented ?? ''}>
              {(['auto', 'light', 'dark'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  className={css.segmentButton ?? ''}
                  data-browser-appearance={mode}
                  data-active={appearance === mode ? 'true' : undefined}
                  aria-pressed={appearance === mode}
                  disabled={!supportsAppearance}
                  title={supportsAppearance ? undefined : t('appearanceUnavailable', 'The current Desktop bridge does not support page appearance.')}
                  onClick={() => { changeAppearance(mode) }}
                >
                  {mode === 'auto' ? <IconAuto size={14} /> : mode === 'light' ? <IconLight size={14} /> : <IconDark size={14} />}
                  <span>{mode === 'auto' ? t('appearanceAuto', 'Auto') : mode === 'light' ? t('appearanceLight', 'Light') : t('appearanceDark', 'Dark')}</span>
                </button>
              ))}
            </div>
          </div>
          <div className={css.popoverFooter ?? ''}>
            <button type="button" className={`${css.tool ?? ''} ${css.textTool ?? ''}`} aria-pressed={audioMuted} aria-label={audioMuted ? t('unmute', 'Unmute') : t('mute', 'Mute')} title={audioMuted ? t('unmute', 'Unmute') : t('mute', 'Mute')} onClick={toggleAudioMuted}>
              <IconSpeaker size={14} muted={audioMuted} /><span>{audioMuted ? t('unmute', 'Unmute') : t('mute', 'Mute')}</span>
            </button>
            <button type="button" className={`${css.tool ?? ''} ${css.textTool ?? ''}`} data-browser-reset-site="" title={t('resetSiteSettings', 'Reset site settings')} onClick={resetSiteSettings}>
              <IconRefresh size={14} /><span>{t('resetSiteSettings', 'Reset site settings')}</span>
            </button>
          </div>
          {siteError !== null && <div className={css.siteMenuError ?? ''} data-browser-site-error="">{siteError}</div>}
          {(!supportsAppearance || !supportsMetrics) && (
            <div className={css.settingsMuted ?? ''} data-browser-site-unavailable="">{!supportsAppearance ? t('appearanceUnavailable', 'The current Desktop bridge does not support page appearance.') : t('fitUnavailable', 'The current Desktop bridge does not support layout metrics.')}</div>
          )}
        </div>
      )}

      {moreOpen && (
        <div ref={morePanelRef} className={css.morePopover ?? ''} data-browser-more-menu="" role="menu" aria-label={t('moreActions', 'More actions')}>
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-import="" onClick={() => { void importHistoryFromMenu() }}>
            <IconDownload size={14} /><span>{t('importBrowserData', '导入浏览器数据…')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-profiles="" aria-expanded={moreSection === 'profiles'} onClick={() => { setMoreSection(section => section === 'profiles' ? null : 'profiles') }}>
            <IconUser size={14} /><span>{t('menuProfiles', '配置文件')}</span>
            <span className={css.menuValue ?? ''}>{menuProfiles.find(profile => profile.id === menuDefaultProfile)?.label ?? ''}</span>
            <span className={css.menuChevron ?? ''}><IconChevronDown size={14} /></span>
          </button>
          {moreSection === 'profiles' && (
            <div className={css.moreSubmenu ?? ''} role="group" aria-label={t('menuProfiles', '配置文件')}>
              {menuProfiles.length === 0
                ? <div className={css.moreSubmenuEmpty ?? ''}>{t('noProfiles', 'No profiles available.')}</div>
                : menuProfiles.map(profile => (
                  <button type="button" key={profile.id} className={css.moreSubmenuItem ?? ''} data-profile-option={profile.id} data-active={profile.id === menuDefaultProfile ? 'true' : undefined} aria-pressed={profile.id === menuDefaultProfile} onClick={() => { void setDefaultProfileFromMenu(profile.id) }}>
                    <IconUser size={14} /><span>{profile.label}</span>
                    {profile.id === menuDefaultProfile && <span className={css.moreSubmenuCheck ?? ''}><IconCheck size={12} /></span>}
                  </button>
                ))}
            </div>
          )}
          <div className={css.menuSeparator ?? ''} role="separator" />
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-capture="" onClick={() => { setMoreOpen(false); setMoreSection(null); void startPick() }}>
            <IconCrosshair size={14} /><span>{t('selectElement', '选择页面元素')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-draw="" disabled={!canAnnotate} onClick={startPageDrawing}>
            <IconPen size={14} /><span>{t('drawOnScreenshot', '在页面上绘制')}</span>
          </button>
          <div className={css.menuSeparator ?? ''} role="separator" />
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-find="" onClick={toggleFindOverlay}>
            <IconSearch size={14} /><span>{t('find', 'Find')}</span>
          </button>
          <div className={css.moreZoomRow ?? ''} data-browser-more-zoom="">
            <span className={css.moreZoomLabel ?? ''}><IconSearch size={14} /><span>{t('zoom', '缩放')}</span></span>
            <div className={css.moreZoomControls ?? ''}>
              <button type="button" className={`${css.tool ?? ''} ${css.iconButton ?? ''}`} aria-label={t('zoomOut', 'Zoom out')} title={t('zoomOut', 'Zoom out')} onClick={() => { applyZoom(stepZoomFactor(zoomFactor, 'out')) }}><IconMinus size={14} /></button>
              <span className={css.moreZoomInfo ?? ''} data-browser-more-zoom-value="">{formatZoomPercent(zoomFactor)}</span>
              <button type="button" className={`${css.tool ?? ''} ${css.iconButton ?? ''}`} aria-label={t('zoomIn', 'Zoom in')} title={t('zoomIn', 'Zoom in')} onClick={() => { applyZoom(stepZoomFactor(zoomFactor, 'in')) }}><IconPlus size={14} /></button>
              <button type="button" className={`${css.tool ?? ''} ${css.iconButton ?? ''}`} aria-label={t('zoomReset', 'Reset zoom')} title={t('zoomReset', 'Reset zoom')} onClick={() => { applyZoom(1) }}><IconRefresh size={14} /></button>
            </div>
          </div>
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-fit="" disabled={!supportsMetrics} onClick={() => { setMoreOpen(false); setMoreSection(null); fitWidth() }}>
            <IconFit size={14} /><span>{t('fitToWidth', '适应宽度')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-viewport="" aria-expanded={moreSection === 'viewport'} onClick={() => { setMoreSection(section => section === 'viewport' ? null : 'viewport') }}>
            <IconDevice size={14} /><span>{t('menuViewport', '视口尺寸')}</span><span className={css.menuValue ?? ''}>{viewportLabel(viewportPreset)}</span><span className={css.menuChevron ?? ''}><IconChevronDown size={14} /></span>
          </button>
          {moreSection === 'viewport' && (
            <div className={css.moreSubmenu ?? ''} role="group" aria-label={t('menuViewport', '视口尺寸')}>
              {(['desktop', 'iphone 15', 'iphone 14', 'pixel 7', 'ipad mini'] as const).map(preset => (
                <button type="button" key={preset} className={css.moreSubmenuItem ?? ''} data-viewport-option={preset} data-active={viewportPreset === preset ? 'true' : undefined} aria-pressed={viewportPreset === preset} onClick={() => { void setViewportFromMenu(preset) }}>
                  <IconDevice size={14} /><span>{viewportLabel(preset)}</span>
                  {viewportPreset === preset && <span className={css.moreSubmenuCheck ?? ''}><IconCheck size={12} /></span>}
                </button>
              ))}
            </div>
          )}
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-appearance="" aria-expanded={moreSection === 'appearance'} onClick={() => { setMoreSection(section => section === 'appearance' ? null : 'appearance') }}>
            <IconAuto size={14} /><span>{t('appearance', '外观')}</span><span className={css.menuChevron ?? ''}><IconChevronDown size={14} /></span>
          </button>
          {moreSection === 'appearance' && (
            <div className={css.moreSubmenu ?? ''} role="group" aria-label={t('appearance', '外观')}>
              {(['auto', 'light', 'dark'] as const).map(mode => (
                <button
                  key={mode}
                  type="button"
                  className={css.moreSubmenuItem ?? ''}
                  data-more-appearance={mode}
                  data-active={appearance === mode ? 'true' : undefined}
                  aria-pressed={appearance === mode}
                  disabled={!supportsAppearance}
                  onClick={() => { changeAppearance(mode); setMoreOpen(false); setMoreSection(null) }}
                >
                  {mode === 'auto' ? <IconAuto size={14} /> : mode === 'light' ? <IconLight size={14} /> : <IconDark size={14} />}
                  <span>{mode === 'auto' ? t('appearanceAuto', '自动') : mode === 'light' ? t('appearanceLight', '浅色') : t('appearanceDark', '深色')}</span>
                </button>
              ))}
            </div>
          )}
          <div className={css.menuSeparator ?? ''} role="separator" />
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-hard-reload="" onClick={hardReload}>
            <IconRefresh size={14} /><span>{t('hardReload', '硬刷新')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-devtools="" onClick={openDevToolsFromMenu}>
            <IconCode size={14} /><span>{t('openDevTools', '打开浏览器开发工具')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-external="" onClick={openExternalFromMenu}>
            <IconExternal size={14} /><span>{t('openInDefaultBrowser', '在默认浏览器中打开')}</span>
          </button>
          <div className={css.menuSeparator ?? ''} role="separator" />
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-extensions="" aria-expanded={moreSection === 'extensions'} onClick={() => { setMoreSection(section => section === 'extensions' ? null : 'extensions') }}>
            <IconExtension size={14} /><span>{t('menuExtensions', '扩展程序')}</span><span className={css.menuValue ?? ''}>{menuExtensions.length > 0 ? String(menuExtensions.filter(item => item.enabled).length) : ''}</span><span className={css.menuChevron ?? ''}><IconChevronDown size={14} /></span>
          </button>
          {moreSection === 'extensions' && (
            <div className={css.moreSubmenu ?? ''} role="group" aria-label={t('menuExtensions', '扩展程序')}>
              {menuExtensions.length === 0
                ? <div className={css.moreSubmenuEmpty ?? ''}>{t('noExtensionsMenu', '未加载扩展程序')}</div>
                : menuExtensions.map(extension => (
                  <button type="button" key={extension.id} className={css.moreSubmenuItem ?? ''} data-extension-option={extension.id} data-active={extension.enabled ? 'true' : undefined} aria-pressed={extension.enabled} onClick={() => { void toggleMenuExtension(extension) }}>
                    <IconExtension size={14} /><span>{extension.name}</span>
                    {extension.enabled && <span className={css.moreSubmenuCheck ?? ''}><IconCheck size={12} /></span>}
                  </button>
                ))}
            </div>
          )}
          <div className={css.menuSeparator ?? ''} role="separator" />
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-history="" onClick={toggleHistoryOverlay}>
            <IconClock size={14} /><span>{t('history', 'History')}</span>
          </button>
          <button type="button" role="menuitem" className={css.menuItem ?? ''} data-browser-more-site="" onClick={toggleSiteOverlay}>
            <IconGlobe size={14} /><span>{t('siteSettingsEllipsis', '站点设置…')}</span>
          </button>
        </div>
      )}

      <div className={css.viewportWrap ?? ''} ref={viewportWrapRef}>
        <div className={css.viewport ?? ''} ref={containerRef} data-browser-viewport="" />
        {annotateMode && !drawMode && (
          <AnnotationBlocker
            picking={picking}
            pickOpen={pick !== null}
            lease={leaseRef.current}
            onPick={onBlockerPick}
            onDismiss={dismissPick}
          />
        )}
        {annotateMode && drawMode && (
          <AnnotationDrawOverlay
            tool={drawTool}
            drawings={drawings}
            onAdd={drawing => { setDrawings(list => [...list, drawing]) }}
          />
        )}
        {startPage && (
          <div className={css.startPage ?? ''} data-browser-start-page="">
            <div className={css.startInner ?? ''}>
              <div className={css.startIcon ?? ''}><IconGlobe size={20} /></div>
              <div className={css.startTitle ?? ''}>{t('startPageTitle', 'Start browsing')}</div>
              <p className={css.startHint ?? ''}>{t('startPageHint', 'Enter a URL or search in the address bar.')}</p>
              {startHistory.length > 0 && (
                <div className={css.startHistory ?? ''}>
                  <div className={css.startHistoryHeading ?? ''}><IconClock size={14} /><span>{t('startPageRecent', 'Recently visited')}</span></div>
                  {startHistory.map(entry => (
                    <button
                      type="button"
                      key={`${entry.url}-${String(entry.visitedAt)}`}
                      className={css.startHistoryButton ?? ''}
                      data-browser-start-link={entry.url}
                      onClick={() => { navigate(entry.url) }}
                    >
                      <span className={css.startHistoryTitle ?? ''}>{entry.title || entry.url}</span>
                      <span className={css.startHistoryHost ?? ''}>{siteDisplayLabel(entry.url) || entry.url}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
        {suspended && !startPage && (
          <div className={css.suspendedPage ?? ''} data-browser-suspended="">
            <div className={css.suspendedCard ?? ''}>
              <div className={css.suspendedTitle ?? ''}>{t('memorySuspendedTitle', 'Page suspended')}</div>
              <p className={css.settingsMuted ?? ''}>{t('memorySuspendedHint', 'Memory Saver paused this background page to save memory.')}</p>
              <button type="button" className={css.primaryButton ?? ''} data-resume-page="" onClick={() => { void resumeSuspendedPage() }}>{t('resumePage', 'Resume page')}</button>
            </div>
          </div>
        )}
        {(uiError !== null || error !== null || notice !== null) && (
          <div className={css.toastStack ?? ''}>
            {error !== null && <div className={`${css.toast ?? ''} ${css.toastError ?? ''}`} role="alert">{error}</div>}
            {uiError !== null && <div className={css.toast ?? ''} role="alert">{uiError}</div>}
            {notice !== null && <div className={css.toast ?? ''} role="status" data-browser-notice="">{notice}</div>}
          </div>
        )}
        {activePrompt !== null && <PromptBar prompt={activePrompt} onChoice={(prompt, choice, text) => { void respond(prompt, choice, text) }} t={t} />}
        {findOpen && (
          <FindBar
            query={findQuery}
            matches={findMatches}
            activeOrdinal={findOrdinal}
            onQueryChange={changeFindQuery}
            onNext={() => { stepFind('next') }}
            onPrevious={() => { stepFind('previous') }}
            onClose={closeFind}
            t={t}
          />
        )}
        {annotateMode && pick !== null && !drawMode && (
          <AnnotationPicker
            pick={pick}
            note={note}
            number={annotations.length + 1}
            busy={annotationBusy}
            error={annotationError}
            canUse={canAnnotate}
            includeDetails={includeDetails}
            onNoteChange={handleNoteChange}
            onAdd={() => { void addAnnotation() }}
            onClearPick={clearPick}
            onIncludeDetailsChange={handleIncludeDetailsChange}
            t={t}
          />
        )}
        {(shelfVisible(downloads) || (annotateMode && notesOpen)) && (
          <div className={`${css.bottomOverlays ?? ''} ${annotateMode ? css.bottomOverlaysRaised ?? '' : ''}`}>
            <DownloadShelf downloads={downloads} onAction={(download, action) => { void onDownloadAction(download, action) }} t={t} />
            {annotateMode && notesOpen && (
              <AnnotationTray
                annotations={visibleAnnotations}
                busy={annotationBusy}
                error={annotationError}
                onDeliver={(id) => { void deliverAnnotation(id) }}
                onRemove={(id) => { void removeAnnotation(id) }}
                onCopy={(annotation) => { void copyAnnotation(annotation) }}
                onClose={() => { setNotesOpen(false) }}
                t={t}
              />
            )}
          </div>
        )}
        {annotateMode && (
          <AnnotationToolbar
            picking={picking}
            canPick={canAnnotate && pickSupported && !drawMode}
            notesOpen={notesOpen}
            noteCount={annotations.length}
            drafting={pick !== null}
            unsentCount={unsentCount}
            busy={annotationBusy}
            drawMode={drawMode}
            canDraw={canAnnotate}
            drawTool={drawTool}
            drawingCount={drawings.length}
            onTogglePick={() => { if (picking) exitAnnotationMode(); else void startPick() }}
            onToggleNotes={() => { setNotesOpen(open => !open) }}
            onToggleDraw={toggleDrawMode}
            onDrawToolChange={setDrawTool}
            onUndoDrawing={() => { setDrawings(list => list.slice(0, -1)) }}
            onClearDrawings={() => { setDrawings([]) }}
            onCopyAnnotations={copyAllAnnotations}
            onSendAnnotations={sendAllAnnotations}
            onSendDrawing={sendDrawingScreenshot}
            onExit={exitAnnotationMode}
            t={t}
          />
        )}
        {panel === 'history' && (
          <HistoryDialog
            entries={visibleHistory}
            query={historyQuery}
            loading={historyLoading}
            error={historyError}
            onQueryChange={setHistoryQuery}
            onReload={() => { void loadHistory() }}
            onClear={() => { void clearHistory() }}
            onClose={() => { setPanel('none') }}
            t={t}
          />
        )}
        <div className={css.status ?? ''} role="status" aria-live="polite" title={UNTRUSTED_WARNING}>
          {loading ? t('loading', 'Loading…') : title}
        </div>
      </div>
      {closeConfirm !== null && tabId.length > 0 && (
        <div className={css.closeConfirmOverlay ?? ''} data-browser-close-confirm="" role="dialog" aria-modal="true" aria-label={t('closeWithUnsentTitle', 'Unsent annotations')}>
          <div className={css.closeConfirmCard ?? ''}>
            <div className={css.suspendedTitle ?? ''}>{t('closeWithUnsentTitle', 'Unsent annotations')}</div>
            <p className={css.settingsMuted ?? ''}>{`${t('closeWithUnsentBody', 'This tab has unsent annotations that are not sent automatically when closed.')} (${String(closeConfirm.count)})`}</p>
            <div className={css.closeConfirmActions ?? ''}>
              <button type="button" autoFocus className={css.secondaryButton ?? ''} data-close-confirm-cancel="" onClick={() => { resolveTabCloseConfirm(tabId, false) }}>{t('closeWithUnsentCancel', 'Keep tab')}</button>
              <button type="button" className={css.primaryButton ?? ''} data-close-confirm-close="" onClick={() => { resolveTabCloseConfirm(tabId, true) }}>{t('closeWithUnsentConfirm', 'Close anyway')}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Sidebar tab title chip: uses the localized name; live page title stays in the body. */
export function BrowserTitle(props: BrowserBodyRuntimeProps) {
  const injected = typeof props.useTabInfo === 'function' ? props.useTabInfo() : undefined
  const tab = injected?.tab ?? props.tab
  const t = props.t ?? ((key: string, fallback?: string) => fallback ?? fallbackTranslate('en', key))
  return <span data-browser-tab-title={tab?.id ?? ''}>{t('browser', 'Browser')}</span>
}
