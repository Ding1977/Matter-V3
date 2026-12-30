/**
 * Lightweight block editor for mail drafts.
 *
 * The body is one editing surface with a compact toolbar for the active block:
 * type, heading level, todo state, move and delete live in the toolbar, and new
 * blocks come from the "add block" menu instead of a row of permanent buttons.
 *
 * Pure React + CSS Modules: no vendor stylesheet, no document head/body writes,
 * no global registry and no component library. All visible copy comes through
 * the injected translator so the editor follows the host language.
 */
import { useEffect, useRef, useState, type FocusEvent as ReactFocusEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Block } from '../../vendor/blocks/index.ts'
import {
  editorBlocksToHost, hostToEditorBlocks, retargetEditorBlock, type EditorBlock,
} from '../domain/editor-blocks.ts'
import { Button, IconButton, Select, TextArea } from './ui.tsx'
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react'
import styles from './BlockEditor.module.css'

export interface BlockEditorProps {
  readonly blocks: readonly Block[]
  readonly onChange: (next: readonly Block[]) => void
  readonly editable: boolean
  /** Server-owned blocks (reply/forward quote) render read-only and cannot be moved or removed. */
  readonly readOnlyBlock?: (block: Block) => boolean
  readonly ariaLabel: string
  readonly tr: (key: string, params?: Record<string, string | number>) => string
}

const TYPES: EditorBlock['type'][] = ['paragraph', 'heading', 'bulletList', 'orderedList', 'todo', 'quote', 'code', 'image', 'divider']
const ADD_TYPES: EditorBlock['type'][] = ['paragraph', 'heading', 'bulletList', 'orderedList', 'todo', 'quote', 'code', 'image', 'divider']

let serial = 0
function nextId(): string {
  serial += 1
  return `mail-blk-${Date.now().toString(36)}-${serial}`
}

function blank(type: EditorBlock['type']): EditorBlock {
  const id = nextId()
  switch (type) {
    case 'paragraph': return { id, rev: 1, type: 'paragraph', text: '' }
    case 'heading': return { id, rev: 1, type: 'heading', level: 1, text: '' }
    case 'bulletList': return { id, rev: 1, type: 'bulletList', items: [''] }
    case 'orderedList': return { id, rev: 1, type: 'orderedList', start: 1, items: [''] }
    case 'todo': return { id, rev: 1, type: 'todo', checked: false, text: '' }
    case 'quote': return { id, rev: 1, type: 'quote', text: '' }
    case 'divider': return { id, rev: 1, type: 'divider' }
    case 'code': return { id, rev: 1, type: 'code', code: '' }
    case 'image': return { id, rev: 1, type: 'image', url: '', caption: '' }
  }
}

export function BlockEditor({ blocks, onChange, editable, readOnlyBlock, ariaLabel, tr }: BlockEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const toolbarRef = useRef<HTMLDivElement>(null)
  const toolbarFocusRef = useRef<HTMLElement | null>(null)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const [rows, setRows] = useState<EditorBlock[]>(() => hostToEditorBlocks(blocks))
  const [activeIndex, setActiveIndex] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const pendingFocus = useRef<number | null>(null)
  const lastEmitted = useRef<string>(JSON.stringify(blocks))
  const previous = useRef<readonly Block[]>(blocks)
  // The parent's blocks ref can be one render behind the latest edit; always resolve quote ownership from the newest emission.
  const latestBlocks = useRef<readonly Block[]>(blocks)

  // Adopt server-side blocks (for example a restored reply quote) unless the
  // incoming value is the exact tree this editor just emitted.
  useEffect(() => {
    const key = JSON.stringify(blocks)
    if (key === lastEmitted.current) return
    lastEmitted.current = key
    previous.current = blocks
    latestBlocks.current = blocks
    setRows(hostToEditorBlocks(blocks))
  }, [blocks])

  // Focus a newly added block once its row is mounted; the host dialog owns initial focus.
  useEffect(() => {
    const index = pendingFocus.current
    if (index === null) return
    pendingFocus.current = null
    const section = rootRef.current?.querySelectorAll<HTMLElement>('[data-block-id]')[index]
    const target = section?.querySelector<HTMLElement>('textarea, input')
    target?.focus()
  }, [rows])

  // Close the add-block menu on an outside pointer press, and move keyboard focus
  // into the menu when it opens so Escape closes the menu before the compose dialog.
  useEffect(() => {
    if (!menuOpen) return
    const doc = rootRef.current?.ownerDocument ?? document
    const outside = (event: Event): void => {
      const target = event.target as Node | null
      if (target !== null && menuWrapRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    doc.addEventListener('pointerdown', outside, true)
    menuWrapRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    return () => doc.removeEventListener('pointerdown', outside, true)
  }, [menuOpen])

  const commit = (next: EditorBlock[]): void => {
    setRows(next)
    const host = editorBlocksToHost(next, previous.current)
    previous.current = host
    latestBlocks.current = host
    lastEmitted.current = JSON.stringify(host)
    onChange(host)
  }

  const patchRow = (index: number, patch: Partial<EditorBlock>): void => {
    const next = rows.map((row, i) => i === index ? { ...row, ...patch } as EditorBlock : row)
    commit(next)
  }

  const changeType = (index: number, type: EditorBlock['type']): void => {
    const current = rows[index]
    if (!current) return
    // Preserve compatible content instead of replacing the row with a blank block.
    const replacement = retargetEditorBlock(current, type)
    commit(rows.map((row, i) => i === index ? replacement : row))
  }

  const move = (index: number, delta: -1 | 1): void => {
    const target = index + delta
    if (target < 0 || target >= rows.length) return
    const next = [...rows]
    const [item] = next.splice(index, 1)
    if (item) next.splice(target, 0, item)
    commit(next)
    setActiveIndex(target)
  }

  const remove = (index: number): void => {
    const next = rows.filter((_, i) => i !== index)
    commit(next)
    setActiveIndex(Math.max(0, Math.min(index, next.length - 1)))
  }

  const add = (type: EditorBlock['type']): void => {
    const index = rows.length
    commit([...rows, blank(type)])
    setActiveIndex(index)
    pendingFocus.current = index
    setMenuOpen(false)
  }

  const safeIndex = rows.length === 0 ? -1 : Math.min(activeIndex, rows.length - 1)
  const activeRow = safeIndex >= 0 ? rows[safeIndex] : undefined
  const activeHostBlock = activeRow === undefined ? undefined : latestBlocks.current.find(block => block.id === activeRow.id)
  const activeLocked = activeHostBlock !== undefined && readOnlyBlock !== undefined && readOnlyBlock(activeHostBlock)
  const activeWritable = editable && activeRow !== undefined && !activeLocked
  const menuItems = (): HTMLElement[] => {
    const doc = rootRef.current?.ownerDocument ?? document
    return [...doc.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(item => menuWrapRef.current?.contains(item))
  }
  const toolbarItems = (): HTMLElement[] => {
    const root = toolbarRef.current
    if (!root) return []
    return [...root.querySelectorAll<HTMLElement>('button:not(:disabled):not([role="menuitem"]), select:not(:disabled), input:not(:disabled)')]
  }
  const syncToolbarTabStop = (preferred?: HTMLElement | null): void => {
    const items = toolbarItems()
    if (items.length === 0) return
    const remembered = preferred ?? toolbarFocusRef.current
    const active = remembered !== null && items.includes(remembered) ? remembered : items[0]!
    for (const item of items) item.tabIndex = item === active ? 0 : -1
  }
  // Roving tabindex: the toolbar is one Tab stop; arrows move between its enabled controls.
  useEffect(() => {
    if (editable) syncToolbarTabStop()
  })
  const onToolbarFocus = (event: ReactFocusEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement
    if (!toolbarItems().includes(target)) return
    toolbarFocusRef.current = target
    syncToolbarTabStop(target)
  }
  const onToolbarKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return
    const items = toolbarItems()
    const current = items.indexOf(event.target as HTMLElement)
    if (current < 0 || items.length === 0) return
    event.preventDefault()
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? items.length - 1
        : (current + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length
    const target = items[next]
    if (!target) return
    toolbarFocusRef.current = target
    syncToolbarTabStop(target)
    target.focus()
  }
  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setMenuOpen(false)
      menuWrapRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = menuItems()
    if (items.length === 0) return
    const currentIndex = items.indexOf(event.target as HTMLElement)
    const delta = event.key === 'ArrowDown' ? 1 : -1
    const next = (currentIndex + delta + items.length) % items.length
    items[next]?.focus()
  }

  return <div ref={rootRef} className={styles.editor} aria-label={ariaLabel} role="group" data-mail-block-editor>
    {editable ? <div ref={toolbarRef} className={styles.toolbar} role="toolbar" aria-label={tr('compose.editorToolbar')} data-block-toolbar
      onFocusCapture={onToolbarFocus} onKeyDown={onToolbarKeyDown}>
      <Select
        className={styles.typeSelect}
        aria-label={tr('compose.blockType')}
        value={activeRow?.type ?? 'paragraph'}
        disabled={!activeWritable}
        onChange={event => { if (safeIndex >= 0) changeType(safeIndex, event.currentTarget.value as EditorBlock['type']) }}
      >
        {TYPES.map(type => <option key={type} value={type}>{tr(`compose.block.${type}`)}</option>)}
      </Select>
      {activeRow?.type === 'heading' ? <Select
        className={styles.levelSelect}
        aria-label={tr('compose.headingLevel')}
        value={String(activeRow.level)}
        disabled={!activeWritable}
        onChange={event => { if (safeIndex >= 0) patchRow(safeIndex, { level: Number(event.currentTarget.value) } as Partial<EditorBlock>) }}
      >
        {[1, 2, 3, 4, 5, 6].map(level => <option key={level} value={level}>H{level}</option>)}
      </Select> : null}
      {activeRow?.type === 'todo' ? <label className={styles.check}>
        <input
          type="checkbox"
          checked={activeRow.checked}
          disabled={!activeWritable}
          onChange={event => { if (safeIndex >= 0) patchRow(safeIndex, { checked: event.currentTarget.checked } as Partial<EditorBlock>) }}
        />
        <span>{tr('compose.todoChecked')}</span>
      </label> : null}
      <span className={styles.spacer} />
      <IconButton size="sm" label={tr('compose.moveUp')} disabled={!activeWritable || safeIndex <= 0} onClick={() => { if (safeIndex >= 0) move(safeIndex, -1) }}><ArrowUp size={14} aria-hidden /></IconButton>
      <IconButton size="sm" label={tr('compose.moveDown')} disabled={!activeWritable || safeIndex < 0 || safeIndex >= rows.length - 1} onClick={() => { if (safeIndex >= 0) move(safeIndex, 1) }}><ArrowDown size={14} aria-hidden /></IconButton>
      <IconButton size="sm" variant="danger" label={tr('compose.removeBlock')} disabled={!activeWritable || safeIndex < 0} onClick={() => { if (safeIndex >= 0) remove(safeIndex) }}><Trash2 size={14} aria-hidden /></IconButton>
      <div ref={menuWrapRef} className={styles.addWrap}>
        <Button
          variant="ghost"
          size="sm"
          icon={<Plus size={14} aria-hidden />}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          disabled={!editable}
          onClick={() => setMenuOpen(open => !open)}
        >{tr('compose.addBlock')}</Button>
        {menuOpen ? <div className={styles.addMenu} role="menu" aria-label={tr('compose.addBlock')} onKeyDown={onMenuKeyDown}>
          {ADD_TYPES.map(type => <button
            key={type}
            type="button"
            role="menuitem"
            className={styles.addMenuItem}
            onClick={() => add(type)}
          >{tr(`compose.block.${type}`)}</button>)}
        </div> : null}
      </div>
    </div> : null}
    <div className={styles.rows}>
      {rows.map((row, index) => {
        const hostBlock = latestBlocks.current.find(block => block.id === row.id)
        const locked = hostBlock !== undefined && readOnlyBlock !== undefined && readOnlyBlock(hostBlock)
        const writable = editable && !locked
        const readonlyNoteId = `${row.id}-readonly`
        const soloParagraph = rows.length === 1 && row.type === 'paragraph'
        return <section
          key={row.id}
          className={soloParagraph ? `${styles.row} ${styles.singleRow}` : styles.row}
          data-block-type={row.type}
          data-block-id={row.id}
          data-block-readonly={locked || undefined}
          data-block-active={index === safeIndex || undefined}
          onFocusCapture={() => setActiveIndex(index)}
          onClick={() => setActiveIndex(index)}
        >
        {row.type === 'paragraph' || row.type === 'heading' ? <TextArea
          className={row.type === 'paragraph' ? `${styles.textArea} ${styles.paragraphArea}` : `${styles.textArea} ${styles.headingArea}`}
          rows={row.type === 'heading' ? 1 : 4}
          value={row.text}
          readOnly={!writable}
          aria-label={tr('compose.blockText')}
          aria-describedby={locked ? readonlyNoteId : undefined}
          aria-readonly={!writable || undefined}
          placeholder={row.type === 'paragraph' ? tr('compose.bodyPlaceholder') : undefined}
          onChange={event => patchRow(index, { text: event.currentTarget.value } as Partial<EditorBlock>)}
        /> : null}
        {row.type === 'todo' || row.type === 'quote' ? <TextArea
          className={styles.textArea}
          rows={2}
          value={row.text}
          readOnly={!writable}
          aria-label={tr('compose.blockText')}
          aria-describedby={locked ? readonlyNoteId : undefined}
          aria-readonly={!writable || undefined}
          onChange={event => patchRow(index, { text: event.currentTarget.value } as Partial<EditorBlock>)}
        /> : null}
        {row.type === 'bulletList' || row.type === 'orderedList' ? <TextArea
          className={styles.textArea}
          rows={Math.max(2, row.items.length + 1)}
          value={row.items.join('\n')}
          readOnly={!writable}
          aria-label={tr('compose.listItems')}
          aria-describedby={locked ? readonlyNoteId : undefined}
          aria-readonly={!writable || undefined}
          placeholder={tr('compose.listItemsPlaceholder')}
          onChange={event => patchRow(index, { items: event.currentTarget.value.split('\n') } as Partial<EditorBlock>)}
        /> : null}
        {row.type === 'code' ? <div className={styles.codeRow}>
          <TextArea
            className={`${styles.textArea} ${styles.codeArea}`}
            rows={4}
            value={row.code}
            readOnly={!writable}
            aria-label={tr('compose.code')}
            aria-describedby={locked ? readonlyNoteId : undefined}
            aria-readonly={!writable || undefined}
            onChange={event => patchRow(index, { code: event.currentTarget.value } as Partial<EditorBlock>)}
          />
          <input
            className={styles.language}
            value={row.language ?? ''}
            disabled={!writable}
            aria-label={tr('compose.codeLanguage')}
            aria-describedby={locked ? readonlyNoteId : undefined}
            placeholder={tr('compose.codeLanguagePlaceholder')}
            onChange={event => patchRow(index, { language: event.currentTarget.value } as Partial<EditorBlock>)}
          />
        </div> : null}
        {row.type === 'image' ? <div className={styles.imageRow}>
          <input
            className={styles.url}
            value={row.url}
            disabled={!writable}
            aria-label={tr('compose.imageUrl')}
            aria-describedby={locked ? readonlyNoteId : undefined}
            placeholder="https://…"
            onChange={event => patchRow(index, { url: event.currentTarget.value } as Partial<EditorBlock>)}
          />
          <input
            className={styles.caption}
            value={row.caption ?? ''}
            disabled={!writable}
            aria-label={tr('compose.imageCaption')}
            aria-describedby={locked ? readonlyNoteId : undefined}
            placeholder={tr('compose.imageCaptionPlaceholder')}
            onChange={event => patchRow(index, { caption: event.currentTarget.value } as Partial<EditorBlock>)}
          />
        </div> : null}
        {locked ? <p id={readonlyNoteId} className={styles.readonlyNote}>{tr('compose.quoteReadonly')}</p> : null}
      </section>
      })}
    </div>
  </div>
}

export default BlockEditor
