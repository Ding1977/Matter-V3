import { describe, expect, it } from "vitest"
import { BLOCK_TYPES } from "@matter/blocks"
import { toBlockSkeleton, type OurBlock } from "../src/client/editor/contract/types.ts"
import { blockNoteSchema } from "../src/client/editor/mapping/schema.ts"
import {
  BN_A_TYPES,
  BN_TO_OUR_B_TYPE,
  BN_TO_OUR_TYPE,
  OUR_A_TYPES,
  OUR_B_FIRST_TYPES,
  OUR_TO_BN_B_TYPE,
  OUR_TO_BN_TYPE,
  isBnAType,
  isOurAType,
  isOurBFirstType,
} from "../src/client/editor/contract/blocks.ts"

describe("editor block contract tables", () => {
  it("keeps OUR_TO_BN_TYPE and BN_TO_OUR_TYPE as exact inverses over the editable set", () => {
    expect(Object.keys(OUR_TO_BN_TYPE).sort()).toEqual([...OUR_A_TYPES].sort())
    expect(Object.keys(BN_TO_OUR_TYPE).sort()).toEqual([...BN_A_TYPES].sort())
    for (const type of OUR_A_TYPES) {
      expect(BN_TO_OUR_TYPE[OUR_TO_BN_TYPE[type]]).toBe(type)
      expect(isOurAType(type)).toBe(true)
      expect(isBnAType(OUR_TO_BN_TYPE[type])).toBe(true)
    }
    for (const type of BN_A_TYPES) {
      expect(OUR_TO_BN_TYPE[BN_TO_OUR_TYPE[type]]).toBe(type)
    }
  })

  it("maps toggle to BlockNote's toggleListItem and registers both editable tables in the schema", () => {
    expect(OUR_TO_BN_TYPE.toggle).toBe("toggleListItem")
    expect(BN_TO_OUR_TYPE.toggleListItem).toBe("toggle")
    expect(OUR_A_TYPES).toContain("toggle")
    expect(BN_A_TYPES).toContain("toggleListItem")
    const specs = Object.keys(blockNoteSchema.blockSpecs)
    for (const type of BN_A_TYPES) expect(specs).toContain(type)
  })

  it("moves toggle and the reference blocks out of the B-first placeholder set so no type is in both sets", () => {
    expect(OUR_B_FIRST_TYPES).not.toContain("toggle")
    expect(OUR_B_FIRST_TYPES).not.toContain("callout")
    expect(OUR_B_FIRST_TYPES).not.toContain("table")
    expect(OUR_B_FIRST_TYPES).not.toContain("issueRef")
    expect(OUR_B_FIRST_TYPES).not.toContain("docRef")
    expect(OUR_B_FIRST_TYPES).toEqual(["mermaid", "view"])
    for (const type of OUR_A_TYPES) expect(isOurBFirstType(type)).toBe(false)
    for (const type of OUR_B_FIRST_TYPES) expect(isOurAType(type)).toBe(false)
    expect(Object.keys(OUR_TO_BN_B_TYPE).sort()).toEqual([...OUR_B_FIRST_TYPES].sort())
    const bMap: Readonly<Record<string, string>> = BN_TO_OUR_B_TYPE
    expect(bMap["toggleListItem"]).toBeUndefined()
    expect(bMap["issueRef"]).toBeUndefined()
    expect(bMap["docRef"]).toBeUndefined()
  })

  it("maps issueRef and docRef identically into the editable set and registers them in the schema", () => {
    expect(OUR_A_TYPES).toContain("issueRef")
    expect(OUR_A_TYPES).toContain("docRef")
    expect(BN_A_TYPES).toContain("issueRef")
    expect(BN_A_TYPES).toContain("docRef")
    expect(OUR_TO_BN_TYPE.issueRef).toBe("issueRef")
    expect(OUR_TO_BN_TYPE.docRef).toBe("docRef")
    expect(BN_TO_OUR_TYPE.issueRef).toBe("issueRef")
    expect(BN_TO_OUR_TYPE.docRef).toBe("docRef")
    const specs = Object.keys(blockNoteSchema.blockSpecs)
    expect(specs).toContain("issueRef")
    expect(specs).toContain("docRef")
    const issueSpec = blockNoteSchema.blockSpecs.issueRef
    const docSpec = blockNoteSchema.blockSpecs.docRef
    expect(issueSpec?.config.type).toBe("issueRef")
    expect(issueSpec?.config.content).toBe("none")
    expect(docSpec?.config.type).toBe("docRef")
    expect(docSpec?.config.content).toBe("none")
  })

  it("lowers issueRef and docRef to host skeletons keeping optional preview omission", () => {
    expect(toBlockSkeleton({ id: "ir1", type: "issueRef", ref: "ISS-7" })).toEqual({ id: "ir1", type: "issueRef", ref: "ISS-7" })
    expect(toBlockSkeleton({ id: "dr1", type: "docRef", ref: "DOC-1", preview: false })).toEqual({
      id: "dr1", type: "docRef", ref: "DOC-1", preview: false,
    })
    expect(toBlockSkeleton({ id: "ir2", type: "issueRef", ref: "", preview: true })).toEqual({
      id: "ir2", type: "issueRef", ref: "", preview: true,
    })
  })

  it("lowers an editable toggle tree to a recursive skeleton with plain-text titles", () => {
    const block: OurBlock = {
      id: "tg1",
      type: "toggle",
      title: "外层",
      children: [
        { id: "p1", type: "paragraph", rich: [{ text: "子段落", marks: [] }] },
        {
          id: "tg2", type: "toggle", title: "内层",
          children: [{ id: "l1", type: "bulletList", items: [[{ text: "项", marks: [] }]] }],
        },
      ],
    }
    expect(toBlockSkeleton(block)).toEqual({
      id: "tg1",
      type: "toggle",
      title: "外层",
      children: [
        { id: "p1", type: "paragraph", rich: [{ text: "子段落", marks: [] }] },
        {
          id: "tg2",
          type: "toggle",
          title: "内层",
          children: [{ id: "l1", type: "bulletList", items: [[{ text: "项", marks: [] }]] }],
        },
      ],
    })
  })

  it("only lists types that exist in the persisted block model", () => {
    const all: readonly string[] = BLOCK_TYPES
    for (const type of [...OUR_A_TYPES, ...OUR_B_FIRST_TYPES]) {
      expect(all).toContain(type)
    }
    for (const type of BN_A_TYPES) {
      expect(all).toContain(BN_TO_OUR_TYPE[type])
    }
  })
})
