import { describe, expect, it } from "vitest"
import {
  applyBlockOps,
  insertAt,
  mergeBlocks,
  moveBlock,
  removeBlock,
  splitBlock,
  updateInline,
  type Block,
} from "../src/index.ts"

const text = (value: string) => [{ type: "text" as const, text: value }]

function tree(): Block[] {
  return [
    { id: "p1", rev: 2, type: "paragraph", inline: text("前") },
    { id: "p2", rev: 1, type: "paragraph", inline: text("后") },
    {
      id: "tg",
      rev: 1,
      type: "toggle",
      title: "more",
      children: [
        { id: "c1", rev: 1, type: "paragraph", inline: text("子") },
      ],
    },
  ]
}

describe("applyBlockOps", () => {
  it("inserts at the root and inside a container, clamping the index", () => {
    const next = insertAt(tree(), undefined, 99, { id: "p3", rev: 1, type: "divider" })
    expect(next.map(block => block.id)).toEqual(["p1", "p2", "tg", "p3"])

    const nested = insertAt(tree(), "tg", 0, { id: "c2", rev: 1, type: "divider" })
    const toggle = nested.find(block => block.id === "tg")
    expect(toggle?.type).toBe("toggle")
    if (toggle?.type === "toggle") expect(toggle.children.map(block => block.id)).toEqual(["c2", "c1"])
  })

  it("refuses to insert into a leaf", () => {
    expect(() => insertAt(tree(), "p1", 0, { id: "x", rev: 1, type: "divider" })).toThrowError(
      expect.objectContaining({ code: "block/not-found" }),
    )
  })

  it("applies operations in array order to the growing tree", () => {
    const next = applyBlockOps(tree(), [
      { type: "insert", block: { id: "n1", rev: 1, type: "divider" }, index: 0 },
      { type: "move", blockId: "n1", baseBlockRev: 1, index: 2 },
    ])
    expect(next.map(block => block.id)).toEqual(["p1", "p2", "n1", "tg"])
  })

  it("bumps the block revision on an inline update and rejects a stale one", () => {
    const next = updateInline(tree(), "p1", 2, text("改"))
    const updated = next.find(block => block.id === "p1")
    expect(updated).toMatchObject({ rev: 3, inline: text("改") })

    expect(() => updateInline(tree(), "p1", 1, text("旧"))).toThrowError(
      expect.objectContaining({ code: "conflict" }),
    )
  })

  it("refuses inline updates on a block without inline content", () => {
    const blocks: Block[] = [{ id: "d", rev: 1, type: "divider" }]
    expect(() => updateInline(blocks, "d", 1, text("x"))).toThrowError(
      expect.objectContaining({ code: "validation/invalid-block" }),
    )
  })

  it("removes a container with its children and rejects a stale delete", () => {
    const next = removeBlock(tree(), "tg", 1)
    expect(next.map(block => block.id)).toEqual(["p1", "p2"])
    expect(() => removeBlock(tree(), "tg", 2)).toThrowError(expect.objectContaining({ code: "conflict" }))
  })

  it("moves a block across containers", () => {
    const next = moveBlock(tree(), "p2", 1, "tg", 1)
    const toggle = next.find(block => block.id === "tg")
    expect(next.map(block => block.id)).toEqual(["p1", "tg"])
    if (toggle?.type === "toggle") expect(toggle.children.map(block => block.id)).toEqual(["c1", "p2"])
  })

  it("refuses to move a block into itself or its own descendant", () => {
    expect(() => moveBlock(tree(), "tg", 1, "tg", 0)).toThrowError(
      expect.objectContaining({ code: "validation/invalid-block" }),
    )
    expect(() => moveBlock(tree(), "tg", 1, "c1", 0)).toThrowError(
      expect.objectContaining({ code: "validation/invalid-block" }),
    )
  })

  it("fails loudly for an unknown block", () => {
    expect(() => updateInline(tree(), "missing", 1, text("x"))).toThrowError(
      expect.objectContaining({ code: "block/not-found" }),
    )
  })
})

describe("splitBlock", () => {
  it("splits inline content into a new sibling with a fresh revision", () => {
    const blocks: Block[] = [{ id: "p1", rev: 4, type: "paragraph", inline: [...text("ab"), { type: "hardBreak" }, ...text("cd")] }]
    const result = splitBlock(blocks, "p1", 2, 4, () => "new-1")

    expect(result.newBlockId).toBe("new-1")
    expect(result.blocks.map(block => block.id)).toEqual(["p1", "new-1"])
    const [head, tail] = result.blocks
    expect(head).toMatchObject({ rev: 5, inline: [...text("ab"), { type: "hardBreak" }] })
    expect(tail).toMatchObject({ rev: 1, inline: text("cd") })
  })

  it("clamps the split offset into the node list", () => {
    const blocks: Block[] = [{ id: "p1", rev: 1, type: "paragraph", inline: text("ab") }]
    const result = splitBlock(blocks, "p1", 99, 1, () => "new-2")
    expect(result.blocks[0]).toMatchObject({ inline: text("ab") })
    expect(result.blocks[1]).toMatchObject({ inline: [] })
  })

  it("rejects a stale revision and a block without inline content", () => {
    const blocks: Block[] = [
      { id: "p1", rev: 2, type: "paragraph", inline: text("ab") },
      { id: "d", rev: 1, type: "divider" },
    ]
    expect(() => splitBlock(blocks, "p1", 1, 1, () => "x")).toThrowError(
      expect.objectContaining({ code: "conflict" }),
    )
    expect(() => splitBlock(blocks, "d", 0, 1, () => "x")).toThrowError(
      expect.objectContaining({ code: "validation/invalid-block" }),
    )
  })
})

describe("mergeBlocks", () => {
  it("appends the source inline content to the target and drops the source", () => {
    const blocks: Block[] = [
      { id: "p1", rev: 1, type: "paragraph", inline: text("前") },
      { id: "p2", rev: 1, type: "paragraph", inline: text("后") },
    ]
    const next = mergeBlocks(blocks, "p2", "p1", 1)
    expect(next).toHaveLength(1)
    expect(next[0]).toMatchObject({ id: "p1", rev: 2, inline: [...text("前"), ...text("后")] })
  })

  it("rejects a stale revision on either block", () => {
    const blocks: Block[] = [
      { id: "p1", rev: 1, type: "paragraph", inline: text("前") },
      { id: "p2", rev: 3, type: "paragraph", inline: text("后") },
    ]
    expect(() => mergeBlocks(blocks, "p2", "p1", 1)).toThrowError(
      expect.objectContaining({ code: "conflict" }),
    )
  })

  it("rejects merging a block into itself", () => {
    const blocks: Block[] = [{ id: "p1", rev: 1, type: "paragraph", inline: text("前") }]
    expect(() => mergeBlocks(blocks, "p1", "p1", 1)).toThrowError(
      expect.objectContaining({ code: "validation/ambiguous-content" }),
    )
  })
})
