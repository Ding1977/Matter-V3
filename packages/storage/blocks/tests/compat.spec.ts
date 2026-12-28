import { describe, expect, it } from "vitest"
import {
  CURRENT_BLOCKS_VERSION,
  parseStoredBlocks,
  parseStoredBlocksWithReport,
  type Block,
  type BlockCompatDiagnostic,
} from "../src/index.ts"

const paragraph = (id: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, rev: 1, type: "paragraph", inline: [{ type: "text", text }], ...extra,
})

describe("parseStoredBlocks — legacy bare array", () => {
  it("reads the unversioned Block[] shape unchanged", () => {
    const stored: Block[] = [
      { id: "b1", rev: 1, type: "paragraph", inline: [{ type: "text", text: "hi" }] },
      { id: "b2", rev: 2, type: "toggle", title: "more", children: [{ id: "b3", rev: 1, type: "divider" }] },
    ]
    const result = parseStoredBlocksWithReport(stored)
    expect(result.blocks).toEqual(stored)
    expect(result.blocksVersion).toBe(0)
    expect(result.diagnostics).toEqual([])
    expect(parseStoredBlocks(stored)).toEqual(stored)
  })

  it("reads an empty array", () => {
    expect(parseStoredBlocks([])).toEqual([])
  })

  it("returns a fresh copy and does not mutate the input", () => {
    const stored = [paragraph("p1", "x")]
    const snapshot = JSON.stringify(stored)
    const parsed = parseStoredBlocks(stored)
    expect(parsed).not.toBe(stored)
    expect(JSON.stringify(stored)).toBe(snapshot)
  })
})

describe("parseStoredBlocks — versioned envelope", () => {
  it("reads { blocksVersion: 1, blocks }", () => {
    const result = parseStoredBlocksWithReport({ blocksVersion: 1, blocks: [paragraph("p1", "v1")] })
    expect(result.blocks).toEqual([paragraph("p1", "v1")])
    expect(result.blocksVersion).toBe(1)
    expect(result.diagnostics).toEqual([])
  })

  it("treats an envelope without blocksVersion as version 0", () => {
    const result = parseStoredBlocksWithReport({ blocks: [paragraph("p1", "x")] })
    expect(result.blocksVersion).toBe(0)
    expect(result.diagnostics).toEqual([])
  })

  it("reads a future envelope best-effort and records the version", () => {
    const diagnostics: BlockCompatDiagnostic[] = []
    const result = parseStoredBlocksWithReport(
      { blocksVersion: CURRENT_BLOCKS_VERSION + 2, blocks: [paragraph("p1", "future")] },
      diagnostic => diagnostics.push(diagnostic),
    )
    expect(result.blocks).toEqual([paragraph("p1", "future")])
    expect(result.blocksVersion).toBe(3)
    expect(result.diagnostics).toEqual([{ path: "$", kind: "future-version", version: 3 }])
    expect(diagnostics).toEqual(result.diagnostics)
  })

  it("rejects a non-positive or non-integer blocksVersion", () => {
    expect(() => parseStoredBlocks({ blocksVersion: 0, blocks: [] })).toThrow(/blocksVersion/)
    expect(() => parseStoredBlocks({ blocksVersion: 1.5, blocks: [] })).toThrow(/blocksVersion/)
    expect(() => parseStoredBlocks({ blocksVersion: "1", blocks: [] })).toThrow(/blocksVersion/)
  })
})

describe("parseStoredBlocks — drift tolerance", () => {
  it("strips unknown fields on a known block and reports them", () => {
    const result = parseStoredBlocksWithReport([
      paragraph("p1", "text", { schemaVersion: 2, futureField: { a: 1 } }),
    ])
    expect(result.blocks).toEqual([paragraph("p1", "text")])
    expect(result.diagnostics).toEqual([
      { path: "$[0]", kind: "unknown-field", blockType: "paragraph", fields: ["schemaVersion", "futureField"] },
    ])
    expect("schemaVersion" in result.blocks[0]!).toBe(false)
  })

  it("drops an unknown block type with a diagnostic and keeps the rest", () => {
    const result = parseStoredBlocksWithReport([
      paragraph("p1", "before"),
      { id: "u1", rev: 1, type: "futureWidget", payload: 1 },
      paragraph("p2", "after"),
    ])
    expect(result.blocks).toEqual([paragraph("p1", "before"), paragraph("p2", "after")])
    expect(result.diagnostics).toEqual([{ path: "$[1]", kind: "unknown-type", blockType: "futureWidget" }])
  })

  it("strips unknown fields from inline nodes and marks", () => {
    const result = parseStoredBlocksWithReport([
      {
        id: "p1", rev: 1, type: "paragraph",
        inline: [
          { type: "text", text: "hi", highlight: true, marks: [{ type: "bold", color: "#f00" }] },
          { type: "mention", memberId: "M1", label: "Ann", avatar: "x" },
        ],
        futureField: 1,
      },
    ])
    expect(result.blocks).toEqual([{
      id: "p1", rev: 1, type: "paragraph",
      inline: [
        { type: "text", text: "hi", marks: [{ type: "bold" }] },
        { type: "mention", memberId: "M1", label: "Ann" },
      ],
    }])
    expect(result.diagnostics.map(d => d.kind)).toEqual(["unknown-field", "unknown-field", "unknown-field", "unknown-field"])
    expect(result.diagnostics.map(d => d.fields)).toEqual([
      ["futureField"], ["highlight"], ["color"], ["avatar"],
    ])
  })

  it("drops unknown inline types with a diagnostic and keeps other inline nodes", () => {
    const result = parseStoredBlocksWithReport([
      {
        id: "p1", rev: 1, type: "paragraph",
        inline: [
          { type: "text", text: "before" },
          { type: "katex", tex: "x^2" },
          { type: "text", text: "after" },
        ],
      },
    ])
    expect(result.blocks).toEqual([{
      id: "p1", rev: 1, type: "paragraph",
      inline: [{ type: "text", text: "before" }, { type: "text", text: "after" }],
    }])
    expect(result.diagnostics).toEqual([{ path: "$[0].inline[1]", kind: "unknown-type", inlineType: "katex" }])
  })
})

describe("parseStoredBlocks — recursive containers", () => {
  it("applies the same tolerance inside toggle, columns, and syncedBlock children", () => {
    const result = parseStoredBlocksWithReport([
      {
        id: "tg", rev: 1, type: "toggle", title: "more", extra: 1,
        children: [
          paragraph("p1", "kept", { extra: 2 }),
          { id: "u1", rev: 1, type: "futureWidget" },
          {
            id: "col", rev: 1, type: "columns",
            children: [{ id: "sb", rev: 1, type: "syncedBlock", ref: "B-1", children: [
              { id: "u2", rev: 1, type: "futureWidget" },
              paragraph("p2", "deep", { extra: 3 }),
            ] }],
          },
        ],
      },
    ])
    expect(result.blocks).toEqual([{
      id: "tg", rev: 1, type: "toggle", title: "more",
      children: [
        paragraph("p1", "kept"),
        {
          id: "col", rev: 1, type: "columns",
          children: [{ id: "sb", rev: 1, type: "syncedBlock", ref: "B-1", children: [paragraph("p2", "deep")] }],
        },
      ],
    }])
    expect(result.diagnostics).toEqual([
      { path: "$[0]", kind: "unknown-field", blockType: "toggle", fields: ["extra"] },
      { path: "$[0].children[0]", kind: "unknown-field", blockType: "paragraph", fields: ["extra"] },
      { path: "$[0].children[1]", kind: "unknown-type", blockType: "futureWidget" },
      { path: "$[0].children[2].children[0].children[0]", kind: "unknown-type", blockType: "futureWidget" },
      { path: "$[0].children[2].children[0].children[1]", kind: "unknown-field", blockType: "paragraph", fields: ["extra"] },
    ])
  })

  it("strips unknown fields inside list items and inline links", () => {
    const result = parseStoredBlocksWithReport([
      {
        id: "l1", rev: 1, type: "bulletList",
        items: [[
          { type: "link", href: "https://example.test", unknownLinkField: 1, children: [
            { type: "text", text: "site", unknownText: true },
            { type: "katex", tex: "x" },
          ] },
        ]],
      },
    ])
    expect(result.blocks).toEqual([{
      id: "l1", rev: 1, type: "bulletList",
      items: [[{ type: "link", href: "https://example.test", children: [{ type: "text", text: "site" }] }]],
    }])
    expect(result.diagnostics.map(d => `${d.kind}:${d.path}`)).toEqual([
      "unknown-field:$[0].items[0][0]",
      "unknown-field:$[0].items[0][0].children[0]",
      "unknown-type:$[0].items[0][0].children[1]",
    ])
  })
})

describe("parseStoredBlocks — invalid structure still rejects", () => {
  it("rejects a known type with a wrong field type", () => {
    expect(() => parseStoredBlocks([
      { id: "h1", rev: 1, type: "heading", level: "two", inline: [] },
    ])).toThrow()
    expect(() => parseStoredBlocks([
      { id: "t1", rev: 1, type: "table", rows: "not-a-matrix" },
    ])).toThrow()
  })

  it("rejects a known type missing a required field", () => {
    expect(() => parseStoredBlocks([{ id: "h1", rev: 1, type: "heading", inline: [] }])).toThrow()
    expect(() => parseStoredBlocks([{ id: "ir1", rev: 1, type: "issueRef" }])).toThrow()
    expect(() => parseStoredBlocks([{ id: "ir1", rev: 1, type: "issueRef", ref: "" }])).toThrow()
  })

  it("rejects a leaf that smuggles children, even alongside unknown fields", () => {
    expect(() => parseStoredBlocks([
      { id: "p1", rev: 1, type: "paragraph", inline: [], children: [] },
    ])).toThrow()
    expect(() => parseStoredBlocks([
      { id: "p1", rev: 1, type: "paragraph", inline: [], children: [], futureField: 1 },
    ])).toThrow()
    expect(() => parseStoredBlocks([
      { id: "d1", rev: 1, type: "divider", children: [] },
    ])).toThrow()
  })

  it("rejects a block-level node inside inline content", () => {
    expect(() => parseStoredBlocks([
      { id: "p1", rev: 1, type: "paragraph", inline: [{ type: "paragraph", id: "x", rev: 1, inline: [] }] },
    ])).toThrow()
  })

  it("rejects a container child that is invalid", () => {
    expect(() => parseStoredBlocks([
      { id: "tg", rev: 1, type: "toggle", title: "t", children: [{ id: "h", rev: 1, type: "heading", inline: [] }] },
    ])).toThrow()
  })

  it("rejects a non-array non-envelope input", () => {
    expect(() => parseStoredBlocks("broken")).toThrow()
    expect(() => parseStoredBlocks({ blocks: "nope" })).toThrow()
    expect(() => parseStoredBlocks({})).toThrow()
    expect(() => parseStoredBlocks(42)).toThrow()
    expect(() => parseStoredBlocks(null)).toThrow()
  })
})
