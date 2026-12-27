import { describe, expect, it } from "vitest"
import { exportMarkdown, parseBlockArray } from "@matter/blocks"
import { parseMarkdown } from "@matter/blocks/parse-md"
import { bootBodyEditor, MATTER_TABLE_SETTINGS, readBodyEditor } from "../src/client/editor/editor.ts"
import {
  hostBlocksToOur,
  isEditableHostBlocks,
  ourBlocksToHost,
  parseHostBlocks,
} from "../src/client/editor/host-bridge.ts"

/** A host block tree covering every editable prose type. */
function sampleHostBlocks(): readonly ReturnType<typeof parseBlockArray>[number][] {
  return parseHostBlocks(JSON.stringify([
    {
      id: "b1", rev: 2, type: "paragraph",
      inline: [
        { type: "text", text: "Hello ", marks: [{ type: "bold" }] },
        { type: "link", href: "https://example.test", children: [{ type: "text", text: "site" }] },
        { type: "mention", memberId: "mem-1", label: "张三" },
      ],
    },
    { id: "b2", rev: 1, type: "heading", level: 2, inline: [{ type: "text", text: "Title" }] },
    { id: "b3", rev: 1, type: "todo", checked: true, inline: [{ type: "text", text: "Done" }] },
    {
      id: "b4", rev: 1, type: "bulletList",
      items: [
        [{ type: "text", text: "one" }],
        [{ type: "text", text: "two", marks: [{ type: "italic" }] }],
      ],
    },
    { id: "b5", rev: 1, type: "orderedList", start: 3, items: [[{ type: "text", text: "third" }]] },
    { id: "b6", rev: 1, type: "quote", inline: [{ type: "text", text: "Quote" }] },
    { id: "b7", rev: 1, type: "divider" },
    { id: "b8", rev: 1, type: "code", code: "let a = 1", language: "ts" },
    { id: "b9", rev: 1, type: "image", url: "https://example.test/a.png", caption: "图" },
  ]))
}

describe("body editor host bridge", () => {
  it("round-trips editable host blocks through BlockNote without losing prose structure", () => {
    const host = sampleHostBlocks()
    expect(isEditableHostBlocks(host)).toBe(true)
    const editor = bootBodyEditor(hostBlocksToOur(host))
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped.map((block) => block.type)).toEqual([
      "paragraph", "heading", "todo", "bulletList", "orderedList", "quote", "divider", "code", "image",
    ])
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved.map((block) => block.type)).toEqual([
      "paragraph", "heading", "todo", "bulletList", "orderedList", "quote", "divider", "code", "image",
    ])
    const first = saved[0]
    expect(first?.type).toBe("paragraph")
    if (first?.type === "paragraph") {
      expect(first.inline[0]).toMatchObject({ type: "text", text: "Hello ", marks: [{ type: "bold" }] })
      expect(first.inline.some((node) => node.type === "link" && node.href === "https://example.test")).toBe(true)
      expect(first.inline.some((node) => node.type === "mention" && node.memberId === "mem-1" && node.label === "张三")).toBe(true)
    }
    expect(saved[0]?.rev).toBe(3)
    expect(saved[1]).toMatchObject({ type: "heading", level: 2 })
    expect(saved[2]).toMatchObject({ type: "todo", checked: true })
    const bullets = saved[3]
    expect(bullets?.type).toBe("bulletList")
    if (bullets?.type === "bulletList") {
      expect(bullets.items).toHaveLength(2)
      expect(bullets.items[1]?.[0]).toMatchObject({ type: "text", text: "two", marks: [{ type: "italic" }] })
    }
    expect(saved[4]).toMatchObject({ type: "orderedList", start: 3 })
    expect(saved[7]).toMatchObject({ type: "code", code: "let a = 1", language: "ts" })
    expect(saved[8]).toMatchObject({ type: "image", url: "https://example.test/a.png", caption: "图" })
  })

  it("refuses host blocks outside the editable subset", () => {
    const blocks = parseHostBlocks(JSON.stringify([
      { id: "m1", rev: 1, type: "mermaid", code: "flowchart LR\nA --> B" },
    ]))
    expect(isEditableHostBlocks(blocks)).toBe(false)
    expect(() => hostBlocksToOur(blocks)).toThrow(/unsupported block type/)
  })

  it("round-trips callout host blocks with every tone and inline marks", () => {
    const cases: readonly {
      readonly name: string
      readonly tone?: "info" | "warn" | "success" | "error"
      readonly inline: readonly Record<string, unknown>[]
      readonly expectedTone?: string
    }[] = [
      { name: "no tone stays omitted", inline: [{ type: "text", text: "提示" }] },
      { name: "info", tone: "info", inline: [{ type: "text", text: "提示" }], expectedTone: "info" },
      { name: "warn", tone: "warn", inline: [{ type: "text", text: "小心" }], expectedTone: "warn" },
      { name: "success", tone: "success", inline: [{ type: "text", text: "好了" }], expectedTone: "success" },
      { name: "error", tone: "error", inline: [{ type: "text", text: "坏了" }], expectedTone: "error" },
      {
        name: "marks and link",
        tone: "warn",
        expectedTone: "warn",
        inline: [
          { type: "text", text: "粗体", marks: [{ type: "bold" }, { type: "color", value: "#ff0000" }] },
          { type: "text", text: " 中点 " },
          { type: "link", href: "https://example.test", children: [{ type: "text", text: "链接" }] },
          { type: "text", text: " 后缀", marks: [{ type: "italic" }] },
        ],
      },
      {
        name: "hard break",
        tone: "info",
        expectedTone: "info",
        inline: [
          { type: "text", text: "第一行" },
          { type: "hardBreak" },
          { type: "text", text: "第二行" },
        ],
      },
      { name: "empty inline", tone: "info", inline: [], expectedTone: "info" },
    ]
    for (const testCase of cases) {
      const raw: Record<string, unknown> = { id: "co1", rev: 1, type: "callout", inline: testCase.inline }
      if (testCase.tone !== undefined) raw.tone = testCase.tone
      const host = parseHostBlocks(JSON.stringify([raw]))
      expect(isEditableHostBlocks(host), testCase.name).toBe(true)
      const editor = bootBodyEditor(hostBlocksToOur(host))
      const roundTripped = readBodyEditor(editor)
      expect(roundTripped, testCase.name).toMatchObject([{ id: "co1", type: "callout" }])
      const callout = roundTripped[0]
      if (callout?.type === "callout") {
        expect(callout.tone, testCase.name).toBe(testCase.expectedTone)
      }
      const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
      expect(saved[0], testCase.name).toMatchObject({ id: "co1", rev: 2, type: "callout" })
      if (testCase.expectedTone === undefined) {
        expect("tone" in (saved[0] as Record<string, unknown>), testCase.name).toBe(false)
      } else {
        expect((saved[0] as { tone?: string }).tone, testCase.name).toBe(testCase.expectedTone)
      }
      expect(saved[0]?.type === "callout" ? saved[0].inline : undefined, testCase.name).toEqual(testCase.inline)
    }
  })

  it("round-trips a mixed callout, table and paragraph document", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "co1", rev: 1, type: "callout", tone: "warn", inline: [{ type: "text", text: "注意" }] },
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ]))
    expect(isEditableHostBlocks(host)).toBe(true)
    const editor = bootBodyEditor(hostBlocksToOur(host))
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped.map((block) => block.type)).toEqual(["callout", "table", "paragraph"])
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved.map((block) => block.type)).toEqual(["callout", "table", "paragraph"])
    expect(saved[0]).toMatchObject({ id: "co1", rev: 2, type: "callout", tone: "warn", inline: [{ type: "text", text: "注意" }] })
    expect(saved[1]).toMatchObject({ id: "t1", rev: 2, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] })
    expect(saved[2]).toMatchObject({ id: "p1", rev: 2, type: "paragraph" })
  })

  it("round-trips table host blocks with plain-text cells and rectangular padding", () => {
    const cases: readonly { readonly name: string; readonly rows: readonly (readonly string[])[]; readonly expected: readonly (readonly string[])[] }[] = [
      { name: "multi row and column", rows: [["列一", "列二"], ["甲", "乙"]], expected: [["列一", "列二"], ["甲", "乙"]] },
      { name: "empty cells", rows: [["a", ""], ["", "b"]], expected: [["a", ""], ["", "b"]] },
      { name: "special characters", rows: [["a|b", "c\nd"], ["<b>", "&"]], expected: [["a|b", "c\nd"], ["<b>", "&"]] },
      { name: "single column", rows: [["h"], ["v1"], ["v2"]], expected: [["h"], ["v1"], ["v2"]] },
      { name: "single row", rows: [["h1", "h2"]], expected: [["h1", "h2"]] },
      { name: "ragged rows padded to widest", rows: [["a", "b", "c"], ["d"]], expected: [["a", "b", "c"], ["d", "", ""]] },
      { name: "empty table normalized to one empty cell", rows: [], expected: [[""]] },
      { name: "row with no cells normalized", rows: [[]], expected: [[""]] },
    ]
    for (const testCase of cases) {
      const host = parseHostBlocks(JSON.stringify([{ id: "t1", rev: 1, type: "table", rows: testCase.rows }]))
      expect(isEditableHostBlocks(host)).toBe(true)
      const editor = bootBodyEditor(hostBlocksToOur(host))
      const roundTripped = readBodyEditor(editor)
      expect(roundTripped, testCase.name).toMatchObject([{ id: "t1", type: "table", rows: testCase.expected }])
      const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
      expect(saved[0], testCase.name).toMatchObject({ id: "t1", rev: 2, type: "table", rows: testCase.expected })
    }
  })

  it("flattens rich table cells to plain text and degrades merged cells to a rectangular matrix", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "t1", rev: 1, type: "table", rows: [["a", "b"], ["c", "d"]] },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    const block = editor.document[0]!
    editor.updateBlock(block as never, {
      content: {
        type: "tableContent",
        headerRows: 1,
        rows: [
          {
            cells: [
              { type: "tableCell", props: { colspan: 2, rowspan: 1 }, content: [{ type: "text", text: "合并", styles: { bold: true } }, { type: "link", href: "https://example.test", content: [{ type: "text", text: "链接", styles: {} }] }] },
            ],
          },
          {
            cells: [
              { type: "tableCell", props: {}, content: [{ type: "text", text: "下一行", styles: {} }] },
              { type: "tableCell", props: {}, content: [] },
            ],
          },
        ],
      },
    } as never)
    expect(readBodyEditor(editor)).toMatchObject([{ id: "t1", type: "table", rows: [["合并链接", ""], ["下一行", ""]] }])
    editor.updateBlock(editor.document[0]! as never, {
      content: {
        type: "tableContent",
        rows: [
          {
            cells: [
              { type: "tableCell", props: { rowspan: 2, colspan: 1 }, content: [{ type: "text", text: "纵向", styles: {} }] },
              { type: "tableCell", props: {}, content: [{ type: "text", text: "右上", styles: {} }] },
            ],
          },
          {
            cells: [
              { type: "tableCell", props: {}, content: [{ type: "text", text: "右下", styles: {} }] },
            ],
          },
        ],
      },
    } as never)
    expect(readBodyEditor(editor)).toMatchObject([{ id: "t1", type: "table", rows: [["纵向", "右上"], ["", "右下"]] }])
  })

  it("keeps callout markdown stable after an editor edit and save", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "co1", rev: 1, type: "callout", tone: "warn", inline: [{ type: "text", text: "原提示" }] },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    editor.updateBlock(editor.document[0]!.id, { props: { tone: "error" } } as never)
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(readBodyEditor(editor), host))))
    expect(saved[0]).toMatchObject({ id: "co1", rev: 2, type: "callout", tone: "error" })
    const markdown = exportMarkdown(saved)
    expect(markdown).toContain("> [!CAUTION]")
    const reparsed = parseMarkdown(markdown, { createBlockId: () => "new-id" })
    expect(reparsed[0]).toMatchObject({ type: "callout", tone: "error", inline: [{ type: "text", text: "原提示" }] })
    expect(exportMarkdown(reparsed)).toBe(markdown)
  })

  it("keeps table handles available but disables merge, split and cell color features the host cannot store", () => {
    const editor = bootBodyEditor([])
    expect(editor.schema.blockSpecs.table).toBeTruthy()
    expect(editor.settings.tables).toEqual(MATTER_TABLE_SETTINGS)
    expect(editor.settings.tables.splitCells).toBe(false)
    expect(editor.getExtension("tableHandles")).toBeTruthy()
  })
})
