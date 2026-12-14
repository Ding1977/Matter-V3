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
  const cases: { name: string; blocks: Block[] }[] = [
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
  ]

  for (const testCase of cases) {
    it(`keeps ${testCase.name} stable`, () => {
      const { first, second, parsed } = roundTrip(testCase.blocks)
      expect(second).toBe(first)
      expect(parsed[0]?.type).toBe(testCase.blocks[0]?.type)
    })
  }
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
})

describe("rejection list", () => {
  const cases: { construct: string; markdown: string }[] = [
    { construct: "nested list", markdown: "- 一\n  - 二" },
    { construct: "quote", markdown: "> 一\n>\n> 二" },
    { construct: "callout", markdown: "> [!NOTE]\n> 正文" },
    { construct: "toggle", markdown: "<details>\n<summary>标题</summary>\n正文\n</details>" },
    { construct: "syncedBlock", markdown: "<!-- synced from matter://block/ISS-1 -->\n正文" },
    { construct: "math", markdown: "$$\na^2\n$$" },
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
