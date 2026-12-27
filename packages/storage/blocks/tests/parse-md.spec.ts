import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { exportMarkdown, type Block } from "../src/index.ts"
import { parseMarkdown } from "../src/parse-md.ts"

const text = (value: string) => [{ type: "text" as const, text: value }]
let counter = 0
const nextId = () => `gen-${String(++counter)}`
const fresh = { createBlockId: nextId }

/** Export → parse → export; the canonical Markdown must be unchanged. */
function roundTrip(blocks: Block[]): { first: string; second: string; parsed: Block[] } {
  const first = exportMarkdown(blocks)
  const parsed = parseMarkdown(first, fresh)
  const second = exportMarkdown(parsed)
  return { first, second, parsed }
}

describe("round trip for the supported prose subset", () => {
  const cases: { name: string; blocks: Block[]; lossy?: string }[] = [
    { name: "paragraph", blocks: [{ id: "p", rev: 1, type: "paragraph", inline: text("一段正文") }] },
    { name: "heading", blocks: [{ id: "h", rev: 1, type: "heading", level: 3, inline: text("标题") }] },
    { name: "bulletList", blocks: [{ id: "b", rev: 1, type: "bulletList", items: [text("一"), text("二")] }] },
    { name: "orderedList", blocks: [{ id: "o", rev: 1, type: "orderedList", items: [text("一"), text("二")], start: 2 }] },
    { name: "todo", blocks: [{ id: "t", rev: 1, type: "todo", checked: true, inline: text("做完") }] },
    { name: "quote", blocks: [{ id: "q", rev: 1, type: "quote", inline: text("引用") }] },
    { name: "divider", blocks: [{ id: "d", rev: 1, type: "divider" }] },
    { name: "code", blocks: [{ id: "c", rev: 1, type: "code", code: "const a = 1", language: "ts" }] },
    { name: "image", blocks: [{ id: "i", rev: 1, type: "image", url: "https://example.test/a.png", caption: "图片" }] },
    { name: "table", blocks: [{ id: "tb", rev: 1, type: "table", rows: [["列 1", "列 2"], ["a", "b"]] }] },
    { name: "issueRef", blocks: [{ id: "ir", rev: 1, type: "issueRef", ref: "ISS-7" }] },
    { name: "docRef", blocks: [{ id: "dr", rev: 1, type: "docRef", ref: "DOC-1" }] },
    { name: "mermaid", blocks: [{ id: "mm", rev: 1, type: "mermaid", code: "flowchart LR\nA --> B" }] },
    { name: "toc", blocks: [{ id: "toc", rev: 1, type: "toc" }] },
    { name: "breadcrumb", blocks: [{ id: "bc", rev: 1, type: "breadcrumb" }] },
    { name: "embed", blocks: [{ id: "em", rev: 1, type: "embed", url: "https://example.test/embed" }], lossy: "has no marker in Markdown; reads back as a paragraph" },
  ]

  for (const testCase of cases) {
    it(`keeps ${testCase.name} stable${testCase.lossy === undefined ? "" : " (documented loss)"}`, () => {
      const { first, second, parsed } = roundTrip(testCase.blocks)
      expect(second).toBe(first)
      if (testCase.lossy === undefined) expect(parsed[0]?.type).toBe(testCase.blocks[0]?.type)
      else expect(parsed[0]?.type).toBe("paragraph")
    })
  }
})

describe("round trip for exported Markdown constructs", () => {
  const cases: {
    name: string
    blocks: Block[]
    check?: (parsed: Block[]) => void
    lossy?: string
  }[] = [
    {
      name: "callout info",
      blocks: [{ id: "c", rev: 1, type: "callout", tone: "info", inline: text("提示") }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "callout", tone: "info", inline: text("提示") }),
    },
    {
      name: "callout warn",
      blocks: [{ id: "c", rev: 1, type: "callout", tone: "warn", inline: text("小心") }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "callout", tone: "warn" }),
    },
    {
      name: "callout success",
      blocks: [{ id: "c", rev: 1, type: "callout", tone: "success", inline: text("好了") }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "callout", tone: "success" }),
    },
    {
      name: "callout error",
      blocks: [{ id: "c", rev: 1, type: "callout", tone: "error", inline: text("坏了") }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "callout", tone: "error" }),
    },
    {
      name: "callout with marks and hard break",
      blocks: [{
        id: "c", rev: 1, type: "callout", tone: "warn",
        inline: [{ type: "text", text: "粗", marks: [{ type: "bold" }] }, { type: "hardBreak" }, { type: "text", text: "续" }],
      }],
      check: parsed => expect(parsed[0]).toMatchObject({
        type: "callout",
        tone: "warn",
        inline: [{ type: "text", text: "粗", marks: [{ type: "bold" }] }, { type: "hardBreak" }, { type: "text", text: "续" }],
      }),
    },
    {
      name: "callout without tone",
      blocks: [{ id: "c", rev: 1, type: "callout", inline: text("纯") }],
      // The export writes [!NOTE]; the read-back tone is explicit `info`, not `undefined`.
      lossy: "tone: undefined is exported as [!NOTE] and comes back as info",
      check: parsed => expect(parsed[0]).toMatchObject({ type: "callout", tone: "info" }),
    },
    {
      name: "toggle",
      blocks: [{
        id: "tg", rev: 1, type: "toggle", title: "更多",
        children: [{ id: "p", rev: 1, type: "paragraph", inline: text("内部") }],
      }],
      check: parsed => expect(parsed[0]).toMatchObject({
        type: "toggle",
        title: "更多",
        children: [{ type: "paragraph", inline: text("内部") }],
      }),
    },
    {
      name: "toggle with mixed children",
      blocks: [{
        id: "tg", rev: 1, type: "toggle", title: "更多",
        children: [
          { id: "c", rev: 1, type: "code", code: "const a = 1\nconst b = 2", language: "ts" },
          { id: "m", rev: 1, type: "math", tex: "a^2\nb" },
          { id: "p", rev: 1, type: "paragraph", inline: text("内部") },
        ],
      }],
      check: parsed => expect(parsed[0]?.type === "toggle" ? parsed[0].children.map(c => c.type) : []).toEqual(["code", "math", "paragraph"]),
    },
    {
      name: "nested toggle",
      blocks: [{
        id: "outer", rev: 1, type: "toggle", title: "外",
        children: [{
          id: "inner", rev: 1, type: "toggle", title: "内",
          children: [{ id: "p", rev: 1, type: "paragraph", inline: text("内容") }],
        }],
      }],
      check: parsed => expect(parsed[0]?.type === "toggle" ? parsed[0].children[0]?.type : undefined).toBe("toggle"),
    },
    {
      name: "toggle with empty children",
      blocks: [{ id: "tg", rev: 1, type: "toggle", title: "空", children: [] }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "toggle", title: "空", children: [] }),
    },
    {
      name: "syncedBlock",
      blocks: [{
        id: "sb", rev: 1, type: "syncedBlock", ref: "ISS-1",
        children: [{ id: "p", rev: 1, type: "paragraph", inline: text("同步内容") }],
      }],
      check: parsed => expect(parsed[0]).toMatchObject({
        type: "syncedBlock",
        ref: "ISS-1",
        children: [{ type: "paragraph", inline: text("同步内容") }],
      }),
    },
    {
      name: "syncedBlock with fenced code child",
      blocks: [{
        id: "sb", rev: 1, type: "syncedBlock", ref: "DOC-2",
        children: [
          { id: "c", rev: 1, type: "code", code: "x = 1", language: "py" },
          { id: "p", rev: 1, type: "paragraph", inline: text("同步内容") },
        ],
      }],
      check: parsed => expect(parsed[0]?.type === "syncedBlock" ? parsed[0].children.map(c => c.type) : []).toEqual(["code", "paragraph"]),
    },
    {
      name: "syncedBlock followed by a sibling",
      blocks: [
        {
          id: "sb", rev: 1, type: "syncedBlock", ref: "ISS-1",
          children: [{ id: "p", rev: 1, type: "paragraph", inline: text("同") }],
        },
        { id: "after", rev: 1, type: "paragraph", inline: text("之后") },
      ],
      check: parsed => expect(parsed.map(block => block.type)).toEqual(["syncedBlock", "paragraph"]),
    },
    {
      name: "math",
      blocks: [{ id: "m", rev: 1, type: "math", tex: "a^2 + b^2" }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "math", tex: "a^2 + b^2" }),
    },
    {
      name: "multiline math with emphasis characters",
      blocks: [{ id: "m", rev: 1, type: "math", tex: "a\n*b* + _b_" }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "math", tex: "a\n*b* + _b_" }),
    },
    {
      name: "empty math",
      blocks: [{ id: "m", rev: 1, type: "math", tex: "" }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "math", tex: "" }),
    },
    {
      name: "view",
      blocks: [{ id: "v", rev: 1, type: "view", ref: "V-1" }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "view", ref: "V-1" }),
    },
    {
      name: "view keeps its kind when exported with ids",
      blocks: [{ id: "v", rev: 1, type: "view", ref: "V-1", kind: "board" }],
      lossy: "view.kind is not in the export and is restored only from an id comment's type, as a plain view",
    },
    {
      name: "attachment",
      blocks: [{ id: "a", rev: 1, type: "attachment", asset: "asset-9", name: "spec.pdf" }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "attachment", asset: "asset-9", name: "spec.pdf" }),
    },
    {
      name: "template",
      blocks: [{ id: "tp", rev: 1, type: "template", ref: "T-1", name: "模板" }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "template", ref: "T-1", name: "模板" }),
    },
    {
      name: "template without a name",
      blocks: [{ id: "tp", rev: 1, type: "template", ref: "T-1" }],
      check: parsed => expect(parsed[0]).toMatchObject({ type: "template", ref: "T-1" }),
    },
  ]

  for (const testCase of cases) {
    it(`keeps ${testCase.name} stable${testCase.lossy === undefined ? "" : " (documented loss)"}`, () => {
      const { first, second, parsed } = roundTrip(testCase.blocks)
      expect(second).toBe(first)
      expect(parsed[0]?.type).toBe(testCase.blocks[0]?.type)
      testCase.check?.(parsed)
    })
  }

  it("restores ids and container identity when exported with id comments", () => {
    const blocks: Block[] = [
      { id: "tg", rev: 1, type: "toggle", title: "更多", children: [
        { id: "p", rev: 1, type: "paragraph", inline: text("内部") },
      ] },
      { id: "sb", rev: 1, type: "syncedBlock", ref: "ISS-1", children: [
        { id: "p2", rev: 1, type: "paragraph", inline: text("同步") },
      ] },
      { id: "m", rev: 1, type: "math", tex: "a^2" },
    ]
    const markdown = exportMarkdown(blocks, { withIds: true })
    const parsed = parseMarkdown(markdown, fresh)
    expect(parsed.map(block => [block.id, block.type])).toEqual([
      ["tg", "toggle"],
      ["sb", "syncedBlock"],
      ["m", "math"],
    ])
    expect(parsed[0]?.type === "toggle" ? parsed[0].children[0]?.id : undefined).toBe("p")
    expect(parsed[1]?.type === "syncedBlock" ? parsed[1].children[0]?.id : undefined).toBe("p2")
    expect(exportMarkdown(parsed)).toBe(exportMarkdown(blocks))
  })

  it("restores link-shaped media blocks from their id comment type", () => {
    const blocks: Block[] = [
      { id: "v", rev: 1, type: "video", url: "https://example.test/v.mp4", caption: "视频" },
      { id: "au", rev: 1, type: "audio", url: "https://example.test/a.mp3", caption: "音频" },
      { id: "pdf", rev: 1, type: "pdf", url: "https://example.test/a.pdf" },
      { id: "bm", rev: 1, type: "bookmark", url: "https://example.test", caption: "书签" },
      { id: "em", rev: 1, type: "embed", url: "https://example.test/embed" },
    ]
    const markdown = exportMarkdown(blocks, { withIds: true })
    const parsed = parseMarkdown(markdown, fresh)
    expect(parsed.map(block => block.type)).toEqual(["video", "audio", "pdf", "bookmark", "embed"])
    expect(exportMarkdown(parsed)).toBe(exportMarkdown(blocks))
  })

  it("documents columns as lossy: export flattens the container", () => {
    const blocks: Block[] = [{
      id: "col", rev: 1, type: "columns",
      children: [
        { id: "c1", rev: 1, type: "paragraph", inline: text("左") },
        { id: "c2", rev: 1, type: "paragraph", inline: text("右") },
      ],
    }]
    const markdown = exportMarkdown(blocks)
    const parsed = parseMarkdown(markdown, fresh)
    expect(parsed.map(block => block.type)).toEqual(["paragraph", "paragraph"])
  })
})

describe("parseMarkdown", () => {
  it("reads inline marks, links, and code", () => {
    const blocks = parseMarkdown("**粗** _斜_ ~~删~~ `code` [站点](https://example.test)", fresh)
    expect(blocks[0]).toMatchObject({
      type: "paragraph",
      inline: [
        { type: "text", text: "粗", marks: [{ type: "bold" }] },
        { type: "text", text: " " },
        { type: "text", text: "斜", marks: [{ type: "italic" }] },
        { type: "text", text: " " },
        { type: "text", text: "删", marks: [{ type: "strike" }] },
        { type: "text", text: " " },
        { type: "code", text: "code" },
        { type: "text", text: " " },
        { type: "link", href: "https://example.test" },
      ],
    })
  })

  it("reads the self-contained mention form without a resolver", () => {
    const blocks = parseMarkdown("[@张三](#member/mem-1)", fresh)
    expect(blocks[0]).toMatchObject({
      type: "paragraph",
      inline: [{ type: "mention", memberId: "mem-1", label: "张三" }],
    })
  })

  it("resolves a bare handle through the injected resolver", () => {
    const blocks = parseMarkdown("请 @dylan 看一下", { ...fresh, resolveMention: handle => (handle === "dylan" ? "mem-2" : undefined) })
    const inline = blocks[0]?.type === "paragraph" ? blocks[0].inline : []
    expect(inline).toContainEqual({ type: "mention", memberId: "mem-2", label: "dylan" })
  })

  it("rejects a bare handle that does not resolve instead of lowering it to text", () => {
    expect(() => parseMarkdown("请 @nobody 看一下", fresh)).toThrowError(
      expect.objectContaining({ code: "validation/unresolved-mention" }),
    )
  })

  it("splits a loose list back into one block per item", () => {
    const blocks = parseMarkdown("- 一\n\n- 二", fresh)
    expect(blocks).toHaveLength(2)
    expect(blocks.map(block => block.type)).toEqual(["bulletList", "bulletList"])
  })

  it("reads task list items as todo blocks", () => {
    const blocks = parseMarkdown("- [x] 完成\n- [ ] 未完成", fresh)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toMatchObject({ type: "todo", checked: true })
    expect(blocks[1]).toMatchObject({ type: "todo", checked: false })
  })

  it("keeps declared ids and types from id comments", () => {
    const markdown = "<!--bk:b1:paragraph-->\n正文\n\n<!--bk:m1:mermaid-->\n```mermaid\nflowchart LR\n```"
    const blocks = parseMarkdown(markdown, fresh)
    expect(blocks[0]).toMatchObject({ id: "b1", type: "paragraph" })
    expect(blocks[1]).toMatchObject({ id: "m1", type: "mermaid" })
  })

  it("round-trips ids when exporting with comments", () => {
    const blocks: Block[] = [
      { id: "p1", rev: 1, type: "paragraph", inline: text("正文") },
      { id: "tb", rev: 1, type: "table", rows: [["h"], ["v"]] },
    ]
    const markdown = exportMarkdown(blocks, { withIds: true })
    const parsed = parseMarkdown(markdown, fresh)
    expect(parsed.map(block => block.id)).toEqual(["p1", "tb"])
  })

  it("treats a plain link paragraph as a paragraph, not a reference block", () => {
    const blocks = parseMarkdown("[某链接](https://example.test)", fresh)
    expect(blocks[0]?.type).toBe("paragraph")
  })

  it("reads matter://view, matter://asset, and matter://template links as their reference blocks", () => {
    const blocks = parseMarkdown(
      "[视图 V-1](matter://view/V-1)\n\n[规范.pdf](matter://asset/asset-9)\n\n[模板](matter://template/T-1)",
      fresh,
    )
    expect(blocks.map(block => block.type)).toEqual(["view", "attachment", "template"])
    expect(blocks[0]).toMatchObject({ type: "view", ref: "V-1" })
    expect(blocks[1]).toMatchObject({ type: "attachment", asset: "asset-9", name: "规范.pdf" })
    expect(blocks[2]).toMatchObject({ type: "template", ref: "T-1", name: "模板" })
  })

  it("does not treat an ordinary text link as a matter reference", () => {
    const blocks = parseMarkdown("[某链接](https://example.test/view/V-1)", fresh)
    expect(blocks[0]?.type).toBe("paragraph")
  })

  it("maps GitHub alert kinds onto callout tones", () => {
    const blocks = parseMarkdown("> [!TIP]\n> **小** 贴士", fresh)
    expect(blocks[0]).toMatchObject({
      type: "callout",
      tone: "success",
      inline: [{ type: "text", text: "小", marks: [{ type: "bold" }] }, { type: "text", text: " 贴士" }],
    })
  })

  it("keeps a code fence inside a toggle intact", () => {
    const markdown = "<details>\n  <summary>看代码</summary>\n  ```ts\n  const a = 1\n  ```\n</details>"
    const blocks = parseMarkdown(markdown, fresh)
    expect(blocks[0]).toMatchObject({ type: "toggle", title: "看代码" })
    const children = blocks[0]?.type === "toggle" ? blocks[0].children : []
    expect(children[0]).toMatchObject({ type: "code", language: "ts" })
  })

  it("keeps a math block inside a toggle intact", () => {
    const markdown = "<details>\n  <summary>公式</summary>\n  $$\na^2\n$$\n</details>"
    const blocks = parseMarkdown(markdown, fresh)
    const children = blocks[0]?.type === "toggle" ? blocks[0].children : []
    expect(children[0]).toMatchObject({ type: "math", tex: "a^2" })
  })

  it("rejects a math block left unclosed", () => {
    expect(() => parseMarkdown("$$\na^2", fresh)).toThrowError(expect.objectContaining({ code: "validation/unsupported-markdown" }))
  })
})

describe("rejection list", () => {
  const cases: { construct: string; markdown: string }[] = [
    { construct: "nested list", markdown: "- 一\n  - 二" },
    { construct: "quote", markdown: "> 一\n>\n> 二" },
    { construct: "callout", markdown: "> [!UNKNOWN]\n> 正文" },
    { construct: "callout", markdown: "> [!NOTE ]\n> 正文" },
    { construct: "toggle", markdown: "<details>\n正文\n</details>" },
    { construct: "toggle", markdown: "<details>\n<summary>标题</summary>\n正文" },
    { construct: "syncedBlock", markdown: "<!-- synced from matter://block/ -->\n正文" },
    { construct: "math", markdown: "$$a^2$$" },
    { construct: "html", markdown: "<div>raw</div>" },
    { construct: "image", markdown: "文字 ![图](https://example.test/a.png)" },
    { construct: "block-id-comment", markdown: "<!--bk:p1-->\n<!--bk:p2-->\n正文" },
    { construct: "block-id-comment", markdown: "<!--bk:p1:paragraph-->\n## 标题" },
    { construct: "block-id-comment", markdown: "<!--bk:p1:unknownType-->\n正文" },
  ]

  for (const testCase of cases) {
    it(`rejects ${testCase.construct}: ${JSON.stringify(testCase.markdown.slice(0, 20))}`, () => {
      expect(() => parseMarkdown(testCase.markdown, fresh)).toThrowError(
        expect.objectContaining({ code: "validation/unsupported-markdown" }),
      )
    })
  }

  it("names the construct in the failure message", () => {
    expect(() => parseMarkdown("- 一\n  - 二", fresh)).toThrowError(/nested list/)
  })
})

describe("client safety", () => {
  it("keeps the mdast toolchain off the root entry", () => {
    const root = readFileSync(join(import.meta.dirname, "..", "src", "index.ts"), "utf8")
    expect(root).not.toMatch(/from\s+"\.\/parse-md/)
    expect(root).not.toMatch(/from\s+"mdast-/)
    expect(root).not.toMatch(/from\s+"micromark-/)
  })
})
