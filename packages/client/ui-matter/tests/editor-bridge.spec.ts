import { describe, expect, it } from "vitest"
import { exportMarkdown, parseBlockArray } from "@matter/blocks"
import { parseMarkdown } from "@matter/blocks/parse-md"
import { bootBodyEditor, MATTER_TABLE_SETTINGS, readBodyEditor } from "../src/client/editor/editor.ts"
import {
  hostBlocksToOur,
  isEditableHostBlocks,
  ourBlocksToHost,
  ourBlocksToHostWithReport,
  parseHostBlocks,
  parseHostBlocksWithReport,
  unsupportedBlocksReport,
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

  it("round-trips toggle host blocks with nested children, tables, callouts and lists", () => {
    const host = parseHostBlocks(JSON.stringify([
      {
        id: "tg1", rev: 2, type: "toggle", title: "外层",
        children: [
          { id: "p1", rev: 5, type: "paragraph", inline: [{ type: "text", text: "子段落" }] },
          {
            id: "tg2", rev: 3, type: "toggle", title: "内层",
            children: [
              { id: "p2", rev: 1, type: "paragraph", inline: [{ type: "text", text: "孙段落" }] },
              { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
            ],
          },
          { id: "co1", rev: 1, type: "callout", tone: "warn", inline: [{ type: "text", text: "提示" }] },
          { id: "l1", rev: 1, type: "bulletList", items: [[{ type: "text", text: "项一" }], [{ type: "text", text: "项二" }]] },
        ],
      },
      { id: "p3", rev: 1, type: "paragraph", inline: [{ type: "text", text: "尾段" }] },
    ]))
    expect(isEditableHostBlocks(host)).toBe(true)
    const editor = bootBodyEditor(hostBlocksToOur(host))
    expect(editor.document.map((block) => block.type)).toEqual(["toggleListItem", "paragraph"])
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped[0]).toMatchObject({ id: "tg1", type: "toggle", title: "外层" })
    const toggle = roundTripped[0]
    if (toggle?.type === "toggle") {
      expect(toggle.children.map((child) => child.type)).toEqual(["paragraph", "toggle", "callout", "bulletList"])
      const inner = toggle.children[1]
      expect(inner).toMatchObject({ id: "tg2", type: "toggle", title: "内层" })
      if (inner?.type === "toggle") {
        expect(inner.children.map((child) => child.type)).toEqual(["paragraph", "table"])
      }
    }
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved[0]).toMatchObject({ id: "tg1", rev: 3, type: "toggle", title: "外层" })
    if (saved[0]?.type === "toggle") {
      expect(saved[0].children.map((child) => [child.id, child.rev, child.type])).toEqual([
        ["p1", 6, "paragraph"],
        ["tg2", 4, "toggle"],
        ["co1", 2, "callout"],
        ["l1", 2, "bulletList"],
      ])
      const inner = saved[0].children[1]
      if (inner?.type === "toggle") {
        expect(inner.children.map((child) => [child.id, child.rev, child.type])).toEqual([
          ["p2", 2, "paragraph"],
          ["t1", 2, "table"],
        ])
      }
    }
    expect(saved[1]).toMatchObject({ id: "p3", rev: 2, type: "paragraph" })
  })

  it("keeps toggle titles as plain text, ignores the BN open state, and survives special characters and multi-line titles", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "tg1", rev: 1, type: "toggle", title: "标题 <b>&\n第二行", children: [] },
      { id: "tg2", rev: 1, type: "toggle", title: "", children: [] },
      { id: "tg3", rev: 1, type: "toggle", title: "原始", children: [] },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    editor.updateBlock(editor.document[0]!.id, { props: { isOpen: true } } as never)
    expect(readBodyEditor(editor)).toMatchObject([
      { id: "tg1", type: "toggle", title: "标题 <b>&\n第二行" },
      { id: "tg2", type: "toggle", title: "" },
      { id: "tg3", type: "toggle", title: "原始" },
    ])
    // Marks and links typed inside the title lose their semantics (plain text only).
    editor.updateBlock(editor.document[2]!.id, {
      content: [
        { type: "text", text: "粗体", styles: { bold: true } },
        { type: "text", text: "普通", styles: { italic: true } },
      ],
    } as never)
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped).toMatchObject([
      { id: "tg1", type: "toggle", title: "标题 <b>&\n第二行" },
      { id: "tg2", type: "toggle", title: "" },
      { id: "tg3", type: "toggle", title: "粗体普通" },
    ])
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved[0]).toMatchObject({ id: "tg1", rev: 2, type: "toggle", title: "标题 <b>&\n第二行" })
    expect("isOpen" in (saved[0] as Record<string, unknown>)).toBe(false)
    expect(saved[1]).toMatchObject({ id: "tg2", rev: 2, type: "toggle", title: "" })
    expect(saved[2]).toMatchObject({ id: "tg3", rev: 2, type: "toggle", title: "粗体普通" })
  })

  it("refuses a toggle whose children contain an unsupported block", () => {
    const host = parseHostBlocks(JSON.stringify([
      {
        id: "tg1", rev: 1, type: "toggle", title: "外层",
        children: [
          { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子段落" }] },
          { id: "m1", rev: 1, type: "mermaid", code: "graph TD" },
        ],
      },
    ]))
    expect(isEditableHostBlocks(host)).toBe(false)
    expect(() => hostBlocksToOur(host)).toThrow(/unsupported block type/)
  })

  it("assigns a fresh id and rev 1 for a newly added nested toggle child and bumps existing ids", () => {
    const host = parseHostBlocks(JSON.stringify([
      {
        id: "tg1", rev: 1, type: "toggle", title: "外层",
        children: [{ id: "p1", rev: 3, type: "paragraph", inline: [{ type: "text", text: "原" }] }],
      },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    const toggle = editor.document[0]!
    editor.insertBlocks([{ type: "paragraph", content: "新增子块" }], toggle.id, "last-child")
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped).toMatchObject([
      {
        id: "tg1", type: "toggle", title: "外层",
        children: [
          { id: "p1", type: "paragraph" },
          { type: "paragraph" },
        ],
      },
    ])
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved[0]?.type).toBe("toggle")
    if (saved[0]?.type === "toggle") {
      expect(saved[0].rev).toBe(2)
      expect(saved[0].children[0]).toMatchObject({ id: "p1", rev: 4 })
      expect(saved[0].children[1]?.id).not.toBe("p1")
      expect(saved[0].children[1]?.rev).toBe(1)
    }
  })

  it("flattens nested BlockNote list items into one host list as before", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "l1", rev: 1, type: "bulletList", items: [[{ type: "text", text: "项一" }]] },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    const [first] = editor.document
    editor.insertBlocks([{ type: "bulletListItem", content: "子项" }], first!.id, "last-child")
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped).toHaveLength(1)
    expect(roundTripped[0]).toMatchObject({ id: "l1", type: "bulletList" })
    if (roundTripped[0]?.type === "bulletList") {
      expect(roundTripped[0].items.map((item) => item[0]?.text)).toEqual(["项一", "子项"])
    }
  })

  it("flushes indented children of a non-toggle block as following sibling blocks", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "父" }] },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    editor.insertBlocks([{ type: "paragraph", content: "缩进子块" }], editor.document[0]!.id, "last-child")
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped.map((block) => block.type)).toEqual(["paragraph", "paragraph"])
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved).toHaveLength(2)
    expect(saved[1]?.type).toBe("paragraph")
  })

  it("lifts toggle children to sibling blocks when a toggle becomes a paragraph", () => {
    const host = parseHostBlocks(JSON.stringify([
      {
        id: "tg1", rev: 1, type: "toggle", title: "标题",
        children: [{ id: "p1", rev: 3, type: "paragraph", inline: [{ type: "text", text: "子段落" }] }],
      },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    const block = editor.document[0]!
    editor.replaceBlocks([block.id], [
      { id: block.id, type: "paragraph", content: block.content } as never,
      ...(block.children as never[]),
    ])
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped).toMatchObject([
      { id: "tg1", type: "paragraph" },
      { id: "p1", type: "paragraph" },
    ])
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved.map((entry) => [entry.id, entry.rev, entry.type])).toEqual([
      ["tg1", 2, "paragraph"],
      ["p1", 4, "paragraph"],
    ])
  })

  it("keeps nested toggle markdown stable after an editor edit and save", () => {
    const host = parseHostBlocks(JSON.stringify([
      {
        id: "outer", rev: 1, type: "toggle", title: "外",
        children: [
          { id: "inner", rev: 1, type: "toggle", title: "内", children: [
            { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "内容" }] },
          ] },
        ],
      },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    editor.updateBlock(editor.document[0]!.id, { content: [{ type: "text", text: "改后外", styles: {} }] } as never)
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(readBodyEditor(editor), host))))
    expect(saved[0]).toMatchObject({ type: "toggle", title: "改后外" })
    const markdown = exportMarkdown(saved)
    expect(markdown).toContain("<summary>改后外</summary>")
    expect(markdown).toContain("<summary>内</summary>")
    const reparsed = parseMarkdown(markdown, { createBlockId: () => "new-id" })
    expect(reparsed[0]?.type).toBe("toggle")
    if (reparsed[0]?.type === "toggle") {
      expect(reparsed[0].title).toBe("改后外")
      expect(reparsed[0].children[0]?.type).toBe("toggle")
    }
    expect(exportMarkdown(reparsed)).toBe(markdown)
  })

  it("round-trips issueRef and docRef host blocks with ref and preview semantics", () => {
    const cases: readonly {
      readonly name: string
      readonly type: "issueRef" | "docRef"
      readonly ref: string
      readonly preview?: boolean
      readonly expectedPreview?: boolean
    }[] = [
      { name: "issueRef without preview stays omitted", type: "issueRef", ref: "ISS-123" },
      { name: "issueRef preview true", type: "issueRef", ref: "ISS-123", preview: true, expectedPreview: true },
      { name: "issueRef preview false", type: "issueRef", ref: "ISS-123", preview: false, expectedPreview: false },
      { name: "docRef without preview stays omitted", type: "docRef", ref: "DOC-456" },
      { name: "docRef preview true", type: "docRef", ref: "DOC-456", preview: true, expectedPreview: true },
      { name: "docRef preview false", type: "docRef", ref: "DOC-456", preview: false, expectedPreview: false },
      { name: "ref with spaces and special characters", type: "docRef", ref: "DOC a&b/<c> #1?x", preview: true, expectedPreview: true },
      { name: "ref with whitespace around", type: "issueRef", ref: "  ISS-9  " },
    ]
    for (const testCase of cases) {
      const raw: Record<string, unknown> = { id: "ref1", rev: 1, type: testCase.type, ref: testCase.ref }
      if (testCase.preview !== undefined) raw.preview = testCase.preview
      const host = parseHostBlocks(JSON.stringify([raw]))
      expect(isEditableHostBlocks(host), testCase.name).toBe(true)
      const editor = bootBodyEditor(hostBlocksToOur(host))
      expect(editor.document.map((block) => block.type), testCase.name).toEqual([testCase.type])
      const roundTripped = readBodyEditor(editor)
      expect(roundTripped, testCase.name).toMatchObject([{ id: "ref1", type: testCase.type, ref: testCase.ref }])
      const block = roundTripped[0]
      if (block?.type === "issueRef" || block?.type === "docRef") {
        expect(block.preview, testCase.name).toBe(testCase.expectedPreview)
      }
      const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
      expect(saved[0], testCase.name).toMatchObject({ id: "ref1", rev: 2, type: testCase.type, ref: testCase.ref })
      if (testCase.expectedPreview === undefined) {
        expect("preview" in (saved[0] as Record<string, unknown>), testCase.name).toBe(false)
      } else {
        expect((saved[0] as { preview?: boolean }).preview, testCase.name).toBe(testCase.expectedPreview)
      }
    }
  })

  it("round-trips a mixed reference, prose, table, callout and toggle document", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "ir1", rev: 3, type: "issueRef", ref: "ISS-7", preview: true },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
      { id: "dr1", rev: 2, type: "docRef", ref: "DOC-9" },
      { id: "t1", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
      { id: "co1", rev: 1, type: "callout", tone: "warn", inline: [{ type: "text", text: "提示" }] },
      { id: "tg1", rev: 1, type: "toggle", title: "折叠", children: [
        { id: "dr2", rev: 1, type: "docRef", ref: "DOC-10", preview: false },
      ] },
    ]))
    expect(isEditableHostBlocks(host)).toBe(true)
    const editor = bootBodyEditor(hostBlocksToOur(host))
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped.map((block) => block.type)).toEqual(["issueRef", "paragraph", "docRef", "table", "callout", "toggle"])
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved.map((block) => [block.id, block.rev, block.type])).toEqual([
      ["ir1", 4, "issueRef"],
      ["p1", 2, "paragraph"],
      ["dr1", 3, "docRef"],
      ["t1", 2, "table"],
      ["co1", 2, "callout"],
      ["tg1", 2, "toggle"],
    ])
    expect(saved[0]).toMatchObject({ type: "issueRef", ref: "ISS-7", preview: true })
    expect(saved[2]).toMatchObject({ type: "docRef", ref: "DOC-9" })
    expect("preview" in (saved[2] as Record<string, unknown>)).toBe(false)
    const toggle = saved[5]
    expect(toggle?.type).toBe("toggle")
    if (toggle?.type === "toggle") {
      expect(toggle.children[0]).toMatchObject({ id: "dr2", rev: 2, type: "docRef", ref: "DOC-10", preview: false })
    }
  })

  it("edits a reference block ref and preview toggle, bumps id/rev and keeps markdown stable", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "ir1", rev: 4, type: "issueRef", ref: "ISS-1" },
      { id: "dr1", rev: 2, type: "docRef", ref: "DOC-1", preview: true },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    expect(editor.document.map((block) => block.type)).toEqual(["issueRef", "docRef"])
    editor.updateBlock(editor.document[0]!.id, { props: { ref: "ISS-2", preview: false } } as never)
    editor.updateBlock(editor.document[1]!.id, { props: { ref: "DOC-2", preview: undefined } } as never)
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped).toMatchObject([
      { id: "ir1", type: "issueRef", ref: "ISS-2", preview: false },
      { id: "dr1", type: "docRef", ref: "DOC-2" },
    ])
    expect("preview" in (roundTripped[1] as Record<string, unknown>)).toBe(false)
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved[0]).toMatchObject({ id: "ir1", rev: 5, type: "issueRef", ref: "ISS-2", preview: false })
    expect(saved[1]).toMatchObject({ id: "dr1", rev: 3, type: "docRef", ref: "DOC-2" })
    expect("preview" in (saved[1] as Record<string, unknown>)).toBe(false)
    const markdown = exportMarkdown(saved)
    expect(markdown).toContain("[ISS-2](matter://issue/ISS-2)")
    expect(markdown).toContain("[DOC-2](matter://doc/DOC-2)")
    const reparsed = parseMarkdown(markdown, { createBlockId: () => "new-id" })
    expect(reparsed.map((block) => block.type)).toEqual(["issueRef", "docRef"])
    expect(reparsed[0]).toMatchObject({ type: "issueRef", ref: "ISS-2" })
    expect(reparsed[1]).toMatchObject({ type: "docRef", ref: "DOC-2" })
  })

  it("drops an unfilled reference block with an empty ref instead of emitting an invalid host document, preserving a previously saved ref", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "ir1", rev: 1, type: "issueRef", ref: "ISS-1" },
      { id: "dr1", rev: 1, type: "docRef", ref: "DOC-1" },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    // Clearing a previously saved ref keeps the stored ref (never writes ref "").
    editor.updateBlock(editor.document[0]!.id, { props: { ref: "" } } as never)
    // Inserting a brand-new reference block leaves ref empty; it is an unfilled draft.
    editor.insertBlocks([{ type: "docRef", props: { ref: "" } }] as never, editor.document[1]!.id, "after")
    const roundTripped = readBodyEditor(editor)
    expect(roundTripped.map((block) => (block.type === "issueRef" || block.type === "docRef" ? [block.type, block.ref] : block.type))).toEqual([
      ["issueRef", ""],
      ["docRef", "DOC-1"],
      ["docRef", ""],
    ])
    const written = ourBlocksToHost(roundTripped, host)
    const saved = parseBlockArray(JSON.parse(JSON.stringify(written)))
    expect(saved.map((block) => [block.id, block.type])).toEqual([
      ["ir1", "issueRef"],
      ["dr1", "docRef"],
    ])
    expect(saved[0]).toMatchObject({ ref: "ISS-1" })
    expect(saved[1]).toMatchObject({ ref: "DOC-1" })
    // An unfilled brand-new reference in an otherwise empty document emits no blocks at all.
    const emptyHost = parseHostBlocks("[]")
    const emptyEditor = bootBodyEditor(hostBlocksToOur(emptyHost))
    emptyEditor.insertBlocks([{ type: "issueRef" }] as never, emptyEditor.document[0]!.id, "after")
    const emptyRoundTrip = readBodyEditor(emptyEditor)
    expect(emptyRoundTrip.some((block) => block.type === "issueRef" && block.ref === "")).toBe(true)
    const emptyWritten = ourBlocksToHost(emptyRoundTrip, emptyHost)
    expect(emptyWritten.some((block) => block.type === "issueRef")).toBe(false)
    expect(parseBlockArray(JSON.parse(JSON.stringify(emptyWritten))).map((block) => block.type)).toEqual(["paragraph"])
  })

  it("reports dropped unfilled reference drafts from ourBlocksToHostWithReport while keeping ourBlocksToHost unchanged", () => {
    const host = parseHostBlocks(JSON.stringify([
      { id: "ir1", rev: 1, type: "issueRef", ref: "ISS-1" },
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }] },
    ]))
    const editor = bootBodyEditor(hostBlocksToOur(host))
    // A brand-new empty ref is dropped; an empty ref on a previously saved
    // block preserves the stored ref and is not counted as dropped.
    editor.insertBlocks([{ type: "docRef", props: { ref: "" } }] as never, editor.document[1]!.id, "after")
    const roundTripped = readBodyEditor(editor)
    const report = ourBlocksToHostWithReport(roundTripped, host)
    expect(report.droppedEmptyRefs).toBe(1)
    expect(report.blocks.some((block) => block.type === "docRef")).toBe(false)
    expect(ourBlocksToHost(roundTripped, host)).toEqual(report.blocks)

    // Empty refs nested in toggle children are counted too.
    const nestedEditor = bootBodyEditor(hostBlocksToOur(parseHostBlocks(JSON.stringify([
      { id: "tg1", rev: 1, type: "toggle", title: "集合", children: [] },
    ]))))
    const toggle = nestedEditor.document[0]!
    nestedEditor.insertBlocks([{ type: "issueRef", props: { ref: "" } }] as never, toggle.id, "last-child")
    const nestedReport = ourBlocksToHostWithReport(readBodyEditor(nestedEditor), parseHostBlocks(JSON.stringify([
      { id: "tg1", rev: 1, type: "toggle", title: "集合", children: [] },
    ])))
    expect(nestedReport.droppedEmptyRefs).toBe(1)

    // Filled refs produce no dropped count.
    const filledEditor = bootBodyEditor(hostBlocksToOur(host))
    filledEditor.insertBlocks([{ type: "docRef", props: { ref: "DOC-2" } }] as never, filledEditor.document[0]!.id, "after")
    expect(ourBlocksToHostWithReport(readBodyEditor(filledEditor), host).droppedEmptyRefs).toBe(0)
  })

  it("classifies unsupported block types and compat drift diagnostics", () => {
    const editable = parseHostBlocksWithReport(JSON.stringify([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "正文" }] },
    ]))
    expect(unsupportedBlocksReport(editable.blocks, editable.diagnostics)).toEqual({
      unsupportedTypes: [], droppedBlocks: 0, droppedInline: 0, strippedFields: 0, futureVersion: false,
    })

    const drifting = parseHostBlocksWithReport(JSON.stringify({
      blocksVersion: 3,
      blocks: [
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "说明" }], schemaVersion: 2, extra: 1 },
        { id: "u1", rev: 1, type: "futureWidget", payload: 1 },
        { id: "m1", rev: 1, type: "mermaid", code: "graph TD" },
        {
          id: "tg1", rev: 1, type: "toggle", title: "更多",
          children: [
            { id: "v1", rev: 1, type: "view", ref: "saved-views/table", kind: "table" },
            { id: "p2", rev: 1, type: "paragraph", inline: [{ type: "text", text: "子段落" }] },
          ],
        },
      ],
    }))
    expect(unsupportedBlocksReport(drifting.blocks, drifting.diagnostics)).toEqual({
      unsupportedTypes: ["mermaid", "view"],
      droppedBlocks: 1,
      droppedInline: 0,
      strippedFields: 2,
      futureVersion: true,
    })
  })

  it("keeps reference blocks editable inside a toggle child list and refuses an unsupported sibling", () => {
    const host = parseHostBlocks(JSON.stringify([
      {
        id: "tg1", rev: 1, type: "toggle", title: "引用集合",
        children: [
          { id: "ir1", rev: 2, type: "issueRef", ref: "ISS-3", preview: true },
          { id: "dr1", rev: 1, type: "docRef", ref: "DOC-4" },
        ],
      },
    ]))
    expect(isEditableHostBlocks(host)).toBe(true)
    const editor = bootBodyEditor(hostBlocksToOur(host))
    const roundTripped = readBodyEditor(editor)
    const saved = parseBlockArray(JSON.parse(JSON.stringify(ourBlocksToHost(roundTripped, host))))
    expect(saved[0]?.type).toBe("toggle")
    if (saved[0]?.type === "toggle") {
      expect(saved[0].children.map((child) => [child.id, child.rev, child.type])).toEqual([
        ["ir1", 3, "issueRef"],
        ["dr1", 2, "docRef"],
      ])
    }
    const blocked = parseHostBlocks(JSON.stringify([
      {
        id: "tg2", rev: 1, type: "toggle", title: "含图表",
        children: [{ id: "m1", rev: 1, type: "mermaid", code: "graph TD" }],
      },
    ]))
    expect(isEditableHostBlocks(blocked)).toBe(false)
  })

  it("keeps table handles available but disables merge, split and cell color features the host cannot store", () => {
    const editor = bootBodyEditor([])
    expect(editor.schema.blockSpecs.table).toBeTruthy()
    expect(editor.settings.tables).toEqual(MATTER_TABLE_SETTINGS)
    expect(editor.settings.tables.splitCells).toBe(false)
    expect(editor.getExtension("tableHandles")).toBeTruthy()
  })
})
