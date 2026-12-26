/**
 * 纯文本与段落块之间的确定性转换（零依赖 Node/存储，宿主与浏览器共用）。
 *
 * 仅依赖 `src/vendor/blocks` 的块类型与容器判断；校验、错误文案和长度限制在
 * `blocks.ts` 与 `preview.ts` 中组合。
 *
 * @module dsh-mail/domain/plain-blocks
 */
import { isContainer, type Block, type InlineNode } from '../vendor/blocks/index.ts'

/** 纯文本转段落块的选项。 */
export interface PlainTextBlocksOptions {
  /** 生成块 id 的前缀，默认 `plain`。 */
  readonly idPrefix?: string
  /** 已占用的块 id；生成时会避开。 */
  readonly reservedIds?: ReadonlySet<string>
}

/**
 * 把纯文本转成确定性段落块：空行分段，段内换行转为 `hardBreak`。
 * @param text - 纯文本（旧草稿 body、引用原文或 AI 起草内容）。
 * @param options - id 前缀与已占用 id。
 * @returns 段落块数组；空白文本返回空数组。
 */
export function plainTextToBlocks(text: string, options: PlainTextBlocksOptions = {}): Block[] {
  const normalized = text.replace(/\r\n?/g, '\n')
  if (normalized.trim() === '') return []
  const prefix = options.idPrefix ?? 'plain'
  const reserved = options.reservedIds
  const blocks: Block[] = []
  let serial = 0
  for (const rawSegment of normalized.split(/\n[ \t]*\n+/)) {
    const segment = rawSegment.replace(/^\n+|\n+$/g, '')
    if (segment.trim() === '') continue
    const inline: InlineNode[] = []
    const lines = segment.split('\n')
    for (let index = 0; index < lines.length; index += 1) {
      if (index > 0) inline.push({ type: 'hardBreak' })
      const line = lines[index] ?? ''
      if (line !== '') inline.push({ type: 'text', text: line })
    }
    if (inline.length === 0) continue
    serial += 1
    let id = `${prefix}-${serial}`
    let suffix = 1
    while (reserved?.has(id)) {
      suffix += 1
      id = `${prefix}-${serial}-${suffix}`
    }
    blocks.push({ id, rev: 1, type: 'paragraph', inline })
  }
  return blocks
}

/**
 * 在用户块树后追加一段纯文本投影（用于回复/转发引用原文与附件说明）。
 * 生成块的 id 保证不与现有块冲突。
 */
export function appendPlainTextBlocks(blocks: readonly Block[], text: string, idPrefix = 'quote'): Block[] {
  const used = new Set<string>()
  const visit = (list: readonly Block[]): void => {
    for (const block of list) {
      used.add(block.id)
      if (isContainer(block)) visit(block.children)
    }
  }
  visit(blocks)
  const extra = plainTextToBlocks(text, { idPrefix, reservedIds: used })
  return extra.length === 0 ? [...blocks] : [...blocks, ...extra]
}
