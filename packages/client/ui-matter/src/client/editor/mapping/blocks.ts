/**
 * 可编辑块映射（ISS-2297 / P3-U2a）——`OurABlock` ⇄ BN 块，含 props 映射/裁剪与粒度归一。
 *
 * 三件事在此完成（DOC-512 §5.2「写一层 props 映射」）：
 *   ① **名映射**：type 经 OUR_TO_BN_TYPE / BN_TO_OUR_TYPE 显式转换（bulletList→bulletListItem 等）；
 *   ② **props 映射/裁剪**：我们侧字段 → BN props（level/checked/language/url/caption/start），
 *      读回时只取我们认识的字段、裁掉 BN defaultProps（backgroundColor/textColor/textAlignment/
 *      isToggleable/showPreview 等）——这些不属于我们的记录，不往回带；
 *   ③ **粒度归一**：我们一块 bulletList/orderedList 携带 N 个 items → BN 展开为 N 个连续列表项块，
 *      读回时把连续同型列表项折叠回一块（start 落在首项）。
 *
 * table 只承载宿主 `rows: string[][]` 纯文本：写出时补齐为矩形矩阵并生成 BN `tableContent`
 * 单元格；读回时把单元格的 inline content 拼成纯文本，合并单元格按占用网格展开为矩形矩阵
 * （左上格保留文本，被覆盖格为空串）。BN 的 `columnWidths`、单元格颜色/对齐/表头标记与
 * 额外 props 不回写宿主。
 *
 * toggle 是唯一的递归容器（宿主 `title: string` + `children: Block[]`）：写出为 BN 内置
 * `toggleListItem`，标题编码为无 mark 的纯文本 inline，children 逐块递归转换为 BN 子块树；
 * 读回时首个 inline 的纯文本拼成 `title`（mark/link 丢弃），BN 子块递归转换回宿主
 * `children`（列表项在子层同样按连续同型折叠）。BlockNote 的展开/收起态属于编辑器视图
 * 状态，不在宿主 schema 内，不写回。
 *
 * issueRef / docRef 无 inline 正文：写出为自定义 spec，`ref`/`preview` 直传 props（省略的
 * `preview` 不写默认值，读回保持 `undefined`）；读回时 `ref` 为空串按宿主 `min(1)` 语义视为
 * 未填写，保留 `ref: ""` 供 UI 显示占位，由 `host-bridge.ts` 负责不把空 ref 写回宿主。
 *
 * Rich 结构差由 `mapping/inline.ts` 处理；本文件只编排块级字段。
 *
 * @module @matter/client-shared/client/mapping/blocks
 */

import type { OurABlock, OurRich } from "../contract/types.ts"
import { isCalloutTone } from "../contract/blocks.ts"
import { bnInlineToOurRich, ourRichToBnInline } from "./inline.ts"
import type { BnBlock, BnInline, BnPartialBlock } from "./schema.ts"

/**
 * 我们侧一块 → BN 待插入块数组（列表类返回 N 块，其余返回 1 块）。
 * 每个分支写死 BN type 字面量——用查表返回的联合类型会让 discriminated union 无法收窄（实测 TS2322）。
 * @param block - 我们侧 A 档块。
 * @returns BN PartialBlock 数组（顺序即文档顺序）。
 */
export function ourBlockToBn(block: OurABlock): BnPartialBlock[] {
  switch (block.type) {
    case "paragraph":
      return [{ id: block.id, type: "paragraph", content: ourRichToBnInline(block.rich) }]
    case "heading":
      return [{ id: block.id, type: "heading", props: { level: block.level }, content: ourRichToBnInline(block.rich) }]
    case "todo":
      return [{ id: block.id, type: "checkListItem", props: { checked: block.checked }, content: ourRichToBnInline(block.rich) }]
    case "quote":
      return [{ id: block.id, type: "quote", content: ourRichToBnInline(block.rich) }]
    case "divider":
      return [{ id: block.id, type: "divider" }]
    case "code":
      return [{ id: block.id, type: "codeBlock", props: { language: block.language ?? "text" }, content: block.code }]
    case "image":
      return [{ id: block.id, type: "image", props: { url: block.url, caption: block.caption ?? "" } }]
    case "bulletList":
      return block.items.map((item, i) => ({ id: i === 0 ? block.id : `${block.id}-li${i}`, type: "bulletListItem", content: ourRichToBnInline(item) }))
    case "orderedList":
      return block.items.map((item, i) => ({
        id: i === 0 ? block.id : `${block.id}-li${i}`,
        type: "numberedListItem",
        props: i === 0 && block.start !== undefined ? { start: block.start } : {},
        content: ourRichToBnInline(item),
      }))
    case "table": {
      const rows = canonicalTableRows(block.rows)
      return [{
        id: block.id,
        type: "table",
        content: {
          type: "tableContent",
          headerRows: 1,
          rows: rows.map((cells) => ({
            cells: cells.map((text) => ({
              type: "tableCell" as const,
              content: text === "" ? [] : [{ type: "text" as const, text, styles: {} }],
            })),
          })),
        },
      }]
    }
    case "callout":
      return [{
        id: block.id,
        type: "callout",
        props: block.tone === undefined ? {} : { tone: block.tone },
        content: ourRichToBnInline(block.rich),
      }]
    case "toggle":
      return [{
        id: block.id,
        type: "toggleListItem",
        content: block.title === "" ? [] : [{ type: "text", text: block.title, styles: {} }],
        children: block.children.flatMap(ourBlockToBn),
      }]
    case "issueRef":
      return [{
        id: block.id,
        type: "issueRef",
        props: block.preview === undefined
          ? { ref: block.ref }
          : { ref: block.ref, preview: block.preview },
      }]
    case "docRef":
      return [{
        id: block.id,
        type: "docRef",
        props: block.preview === undefined
          ? { ref: block.ref }
          : { ref: block.ref, preview: block.preview },
      }]
  }
}

/**
 * Normalize host table rows into the rectangular matrix BlockNote accepts: every
 * row padded to the widest row; an empty table or a row with no cells becomes a
 * single empty cell so BlockNote can create the block.
 * @param rows - raw host rows.
 * @returns rows of equal length (at least one row and one column).
 */
export function canonicalTableRows(rows: readonly (readonly string[])[]): string[][] {
  let width = 0
  for (const row of rows) width = Math.max(width, row.length)
  if (width === 0) return [[""]]
  return rows.map((row) => Array.from({ length: width }, (_unused, index) => row[index] ?? ""))
}

/** Shape of a BlockNote table cell as it appears in editor.document. */
interface TableCellShape {
  readonly props?: { readonly colspan?: unknown; readonly rowspan?: unknown }
  readonly content?: unknown
}

/** Positive integer span from a cell prop; missing or invalid values degrade to 1. */
function cellSpan(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 1) return 1
  return Math.floor(value)
}

/** Plain text of one cell's inline content: text nodes concatenate, links contribute their label, hard breaks become newlines. */
function inlinePlainText(nodes: readonly unknown[]): string {
  let out = ""
  for (const raw of nodes) {
    if (typeof raw !== "object" || raw === null) continue
    const node = raw as { readonly type?: unknown; readonly text?: unknown; readonly content?: unknown }
    if (node.type === "text" || node.type === "code") {
      if (typeof node.text === "string") out += node.text
    } else if (node.type === "link" && Array.isArray(node.content)) {
      out += inlinePlainText(node.content as readonly unknown[])
    } else if (node.type === "hardBreak") {
      out += "\n"
    }
  }
  return out
}

/** Plain text of one BlockNote table cell (object form or bare inline content array). */
function cellPlainText(cell: unknown): string {
  if (Array.isArray(cell)) return inlinePlainText(cell as readonly unknown[])
  if (typeof cell === "object" && cell !== null) {
    const content = (cell as TableCellShape).content
    if (Array.isArray(content)) return inlinePlainText(content as readonly unknown[])
  }
  return ""
}

/**
 * Read a BlockNote table block's content back into a rectangular host matrix.
 * Merged cells (colspan/rowspan) are expanded over an occupancy grid: the
 * top-left slot keeps the cell text and covered slots become empty strings;
 * a rowspan beyond the last row is truncated to the table height.
 * @param content - BlockNote table content.
 * @returns rectangular rows, or an empty list when the block holds no cells.
 */
function bnTableRows(content: unknown): string[][] {
  if (typeof content !== "object" || content === null) return []
  const table = content as { readonly type?: unknown; readonly rows?: unknown }
  if (table.type !== "tableContent" || !Array.isArray(table.rows)) return []
  const rows = table.rows as readonly { readonly cells?: readonly unknown[] }[]
  const grid: string[][] = []
  const occupied: boolean[][] = []
  const ensureRow = (index: number): { readonly row: string[]; readonly taken: boolean[] } => {
    const existing = grid[index]
    const existingTaken = occupied[index]
    if (existing !== undefined && existingTaken !== undefined) return { row: existing, taken: existingTaken }
    const row: string[] = []
    const taken: boolean[] = []
    grid[index] = row
    occupied[index] = taken
    return { row, taken }
  }
  let width = 0
  rows.forEach((row, rowIndex) => {
    const current = ensureRow(rowIndex)
    let col = 0
    for (const cell of row?.cells ?? []) {
      while (current.taken[col] === true) col += 1
      const shape = typeof cell === "object" && cell !== null ? (cell as TableCellShape) : undefined
      const colspan = cellSpan(shape?.props?.colspan)
      const rowspan = Math.min(cellSpan(shape?.props?.rowspan), rows.length - rowIndex)
      const text = cellPlainText(cell)
      for (let dr = 0; dr < rowspan; dr += 1) {
        const target = ensureRow(rowIndex + dr)
        for (let dc = 0; dc < colspan; dc += 1) {
          const targetCol = col + dc
          target.row[targetCol] = dr === 0 && dc === 0 ? text : ""
          target.taken[targetCol] = true
          if (targetCol + 1 > width) width = targetCol + 1
        }
      }
      col += colspan
    }
  })
  if (width === 0) return []
  return grid.map((row) => Array.from({ length: width }, (_unused, index) => row[index] ?? ""))
}

/**
 * BN 块内 inline content → 我们侧富文本数组；codeBlock 的 plain content（字符串）走单片段。
 * @param block - BN 块。
 * @returns 我们侧富文本片段数组。
 */
function bnContentToRich(block: BnBlock): OurRich[] {
  // BN 在读回时把 plain content（codeBlock）也规范化成 StyledText[]；完整 BnBlock 的 content
  // 没有 string 变体，直接 typeof 会收窄到 never，故先经 unknown 再判（兼容未来的 string 变体）。
  const content: unknown = block.content
  if (typeof content === "string") return [{ text: content, marks: [] }]
  if (Array.isArray(content)) return bnInlineToOurRich(content as BnInline[])
  return []
}

/** 从 BN props 里读字符串字段。 */
function propStr(props: Record<string, unknown>, key: string): string | undefined {
  return typeof props[key] === "string" ? (props[key] as string) : undefined
}

/** 从 BN props 里读数字字段。 */
function propNum(props: Record<string, unknown>, key: string): number | undefined {
  return typeof props[key] === "number" ? (props[key] as number) : undefined
}

/** 从 BN props 里读布尔字段。 */
function propBool(props: Record<string, unknown>, key: string): boolean | undefined {
  return typeof props[key] === "boolean" ? (props[key] as boolean) : undefined
}

/** 拼一段富文本数组的纯文本（codeBlock 的 plain content 读回形态）。 */
function richText(rich: readonly OurRich[]): string {
  return rich.map((r) => r.text).join("")
}

/**
 * 读回单个 BN 块（非列表）为我们侧 A 档块；type 不在 A 档则返回 undefined。
 * @param block - BN 块。
 * @returns 我们侧 A 档块，或 undefined（列表类/非 A 档由调用方另行处理）。
 */
function bnSingleToOur(block: BnBlock): OurABlock | undefined {
  const props = block.props as Record<string, unknown>
  const rich = bnContentToRich(block)
  switch (block.type) {
    case "paragraph":
    case "quote":
      return { id: block.id, type: block.type, rich }
    case "heading":
      return { id: block.id, type: "heading", rich, level: propNum(props, "level") ?? 1 }
    case "checkListItem":
      return { id: block.id, type: "todo", rich, checked: propBool(props, "checked") ?? false }
    case "codeBlock": {
      const language = propStr(props, "language")
      return language === undefined
        ? { id: block.id, type: "code", code: richText(rich) }
        : { id: block.id, type: "code", code: richText(rich), language }
    }
    case "image": {
      const url = propStr(props, "url") ?? ""
      const caption = propStr(props, "caption")
      return caption === undefined
        ? { id: block.id, type: "image", url }
        : { id: block.id, type: "image", url, caption }
    }
    case "divider":
      return { id: block.id, type: "divider" }
    case "bulletListItem":
    case "numberedListItem":
      return undefined // 折叠逻辑在 foldList
    case "table":
      return { id: block.id, type: "table", rows: bnTableRows(block.content) }
    case "callout": {
      const tone = propStr(props, "tone")
      return tone !== undefined && isCalloutTone(tone)
        ? { id: block.id, type: "callout", rich, tone }
        : { id: block.id, type: "callout", rich }
    }
    case "toggleListItem":
      return { id: block.id, type: "toggle", title: richText(rich), children: bnBlocksToOur(block.children) }
    case "issueRef":
      return { id: block.id, type: "issueRef", ...referenceProps(props) }
    case "docRef":
      return { id: block.id, type: "docRef", ...referenceProps(props) }
  }
}

/**
 * Read back the shared reference props (`ref` + optional `preview`): an omitted
 * preview stays omitted; only explicit booleans round-trip.
 * @param props - BlockNote block props.
 * @returns `ref` (may be `""` for an unfilled draft) and optional `preview`.
 */
function referenceProps(props: Record<string, unknown>): { readonly ref: string; readonly preview?: boolean } {
  const ref = propStr(props, "ref") ?? ""
  const preview = propBool(props, "preview")
  return preview === undefined ? { ref } : { ref, preview }
}

/**
 * 折叠一段连续同型 BN 列表项为我们侧一块列表（粒度归一）。
 * @param blocks - 完整 BN 块序列。
 * @param start - 折叠起点下标。
 * @param kind - 列表项 type（bulletListItem / numberedListItem）。
 * @returns 我们侧列表块与其后第一个非列表项的下标。
 */
function pushListItemDeep(block: BnBlock, items: (readonly OurRich[])[]): void {
  items.push(bnContentToRich(block))
  for (const child of block.children) pushListItemDeep(child, items)
}

function foldList(blocks: readonly BnBlock[], start: number, kind: "bulletListItem" | "numberedListItem"): { block: OurABlock; next: number } {
  const first = blocks[start]
  if (first === undefined) throw new RangeError("list start is out of range")
  const items: (readonly OurRich[])[] = []
  let listStart: number | undefined
  let j = start
  let current: BnBlock | undefined = first
  while (current !== undefined && current.type === kind) {
    pushListItemDeep(current, items)
    if (kind === "numberedListItem" && j === start) {
      listStart = propNum((current.props as Record<string, unknown>), "start")
    }
    j++
    current = blocks[j]
  }
  const id = first.id
  if (kind === "bulletListItem") return { block: { id, type: "bulletList", items }, next: j }
  const ordered: OurABlock = listStart === undefined
    ? { id, type: "orderedList", items }
    : { id, type: "orderedList", items, start: listStart }
  return { block: ordered, next: j }
}

/**
 * BN 块数组 → 我们侧 A 档块数组（连续同型列表项折叠回一块，裁掉 BN 默认 props）。
 * @param blocks - BN 块序列（通常来自 headless 编辑器的 editor.document）。
 * @returns 我们侧 A 档块序列。
 */
export function bnBlocksToOur(blocks: readonly BnBlock[]): OurABlock[] {
  const out: OurABlock[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block === undefined) continue
    if (block.type === "bulletListItem" || block.type === "numberedListItem") {
      const folded = foldList(blocks, i, block.type)
      out.push(folded.block)
      i = folded.next - 1
      continue
    }
    const one = bnSingleToOur(block)
    if (one !== undefined) out.push(one)
    // A non-toggle block can still hold BlockNote children (an indented block);
    // flush them after the parent so content is never dropped. Toggle children
    // are consumed by bnSingleToOur above and stay nested in the host toggle.
    if (block.type !== "toggleListItem" && block.children.length > 0) {
      out.push(...bnBlocksToOur(block.children))
    }
  }
  return out
}
