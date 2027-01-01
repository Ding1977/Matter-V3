import test from 'node:test'
import assert from 'node:assert/strict'
import type { Block, InlineNode } from '../src/vendor/blocks/index.ts'
import {
  editorBlocksToHost, hostToEditorBlocks, inlineToText, isEditableHostBlocks, retargetEditorBlock, textToInline, type EditorBlock,
} from '../src/client/domain/editor-blocks.ts'

test('inline syntax round-trips text marks, links, code and line breaks', () => {
  const nodes: InlineNode[] = [
    { type: 'text', text: 'Hello ' },
    { type: 'text', text: 'bold', marks: [{ type: 'bold' as const }] },
    { type: 'text', text: ' and *literal*' },
    { type: 'hardBreak' as const },
    { type: 'text', text: 'link', marks: [{ type: 'italic' as const }] },
  ]
  const text = inlineToText(nodes)
  assert.match(text, /\*\*bold\*\*/)
  assert.match(text, /\\\*literal\\\*/)
  const parsed = textToInline(text)
  const flat = JSON.stringify(parsed)
  assert.match(flat, /"text":"bold"/)
  assert.match(flat, /"type":"bold"/)
  assert.match(flat, /"type":"hardBreak"/)
  const withLink = textToInline('See [the site](https://example.test/a) and `code`')
  assert.ok(withLink.some(node => node.type === 'link' && node.href === 'https://example.test/a'))
  assert.ok(withLink.some(node => node.type === 'code' && node.text === 'code'))
})

test('editor rows round-trip every editable block, bump rev and keep ids', () => {
  const blocks: Block[] = [
    { id: 'p1', rev: 2, type: 'paragraph', inline: [{ type: 'text', text: 'Intro' }] },
    { id: 'h1', rev: 1, type: 'heading', level: 2, inline: [{ type: 'text', text: 'Title' }] },
    { id: 'b1', rev: 1, type: 'bulletList', items: [[{ type: 'text', text: 'one' }], [{ type: 'text', text: 'two' }]] },
    { id: 'o1', rev: 1, type: 'orderedList', start: 3, items: [[{ type: 'text', text: 'first' }]] },
    { id: 't1', rev: 1, type: 'todo', checked: true, inline: [{ type: 'text', text: 'done' }] },
    { id: 'q1', rev: 1, type: 'quote', inline: [{ type: 'text', text: 'quoted' }] },
    { id: 'd1', rev: 1, type: 'divider' },
    { id: 'c1', rev: 1, type: 'code', code: 'const x = 1', language: 'ts' },
    { id: 'i1', rev: 1, type: 'image', url: 'https://example.test/a.png', caption: 'Alt' },
  ]
  assert.equal(isEditableHostBlocks(blocks), true)
  const rows = hostToEditorBlocks(blocks)
  const back = editorBlocksToHost(rows, blocks)
  assert.deepEqual(back.map(b => b.id), blocks.map(b => b.id))
  assert.deepEqual(back.map(b => b.rev), blocks.map(b => b.rev + 1))
  assert.deepEqual(back.map(b => b.type), blocks.map(b => b.type))
  assert.deepEqual(back[8], { id: 'i1', rev: 2, type: 'image', url: 'https://example.test/a.png', caption: 'Alt' })
  assert.equal((back[6] as any).type, 'divider')
})

test('unsupported blocks are detected so the composer falls back to read-only HTML', () => {
  const blocks: Block[] = [
    { id: 'p1', rev: 1, type: 'paragraph', inline: [] },
    { id: 'tbl', rev: 1, type: 'table', rows: [['a', 'b']] },
  ]
  assert.equal(isEditableHostBlocks(blocks), false)
  assert.equal(isEditableHostBlocks(blocks.slice(0, 1)), true)
})


test('retargeting a block preserves compatible content and never blanks incompatible rows', () => {
  const paragraph: EditorBlock = { id: 'p1', rev: 2, type: 'paragraph', text: '保留这段文字' }
  const heading = retargetEditorBlock(paragraph, 'heading')
  assert.equal(heading.type, 'heading')
  assert.equal(heading.type === 'heading' ? heading.text : '', '保留这段文字')
  const quote = retargetEditorBlock(paragraph, 'quote')
  assert.equal(quote.type === 'quote' ? quote.text : '', '保留这段文字')
  const todo = retargetEditorBlock(paragraph, 'todo')
  assert.equal(todo.type === 'todo' ? todo.text : '', '保留这段文字')
  const list = retargetEditorBlock(paragraph, 'bulletList')
  assert.equal(list.type === 'bulletList' ? list.items.join('|') : '', '保留这段文字')
  const listBack = retargetEditorBlock({ id: 'l1', rev: 1, type: 'bulletList', items: ['one', 'two'] }, 'paragraph')
  assert.equal(listBack.type === 'paragraph' ? listBack.text : '', 'one\ntwo')
  const code = retargetEditorBlock(paragraph, 'code')
  assert.equal(code.type === 'code' ? code.code : '', '保留这段文字')
  const codeBack = retargetEditorBlock({ id: 'c1', rev: 1, type: 'code', code: 'const x = 1' }, 'paragraph')
  assert.equal(codeBack.type === 'paragraph' ? codeBack.text : '', 'const x = 1')
  const image = retargetEditorBlock(paragraph, 'image')
  assert.equal(image.type === 'image' ? image.caption : '', '保留这段文字')
  // Round-tripping an image through a paragraph keeps its url and caption.
  const asParagraph = retargetEditorBlock({ id: 'i2', rev: 1, type: 'image', url: 'https://example.test/pic.png', caption: '说明' }, 'paragraph')
  const backToImage = retargetEditorBlock(asParagraph, 'image')
  assert.equal(backToImage.type === 'image' ? backToImage.url : '', 'https://example.test/pic.png')
  assert.equal(backToImage.type === 'image' ? backToImage.caption : '', '说明')
  // A content-bearing block is kept instead of becoming an empty divider.
  assert.deepEqual(retargetEditorBlock(paragraph, 'divider'), paragraph)
  // Empty content can change to a divider.
  assert.equal(retargetEditorBlock({ id: 'p2', rev: 1, type: 'paragraph', text: '' }, 'divider').type, 'divider')
})
