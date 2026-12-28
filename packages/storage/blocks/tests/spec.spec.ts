import { describe, expect, it } from "vitest"
import {
  BLOCK_TYPES,
  BlockArraySchema,
  blockSchema,
  countBlocks,
  findBlock,
  isContainer,
  parseBlockArray,
  structuralSignature,
  walkBlocks,
  type Block,
} from "../src/index.ts"

/** One valid instance of every block type. */
const fixtures: Block[] = [
  { id: "b01", rev: 1, type: "paragraph", inline: [{ type: "text", text: "hi" }] },
  { id: "b02", rev: 1, type: "heading", level: 2, inline: [{ type: "text", text: "title" }] },
  { id: "b03", rev: 1, type: "bulletList", items: [[{ type: "text", text: "a" }]] },
  { id: "b04", rev: 1, type: "orderedList", items: [[{ type: "text", text: "a" }]], start: 3 },
  { id: "b05", rev: 1, type: "todo", checked: true, inline: [{ type: "text", text: "done" }] },
  { id: "b06", rev: 1, type: "quote", inline: [{ type: "text", text: "q" }] },
  { id: "b07", rev: 1, type: "divider" },
  { id: "b08", rev: 1, type: "code", code: "const a = 1", language: "ts" },
  { id: "b09", rev: 1, type: "image", url: "https://example.test/a.png", caption: "cap" },
  { id: "b10", rev: 1, type: "issueRef", ref: "ISS-1" },
  { id: "b11", rev: 1, type: "docRef", ref: "DOC-1", preview: true },
  { id: "b12", rev: 1, type: "mermaid", code: "flowchart LR" },
  { id: "b13", rev: 1, type: "callout", inline: [{ type: "text", text: "note" }], tone: "info" },
  { id: "b14", rev: 1, type: "table", rows: [["h"], ["v"]] },
  { id: "b15", rev: 1, type: "view", ref: "V-1", kind: "board" },
  { id: "b16", rev: 1, type: "video", url: "https://example.test/a.mp4" },
  { id: "b17", rev: 1, type: "audio", url: "https://example.test/a.mp3" },
  { id: "b18", rev: 1, type: "pdf", url: "https://example.test/a.pdf", page: 2 },
  { id: "b19", rev: 1, type: "bookmark", url: "https://example.test" },
  { id: "b20", rev: 1, type: "attachment", asset: "asset-1", name: "spec.pdf", mime: "application/pdf" },
  { id: "b21", rev: 1, type: "columns", children: [] },
  { id: "b22", rev: 1, type: "math", tex: "a^2" },
  { id: "b23", rev: 1, type: "toc" },
  { id: "b24", rev: 1, type: "breadcrumb" },
  { id: "b25", rev: 1, type: "syncedBlock", ref: "ISS-1", children: [] },
  { id: "b26", rev: 1, type: "template", ref: "T-1", name: "template" },
  { id: "b27", rev: 1, type: "embed", url: "https://example.test/embed" },
  { id: "b28", rev: 1, type: "toggle", title: "more", children: [] },
]

describe("block schema", () => {
  it("accepts one instance of every declared type", () => {
    const parsed = BlockArraySchema.parse(fixtures)
    expect(parsed).toHaveLength(28)
    expect(new Set(parsed.map(block => block.type))).toEqual(new Set(BLOCK_TYPES))
    expect(new Set(BLOCK_TYPES).size).toBe(28)
  })

  it("rejects a leaf that smuggles children", () => {
    expect(() => blockSchema.parse({
      id: "b1", rev: 1, type: "paragraph", inline: [], children: [],
    })).toThrow()
    expect(() => blockSchema.parse({
      id: "b2", rev: 1, type: "divider", children: [],
    })).toThrow()
  })

  it("rejects a block-level node inside inline content", () => {
    expect(() => blockSchema.parse({
      id: "b1", rev: 1, type: "paragraph", inline: [{ type: "paragraph", id: "x", rev: 1 }],
    })).toThrow()
  })

  it("requires a positive revision and a non-empty id", () => {
    expect(() => blockSchema.parse({ id: "", rev: 1, type: "divider" })).toThrow()
    expect(() => blockSchema.parse({ id: "b1", rev: 0, type: "divider" })).toThrow()
  })

  it("accepts mention, link, code, and hard break inline nodes", () => {
    const parsed = blockSchema.parse({
      id: "b1",
      rev: 1,
      type: "paragraph",
      inline: [
        { type: "mention", memberId: "mem-1", label: "张三" },
        { type: "link", href: "https://example.test", children: [{ type: "text", text: "site", marks: [{ type: "bold" }] }] },
        { type: "code", text: "npm run" },
        { type: "hardBreak" },
      ],
    })
    expect(parsed.type).toBe("paragraph")
  })
})

describe("tree helpers", () => {
  const tree: Block[] = [
    { id: "a", rev: 1, type: "paragraph", inline: [] },
    {
      id: "b",
      rev: 1,
      type: "toggle",
      title: "more",
      children: [
        { id: "c", rev: 1, type: "paragraph", inline: [] },
        { id: "d", rev: 1, type: "columns", children: [{ id: "e", rev: 1, type: "divider" }] },
      ],
    },
  ]

  it("counts nested blocks including containers", () => {
    expect(countBlocks(tree)).toBe(5)
  })

  it("walks parents before children", () => {
    const seen: string[] = []
    walkBlocks(tree, block => seen.push(block.id))
    expect(seen).toEqual(["a", "b", "c", "d", "e"])
  })

  it("finds nested blocks and reports misses", () => {
    expect(findBlock(tree, "e")?.type).toBe("divider")
    expect(findBlock(tree, "missing")).toBeUndefined()
  })

  it("recognizes only the three container types", () => {
    expect(tree.filter(isContainer).map(block => block.id)).toEqual(["b"])
    expect(isContainer({ id: "z", rev: 1, type: "divider" })).toBe(false)
  })

  it("builds the structural signature used to detect structural edits", () => {
    const signature = structuralSignature(tree)
    expect(signature.count).toBe(5)
    expect(signature.ids).toEqual(["a", "b", "c", "d", "e"])
    expect(signature.types).toEqual(["paragraph", "toggle", "paragraph", "columns", "divider"])
  })

  it("rejects a malformed array wholesale", () => {
    expect(() => parseBlockArray([fixtures[0], { id: "x" }])).toThrow()
  })

  it("requires a non-empty ref on reference blocks and keeps preview optional", () => {
    expect(() => blockSchema.parse({ id: "ir", rev: 1, type: "issueRef", ref: "" })).toThrow()
    expect(() => blockSchema.parse({ id: "dr", rev: 1, type: "docRef", ref: "" })).toThrow()
    expect(blockSchema.parse({ id: "ir", rev: 1, type: "issueRef", ref: "ISS-1" })).toEqual({
      id: "ir", rev: 1, type: "issueRef", ref: "ISS-1",
    })
    expect(blockSchema.parse({ id: "dr", rev: 1, type: "docRef", ref: "DOC-1", preview: false })).toEqual({
      id: "dr", rev: 1, type: "docRef", ref: "DOC-1", preview: false,
    })
    expect(() => blockSchema.parse({ id: "ir", rev: 1, type: "issueRef", ref: 7 })).toThrow()
  })
})
