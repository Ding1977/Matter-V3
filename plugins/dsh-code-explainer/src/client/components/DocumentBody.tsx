/**
 * Document preview extension body: renders the Chinese file card, the official
 * read-only `code.viewer` (via renderFactorySlot) beside the block/glossary
 * panel, and selected-text explanation cards. Falls back to plain source when
 * the viewer factory or the explainer Remote is unavailable.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { FileExplanationDto, SelectionExplanationDto } from '../../shared/remote-types.ts'
import { translator, type Translate } from '../copy.ts'
import { parseFileAddress, resolveAbsolutePath } from '../file-address.ts'
import type { ClientRuntime } from '../runtime.ts'
import { BlockList, ErrorLine, FileCardView, GlossaryHits, LoadingLine, SelectionCard } from './Basic.tsx'

export interface DocumentBodyProps {
  readonly runtime: ClientRuntime
  readonly t?: (key: string, params?: Readonly<Record<string, string | number>>) => string
  readonly content?: { readonly kind?: string; readonly text?: string; readonly eof?: boolean }
  readonly wrap?: boolean
  readonly scrollportRef?: (scrollport: HTMLElement | null, navigation?: unknown) => void
  readonly resourceAddress?: string
  readonly sessionId?: string
  readonly renderFactorySlot?: (
    name: string,
    input: Readonly<Record<string, unknown>>,
    options?: { readonly fallback?: ReactNode },
  ) => ReactNode
  readonly useResource?: (address: string) => { readonly status?: string; readonly value?: { readonly absolutePath?: string } } | undefined
  readonly useProjection?: (key: string) => unknown
  readonly useSession?: <T>(selector: (session: { readonly cwd?: string }) => T) => T
  readonly useTabInfo?: () => {
    readonly tab?: {
      readonly contentId?: string
      readonly actions?: { readonly openResource?: (address: string, options?: Readonly<Record<string, unknown>>) => void }
    }
  }
}

interface CardState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error'
  readonly card?: FileExplanationDto
  readonly error?: string
}

interface SelectionState {
  readonly phase: 'idle' | 'loading' | 'ready' | 'error'
  readonly selection?: SelectionExplanationDto
  readonly error?: string
}

const noResource = (): { readonly status?: string; readonly value?: { readonly absolutePath?: string } } => ({ status: 'none' })
const noProjection = (): unknown => undefined
const noSession = <T,>(selector: (session: { readonly cwd?: string }) => T): T => selector({})
const noTabInfo = (): {
  readonly tab?: { readonly contentId?: string; readonly actions?: { readonly openResource?: (address: string, options?: Readonly<Record<string, unknown>>) => void } }
} => ({})

function isSelectionView(value: unknown): value is SelectionExplanationDto {
  return typeof value === 'object' && value !== null && 'role' in value
}

export function DocumentBody(props: DocumentBodyProps): ReactNode {
  const { runtime } = props
  const L: Translate = useMemo(() => translator(props.t), [props.t])
  const snapshot = useSyncExternalStore(runtime.subscribe, runtime.getSnapshot, runtime.getSnapshot)
  const useResource = props.useResource ?? noResource
  const useProjection = props.useProjection ?? noProjection
  const useSession = props.useSession ?? noSession
  const useTabInfo = props.useTabInfo ?? noTabInfo
  const resourceAddress = props.resourceAddress
  const meta = useResource(resourceAddress ?? '')
  const projected = useProjection('workingDirectory')
  const cwd = useSession(session => session?.cwd)
  const tabInfo = useTabInfo()
  const resolvedCwd = typeof projected === 'string' ? projected : cwd
  const path = resolveAbsolutePath({
    address: resourceAddress,
    metaAbsolutePath: meta?.value?.absolutePath,
    cwd: resolvedCwd,
  })
  const parsedAddress = resourceAddress === undefined ? undefined : parseFileAddress(resourceAddress)
  const sessionId = props.sessionId ?? (parsedAddress?.scope === 'session' ? parsedAddress.sessionId : undefined)
  const [cardState, setCardState] = useState<CardState>({ phase: 'idle' })
  const [selectionState, setSelectionState] = useState<SelectionState>({ phase: 'idle' })
  const [viewerFailed, setViewerFailed] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const navRef = useRef<{ revealLine?: (line: number) => void } | null>(null)
  const lastSelectionRef = useRef('')
  const sourceText = props.content?.kind === 'text' && typeof props.content.text === 'string' ? props.content.text : ''

  useEffect(() => {
    if (path === undefined) {
      setCardState({ phase: 'error', error: '无法从文件地址确定绝对路径' })
      return
    }
    if (snapshot.phase !== 'ready') {
      setCardState({ phase: 'error', error: L('doc.serverNote') })
      return
    }
    let cancelled = false
    setCardState({ phase: 'loading' })
    runtime.getFileCard({ path, ...(sessionId === undefined ? {} : { sessionId }) })
      .then(card => { if (!cancelled) setCardState({ phase: 'ready', card }) })
      .catch((error: unknown) => {
        if (!cancelled) setCardState({ phase: 'error', error: error instanceof Error ? error.message : String(error) })
      })
    return () => { cancelled = true }
  }, [path, sessionId, snapshot.phase, reloadTick, runtime, L])

  useEffect(() => {
    setSelectionState({ phase: 'idle' })
    lastSelectionRef.current = ''
  }, [path])

  const bindScrollport = useCallback((element: HTMLElement | null, navigation?: unknown) => {
    navRef.current = (typeof navigation === 'object' && navigation !== null)
      ? navigation as { revealLine?: (line: number) => void }
      : null
    props.scrollportRef?.(element, navigation)
  }, [props.scrollportRef])

  const jumpTo = useCallback((startLine: number, endLine?: number) => {
    void endLine
    const nav = navRef.current
    if (nav !== null && typeof nav.revealLine === 'function') {
      try { nav.revealLine(startLine) } catch { /* viewer may be reloading */ }
    }
    const actions = tabInfo?.tab?.actions
    if (resourceAddress !== undefined && typeof actions?.openResource === 'function') {
      try { actions.openResource(resourceAddress, { params: { line: startLine } }) } catch { /* wiring guard */ }
    }
  }, [resourceAddress, tabInfo])

  const handleMouseUp = useCallback(() => {
    if (path === undefined || snapshot.phase !== 'ready') return
    if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return
    const selected = window.getSelection()?.toString().trim() ?? ''
    if (selected.length < 2 || selected.length > 2000) return
    if (selected === lastSelectionRef.current) return
    lastSelectionRef.current = selected
    setSelectionState({ phase: 'loading' })
    runtime.explainSelection({ path, selectedText: selected })
      .then(selection => setSelectionState({ phase: 'ready', selection }))
      .catch((error: unknown) => setSelectionState({
        phase: 'error',
        error: error instanceof Error ? error.message : String(error),
      }))
  }, [path, runtime, snapshot.phase])

  const card = cardState.card
  const renderViewer = (): ReactNode => {
    if (props.renderFactorySlot !== undefined && !viewerFailed) {
      try {
        const viewer = props.renderFactorySlot('code.viewer', {
          code: sourceText,
          path,
          wrap: props.wrap === true,
          partial: props.content?.eof === false,
          scrollportRef: bindScrollport,
          onLoadFailure: () => { setViewerFailed(true) },
        }, {
          fallback: <pre className="dsh-ce-code-fallback" data-ce-code-fallback>{sourceText}</pre>,
        })
        if (viewer !== undefined && viewer !== null) return viewer
      } catch {
        // Fall through to the plain source fallback.
      }
    }
    return <pre className="dsh-ce-code-fallback" data-ce-code-fallback>{sourceText || '（源码尚未加载）'}</pre>
  }

  return (
    <div className="dsh-ce-doc" data-ce-document data-ce-document-path={path ?? ''} data-ce-document-phase={cardState.phase}>
      {card === undefined ? (
        <div className="dsh-ce-card dsh-ce-doc-placeholder">
          {cardState.phase === 'loading' || cardState.phase === 'idle'
            ? <LoadingLine L={L} label="正在生成中文讲解卡片…" />
            : (
              <ErrorLine
                message={cardState.error ?? '未知错误'}
                L={L}
                {...(snapshot.phase === 'ready'
                  ? { onRetry: () => { setReloadTick(tick => tick + 1) } }
                  : {})}
              />
            )}
          <p className="dsh-ce-hint">{L('doc.fileLabel')}：{path ?? '（未确定）'}</p>
        </div>
      ) : (
        <FileCardView card={card} L={L} onJump={(line) => { jumpTo(line) }} />
      )}

      <div className="dsh-ce-doc-grid">
        <section className="dsh-ce-source-area" aria-label="代码与源码">
          <header className="dsh-ce-source-head">
            <strong>{L('doc.fileLabel')}：{path === undefined ? '（未确定）' : path.replace(/\\/g, '/').split('/').pop()}</strong>
            {viewerFailed ? <span className="dsh-ce-chip" data-ce-viewer-fallback>{L('doc.viewerUnavailable')}</span> : null}
          </header>
          <div className="dsh-ce-source-viewer" onMouseUp={handleMouseUp} data-ce-source-viewer>
            {renderViewer()}
          </div>
          <p className="dsh-ce-hint" data-ce-selection-hint>{L('doc.selectionHint')}</p>
        </section>

        <aside className="dsh-ce-doc-side" data-ce-doc-side>
          {card === undefined ? null : (
            <>
              <h3 className="dsh-ce-section-title">{L('doc.blocksTitle')}（{card.blocks.length}）</h3>
              <BlockList blocks={card.blocks} L={L} onJump={(start, end) => { jumpTo(start, end) }} />
              <h3 className="dsh-ce-section-title">{L('doc.glossaryTitle')}（{card.glossary.length}）</h3>
              <GlossaryHits hits={card.glossary} L={L} onJump={(line) => { jumpTo(line) }} />
            </>
          )}
        </aside>
      </div>

      {selectionState.phase === 'idle' ? null : (
        <div className="dsh-ce-selection-overlay" data-ce-selection-overlay>
          {selectionState.phase === 'loading' ? <LoadingLine L={L} label={L('doc.selectionLoading')} /> : null}
          {selectionState.phase === 'error' ? (
            <ErrorLine
              message={selectionState.error ?? 'failed'}
              L={L}
              onRetry={() => { lastSelectionRef.current = ''; setSelectionState({ phase: 'idle' }) }}
            />
          ) : null}
          {selectionState.phase === 'ready' && isSelectionView(selectionState.selection) ? (
            <SelectionCard
              selection={selectionState.selection}
              L={L}
              onJump={(start, end) => { jumpTo(start, end) }}
              onClose={() => { lastSelectionRef.current = ''; setSelectionState({ phase: 'idle' }) }}
            />
          ) : null}
        </div>
      )}
    </div>
  )
}
