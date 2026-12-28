/** Shared presentational pieces for the explainer panel and the document preview. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type {
  BlockExplanationDto,
  BlockKind,
  FileExplanationDto,
  GlossaryHitDto,
  GlossaryTermDto,
  LineRange,
  SelectionExplanationDto,
  StructureNodeDto,
} from '../../shared/remote-types.ts'
import type { LabelKey } from '../copy.ts'

export type Translate = (key: LabelKey, params?: Readonly<Record<string, string | number>>) => string

const BLOCK_KIND_LABELS: Record<BlockKind, string> = {
  header: '顶部说明',
  imports: '导入依赖',
  function: '函数',
  method: '方法',
  class: '类',
  type: '类型约定',
  constant: '常量',
  export: '导出',
  comment: '说明注释',
  section: '代码段',
  'python-function': '函数',
  'python-class': '类',
}

export function blockKindLabel(kind: BlockKind): string {
  return BLOCK_KIND_LABELS[kind] ?? '代码段'
}

export function basenameOf(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  const index = normalized.lastIndexOf('/')
  return index === -1 ? normalized : normalized.slice(index + 1)
}

function modelBadgeText(card: FileExplanationDto, L: Translate): string {
  return card.model.isModel ? card.model.label : L('fileCard.modelMissing')
}

function BadgeChips({ badges, L }: { badges: readonly ('entry' | 'core' | 'peripheral')[]; L: Translate }): ReactNode {
  return (
    <span className="dsh-ce-badge-row" data-ce-badges>
      {badges.map(badge => (
        <span key={badge} className="dsh-ce-chip" data-ce-badge={badge}>
          {L(`badge.${badge}`)}
        </span>
      ))}
    </span>
  )
}

export function ErrorLine({ message, onRetry, L }: { message: string; onRetry?: () => void; L: Translate }): ReactNode {
  return (
    <div className="dsh-ce-error" role="alert" data-ce-error>
      <span>{L('common.error')}{message}</span>
      {onRetry === undefined ? null : (
        <button type="button" className="dsh-ce-btn dsh-ce-btn-small" onClick={onRetry}>{L('common.retry')}</button>
      )}
    </div>
  )
}

export function LoadingLine({ L, label }: { L: Translate; label?: string }): ReactNode {
  return <p className="dsh-ce-loading" role="status" data-ce-loading>{label ?? L('common.loading')}</p>
}

/** File-level card with the three reading levels: one line, analogy, expanded details. */
export function FileCardView({
  card, L, onJump,
}: {
  card: FileExplanationDto
  L: Translate
  onJump?: (line: number) => void
}): ReactNode {
  const [tab, setTab] = useState<'oneLiner' | 'analogy' | 'detail'>('oneLiner')
  useEffect(() => { setTab('oneLiner') }, [card.path, card.contentHash])
  const tabs: { id: 'oneLiner' | 'analogy' | 'detail'; label: string }[] = [
    { id: 'oneLiner', label: L('fileCard.oneLiner') },
    { id: 'analogy', label: L('fileCard.analogy') },
    { id: 'detail', label: L('fileCard.detail') },
  ]
  return (
    <section className="dsh-ce-card dsh-ce-filecard" data-ce-file-card data-ce-content-hash={card.contentHash}>
      <header className="dsh-ce-filecard-head">
        <div className="dsh-ce-filecard-title">
          <span className="dsh-ce-filecard-name" data-ce-file-name>{basenameOf(card.path)}</span>
          <span className="dsh-ce-kind-tag" data-ce-kind={card.classification.kind}>{card.classification.role.split('：')[0] ?? card.classification.kind}</span>
          <BadgeChips badges={card.classification.badges} L={L} />
        </div>
        <div className="dsh-ce-meta-chips">
          <span
            className="dsh-ce-model-badge"
            data-ce-model-state={card.model.isModel ? 'model' : 'fallback'}
            data-ce-model-label={modelBadgeText(card, L)}
            title={card.model.isModel ? card.model.label : '没有可用的模型服务，当前由本地结构规则生成中文讲解'}
          >
            {card.model.isModel ? card.model.label : L('fileCard.modelMissing')}
          </span>
          {card.fromCache ? <span className="dsh-ce-chip" data-ce-from-cache>{L('fileCard.cached')}</span> : null}
        </div>
      </header>
      <p className="dsh-ce-file-role" data-ce-classification-role>
        <strong>{L('fileCard.classification')}：</strong>{card.classification.role}
      </p>
      <div className="dsh-ce-tabs" role="tablist" aria-label="讲解详细程度" data-ce-card-tabs>
        {tabs.map(item => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className="dsh-ce-tab"
            data-ce-tab={item.id}
            data-ce-tab-active={tab === item.id ? 'true' : 'false'}
            onClick={() => { setTab(item.id) }}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="dsh-ce-card-body" role="tabpanel" data-ce-card-pane={tab}>
        {tab === 'oneLiner' ? <p className="dsh-ce-oneliner" data-ce-one-liner>{card.summary.oneLiner}</p> : null}
        {tab === 'analogy' ? <p className="dsh-ce-analogy" data-ce-analogy>{card.summary.analogy}</p> : null}
        {tab === 'detail' ? (
          <div className="dsh-ce-detail" data-ce-detail-expanded="true">
            {card.summary.detail.split('\n').map((line, index) => (
              <p key={index} className="dsh-ce-detail-line">{line}</p>
            ))}
          </div>
        ) : null}
      </div>
      {card.degradedReason === undefined ? null : (
        <p className="dsh-ce-degraded" data-ce-degraded-reason>{card.degradedReason}</p>
      )}
      <footer className="dsh-ce-filecard-foot">
        <button
          type="button"
          className="dsh-ce-link-button"
          data-ce-evidence
          data-ce-jump-line={1}
          disabled={onJump === undefined}
          onClick={() => onJump?.(1)}
        >
          依据：第 1–{Math.max(1, card.totalLines)} 行（文件整体）· 点击跳到代码
        </button>
        <span className="dsh-ce-foot-meta">
          {card.totalLines} 行 · {card.language} · {card.classification.reasons.join('；')}
        </span>
      </footer>
    </section>
  )
}

/** One block card: what it does, when it is used, partners and clickable line evidence. */
export function BlockCard({
  block, L, onJump, onClose, compact = false,
}: {
  block: BlockExplanationDto
  L: Translate
  onJump?: (startLine: number, endLine: number) => void
  onClose?: () => void
  compact?: boolean
}): ReactNode {
  return (
    <article className="dsh-ce-blockcard" data-ce-block-card data-ce-block-id={block.id} data-ce-block-name={block.name}>
      <header className="dsh-ce-blockcard-head">
        <div>
          <span className="dsh-ce-chip" data-ce-block-kind={block.kind}>{blockKindLabel(block.kind)}</span>
          <strong className="dsh-ce-block-name" data-ce-block-card-name>{block.name}</strong>
        </div>
        <div className="dsh-ce-blockcard-actions">
          <span className="dsh-ce-chip" data-ce-classified-by={block.classifiedBy}>
            {block.classifiedBy === 'model' ? L('blocks.byModel') : L('blocks.byRule')}
          </span>
          {onClose === undefined ? null : (
            <button type="button" className="dsh-ce-icon-btn" aria-label={L('common.close')} onClick={onClose}>×</button>
          )}
        </div>
      </header>
      <dl className="dsh-ce-blockcard-fields">
        <div><dt>{L('blocks.role')}</dt><dd data-ce-block-role>{block.role}</dd></div>
        <div><dt>{L('blocks.when')}</dt><dd data-ce-block-when>{block.whenUsed}</dd></div>
        <div>
          <dt>{L('blocks.partners')}</dt>
          <dd data-ce-block-partners>
            {block.partners.length > 0 ? block.partners.join('、') : L('common.none')}
          </dd>
        </div>
      </dl>
      <footer className="dsh-ce-blockcard-foot">
        <button
          type="button"
          className="dsh-ce-link-button"
          data-ce-block-evidence
          data-ce-jump-line={block.startLine}
          disabled={onJump === undefined}
          onClick={() => onJump?.(block.startLine, block.endLine)}
        >
          {L('blocks.evidence', { start: block.startLine, end: block.endLine })}
        </button>
        {compact || block.signature === undefined ? null : <code className="dsh-ce-signature">{block.signature}</code>}
      </footer>
    </article>
  )
}

/** Clickable block list with a hover summary popover and a clicked full card. */
export function BlockList({
  blocks, L, onJump,
}: {
  blocks: readonly BlockExplanationDto[]
  L: Translate
  onJump?: (startLine: number, endLine: number) => void
}): ReactNode {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined)
  const [hoveredId, setHoveredId] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (selectedId !== undefined && !blocks.some(block => block.id === selectedId)) setSelectedId(undefined)
  }, [blocks, selectedId])
  const selected = blocks.find(block => block.id === selectedId)
  const hovered = blocks.find(block => block.id === hoveredId && block.id !== selectedId)
  return (
    <div className="dsh-ce-blocklist" data-ce-block-list>
      <p className="dsh-ce-hint">{L('blocks.hint')}</p>
      <ul className="dsh-ce-block-items">
        {blocks.map(block => (
          <li key={block.id} className="dsh-ce-block-item-li">
            <button
              type="button"
              className="dsh-ce-block-item"
              data-ce-block-item={block.id}
              data-ce-block-selected={selectedId === block.id ? 'true' : 'false'}
              aria-expanded={selectedId === block.id}
              onMouseEnter={() => { setHoveredId(block.id) }}
              onMouseLeave={() => { setHoveredId(current => current === block.id ? undefined : current) }}
              onFocus={() => { setHoveredId(block.id) }}
              onBlur={() => { setHoveredId(current => current === block.id ? undefined : current) }}
              onClick={() => { setSelectedId(current => current === block.id ? undefined : block.id) }}
            >
              <span className="dsh-ce-chip">{blockKindLabel(block.kind)}</span>
              <span className="dsh-ce-block-item-name">{block.name}</span>
              <span className="dsh-ce-block-item-range">第 {block.startLine}–{block.endLine} 行</span>
            </button>
            {hovered?.id === block.id ? (
              <div className="dsh-ce-hover-card" role="tooltip" data-ce-hover-card data-ce-hover-block={block.id}>
                <strong>{block.name}</strong>
                <p>{block.role}</p>
                <p className="dsh-ce-hover-evidence">依据：第 {block.startLine}–{block.endLine} 行（点击展开卡片）</p>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {selected === undefined ? null : (
        <div className="dsh-ce-block-popover" role="dialog" aria-label={`${selected.name} 的中文讲解卡片`} data-ce-block-popover>
          <BlockCard block={selected} L={L} onJump={onJump} onClose={() => { setSelectedId(undefined) }} />
        </div>
      )}
    </div>
  )
}

/** First-occurrence glossary annotations for one file; every row jumps to its evidence line. */
export function GlossaryHits({
  hits, L, onJump,
}: {
  hits: readonly GlossaryHitDto[]
  L: Translate
  onJump?: (line: number) => void
}): ReactNode {
  if (hits.length === 0) {
    return <p className="dsh-ce-hint" data-ce-glossary-hits-empty>{L('common.empty')}</p>
  }
  return (
    <ul className="dsh-ce-glossary-hits" data-ce-glossary-hits>
      {hits.map(hit => (
        <li key={`${hit.term}-${hit.line}`} className="dsh-ce-glossary-hit" data-ce-glossary-term={hit.term}>
          <button
            type="button"
            className="dsh-ce-glossary-hit-btn"
            data-ce-glossary-hit-btn
            data-ce-jump-line={hit.line}
            disabled={onJump === undefined}
            onClick={() => { onJump?.(hit.line) }}
          >
            <span className="dsh-ce-glossary-line">{L('glossary.line', { line: hit.line })}</span>
            <strong>{hit.term}</strong>
            <span className="dsh-ce-glossary-zh">{hit.zh}</span>
            <span className="dsh-ce-glossary-explanation">{hit.explanation}</span>
            {hit.count > 1 ? <span className="dsh-ce-glossary-count">（全文共 {hit.count} 次）</span> : null}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Searchable full glossary book. */
export function GlossaryBook({ terms, L }: { terms: readonly GlossaryTermDto[]; L: Translate }): ReactNode {
  const [query, setQuery] = useState('')
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (q === '') return terms
    return terms.filter(term => term.term.toLowerCase().includes(q) || term.zh.includes(q) || term.explanation.includes(q))
  }, [terms, query])
  return (
    <div className="dsh-ce-glossary-book" data-ce-glossary-book>
      <input
        type="search"
        className="dsh-ce-input"
        value={query}
        onInput={event => { setQuery(event.currentTarget.value) }}
        placeholder={L('glossary.search')}
        aria-label={L('glossary.search')}
      />
      <table className="dsh-ce-glossary-table">
        <thead>
          <tr><th>英文术语</th><th>{L('glossary.zh')}</th><th>{L('glossary.explain')}</th></tr>
        </thead>
        <tbody>
          {filtered.map(term => (
            <tr key={term.term}>
              <td><code>{term.term}</code></td>
              <td>{term.zh}</td>
              <td>{term.explanation}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {filtered.length === 0 ? <p className="dsh-ce-hint">{L('common.empty')}</p> : null}
    </div>
  )
}

/** Read-only source viewer with per-line numbers and range highlight. */
export function SourceLines({
  text, L, highlight, truncated,
}: {
  text: string
  L: Translate
  highlight?: LineRange | null
  truncated?: boolean
}): ReactNode {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const lines = useMemo(() => {
    if (text === '') return []
    return text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
  }, [text])
  const shown = lines.slice(0, 2000)
  useEffect(() => {
    if (highlight === undefined || highlight === null) return
    const container = containerRef.current
    if (container === null || typeof container.querySelector !== 'function') return
    const target = container.querySelector(`[data-ce-line="${highlight.startLine}"]`)
    if (target !== null && typeof (target as HTMLElement).scrollIntoView === 'function') {
      (target as HTMLElement).scrollIntoView({ block: 'center' })
    }
  }, [highlight])
  return (
    <div className="dsh-ce-source" ref={containerRef} data-ce-source-lines tabIndex={0} aria-label="只读源码">
      {shown.map((line, index) => {
        const lineNo = index + 1
        const inRange = highlight !== undefined && highlight !== null && lineNo >= highlight.startLine && lineNo <= highlight.endLine
        return (
          <div
            key={lineNo}
            className="dsh-ce-source-row"
            data-ce-line={lineNo}
            data-ce-highlight={inRange ? 'true' : 'false'}
          >
            <span className="dsh-ce-source-no" aria-hidden="true">{lineNo}</span>
            <code className="dsh-ce-source-text">{line === '' ? ' ' : line}</code>
          </div>
        )
      })}
      {lines.length > shown.length || truncated === true ? (
        <p className="dsh-ce-hint" data-ce-source-truncated>
          {L('common.truncated')}（显示前 {shown.length} 行）
        </p>
      ) : null}
    </div>
  )
}

/** Selected-text explanation card shown in the document preview. */
export function SelectionCard({
  selection, L, onJump, onClose,
}: {
  selection: SelectionExplanationDto
  L: Translate
  onJump?: (startLine: number, endLine: number) => void
  onClose?: () => void
}): ReactNode {
  return (
    <article className="dsh-ce-card dsh-ce-selection-card" data-ce-selection-card data-ce-selection-range={`${selection.startLine}-${selection.endLine}`}>
      <header className="dsh-ce-blockcard-head">
        <strong>{L('doc.selectionTitle')}</strong>
        <button type="button" className="dsh-ce-icon-btn" aria-label={L('doc.selectionClose')} onClick={onClose}>×</button>
      </header>
      <blockquote className="dsh-ce-selected-text" data-ce-selected-text>“{selection.selectedText}”</blockquote>
      <dl className="dsh-ce-blockcard-fields">
        <div><dt>{L('blocks.role')}</dt><dd data-ce-selection-role>{selection.role}</dd></div>
        <div><dt>{L('blocks.when')}</dt><dd data-ce-selection-when>{selection.whenUsed}</dd></div>
        <div>
          <dt>{L('blocks.partners')}</dt>
          <dd data-ce-selection-partners>{selection.partners.length > 0 ? selection.partners.join('、') : L('common.none')}</dd>
        </div>
      </dl>
      {selection.note === undefined ? null : <p className="dsh-ce-hint" data-ce-selection-note>{selection.note}</p>}
      <footer className="dsh-ce-blockcard-foot">
        <button
          type="button"
          className="dsh-ce-link-button"
          data-ce-selection-evidence
          data-ce-jump-line={selection.lineEvidence.startLine}
          disabled={onJump === undefined}
          onClick={() => onJump?.(selection.evidence.startLine, selection.evidence.endLine)}
        >
          依据：第 {selection.evidence.startLine}–{selection.evidence.endLine} 行（点击跳到代码）
        </button>
        <span className="dsh-ce-chip">{selection.classifiedBy === 'model' ? L('blocks.byModel') : L('blocks.byRule')}</span>
      </footer>
    </article>
  )
}

/** One tree row in the structure map. */
export function StructureTree({
  nodes, L, onOpen, depth = 0,
}: {
  nodes: readonly StructureNodeDto[]
  L: Translate
  onOpen: (path: string, line?: number) => void
  depth?: number
}): ReactNode {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const toggle = (id: string): void => {
    setCollapsed(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  return (
    <ul className="dsh-ce-tree" data-ce-tree-depth={depth}>
      {nodes.map(node => {
        const hasChildren = node.children !== undefined && node.children.length > 0
        const isCollapsed = collapsed.has(node.id)
        if (node.kind === 'directory' || node.kind === 'root') {
          return (
            <li key={node.id} className="dsh-ce-tree-node" data-ce-tree-kind={node.kind} data-ce-tree-path={node.path}>
              <div className="dsh-ce-tree-row">
                <button
                  type="button"
                  className="dsh-ce-tree-toggle"
                  aria-expanded={!isCollapsed}
                  aria-label={isCollapsed ? L('map.expand') : L('map.collapse')}
                  onClick={() => { toggle(node.id) }}
                >
                  {isCollapsed ? '▸' : '▾'}
                </button>
                <span className="dsh-ce-tree-name">{node.name}</span>
                <BadgeChips badges={node.badges} L={L} />
                <span className="dsh-ce-tree-role">{node.role}</span>
              </div>
              {!isCollapsed && hasChildren ? (
                <StructureTree nodes={node.children ?? []} L={L} onOpen={onOpen} depth={depth + 1} />
              ) : null}
            </li>
          )
        }
        if (node.kind === 'section') {
          return (
            <li key={node.id} className="dsh-ce-tree-node" data-ce-tree-kind="section">
              <button
                type="button"
                className="dsh-ce-tree-leaf"
                data-ce-tree-leaf
                onClick={() => { onOpen(node.path, node.line?.startLine) }}
              >
                <span className="dsh-ce-tree-leaf-marker">●</span>
                <span className="dsh-ce-tree-name">{node.name}</span>
                <span className="dsh-ce-tree-role">{node.role}</span>
              </button>
            </li>
          )
        }
        return (
          <li key={node.id} className="dsh-ce-tree-node" data-ce-tree-kind="file" data-ce-tree-path={node.path}>
            <button
              type="button"
              className="dsh-ce-tree-leaf"
              data-ce-tree-leaf
              data-ce-tree-file={node.name}
              onClick={() => { onOpen(node.path) }}
            >
              <span className="dsh-ce-tree-leaf-marker">■</span>
              <span className="dsh-ce-tree-name">{node.name}</span>
              <BadgeChips badges={node.badges} L={L} />
              <span className="dsh-ce-tree-role">{node.role}</span>
              {node.lines === undefined ? null : <span className="dsh-ce-tree-lines">{node.lines} 行</span>}
            </button>
            {hasChildren ? <StructureTree nodes={node.children ?? []} L={L} onOpen={onOpen} depth={depth + 1} /> : null}
          </li>
        )
      })}
    </ul>
  )
}
