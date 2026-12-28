/**
 * Independent explainer panel: structure map, guided tour, file explanation
 * (file card + block cards + inline read-only source highlight) and glossary.
 * Registered both as a main panel (left sidebar entry) and as a right-sidebar
 * page (guide entry + document preview toolbar action).
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import type {
  FileExplanationDto,
  FileSourceDto,
  GlossaryListDto,
  LineRange,
  StructureNodeDto,
  TourDto,
  WorkspaceMapDto,
} from '../../shared/remote-types.ts'
import { glossaryList } from '../../shared/glossary.ts'
import { translator, type Translate } from '../copy.ts'
import { basenameOfPath, isAbsoluteFilePath } from '../file-address.ts'
import type { ClientRuntime } from '../runtime.ts'
import {
  BlockList,
  ErrorLine,
  FileCardView,
  GlossaryBook,
  GlossaryHits,
  LoadingLine,
  SourceLines,
  StructureTree,
} from './Basic.tsx'

type PanelTab = 'map' | 'tour' | 'file' | 'glossary'

interface LoadState<T> {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error'
  readonly value?: T
  readonly error?: string
}

export interface PanelViewProps {
  readonly runtime: ClientRuntime
  readonly t?: (key: string, params?: Readonly<Record<string, string | number>>) => string
  readonly variant?: 'main' | 'sidebar'
  readonly sessionId?: string
  readonly initialPath?: string
  readonly initialRoot?: string
  /** Try opening the real DSH file preview at the line; returns true when accepted. */
  readonly onOpenLocation?: (path: string, line?: number) => boolean
  readonly useProjection?: (key: string) => unknown
  readonly useSession?: <T>(selector: (session: { readonly cwd?: string }) => T) => T
}

const noProjection = (): unknown => undefined
const noSession = <T,>(selector: (session: { readonly cwd?: string }) => T): T => selector({})

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function PanelView(props: PanelViewProps): ReactNode {
  const { runtime } = props
  const L: Translate = useMemo(() => translator(props.t), [props.t])
  const snapshot = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot)
  const useProjection = props.useProjection ?? noProjection
  const useSession = props.useSession ?? noSession
  const projectedCwd = useProjection('workingDirectory')
  const sessionCwd = useSession(session => session?.cwd)
  const cwd = typeof projectedCwd === 'string' ? projectedCwd : sessionCwd
  const [rootInput, setRootInput] = useState(props.initialRoot ?? runtime.getSnapshot().root)
  const [tab, setTab] = useState<PanelTab>(props.initialPath === undefined ? 'map' : 'file')
  const [mapState, setMapState] = useState<LoadState<WorkspaceMapDto>>({ phase: 'idle' })
  const [tourState, setTourState] = useState<LoadState<TourDto>>({ phase: 'idle' })
  const [fileInput, setFileInput] = useState(props.initialPath ?? '')
  const [filePath, setFilePath] = useState(props.initialPath ?? '')
  const [cardState, setCardState] = useState<LoadState<FileExplanationDto>>({ phase: 'idle' })
  const [sourceState, setSourceState] = useState<LoadState<FileSourceDto>>({ phase: 'idle' })
  const [glossaryState, setGlossaryState] = useState<LoadState<GlossaryListDto>>({ phase: 'idle' })
  const [highlight, setHighlight] = useState<LineRange | null>(null)
  const [fileInputError, setFileInputError] = useState<string | undefined>(undefined)
  const [fileReloadTick, setFileReloadTick] = useState(0)

  useEffect(() => {
    if (rootInput !== '' || props.initialRoot !== undefined) return
    if (typeof cwd === 'string' && cwd !== '') setRootInput(cwd)
  }, [cwd, rootInput, props.initialRoot])

  useEffect(() => {
    if (filePath !== '' || props.initialPath === undefined) return
    setFilePath(props.initialPath)
    setFileInput(props.initialPath)
  }, [props.initialPath, filePath])

  // When mounted in the right sidebar, follow a new `params.path` navigation.
  useEffect(() => {
    if (props.initialPath === undefined || props.initialPath === '') return
    if (props.initialPath === filePath) return
    setFilePath(props.initialPath)
    setFileInput(props.initialPath)
    setTab('file')
    setHighlight(null)
  }, [props.initialPath, filePath])

  const loadRoot = useCallback(async (rootOverride?: string) => {
    const root = (rootOverride ?? rootInput).trim()
    if (root === '') {
      setMapState({ phase: 'error', error: '请先填写项目目录（绝对路径）' })
      return
    }
    if (!isAbsoluteFilePath(root)) {
      setMapState({ phase: 'error', error: '项目目录必须是绝对路径（以 / 开头）' })
      return
    }
    runtime.setRoot(root)
    setMapState({ phase: 'loading' })
    setTourState({ phase: 'idle' })
    if (snapshot.phase !== 'ready') {
      setMapState({ phase: 'error', error: L('panel.unavailable') })
      return
    }
    try {
      const map = await runtime.getWorkspaceMap({ root })
      setMapState({ phase: 'ready', value: map })
    } catch (error) {
      setMapState({ phase: 'error', error: messageOf(error) })
    }
  }, [rootInput, runtime, snapshot.phase, L])

  const loadTour = useCallback(async () => {
    const root = rootInput.trim()
    if (root === '' || !isAbsoluteFilePath(root)) {
      setTourState({ phase: 'error', error: '请先在上方填写并加载项目目录' })
      return
    }
    if (snapshot.phase !== 'ready') {
      setTourState({ phase: 'error', error: L('panel.unavailable') })
      return
    }
    setTourState({ phase: 'loading' })
    try {
      const tour = await runtime.getTour({ root })
      setTourState({ phase: 'ready', value: tour })
    } catch (error) {
      setTourState({ phase: 'error', error: messageOf(error) })
    }
  }, [rootInput, runtime, snapshot.phase, L])

  useEffect(() => {
    if (tab !== 'tour') return
    if (tourState.phase !== 'idle') return
    if (rootInput.trim() === '' || !isAbsoluteFilePath(rootInput.trim())) return
    if (snapshot.phase !== 'ready') return
    void loadTour()
  }, [tab, tourState.phase, rootInput, snapshot.phase, loadTour])

  useEffect(() => {
    if (tab !== 'glossary' || glossaryState.phase !== 'idle') return
    if (snapshot.phase !== 'ready') {
      setGlossaryState({ phase: 'ready', value: { terms: glossaryList() } })
      return
    }
    setGlossaryState({ phase: 'loading' })
    runtime.getGlossary()
      .then(result => setGlossaryState({ phase: 'ready', value: result }))
      .catch(() => setGlossaryState({ phase: 'ready', value: { terms: glossaryList() } }))
  }, [tab, glossaryState.phase, runtime, snapshot.phase])

  useEffect(() => {
    if (filePath === '') {
      setCardState({ phase: 'idle' })
      setSourceState({ phase: 'idle' })
      return
    }
    if (!isAbsoluteFilePath(filePath)) {
      setCardState({ phase: 'error', error: '文件路径必须是绝对路径（以 / 开头）' })
      setSourceState({ phase: 'idle' })
      return
    }
    if (snapshot.phase !== 'ready') {
      setCardState({ phase: 'error', error: L('panel.unavailable') })
      setSourceState({ phase: 'idle' })
      return
    }
    let cancelled = false
    setCardState({ phase: 'loading' })
    setSourceState({ phase: 'loading' })
    runtime.getFileCard({ path: filePath, ...(props.sessionId === undefined ? {} : { sessionId: props.sessionId }) })
      .then(card => { if (!cancelled) setCardState({ phase: 'ready', value: card }) })
      .catch((error: unknown) => { if (!cancelled) setCardState({ phase: 'error', error: messageOf(error) }) })
    runtime.getFileSource({ path: filePath })
      .then(source => { if (!cancelled) setSourceState({ phase: 'ready', value: source }) })
      .catch((error: unknown) => { if (!cancelled) setSourceState({ phase: 'error', error: messageOf(error) }) })
    return () => { cancelled = true }
  }, [filePath, props.sessionId, snapshot.phase, fileReloadTick, runtime, L])

  const loadFile = useCallback((pathOverride?: string) => {
    const next = (pathOverride ?? fileInput).trim()
    if (next === '') {
      setFileInputError('请填写要讲解的文件绝对路径')
      return
    }
    if (!isAbsoluteFilePath(next)) {
      setFileInputError('文件路径必须是绝对路径（以 / 开头）')
      return
    }
    setFileInputError(undefined)
    setTab('file')
    setHighlight(null)
    setFilePath(next)
    if (next === filePath) setFileReloadTick(tick => tick + 1)
  }, [fileInput, filePath])

  const jumpInPanel = useCallback((startLine: number, endLine?: number) => {
    setTab('file')
    setHighlight({ startLine, endLine: endLine ?? startLine })
  }, [])

  const openLocation = useCallback((path: string, line?: number) => {
    if (props.onOpenLocation !== undefined) {
      try {
        if (props.onOpenLocation(path, line)) return
      } catch {
        // Fall through to the inline panel file tab.
      }
    }
    setFileInput(path)
    setHighlight(line === undefined ? null : { startLine: line, endLine: line })
    setTab('file')
    setFilePath(path)
    setFileReloadTick(tick => tick + 1)
  }, [props.onOpenLocation])

  const mapRoot = useMemo<StructureNodeDto | undefined>(() => {
    const map = mapState.value
    if (map === undefined) return undefined
    return {
      id: 'root',
      kind: 'root',
      name: map.name,
      path: map.root,
      role: map.role,
      badges: map.badges,
      children: map.children,
    }
  }, [mapState.value])

  const statusText = snapshot.phase === 'ready'
    ? `${L('panel.ready')} · ${L('status.model')}：${snapshot.status?.modelMode === 'off' ? L('status.off') : L('status.auto')}`
    : snapshot.phase === 'connecting' ? L('panel.connecting') : L('panel.unavailable')
  const tabs: { id: PanelTab; label: string }[] = [
    { id: 'map', label: L('panel.tab.map') },
    { id: 'tour', label: L('panel.tab.tour') },
    { id: 'file', label: L('panel.tab.file') },
    { id: 'glossary', label: L('panel.tab.glossary') },
  ]
  const card = cardState.value
  const source = sourceState.value

  return (
    <div className="dsh-ce-panel" data-ce-panel data-ce-panel-variant={props.variant ?? 'main'} data-ce-runtime-phase={snapshot.phase}>
      <header className="dsh-ce-panel-head">
        <div>
          <h2 className="dsh-ce-panel-title">{L('panel.title')}</h2>
          <p className="dsh-ce-panel-subtitle">{L('panel.subtitle')}</p>
        </div>
        <span
          className="dsh-ce-status-pill"
          data-ce-host-status={snapshot.phase}
          data-ce-model-mode={snapshot.status?.modelMode ?? 'unknown'}
          title={statusText}
        >
          {statusText}
        </span>
      </header>

      <div className="dsh-ce-panel-root">
        <label className="dsh-ce-root-label" htmlFor="dsh-ce-root-input">{L('panel.root')}</label>
        <input
          id="dsh-ce-root-input"
          className="dsh-ce-input dsh-ce-root-input"
          type="text"
          value={rootInput}
          placeholder={L('panel.rootPlaceholder')}
          onChange={event => { setRootInput(event.target.value) }}
          onKeyDown={event => { if (event.key === 'Enter') void loadRoot() }}
          data-ce-root-input
        />
        <button
          type="button"
          className="dsh-ce-btn dsh-ce-btn-primary"
          data-ce-load-root
          onClick={() => { void loadRoot() }}
        >
          {L('panel.load')}
        </button>
      </div>

      {snapshot.phase === 'unavailable' ? (
        <div className="dsh-ce-panel-banner" data-ce-panel-banner>
          <ErrorLine message={snapshot.error ?? statusText} L={L} onRetry={() => { void runtime.refreshStatus() }} />
        </div>
      ) : null}

      <nav className="dsh-ce-panel-tabs" role="tablist" aria-label="代码讲解视图" data-ce-panel-tabs>
        {tabs.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className="dsh-ce-panel-tab"
            data-ce-panel-tab={item.id}
            data-ce-panel-tab-active={tab === item.id ? 'true' : 'false'}
            onClick={() => { setTab(item.id) }}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="dsh-ce-panel-content" role="tabpanel" data-ce-panel-content={tab}>
        {tab === 'map' ? (
          <section className="dsh-ce-map-view" data-ce-map-view>
            <h3 className="dsh-ce-section-title">{L('map.title')}</h3>
            {mapState.phase === 'idle' ? <p className="dsh-ce-hint">{L('map.loadHint')}</p> : null}
            {mapState.phase === 'loading' ? <LoadingLine L={L} /> : null}
            {mapState.phase === 'error' ? (
              <ErrorLine message={mapState.error ?? 'failed'} L={L} onRetry={() => { void loadRoot() }} />
            ) : null}
            {mapState.phase === 'ready' && mapState.value !== undefined ? (
              <>
                <p className="dsh-ce-map-stats" data-ce-map-stats>
                  {L('map.stats', {
                    files: mapState.value.stats.files,
                    dirs: mapState.value.stats.directories,
                    code: mapState.value.stats.codeFiles,
                  })}
                  {mapState.value.stats.truncated ? ` · ${L('map.truncated')}` : ''}
                  {mapState.value.stats.skipped.length > 0 ? ` · ${L('map.skipped')}${mapState.value.stats.skipped.join('、')}` : ''}
                </p>
                {mapRoot !== undefined ? (
                  <div className="dsh-ce-map-tree-wrap" data-ce-map-tree>
                    <StructureTree
                      nodes={[mapRoot]}
                      L={L}
                      onOpen={(path, line) => { openLocation(path, line) }}
                    />
                  </div>
                ) : null}
              </>
            ) : null}
            <button
              type="button"
              className="dsh-ce-btn dsh-ce-btn-small"
              data-ce-map-refresh
              onClick={() => { void loadRoot() }}
            >
              {L('common.refresh')}
            </button>
          </section>
        ) : null}

        {tab === 'tour' ? (
          <section className="dsh-ce-tour-view" data-ce-tour-view>
            <h3 className="dsh-ce-section-title">{L('tour.title')}</h3>
            <button
              type="button"
              className="dsh-ce-btn dsh-ce-btn-primary"
              data-ce-load-tour
              onClick={() => { void loadTour() }}
            >
              {L('tour.load')}
            </button>
            {tourState.phase === 'loading' ? <LoadingLine L={L} label={L('tour.loading')} /> : null}
            {tourState.phase === 'error' ? (
              <ErrorLine message={tourState.error ?? 'failed'} L={L} onRetry={() => { void loadTour() }} />
            ) : null}
            {tourState.phase === 'ready' && tourState.value !== undefined ? (
              <>
                <p className="dsh-ce-tour-title" data-ce-tour-title>{tourState.value.title}</p>
                {tourState.value.note === undefined ? null : (
                  <p className="dsh-ce-hint" data-ce-tour-note>{L('tour.note')}：{tourState.value.note}</p>
                )}
                <ol className="dsh-ce-tour-steps" data-ce-tour-steps>
                  {tourState.value.steps.map(step => (
                    <li key={`${step.order}-${step.path}-${step.startLine}`} className="dsh-ce-tour-step" data-ce-tour-step={step.order}>
                      <div className="dsh-ce-tour-step-head">
                        <span className="dsh-ce-chip">{L('tour.step', { n: step.order })}</span>
                        <strong>{step.title}</strong>
                      </div>
                      <p className="dsh-ce-tour-desc" data-ce-tour-desc>{step.description}</p>
                      <p className="dsh-ce-tour-evidence" data-ce-tour-evidence>依据：{step.evidence}</p>
                      <button
                        type="button"
                        className="dsh-ce-link-button"
                        data-ce-tour-jump
                        data-ce-tour-jump-path={step.path}
                        data-ce-tour-jump-line={step.startLine}
                        onClick={() => { openLocation(step.path, step.startLine) }}
                      >
                        {L('tour.go')}：{basenameOfPath(step.path)} 第 {step.startLine}–{step.endLine} 行
                      </button>
                    </li>
                  ))}
                </ol>
                {tourState.value.steps.length === 0 ? <p className="dsh-ce-hint">{L('common.empty')}</p> : null}
              </>
            ) : null}
          </section>
        ) : null}

        {tab === 'file' ? (
          <section className="dsh-ce-file-view" data-ce-file-view>
            <div className="dsh-ce-panel-root dsh-ce-file-input-row">
              <input
                className="dsh-ce-input dsh-ce-file-input"
                type="text"
                value={fileInput}
                placeholder={L('panel.filePathPlaceholder')}
                onChange={event => { setFileInput(event.target.value); setFileInputError(undefined) }}
                onKeyDown={event => { if (event.key === 'Enter') loadFile() }}
                aria-label={L('panel.filePathPlaceholder')}
                data-ce-file-input
              />
              <button
                type="button"
                className="dsh-ce-btn dsh-ce-btn-primary"
                data-ce-load-file
                onClick={() => { loadFile() }}
              >
                {L('panel.loadFile')}
              </button>
            </div>
            {fileInputError === undefined ? null : <p className="dsh-ce-error" role="alert">{fileInputError}</p>}
            {filePath === '' ? <p className="dsh-ce-hint" data-ce-file-empty>{L('panel.selectFile')}</p> : null}
            {filePath !== '' && cardState.phase === 'loading' ? <LoadingLine L={L} label="正在生成中文讲解…" /> : null}
            {filePath !== '' && cardState.phase === 'error' ? (
              <ErrorLine
                message={cardState.error ?? 'failed'}
                L={L}
                onRetry={() => { setFileReloadTick(tick => tick + 1) }}
              />
            ) : null}
            {card !== undefined ? (
              <>
                <FileCardView card={card} L={L} onJump={(line) => { jumpInPanel(line, line) }} />
                <div className="dsh-ce-file-grid">
                  <section className="dsh-ce-file-blocks" data-ce-file-blocks>
                    <h3 className="dsh-ce-section-title">{L('doc.blocksTitle')}（{card.blocks.length}）</h3>
                    <BlockList
                      blocks={card.blocks}
                      L={L}
                      onJump={(start, end) => { jumpInPanel(start, end) }}
                    />
                    <h3 className="dsh-ce-section-title">{L('doc.glossaryTitle')}（{card.glossary.length}）</h3>
                    <GlossaryHits
                      hits={card.glossary}
                      L={L}
                      onJump={(line) => { jumpInPanel(line, line) }}
                    />
                  </section>
                  <section className="dsh-ce-file-source" data-ce-file-source>
                    <header className="dsh-ce-source-head">
                      <strong>{L('panel.sourceTitle')}</strong>
                      {props.sessionId === undefined || props.onOpenLocation === undefined ? null : (
                        <button
                          type="button"
                          className="dsh-ce-btn dsh-ce-btn-small"
                          data-ce-open-in-editor
                          onClick={() => { openLocation(filePath, highlight?.startLine ?? 1) }}
                        >
                          {L('panel.openInEditor')}
                        </button>
                      )}
                    </header>
                    {sourceState.phase === 'loading' ? <LoadingLine L={L} /> : null}
                    {sourceState.phase === 'error' ? (
                      <ErrorLine
                        message={sourceState.error ?? 'failed'}
                        L={L}
                        onRetry={() => { setFileReloadTick(tick => tick + 1) }}
                      />
                    ) : null}
                    {source !== undefined ? (
                      <SourceLines text={source.text} L={L} highlight={highlight} truncated={source.truncated} />
                    ) : null}
                  </section>
                </div>
              </>
            ) : null}
          </section>
        ) : null}

        {tab === 'glossary' ? (
          <section className="dsh-ce-glossary-view" data-ce-glossary-view>
            <h3 className="dsh-ce-section-title">{L('glossary.bookTitle')}</h3>
            {glossaryState.phase === 'loading' ? <LoadingLine L={L} /> : null}
            {glossaryState.value !== undefined ? (
              <GlossaryBook terms={glossaryState.value.terms} L={L} />
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  )
}
