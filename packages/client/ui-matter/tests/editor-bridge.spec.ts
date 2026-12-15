import { describe, expect, it } from "vitest"
import { parseBlockArray } from "@matter/blocks"
import { bootBodyEditor, readBodyEditor } from "../src/client/editor/editor.ts"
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

  it("refuses host blocks outside the editable prose subset", () => {
    const blocks = parseHostBlocks(JSON.stringify([
      { id: "t1", rev: 1, type: "table", rows: [["a", "b"]] },
    ]))
    expect(isEditableHostBlocks(blocks)).toBe(false)
    expect(() => hostBlocksToOur(blocks)).toThrow(/unsupported block type/)
  })
})
