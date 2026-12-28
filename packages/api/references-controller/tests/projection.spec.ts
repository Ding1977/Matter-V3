import { describe, expect, it } from "vitest"
import { projectBlockBody, projectBlockBodyWithLocators, projectMarkdownBody, projectMarkdownBodyWithLocators } from "../src/projection.ts"
import type { ProjectionInlineDto, ProjectionNodeDto } from "../src/dto.ts"

/** Concatenate the plain text of inline runs, skipping hard breaks as newlines. */
function plain(inline: readonly ProjectionInlineDto[] | undefined): string {
  return (inline ?? []).map(run => run.kind === "hardBreak" ? "\n" : run.text ?? "").join("")
}

describe("projectBlockBody", () => {
  it("returns source-unavailable for an absent or unparseable block column", () => {
    expect(projectBlockBody(undefined)).toEqual({ contentStatus: "source-unavailable", nodes: [] })
    expect(projectBlockBody("broken")).toEqual({ contentStatus: "source-unavailable", nodes: [] })
    expect(projectBlockBody([{ id: "x" }])).toEqual({ contentStatus: "source-unavailable", nodes: [] })
  })

  it("returns ok and no nodes for an explicitly empty tree", () => {
    expect(projectBlockBody([])).toEqual({ contentStatus: "ok", nodes: [] })
  })

  it("maps every editable rich block to the neutral read-only shape", () => {
    const result = projectBlockBody([
      { id: "b1", rev: 1, type: "heading", level: 2, inline: [{ type: "text", text: "架构" }] },
      {
        id: "b2", rev: 1, type: "paragraph", inline: [
          { type: "text", text: "粗体", marks: [{ type: "bold" }, { type: "italic" }, { type: "color", value: "#c00" }] },
          { type: "text", text: " 与 " },
          { type: "code", text: "inline()" },
          { type: "hardBreak" },
          { type: "mention", memberId: "USR-2", label: "小明" },
          { type: "link", href: "https://example.com/a", children: [{ type: "text", text: "外链" }] },
        ],
      },
      { id: "b3", rev: 1, type: "bulletList", items: [[{ type: "text", text: "甲" }], [{ type: "text", text: "乙" }]] },
      { id: "b4", rev: 1, type: "orderedList", start: 3, items: [[{ type: "text", text: "丙" }]] },
      { id: "b5", rev: 1, type: "todo", checked: true, inline: [{ type: "text", text: "已完成" }] },
      { id: "b6", rev: 1, type: "quote", inline: [{ type: "text", text: "引用" }] },
      { id: "b7", rev: 1, type: "divider" },
      { id: "b8", rev: 1, type: "code", code: "const a = 1", language: "ts" },
      { id: "b9", rev: 1, type: "image", url: "https://example.com/x.png", caption: "示意图" },
      { id: "b10", rev: 1, type: "callout", tone: "warn", inline: [{ type: "text", text: "注意" }] },
      { id: "b11", rev: 1, type: "table", rows: [["名称", "值"], ["a", "1"]] },
    ])
    expect(result.contentStatus).toBe("ok")
    const kinds = result.nodes.map(node => node.kind)
    expect(kinds).toEqual(["heading", "paragraph", "list", "list", "todo", "quote", "divider", "code", "image", "callout", "table"])
    const heading = result.nodes[0]!
    expect(heading.level).toBe(2)
    expect(plain(heading.inline)).toBe("架构")
    const paragraph = result.nodes[1]!
    expect(paragraph.inline).toEqual([
      { kind: "text", text: "粗体", marks: ["bold", "italic"], color: "#c00" },
      { kind: "text", text: " 与 " },
      { kind: "code", text: "inline()", marks: ["code"] },
      { kind: "hardBreak" },
      { kind: "mention", memberId: "USR-2", label: "小明", text: "@小明" },
      { kind: "link", href: "https://example.com/a", text: "外链" },
    ])
    expect(result.nodes[2]).toMatchObject({ ordered: false, items: [{ inline: [{ kind: "text", text: "甲" }] }, { inline: [{ kind: "text", text: "乙" }] }] })
    expect(result.nodes[3]).toMatchObject({ ordered: true, start: 3 })
    expect(result.nodes[4]).toMatchObject({ kind: "todo", checked: true })
    expect(result.nodes[7]).toMatchObject({ kind: "code", code: "const a = 1", language: "ts" })
    expect(result.nodes[8]).toMatchObject({ kind: "image", url: "https://example.com/x.png", caption: "示意图" })
    expect(result.nodes[9]).toMatchObject({ kind: "callout", tone: "warn" })
    expect(result.nodes[10]).toMatchObject({ kind: "table", rows: [{ cells: ["名称", "值"] }, { cells: ["a", "1"] }] })
  })

  it("flattens containers and degrades unsupported blocks to a named summary", () => {
    const result = projectBlockBody([
      { id: "c", rev: 1, type: "columns", children: [
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "左栏" }] },
        { id: "t", rev: 1, type: "toggle", title: "展开标题", children: [
          { id: "p2", rev: 1, type: "paragraph", inline: [{ type: "text", text: "折叠内容" }] },
        ] },
      ] },
      { id: "s", rev: 1, type: "syncedBlock", ref: "BLK-1", children: [
        { id: "p3", rev: 1, type: "paragraph", inline: [{ type: "text", text: "同步内容" }] },
      ] },
      { id: "d", rev: 1, type: "docRef", ref: "DOC-9" },
      { id: "i", rev: 1, type: "issueRef", ref: "ISS-7" },
      { id: "m", rev: 1, type: "mermaid", code: "graph TD; A-->B" },
      { id: "v", rev: 1, type: "view", ref: "VIEW-1", kind: "board" },
      { id: "a", rev: 1, type: "attachment", asset: "AST-1", name: "报告.pdf", mime: "application/pdf" },
      { id: "x", rev: 1, type: "video", url: "https://example.com/v.mp4", caption: "演示" },
      { id: "e", rev: 1, type: "embed", url: "https://example.com/embed" },
      { id: "q", rev: 1, type: "math", tex: "a^2+b^2" },
      { id: "toc", rev: 1, type: "toc" },
      { id: "tt", rev: 1, type: "template", ref: "TPL-1", name: "复盘模板" },
    ])
    expect(result.contentStatus).toBe("ok")
    expect(result.nodes[0]).toMatchObject({ kind: "paragraph", inline: [{ kind: "text", text: "左栏" }] })
    expect(result.nodes[1]).toMatchObject({ kind: "toggle", inline: [{ kind: "text", text: "展开标题" }] })
    expect(result.nodes[2]).toMatchObject({ kind: "paragraph", inline: [{ kind: "text", text: "折叠内容" }] })
    expect(result.nodes[3]).toMatchObject({ kind: "paragraph", inline: [{ kind: "text", text: "同步内容" }] })
    const unsupported = result.nodes.slice(4)
    expect(unsupported.map(node => [node.kind, node.blockType, node.text])).toEqual([
      ["unsupported", "docRef", "DOC-9"],
      ["unsupported", "issueRef", "ISS-7"],
      ["unsupported", "mermaid", undefined],
      ["unsupported", "view", "VIEW-1"],
      ["unsupported", "attachment", "AST-1"],
      ["unsupported", "video", "https://example.com/v.mp4"],
      ["unsupported", "embed", "https://example.com/embed"],
      ["unsupported", "math", undefined],
      ["unsupported", "toc", undefined],
      ["unsupported", "template", "TPL-1"],
    ])
  })

  it("degrades a tree containing one invalid block as a whole", () => {
    const bad = { id: "bad", rev: 1, type: "paragraph", inline: "not-an-array" }
    const result = projectBlockBody([bad, { id: "ok", rev: 1, type: "divider" }])
    expect(result).toEqual({ contentStatus: "source-unavailable", nodes: [] })
  })

  it("reads a versioned envelope and tolerates schema drift on known storage", () => {
    const stored = {
      blocksVersion: 1,
      blocks: [
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "保留" }], schemaVersion: 2 },
        { id: "u1", rev: 1, type: "futureWidget", payload: 1 },
        { id: "d1", rev: 1, type: "divider" },
      ],
    }
    const result = projectBlockBody(stored)
    expect(result.contentStatus).toBe("ok")
    expect(result.nodes).toEqual([
      { kind: "paragraph", inline: [{ kind: "text", text: "保留" }] },
      { kind: "divider" },
    ])
  })

  it("still degrades to source-unavailable for invalid structure under compatibility reading", () => {
    const bad = { id: "bad", rev: 1, type: "paragraph", inline: "not-an-array", futureField: true }
    expect(projectBlockBody({ blocksVersion: 1, blocks: [bad] })).toEqual({ contentStatus: "source-unavailable", nodes: [] })
  })

  it("does not mutate the stored block tree", () => {
    const stored = [
      { id: "t", rev: 1, type: "toggle", title: "标题", children: [{ id: "p", rev: 1, type: "paragraph", inline: [{ type: "text", text: "内容" }] }] },
      { id: "l", rev: 1, type: "orderedList", start: 4, items: [[{ type: "text", text: "项" }]] },
    ]
    const snapshot = JSON.stringify(stored)
    projectBlockBody(stored)
    expect(JSON.stringify(stored)).toBe(snapshot)
  })
})

describe("projectMarkdownBody", () => {
  it("returns source-unavailable for absent Markdown and ok for an empty string", () => {
    expect(projectMarkdownBody(undefined)).toEqual({ contentStatus: "source-unavailable", nodes: [] })
    expect(projectMarkdownBody(null)).toEqual({ contentStatus: "source-unavailable", nodes: [] })
    expect(projectMarkdownBody("")).toEqual({ contentStatus: "ok", nodes: [] })
  })

  it("projects headings, paragraphs, lists, tasks, quotes, code, tables, images and rules", () => {
    const md = [
      "# 标题",
      "",
      "第一段有 **粗体**、*斜体*、`内联` 和 [链接](https://example.com/a)。",
      "",
      "- 甲",
      "- 乙",
      "",
      "1. 一",
      "2. 二",
      "",
      "3. 从三开始",
      "",
      "- [x] 做了",
      "- [ ] 没做",
      "",
      "> 引用一行",
      "",
      "```ts",
      "const a = 1",
      "const b = 2",
      "```",
      "",
      "| 名称 | 值 |",
      "| --- | --- |",
      "| a | 1 |",
      "",
      "![示意图](https://example.com/x.png)",
      "",
      "---",
    ].join("\n")
    const result = projectMarkdownBody(md)
    expect(result.contentStatus).toBe("ok")
    const kinds = result.nodes.map(node => node.kind)
    expect(kinds).toEqual(["heading", "paragraph", "list", "list", "list", "todo", "todo", "quote", "code", "table", "image", "divider"])
    expect(result.nodes[0]).toMatchObject({ kind: "heading", level: 1 })
    const paragraph = result.nodes[1]!
    expect(plain(paragraph.inline)).toBe("第一段有 粗体、斜体、内联 和 链接。")
    const runs = paragraph.inline!
    expect(runs.find(run => run.text === "粗体")).toMatchObject({ kind: "text", marks: ["bold"] })
    expect(runs.find(run => run.text === "斜体")).toMatchObject({ kind: "text", marks: ["italic"] })
    expect(runs.find(run => run.text === "内联")).toMatchObject({ kind: "code", marks: ["code"] })
    expect(runs.find(run => run.kind === "link")).toMatchObject({ href: "https://example.com/a", text: "链接" })
    expect(result.nodes[2]).toMatchObject({ ordered: false, items: [{ inline: [{ kind: "text", text: "甲" }] }, { inline: [{ kind: "text", text: "乙" }] }] })
    expect(result.nodes[3]).toMatchObject({ ordered: true, items: [{ inline: [{ kind: "text", text: "一" }] }, { inline: [{ kind: "text", text: "二" }] }] })
    expect(result.nodes[3]!.start).toBe(2)
    expect(result.nodes[4]).toMatchObject({ ordered: true, start: 3 })
    expect(result.nodes[5]).toMatchObject({ kind: "todo", checked: true })
    expect(result.nodes[6]).toMatchObject({ kind: "todo", checked: false })
    expect(result.nodes[7]).toMatchObject({ kind: "quote", inline: [{ kind: "text", text: "引用一行" }] })
    expect(result.nodes[8]).toMatchObject({ kind: "code", code: "const a = 1\nconst b = 2", language: "ts" })
    expect(result.nodes[9]).toMatchObject({ kind: "table", rows: [{ cells: ["名称", "值"] }, { cells: ["a", "1"] }] })
    expect(result.nodes[10]).toMatchObject({ kind: "image", url: "https://example.com/x.png", caption: "示意图" })
    expect(result.nodes[11]).toEqual({ kind: "divider" })
  })

  it("keeps unknown or malformed syntax as plain text instead of throwing", () => {
    const md = [
      "<details>",
      "<summary>原生折叠</summary>",
      "</details>",
      "",
      "未闭合的 **粗体 和 [半截链接](https://example.com",
      "",
      "~~~",
      "未闭合的围栏",
      "还是代码",
    ].join("\n")
    const result = projectMarkdownBody(md)
    expect(result.contentStatus).toBe("ok")
    const texts = result.nodes.flatMap(node => node.inline === undefined ? [] : [plain(node.inline)]).join("\n")
    expect(texts).toContain("<details>")
    expect(texts).toContain("未闭合的 **粗体 和 [半截链接](https://example.com")
    expect(result.nodes.at(-1)).toMatchObject({ kind: "code", code: "未闭合的围栏\n还是代码" })
  })

  it("projects a hard break and an escaped marker", () => {
    const result = projectMarkdownBody("第一行\n第二行 \\* 不是斜体")
    const inline = result.nodes[0]!.inline!
    expect(inline).toContainEqual({ kind: "hardBreak" })
    expect(inline).toContainEqual({ kind: "text", text: "第二行 * 不是斜体" })
  })

  it("does not recurse through hostile markdown", () => {
    const deep = "**".repeat(400) + "x"
    expect(() => projectMarkdownBody(deep)).not.toThrow()
  })
})

describe("projection read-only shape", () => {
  it("never emits editable fields in a node", () => {
    const result = projectMarkdownBody("# 标题\n\n段落 [链接](https://example.com)")
    const keys = new Set<string>()
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk)
      else if (value !== null && typeof value === "object") {
        for (const [key, inner] of Object.entries(value)) {
          keys.add(key)
          walk(inner)
        }
      }
    }
    walk(result)
    for (const forbidden of ["id", "rev", "blocks", "blocksJson", "md", "contentRev"]) {
      expect(keys.has(forbidden)).toBe(false)
    }
  })

  it("types nodes as the DTO shape", () => {
    const nodes: readonly ProjectionNodeDto[] = projectMarkdownBody("# 标题").nodes
    expect(nodes).toHaveLength(1)
  })
})

describe("located projection", () => {
  it("keeps the unlocated block and Markdown outputs free of locator fields", () => {
    const stored = [{ id: "p", rev: 1, type: "paragraph", inline: [{ type: "text", text: "正文" }] }]
    expect(Object.keys(projectBlockBody(stored)).sort()).toEqual(["contentStatus", "nodes"])
    expect(Object.keys(projectMarkdownBody("正文")).sort()).toEqual(["contentStatus", "nodes"])
    expect("nodeLocators" in projectBlockBody(stored)).toBe(false)
    expect("nodeLocators" in projectMarkdownBody("正文")).toBe(false)
  })

  it("locates every hosted node at its own block id with line 0, skipping wrappers", () => {
    const stored = [
      { id: "h", rev: 1, type: "heading", level: 2, inline: [{ type: "text", text: "标题" }] },
      { id: "c", rev: 1, type: "columns", children: [
        { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "左栏" }] },
        { id: "t", rev: 1, type: "toggle", title: "展开标题", children: [
          { id: "p2", rev: 1, type: "paragraph", inline: [{ type: "text", text: "折叠内容" }] },
        ] },
      ] },
      { id: "s", rev: 1, type: "syncedBlock", ref: "BLK-1", children: [
        { id: "p3", rev: 1, type: "paragraph", inline: [{ type: "text", text: "同步内容" }] },
      ] },
      { id: "r", rev: 1, type: "docRef", ref: "DOC-9" },
      { id: "l", rev: 1, type: "bulletList", items: [[{ type: "text", text: "项" }]] },
    ]
    const located = projectBlockBodyWithLocators(stored)
    expect(located.contentStatus).toBe("ok")
    expect(located.nodes.map(node => node.kind)).toEqual(["heading", "paragraph", "toggle", "paragraph", "paragraph", "unsupported", "list"])
    expect(located.nodeLocators).toEqual([
      { locator: "h", line: 0 },
      { locator: "p1", line: 0 },
      { locator: "t", line: 0 },
      { locator: "p2", line: 0 },
      { locator: "p3", line: 0 },
      { locator: "r", line: 0 },
      { locator: "l", line: 0 },
    ])
    expect(located.nodeLocators).toHaveLength(located.nodes.length)
    expect(located.nodeLocators.map(entry => entry.locator)).not.toContain("c")
    expect(located.nodeLocators.map(entry => entry.locator)).not.toContain("s")
    expect(located.nodes).toEqual(projectBlockBody(stored).nodes)
  })

  it("reports no locators for an empty or unreadable hosted body", () => {
    expect(projectBlockBodyWithLocators([])).toEqual({ contentStatus: "ok", nodes: [], nodeLocators: [] })
    for (const broken of [undefined, "broken", [{ id: "bad", rev: 1, type: "paragraph", inline: "not-an-array" }]]) {
      expect(projectBlockBodyWithLocators(broken)).toEqual({ contentStatus: "source-unavailable", nodes: [], nodeLocators: [] })
    }
  })

  it("locates each Markdown node at its one-based first source line", () => {
    const md = [
      "前言第一行", // 1 paragraph (also line 2)
      "前言第二行", // 2
      "", // 3
      "## 标题", // 4 heading
      "", // 5
      "- 甲", // 6 list
      "- 乙", // 7
      "", // 8
      "1. 一", // 9 ordered list
      "", // 10
      "- [x] 做了", // 11 todo
      "- [ ] 没做", // 12 todo
      "", // 13
      "> 普通引用", // 14 quote
      "> 第二行", // 15
      "", // 16
      "> [!WARNING]", // 17 callout
      "> 小心", // 18
      "", // 19
      "```ts", // 20 code
      "const a = 1",
      "```", // 22
      "", // 23
      "| 名称 | 值 |", // 24 table
      "| --- | --- |", // 25
      "| a | 1 |", // 26
      "", // 27
      "![图](https://example.com/x.png)", // 28 image
      "", // 29
      "---", // 30 divider
      "",
      "第一段", // 32 paragraph
      "续行 [链接](https://example.com/a)", // 33
    ].join("\n")
    const located = projectMarkdownBodyWithLocators(md)
    expect(located.contentStatus).toBe("ok")
    expect(located.nodes.map(node => node.kind)).toEqual([
      "paragraph", "heading", "list", "list", "todo", "todo", "quote", "callout", "code", "table", "image", "divider", "paragraph",
    ])
    expect(located.nodeLocators).toEqual([1, 4, 6, 9, 11, 12, 14, 17, 20, 24, 28, 30, 32].map(line => ({ locator: String(line), line })))
    expect(located.nodes).toEqual(projectMarkdownBody(md).nodes)
    // A citation on the second line of a paragraph lands on the node that starts at line 32.
    const cited = located.nodeLocators.find(entry => entry.locator === "33")
    expect(cited).toBeUndefined()
    expect(located.nodeLocators[12]).toEqual({ locator: "32", line: 32 })
  })

  it("handles CRLF, leading blank lines, unclosed fences and empty Markdown", () => {
    const located = projectMarkdownBodyWithLocators("\r\n\r\n# 标题\r\n\r\n正文\r\n~~~\r\n未闭合\r\n")
    expect(located.nodes.map(node => node.kind)).toEqual(["heading", "paragraph", "code"])
    expect(located.nodeLocators).toEqual([{ locator: "3", line: 3 }, { locator: "5", line: 5 }, { locator: "6", line: 6 }])
    expect(projectMarkdownBodyWithLocators("")).toEqual({ contentStatus: "ok", nodes: [], nodeLocators: [] })
    for (const missing of [undefined, null]) {
      expect(projectMarkdownBodyWithLocators(missing)).toEqual({ contentStatus: "source-unavailable", nodes: [], nodeLocators: [] })
    }
  })
})
