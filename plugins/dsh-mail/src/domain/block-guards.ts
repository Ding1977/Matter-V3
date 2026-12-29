/**
 * 块树守卫：服务端与浏览器共用的纯判断（零 Node/存储依赖）。
 *
 * 引用块归属服务端（回复/转发追加的原文引用），空正文判断供撰写层与预览层
 * 复用同一口径。校验、长度限制在 `blocks.ts` 与 `preview.ts` 中组合。
 *
 * @module dsh-mail/domain/block-guards
 */
import type { Block } from '../vendor/blocks/index.ts'

/** 服务端拥有的引用块 id 前缀（回复/转发追加的原文引用）。 */
export const QUOTE_BLOCK_PREFIX = 'quote-'

/**
 * 保留服务端保存的引用块：客户端更新省略或替换引用块时，以已保存的引用为准，
 * 并固定放在用户内容之后。
 * @param current - 服务端已保存的块树（引用块来源）。
 * @param incoming - 客户端提交的块树（用户内容）。
 * @returns 保留服务端引用块的新块树。
 */
export function preserveQuotedBlocks(current: readonly Block[], incoming: readonly Block[]): Block[] {
  const quotes = current.filter(block => block.id.startsWith(QUOTE_BLOCK_PREFIX))
  // User-owned blocks always survive; a submitted quote-* block is never trusted to replace the server quote.
  const user = incoming.filter(block => !block.id.startsWith(QUOTE_BLOCK_PREFIX))
  return quotes.length === 0 ? user : [...user, ...quotes]
}

/**
 * 判断块树是否没有可渲染正文：空树或编辑器的单个空段落。
 * @param blocks - 块树。
 * @returns 是否为空正文。
 */
export function isBlankBlocks(blocks: readonly Block[]): boolean {
  if (blocks.length === 0) return true
  if (blocks.length !== 1) return false
  const block = blocks[0]
  if (block === undefined || block.type !== 'paragraph') return false
  return block.inline.every(node => node.type === 'text' && node.text === '')
}
