import { describe, expect, it } from "vitest"
import type { Block, InlineNode } from "@matter/blocks"
import type { DocumentRecord, IssueRecord } from "@matter/storage"
import { documentEdges, edgesFromBlocks, edgesFromMarkdown, issueEdges } from "../src/index.ts"

const text = (value: string): InlineNode[] => [{ type: "text", text: value }]
const link = (href: string, label: string): InlineNode => ({ type: "link", href, children: text(label) })

function tree(): Block[] {
  return [
    { id: "h1", rev: 1, type: "heading", level: 2, inline: text("规范") },
    {
      id: "p1", rev: 1, type: "paragraph", inline: [
        { type: "text", text: "先读 " },
        link("matter://doc/DOC-2#b-para", "交付计划"),
        { type: "text", text: " 和 " },
        link("https://EXAMPLE.com:443/guide/#Sec%20A", "在线指南"),
      ],
    },
    { id: "ref1", rev: 1, type: "issueRef", ref: "ISS-7" },
    { id: "ref2", rev: 1, type: "docRef", ref: "DOC-9" },
    {
      id: "col", rev: 1, type: "columns", children: [
        {
          id: "tg", rev: 1, type: "toggle", title: "细节", children: [
            { id: "quote1", rev: 1, type: "quote", inline: [link("matter://issue/ISS-8#c%201", "关联工单")] },
          ],
        },
        {
          id: "sync", rev: 1, type: "syncedBlock", ref: "ISS-1", children: [
            { id: "nested", rev: 1, type: "paragraph", inline: [link("matter://doc/DOC-3", "同步块里的引用")] },
          ],
        },
      ],
    },
  ]
}

describe("edgesFromBlocks", () => {
  it("maps every construct to one fully specified edge", () => {
    const edges = edgesFromBlocks("WS-1", "document", "DOC-1", tree(), "DOC-1")
    expect(edges).toEqual([
      {
        workspaceId: "WS-1", sourceKind: "document", sourceId: "DOC-1",
        targetKind: "document", targetId: "DOC-2", anchor: "b-para", origin: "link",
        locator: "p1", authorText: "交付计划", snippet: "先读 交付计划 和 在线指南", line: 0, ordinal: 0,
      },
      {
        workspaceId: "WS-1", sourceKind: "document", sourceId: "DOC-1",
        targetKind: "url", targetId: "https://example.com/guide", anchor: "Sec A", origin: "link",
        locator: "p1", authorText: "在线指南", snippet: "先读 交付计划 和 在线指南", line: 0, ordinal: 1,
      },
      {
        workspaceId: "WS-1", sourceKind: "document", sourceId: "DOC-1",
        targetKind: "issue", targetId: "ISS-7", anchor: "", origin: "issueRef",
        locator: "ref1", authorText: "ISS-7", snippet: "ISS-7", line: 0, ordinal: 0,
      },
      {
        workspaceId: "WS-1", sourceKind: "document", sourceId: "DOC-1",
        targetKind: "document", targetId: "DOC-9", anchor: "", origin: "docRef",
        locator: "ref2", authorText: "DOC-9", snippet: "DOC-9", line: 0, ordinal: 0,
      },
      {
        workspaceId: "WS-1", sourceKind: "document", sourceId: "DOC-1",
        targetKind: "issue", targetId: "ISS-8", anchor: "c 1", origin: "link",
        locator: "quote1", authorText: "关联工单", snippet: "关联工单", line: 0, ordinal: 0,
      },
      {
        workspaceId: "WS-1", sourceKind: "document", sourceId: "DOC-1",
        targetKind: "document", targetId: "DOC-3", anchor: "", origin: "link",
        locator: "nested", authorText: "同步块里的引用", snippet: "同步块里的引用", line: 0, ordinal: 0,
      },
    ])
  })

  it("skips a syncedBlock itself but keeps links inside its children", () => {
    const edges = edgesFromBlocks("WS-1", "document", "DOC-1", tree(), "DOC-1")
    expect(edges.some(edge => edge.locator === "sync")).toBe(false)
    expect(edges.find(edge => edge.locator === "nested")?.origin).toBe("link")
  })

  it("numbers repeated links in one block by occurrence without collisions", () => {
    const blocks: Block[] = [{
      id: "dup", rev: 1, type: "paragraph", inline: [
        link("https://x.test/a", "一"),
        link("https://x.test/a/", "二"),
        link("https://x.test/a#x", "三"),
      ],
    }]
    const edges = edgesFromBlocks("WS-1", "document", "DOC-1", blocks, "DOC-1")
    expect(edges.map(edge => [edge.targetId, edge.anchor, edge.ordinal])).toEqual([
      ["https://x.test/a", "", 0],
      ["https://x.test/a", "", 1],
      ["https://x.test/a", "x", 2],
    ])
  })

  it("numbers list item links per item and gives each item its own snippet", () => {
    const blocks: Block[] = [{
      id: "list", rev: 1, type: "bulletList", items: [
        [...text("甲"), link("matter://doc/DOC-4#a%20b", "一"), link("matter://doc/DOC-4#a%20b", "二")],
        [...text("乙"), link("https://x.test/u", "外部")],
      ],
    }]
    const edges = edgesFromBlocks("WS-1", "document", "DOC-1", blocks, "DOC-1")
    expect(edges.map(edge => [edge.locator, edge.ordinal, edge.targetId, edge.anchor, edge.authorText, edge.snippet])).toEqual([
      ["list", 0, "DOC-4", "a b", "一", "甲一二"],
      ["list", 1, "DOC-4", "a b", "二", "甲一二"],
      ["list", 2, "https://x.test/u", "", "外部", "乙外部"],
    ])
  })

  it("keeps the raw URL text when the parser rejects it", () => {
    const blocks: Block[] = [{ id: "p", rev: 1, type: "paragraph", inline: [link("https://[bad", "奇怪")] }]
    const edges = edgesFromBlocks("WS-1", "document", "DOC-1", blocks, "DOC-1")
    expect(edges).toHaveLength(1)
    expect(edges[0]).toMatchObject({ targetKind: "url", targetId: "https://[bad", anchor: "", authorText: "奇怪" })
  })

  it("drops a document's links to itself and does not count them in ordinals", () => {
    const blocks: Block[] = [{
      id: "p", rev: 1, type: "paragraph", inline: [
        link("matter://doc/DOC-1", "自己"),
        link("https://x.test/a", "外部"),
        link("matter://doc/DOC-1#top", "自己带锚"),
        link("https://x.test/b", "另一个"),
      ],
    }]
    const edges = edgesFromBlocks("WS-1", "document", "DOC-1", blocks, "DOC-1")
    expect(edges.map(edge => [edge.targetId, edge.ordinal])).toEqual([["https://x.test/a", 0], ["https://x.test/b", 1]])
  })

  it("drops an issue's links to itself", () => {
    const blocks: Block[] = [
      { id: "ref", rev: 1, type: "issueRef", ref: "ISS-5" },
      { id: "p", rev: 1, type: "paragraph", inline: [link("matter://issue/ISS-5", "自己")] },
      { id: "q", rev: 1, type: "paragraph", inline: [link("matter://issue/ISS-6", "别的")] },
    ]
    const edges = edgesFromBlocks("WS-1", "issue", "ISS-5", blocks)
    expect(edges.map(edge => [edge.targetKind, edge.targetId, edge.origin])).toEqual([["issue", "ISS-6", "link"]])
  })

  it("skips page-local anchors and repository-relative paths", () => {
    const blocks: Block[] = [{
      id: "p", rev: 1, type: "paragraph", inline: [
        link("#标题", "页内"),
        link("./other.md#x", "相对"),
        link("other.md", "仓库路径"),
        link("matter://issue/ISS-2", "工单"),
      ],
    }]
    const edges = edgesFromBlocks("WS-1", "document", "DOC-1", blocks, "DOC-1")
    expect(edges.map(edge => [edge.targetKind, edge.targetId, edge.ordinal])).toEqual([["issue", "ISS-2", 0]])
  })

  it("is pure: the same tree always gives the same rows in the same order", () => {
    const first = edgesFromBlocks("WS-1", "document", "DOC-1", tree(), "DOC-1")
    const second = edgesFromBlocks("WS-1", "document", "DOC-1", tree(), "DOC-1")
    expect(second).toEqual(first)
    expect(tree()).toEqual(tree())
  })

  it("returns nothing for an empty tree", () => {
    expect(edgesFromBlocks("WS-1", "document", "DOC-1", [], "DOC-1")).toEqual([])
  })
})

describe("edgesFromMarkdown", () => {
  const md = [
    "# 标题",
    "",
    "见 [交付计划](matter://doc/DOC-2#b-2) 和 [在线](https://EXAMPLE.com:443/guide/#Sec%20A?x=1) 。",
    "",
    "两遍 [甲](matter://doc/DOC-2) [甲](matter://doc/DOC-2) 与 [锚点](#标题) [相对](./other.md#x) [自己](matter://doc/DOC-1#top)",
    "",
    "<details><summary>[细节](matter://issue/ISS-7#comment%201)</summary></details>",
    "",
    "| 列 | [表内](https://x.test/t/) |",
    "",
    "```",
    "[围栏](https://x.test/fenced)",
    "```",
    "",
    "行内 `[代码](https://x.test/inline)` 和 ![图](https://x.test/image.png)",
    "",
    "[外部锚点](https://x.test/a#a#b) [奇怪](https://[bad) [邮箱](mailto:User@Example.com)",
    "",
  ].join("\n")

  it("maps managed links, absolute URLs, HTML and tables to one edge per occurrence", () => {
    const edges = edgesFromMarkdown("WS-1", "DOC-1", md)
    expect(edges.map(edge => [edge.line, edge.locator, edge.ordinal, edge.targetKind, edge.targetId, edge.anchor, edge.authorText])).toEqual([
      [3, "3", 0, "document", "DOC-2", "b-2", "交付计划"],
      [3, "3", 1, "url", "https://example.com/guide", "Sec A?x=1", "在线"],
      [5, "5", 0, "document", "DOC-2", "", "甲"],
      [5, "5", 1, "document", "DOC-2", "", "甲"],
      [7, "7", 0, "issue", "ISS-7", "comment 1", "细节"],
      [9, "9", 0, "url", "https://x.test/t", "", "表内"],
      [17, "17", 0, "url", "https://x.test/a", "a#b", "外部锚点"],
      [17, "17", 1, "url", "https://[bad", "", "奇怪"],
      [17, "17", 2, "url", "mailto:User@Example.com", "", "邮箱"],
    ])
  })

  it("records the origin, source, and trimmed snippet of each Markdown edge", () => {
    const edges = edgesFromMarkdown("WS-1", "DOC-1", md)
    const first = edges[0]
    expect(first).toMatchObject({
      workspaceId: "WS-1", sourceKind: "document", sourceId: "DOC-1", origin: "link",
      snippet: "见 [交付计划](matter://doc/DOC-2#b-2) 和 [在线](https://EXAMPLE.com:443/guide/#Sec%20A?x=1) 。",
    })
  })

  it("skips links in fenced code, inline code and images", () => {
    const edges = edgesFromMarkdown("WS-1", "DOC-1", md)
    expect(edges.some(edge => edge.targetId.includes("fenced") || edge.targetId.includes("inline") || edge.targetId.includes("image"))).toBe(false)
  })

  it("throws on a malformed escape in a managed destination instead of writing a partial result", () => {
    expect(() => edgesFromMarkdown("WS-1", "DOC-1", "[非法编码](matter://doc/%ZZ)")).toThrow(URIError)
  })

  it("returns nothing for empty Markdown", () => {
    expect(edgesFromMarkdown("WS-1", "DOC-1", "")).toEqual([])
  })
})

function documentRow(overrides: Partial<DocumentRecord>): DocumentRecord {
  return {
    id: "DOC-1", workspaceId: "WS-1", kind: "doc", source: "matter", path: "/DOC-1", sortKey: "a",
    title: "标题", labels: [], visibility: "inherit", createdBy: "mem-1", rev: 1, contentRev: 1,
    createdAt: 0, updatedAt: 0, ...overrides,
  }
}

describe("documentEdges and issueEdges", () => {
  it("derives a managed document's edges from its block tree only", () => {
    const record = documentRow({
      blocks: tree(),
      // A stale cached Markdown value is not the truth for a managed document.
      md: "[假边](https://x.test/stale)",
    })
    expect(documentEdges(record)).toEqual(edgesFromBlocks("WS-1", "document", "DOC-1", tree(), "DOC-1"))
  })

  it("derives a repository document's edges from its verbatim Markdown only", () => {
    const record = documentRow({ source: "repo", repoId: "r", repoPath: "docs/a.md", md: "[甲](matter://doc/DOC-2#h)\n" })
    expect(documentEdges(record)).toEqual(edgesFromMarkdown("WS-1", "DOC-1", "[甲](matter://doc/DOC-2#h)\n"))
  })

  it("gives folders, soft-deleted rows and rows without content no edges", () => {
    expect(documentEdges(documentRow({ kind: "folder" }))).toEqual([])
    expect(documentEdges(documentRow({ deletedAt: 5 }))).toEqual([])
    expect(documentEdges(documentRow({ blocks: tree(), deletedAt: 5 }))).toEqual([])
    expect(documentEdges(documentRow({}))).toEqual([])
    expect(documentEdges(documentRow({ source: "repo", repoId: "r", repoPath: "a.md", deletedAt: 5, md: "[甲](matter://doc/DOC-2)" }))).toEqual([])
  })

  it("derives a work item's edges from its block tree and gives trashed rows none", () => {
    const record: IssueRecord = {
      id: "ISS-5", workspaceId: "WS-1", title: "工单", status: "todo", issueType: "task",
      areas: [], labels: [], sortKey: "a", createdBy: "mem-1", rev: 1, contentRev: 1, createdAt: 0, updatedAt: 0,
      blocks: tree(),
    }
    expect(issueEdges(record)).toEqual(edgesFromBlocks("WS-1", "issue", "ISS-5", tree()))
    expect(issueEdges({ ...record, deletedAt: 5 })).toEqual([])
    expect(issueEdges({ ...record, blocks: undefined })).toEqual([])
  })
})
