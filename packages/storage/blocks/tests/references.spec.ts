import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import {
  extractBlockReferences,
  inlinePlainText,
  moveBlock,
  parseMatterReference,
  updateInline,
  type Block,
} from "../src/index.ts"
import { parseMarkdown } from "../src/parse-md.ts"

const text = (value: string) => [{ type: "text" as const, text: value }]

function tree(): Block[] {
  return [
    { id: "h1", rev: 1, type: "heading", level: 2, inline: text("规范") },
    {
      id: "p1", rev: 1, type: "paragraph", inline: [
        { type: "text", text: "先读 " },
        { type: "link", href: "matter://doc/DOC-2#b-para", children: text("交付计划") },
        { type: "text", text: " 和 " },
        { type: "link", href: "https://example.com/guide", children: text("在线指南") },
      ],
    },
    { id: "ref1", rev: 1, type: "issueRef", ref: "ISS-7" },
    { id: "ref2", rev: 1, type: "docRef", ref: "DOC-9" },
    {
      id: "col", rev: 1, type: "columns", children: [
        {
          id: "tg", rev: 1, type: "toggle", title: "细节", children: [
            { id: "quote1", rev: 1, type: "quote", inline: [{ type: "link", href: "matter://issue/ISS-8", children: text("关联工单") }] },
          ],
        },
        {
          id: "sync", rev: 1, type: "syncedBlock", ref: "ISS-1", children: [
            { id: "nested", rev: 1, type: "paragraph", inline: [{ type: "link", href: "matter://doc/DOC-3", children: text("同步块里的引用") }] },
          ],
        },
      ],
    },
  ]
}

describe("extractBlockReferences", () => {
  it("separates author text from the parsed target and resolves matter URLs", () => {
    const refs = extractBlockReferences(tree())
    const docLink = refs.find(ref => ref.blockId === "p1" && ref.target.ref === "DOC-2")
    expect(docLink).toEqual({
      blockId: "p1", blockType: "paragraph", origin: "link",
      authorText: "交付计划", target: { kind: "doc", ref: "DOC-2" },
      anchor: "b-para", path: [], snippet: "先读 交付计划 和 在线指南",
    })
    const external = refs.find(ref => ref.target.kind === "url")
    expect(external?.target).toEqual({ kind: "url", ref: "https://example.com/guide" })
    expect(external?.authorText).toBe("在线指南")
    expect(refs.find(ref => ref.blockId === "ref1")).toMatchObject({
      origin: "issueRef", authorText: "ISS-7", target: { kind: "issue", ref: "ISS-7" },
    })
    expect(refs.find(ref => ref.blockId === "ref2")).toMatchObject({
      origin: "docRef", authorText: "DOC-9", target: { kind: "doc", ref: "DOC-9" },
    })
  })

  it("walks nested containers carrying the path and reports synced blocks as read-only references", () => {
    const refs = extractBlockReferences(tree())
    const quoted = refs.find(ref => ref.blockId === "quote1")
    expect(quoted).toMatchObject({
      origin: "link", target: { kind: "issue", ref: "ISS-8" }, path: ["col", "tg"],
      snippet: "关联工单",
    })
    const synced = refs.find(ref => ref.blockId === "sync")
    expect(synced).toMatchObject({ origin: "syncedBlock", target: { kind: "synced", ref: "ISS-1" }, path: ["col"] })
    expect(refs.find(ref => ref.blockId === "nested")?.path).toEqual(["col", "sync"])
  })

  it("never modifies its input and extracts from list items", () => {
    const input: Block[] = [{
      id: "list", rev: 1, type: "bulletList", items: [
        [{ type: "link", href: "matter://doc/DOC-1", children: text("一") }],
        [{ type: "link", href: "matter://doc/DOC-1", children: text("二") }],
      ],
    }]
    const before = JSON.stringify(input)
    const refs = extractBlockReferences(input)
    expect(refs.map(ref => ref.authorText)).toEqual(["一", "二"])
    expect(refs.every(ref => ref.snippet === ref.authorText)).toBe(true)
    expect(JSON.stringify(input)).toBe(before)
  })

  it("classifies inline links like Markdown destinations and skips page-local ones", () => {
    const input: Block[] = [{
      id: "p", rev: 1, type: "paragraph", inline: [
        { type: "link", href: "matter://issue/ISS-8#c%201", children: text("工单") },
        { type: "link", href: "#标题", children: text("页内") },
        { type: "link", href: "./other.md#x", children: text("相对") },
        { type: "link", href: "other.md", children: text("仓库路径") },
        { type: "link", href: "mailto:User@Example.com", children: text("邮件") },
      ],
    }]
    const refs = extractBlockReferences(input)
    expect(refs.map(ref => ref.target)).toEqual([
      { kind: "issue", ref: "ISS-8" },
      { kind: "url", ref: "mailto:User@Example.com" },
    ])
    expect(refs.map(ref => ref.authorText)).toEqual(["工单", "邮件"])
    expect(refs[0]?.anchor).toBe("c%201")
  })

  it("parses only matter doc and issue URLs as references", () => {
    expect(parseMatterReference("matter://doc/DOC-1")).toEqual({ kind: "doc", ref: "DOC-1" })
    expect(parseMatterReference("matter://issue/ISS-2?x=1")).toEqual({ kind: "issue", ref: "ISS-2" })
    expect(parseMatterReference("matter://view/V-1")).toBeUndefined()
    expect(parseMatterReference("https://example.com/doc/DOC-1")).toBeUndefined()
    expect(inlinePlainText([{ type: "mention", memberId: "USR-1", label: "Ada" }, { type: "hardBreak" }, { type: "code", text: "x" }])).toBe("@Ada\nx")
  })
})

describe("block anchors across edits", () => {
  const doc = parseMarkdown("## 验收\n先读规范再交付。\n\n- 第一条\n- 第二条\n")
  const idOf = (blocks: readonly Block[]): string => {
    const block = blocks.find(item => item.type === "paragraph")
    if (block?.type !== "paragraph") throw new Error("expected paragraph")
    return block.id
  }

  it("keeps block ids through ordinary inline edits and moves", () => {
    const paragraphId = idOf(doc)
    const paragraph = doc.find(block => block.id === paragraphId)
    expect(paragraph?.rev).toBe(1)
    const edited = updateInline(doc, paragraphId, 1, [{ type: "text", text: "先读仓库规范再交付。" }])
    const current = edited.find(block => block.id === paragraphId)
    expect(current?.type === "paragraph" && current.rev === 2).toBe(true)
    const moved = moveBlock(edited, paragraphId, 2, undefined, 0)
    expect(moved[0]?.id).toBe(paragraphId)
    expect(moved[1]?.id).toBe(doc[0]?.id)
  })

  it("loses old block ids after a whole-document Markdown rewrite", () => {
    const paragraphId = idOf(doc)
    const rewritten = parseMarkdown("## 验收\n先读规范再交付。\n\n- 第一条\n- 第二条\n")
    expect(rewritten.some(block => block.id === paragraphId)).toBe(false)
  })

  it("keeps the root entry free of the Markdown parser", () => {
    const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8")
    for (const file of ["references.ts", "markdown-references.ts", "index.ts"]) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")
      expect(source).not.toMatch(/from\s+["'][^"']*parse-md/)
      expect(source).not.toMatch(/mdast|micromark/)
    }
    expect(index).not.toContain("./parse-md.ts\"\n")
  })
})
