/**
 * Lightweight block editor for mail drafts.
 *
 * Pure React + CSS Modules: no vendor stylesheet, no document head/body writes,
 * no global registry and no component library. All visible copy comes through
 * the injected translator so the editor follows the host language.
 */
import { useEffect, useRef, useState } from 'react'
import type { Block } from '../../vendor/blocks/index.ts'
import {
  editorBlocksToHost, hostToEditorBlocks, type EditorBlock,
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
  const [rows, setRows] = useState<EditorBlock[]>(() => hostToEditorBlocks(blocks))
  const lastEmitted = useRef<string>(JSON.stringify(blocks))
  const previous = useRef<readonly Block[]>(blocks)
  // The parent's blocks ref can be one render behind the latest edit; always resolve quote ownership from the newest emission.
  const latestBlocks = useRef<readonly Block[]>(blocks)

  // Opening the editor puts the caret in the first editable paragraph so typing works immediately.
  useEffect(() => {
    const first = rootRef.current?.querySelector<HTMLTextAreaElement>('section:not([data-block-readonly]) textarea')
    if (first && editable && document.activeElement === document.body) first.focus()
    // Focus once on mount; later block updates must not steal focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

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
    const replacement = blank(type)
    const keepId = { ...replacement, id: current.id, rev: current.rev } as EditorBlock
    commit(rows.map((row, i) => i === index ? keepId : row))
  }

  const move = (index: number, delta: -1 | 1): void => {
    const target = index + delta
    if (target < 0 || target >= rows.length) return
    const next = [...rows]
    const [item] = next.splice(index, 1)
    if (item) next.splice(target, 0, item)
    commit(next)
  }

  const remove = (index: number): void => {
    commit(rows.filter((_, i) => i !== index))
  }

  const add = (type: EditorBlock['type']): void => {
    commit([...rows, blank(type)])
  }

  return <div ref={rootRef} className={styles.editor} aria-label={ariaLabel} role="group" data-mail-block-editor>
    <p className={styles.hint}>{tr('compose.inlineHint')}</p>
    <div className={styles.rows}>
      {rows.map((row, index) => {
        const hostBlock = latestBlocks.current.find(block => block.id === row.id)
        const locked = hostBlock !== undefined && readOnlyBlock !== undefined && readOnlyBlock(hostBlock)
        const writable = editable && !locked
        return <section key={row.id} className={styles.row} data-block-type={row.type} data-block-readonly={locked || undefined}>
        <div className={styles.rowTools}>
          <Select
            className={styles.typeSelect}
            aria-label={tr('compose.blockType')}
            value={row.type}
            disabled={!writable}
            onChange={event => changeType(index, event.currentTarget.value as EditorBlock['type'])}
          >
            {TYPES.map(type => <option key={type} value={type}>{tr(`compose.block.${type}`)}</option>)}
          </Select>
          {row.type === 'heading' ? <Select
            className={styles.levelSelect}
            aria-label={tr('compose.headingLevel')}
            value={String(row.level)}
            disabled={!writable}
            onChange={event => patchRow(index, { level: Number(event.currentTarget.value) } as Partial<EditorBlock>)}
          >
            {[1, 2, 3, 4, 5, 6].map(level => <option key={level} value={level}>H{level}</option>)}
          </Select> : null}
          {row.type === 'todo' ? <label className={styles.check}>
            <input type="checkbox" checked={row.checked} disabled={!writable} onChange={event => patchRow(index, { checked: event.currentTarget.checked } as Partial<EditorBlock>)} />
            <span>{tr('compose.todoChecked')}</span>
          </label> : null}
          <span className={styles.spacer} />
          <IconButton size="sm" label={tr('compose.moveUp')} disabled={!writable || index === 0} onClick={() => move(index, -1)}><ArrowUp size={14} aria-hidden /></IconButton>
          <IconButton size="sm" label={tr('compose.moveDown')} disabled={!writable || index === rows.length - 1} onClick={() => move(index, 1)}><ArrowDown size={14} aria-hidden /></IconButton>
          <IconButton size="sm" variant="danger" label={tr('compose.removeBlock')} disabled={!writable} onClick={() => remove(index)}><Trash2 size={14} aria-hidden /></IconButton>
        </div>
        {row.type === 'paragraph' || row.type === 'heading' ? <TextArea
          rows={row.type === 'heading' ? 1 : 2}
          value={row.text}
          readOnly={!writable}
          aria-label={tr('compose.blockText')}
          onChange={event => patchRow(index, { text: event.currentTarget.value } as Partial<EditorBlock>)}
        /> : null}
        {row.type === 'todo' || row.type === 'quote' ? <TextArea
          rows={2}
          value={row.text}
          readOnly={!writable}
          aria-label={tr('compose.blockText')}
          onChange={event => patchRow(index, { text: event.currentTarget.value } as Partial<EditorBlock>)}
        /> : null}
        {row.type === 'bulletList' || row.type === 'orderedList' ? <TextArea
          rows={Math.max(2, row.items.length + 1)}
          value={row.items.join('\n')}
          readOnly={!writable}
          aria-label={tr('compose.listItems')}
          placeholder={tr('compose.listItemsPlaceholder')}
          onChange={event => patchRow(index, { items: event.currentTarget.value.split('\n') } as Partial<EditorBlock>)}
        /> : null}
        {row.type === 'code' ? <div className={styles.codeRow}>
          <TextArea
            rows={4}
            value={row.code}
            readOnly={!writable}
            aria-label={tr('compose.code')}
            onChange={event => patchRow(index, { code: event.currentTarget.value } as Partial<EditorBlock>)}
          />
          <input
            className={styles.language}
            value={row.language ?? ''}
            disabled={!writable}
            aria-label={tr('compose.codeLanguage')}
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
            placeholder="https://…"
            onChange={event => patchRow(index, { url: event.currentTarget.value } as Partial<EditorBlock>)}
          />
          <input
            className={styles.caption}
            value={row.caption ?? ''}
            disabled={!writable}
            aria-label={tr('compose.imageCaption')}
            placeholder={tr('compose.imageCaptionPlaceholder')}
            onChange={event => patchRow(index, { caption: event.currentTarget.value } as Partial<EditorBlock>)}
          />
        </div> : null}
      </section>
      })}
    </div>
    {editable ? <div className={styles.addRow}>
      <Button variant="secondary" size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => add('paragraph')}>{tr('compose.addParagraph')}</Button>
      <Button variant="ghost" size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => add('heading')}>{tr('compose.addHeading')}</Button>
      <Button variant="ghost" size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => add('bulletList')}>{tr('compose.addBulletList')}</Button>
      <Button variant="ghost" size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => add('quote')}>{tr('compose.addQuote')}</Button>
      <Button variant="ghost" size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => add('code')}>{tr('compose.addCode')}</Button>
      <Button variant="ghost" size="sm" icon={<Plus size={14} aria-hidden />} onClick={() => add('image')}>{tr('compose.addImage')}</Button>
    </div> : null}
  </div>
}

export default BlockEditor
