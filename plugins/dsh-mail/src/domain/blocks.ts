/**
 * 邮件草稿正文的块树辅助：校验、派生 body 与读取回退。
 *
 * 真源是 `blocks`；`body` 是由 `exportMarkdown(blocks)` 派生的纯文本投影。
 * 旧路径（只传 `body` 的草稿、助手工具与 AI）仍以纯文本工作，读取与发送时
 * 按空行分段派生段落块（见 `plain-blocks.ts`）。这些函数不访问网络或存储。
 *
 * @module dsh-mail/domain/blocks
 */
import { countBlocks, exportMarkdown, isContainer, parseBlockArray, type Block } from '../vendor/blocks/index.ts'
import { LIMITS, invalid, requireText } from './validate.ts'
import { plainTextToBlocks } from './plain-blocks.ts'

export { appendPlainTextBlocks, plainTextToBlocks, type PlainTextBlocksOptions } from './plain-blocks.ts'
export { isBlankBlocks, preserveQuotedBlocks, QUOTE_BLOCK_PREFIX } from './block-guards.ts'

/** 单份草稿块树的硬限制。 */
export const DRAFT_BLOCK_LIMITS = {
  maxBlocks: 500,
  maxJsonChars: 1_000_000,
  maxDepth: 8,
} as const

/** 计算块树嵌套深度：根块为 1，容器子块逐层加一；空树为 0。 */
function blockDepth(blocks: readonly Block[], depth = 1): number {
  let max = blocks.length === 0 ? 0 : depth
  for (const block of blocks) {
    if (!isContainer(block)) continue
    const child = blockDepth(block.children, depth + 1)
    if (child > max) max = child
  }
  return max
}

/**
 * 校验服务层收到的草稿块树（未信任输入）。
 * @param value - 请求中的 `blocks` 值。
 * @returns 通过核心 schema 解析后的块树。
 * @throws MailError `invalid_request` when invalid or over limits.
 */
export function validateDraftBlocks(value: unknown): Block[] {
  let parsed: readonly Block[]
  try {
    parsed = parseBlockArray(value)
  } catch {
    return invalid('blocks is invalid')
  }
  if (countBlocks(parsed) > DRAFT_BLOCK_LIMITS.maxBlocks) invalid('too many blocks')
  if (blockDepth(parsed) > DRAFT_BLOCK_LIMITS.maxDepth) invalid('blocks are nested too deeply')
  if (JSON.stringify(parsed).length > DRAFT_BLOCK_LIMITS.maxJsonChars) invalid('blocks are too large')
  return [...parsed]
}

/** 由块树派生纯文本 body，并按正文长度与控制字符规则校验。 */
export function blocksToBody(blocks: readonly Block[]): string {
  return requireText(exportMarkdown(blocks), 'body', LIMITS.draftBody)
}

/**
 * 解析存储中的块树；旧草稿（`blocks_json` 为空数组）由 `body` 派生段落块。
 * 无法解析的存储内容会安全回退到纯文本投影，不静默丢弃正文。
 */
export function resolveDraftBlocks(blocksJson: unknown, body: unknown): Block[] {
  if (typeof blocksJson === 'string') {
    const trimmed = blocksJson.trim()
    if (trimmed !== '' && trimmed !== '[]') {
      try {
        const parsed = parseBlockArray(JSON.parse(trimmed) as unknown)
        if (parsed.length > 0) return [...parsed]
      } catch {
        // 不可信的旧块 JSON 降级为正文纯文本投影。
      }
    }
  }
  return plainTextToBlocks(typeof body === 'string' ? body : '')
}
