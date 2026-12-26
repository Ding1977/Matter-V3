/**
 * 草稿正文的 HTML 预览投影：审核弹窗、撰写只读回退与草稿阅读区共用同一渲染结果。
 *
 * 真源是块树；旧草稿或只传 `body` 的输入由纯文本按空行分段派生段落块。
 * 渲染器本身输出 table 布局、内联样式与协议白名单，调用方只需放入禁脚本的
 * 沙盒 iframe 中展示。
 *
 * @module dsh-mail/domain/preview
 */
import { parseBlockArray, type Block } from '../vendor/blocks/index.ts'
import { renderEmailHtml } from '../vendor/blocks/render-html.ts'
import { isBlankBlocks } from './block-guards.ts'
import { plainTextToBlocks } from './plain-blocks.ts'

/** 可供界面渲染的正文预览。 */
export interface DraftPreview {
  /** 实际用于渲染的块树（旧路径由正文段落派生）。 */
  readonly blocks: readonly Block[]
  /** 完整 HTML 文档，放入 `sandbox=""` iframe 的 `srcDoc`。 */
  readonly html: string
  /** 正文为空（没有块也没有文本）。 */
  readonly empty: boolean
}

/** 列表摘要最大字符数，与消息预览上限一致。 */
export const DRAFT_PREVIEW_CHARS = 280

/** 把草稿派生纯文本压成单行列表摘要；完整正文与块树由完整草稿携带。 */
export function draftBodyPreview(body: unknown): string {
  if (typeof body !== 'string') return ''
  return body.replace(/\s+/g, ' ').trim().slice(0, DRAFT_PREVIEW_CHARS)
}

/** 防御性解析存储/接口层传来的块树；缺失或非法时返回 null 以便退回纯文本。 */
function storedBlocks(raw: unknown): Block[] | null {
  if (!Array.isArray(raw)) return null
  try {
    return [...parseBlockArray(raw)]
  } catch {
    return null
  }
}

/**
 * 把草稿正文投影为邮件 HTML 预览。
 * @param blocksRaw - 接口返回的块树（可能来自旧快照或旧草稿，缺失或为空）。
 * @param body - 派生纯文本；块树缺失或为空时按空行分段转为段落块。
 * @param title - 文档标题（主题）；控制字符替换为空格。
 * @returns 块树、HTML 与空正文标记。
 */
export function draftPreview(blocksRaw: unknown, body: unknown, title?: unknown): DraftPreview {
  const parsed = storedBlocks(blocksRaw)
  let blocks: Block[]
  if (parsed !== null && parsed.length > 0) {
    blocks = parsed
  } else {
    const text = typeof body === 'string' ? body : ''
    blocks = text.trim() === '' ? [] : plainTextToBlocks(text)
  }
  const safeTitle = typeof title === 'string' ? title.replace(/[\r\n]/g, ' ') : ''
  return {
    blocks,
    // Draft/review previews never contact remote hosts: network images stay inert
    // placeholders and the document carries its own restrictive CSP. Outgoing
    // mail uses the same renderer without the preview flag.
    html: renderEmailHtml(blocks, { title: safeTitle, preview: true }),
    empty: isBlankBlocks(blocks),
  }
}
