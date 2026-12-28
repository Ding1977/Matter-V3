// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs, defaultStyleSpecs } from "@blocknote/core"
import { bootBodyEditor } from "../src/client/editor/editor.ts"
import { zh as zhDictionary } from "../src/client/editor/zh-locale.ts"
import { blockNoteSchema } from "../src/client/editor/mapping/schema.ts"
import { slashItemsFor, slashTargetBlockType, type MatterSlashCommand } from "../src/client/editor/slash-menu.tsx"
import { installDomShims } from "./dom-env.ts"

describe("Matter slash menu commands", () => {
  it("appends injected action rows after the formatting blocks and filters them by title or alias", () => {
    installDomShims()
    const editor = bootBodyEditor([])
    const run = vi.fn()
    const commands: readonly MatterSlashCommand[] = [{
      key: "link_documents",
      title: "关联文档",
      aliases: ["document", "link"],
      icon: <span aria-hidden="true">doc</span>,
      onItemClick: run,
    }]
    const all = slashItemsFor(editor, "", commands)
    expect(all.at(-1)).toMatchObject({ key: "link_documents", title: "关联文档", group: "command" })
    expect(all.some((item) => item.key === "heading")).toBe(true)

    const byTitle = slashItemsFor(editor, "关联", commands)
    expect(byTitle.map((item) => item.key)).toEqual(["link_documents"])
    const byAlias = slashItemsFor(editor, "DOC", commands)
    expect(byAlias.map((item) => item.key)).toContain("link_documents")
    expect(byAlias.map((item) => item.key)).toContain("doc_ref")
    byAlias.find((item) => item.key === "link_documents")?.onItemClick()
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("only surfaces rows whose block type exists in the current schema", () => {
    installDomShims()
    const editor = bootBodyEditor([])
    const specs = Object.keys(editor.schema.blockSpecs)
    const keys = slashItemsFor(editor, "", []).map((item) => item.key)
    expect(keys.length).toBeGreaterThan(0)
    expect(keys).toContain("callout")
    expect(specs).toContain("callout")
    expect(keys).toContain("issue_ref")
    expect(specs).toContain("issueRef")
    expect(keys).toContain("doc_ref")
    expect(specs).toContain("docRef")
    expect(keys).toContain("toggle_list")
    expect(specs).toContain("toggleListItem")
    for (const key of keys) {
      expect(specs).toContain(slashTargetBlockType(key))
    }
  })

  it("inserts an editable callout from the menu row", () => {
    installDomShims()
    const editor = bootBodyEditor([])
    const callout = slashItemsFor(editor, "", []).find((item) => item.key === "callout")
    expect(callout?.title).toBeTruthy()
    expect(callout?.group).toBe("block")
    callout!.onItemClick()
    const inserted = editor.document.find((block) => block.type === "callout")
    expect(inserted).toBeTruthy()
    expect((inserted as { props?: { tone?: unknown } }).props?.tone).toBeUndefined()
    expect(slashItemsFor(editor, "提示", []).map((item) => item.key)).toContain("callout")
  })

  it("drops dead rows and exposes the supported blocks in display order", () => {
    installDomShims()
    const editor = bootBodyEditor([])
    const keys = slashItemsFor(editor, "", []).map((item) => item.key)
    expect(keys).not.toContain("file")
    expect(keys).not.toContain("emoji")
    expect(keys).not.toContain("toggle_heading")
    expect(keys).toEqual([
      "paragraph",
      "heading",
      "heading_2",
      "heading_3",
      "heading_4",
      "heading_5",
      "heading_6",
      "bullet_list",
      "numbered_list",
      "check_list",
      "toggle_list",
      "image",
      "quote",
      "callout",
      "issue_ref",
      "doc_ref",
      "code_block",
      "table",
      "divider",
    ])
  })

  it("inserts an editable toggle from the menu row with localized copy", () => {
    installDomShims()
    const editor = bootBodyEditor([], zhDictionary as unknown as Record<string, unknown>)
    const toggle = slashItemsFor(editor, "", []).find((item) => item.key === "toggle_list")
    expect(toggle?.title).toBe("折叠块")
    expect(toggle?.group).toBe("list")
    toggle!.onItemClick()
    const inserted = editor.document.find((block) => block.type === "toggleListItem")
    expect(inserted).toBeTruthy()
    expect(inserted?.children).toEqual([])
    expect(slashItemsFor(editor, "折叠", []).map((item) => item.key)).toContain("toggle_list")
  })

  it("inserts issueRef and docRef from the menu rows with localized copy", () => {
    installDomShims()
    const editor = bootBodyEditor([], zhDictionary as unknown as Record<string, unknown>)
    const issueRef = slashItemsFor(editor, "", []).find((item) => item.key === "issue_ref")
    const docRef = slashItemsFor(editor, "", []).find((item) => item.key === "doc_ref")
    expect(issueRef?.title).toBe("工单引用")
    expect(issueRef?.group).toBe("block")
    expect(docRef?.title).toBe("文档引用")
    expect(docRef?.group).toBe("block")
    issueRef!.onItemClick()
    docRef!.onItemClick()
    const types = editor.document.map((block) => block.type)
    expect(types).toContain("issueRef")
    expect(types).toContain("docRef")
    const insertedIssueRef = editor.document.find((block) => block.type === "issueRef")
    const insertedDocRef = editor.document.find((block) => block.type === "docRef")
    expect((insertedIssueRef as { props?: { ref?: unknown } }).props?.ref).toBe("")
    expect((insertedDocRef as { props?: { ref?: unknown } }).props?.ref).toBe("")
    expect(slashItemsFor(editor, "工单", []).map((item) => item.key)).toContain("issue_ref")
    expect(slashItemsFor(editor, "文档", []).map((item) => item.key)).toContain("doc_ref")
    expect(slashItemsFor(editor, "issueRef", []).map((item) => item.key)).toContain("issue_ref")
    expect(slashItemsFor(editor, "docRef", []).map((item) => item.key)).toContain("doc_ref")
  })

  it("inserts an editable table from the menu row", () => {
    installDomShims()
    const editor = bootBodyEditor([])
    const table = slashItemsFor(editor, "", []).find((item) => item.key === "table")
    expect(table?.title).toBeTruthy()
    expect(table?.group).toBe("block")
    table!.onItemClick()
    const inserted = editor.document.find((block) => block.type === "table")
    expect(inserted).toBeTruthy()
    expect((inserted as { content?: { rows?: unknown } }).content?.rows).toHaveLength(2)
  })

  it("inserts a paragraph from the menu row", () => {
    installDomShims()
    const editor = bootBodyEditor([])
    const paragraph = slashItemsFor(editor, "paragraph", []).find((item) => item.key === "paragraph")
    expect(paragraph?.title).toBeTruthy()
    expect(paragraph?.group).toBe("text")
    editor.updateBlock(editor.document[0]!, { type: "heading", props: { level: 1 }, content: "标题" } as never)
    paragraph!.onItemClick()
    expect(editor.document.map((block) => block.type)).toContain("paragraph")
  })

  it("shows a block row once the schema registers its type", () => {
    installDomShims()
    const editor = BlockNoteEditor.create({
      schema: BlockNoteSchema.create({
        blockSpecs: {
          paragraph: defaultBlockSpecs.paragraph,
          heading: defaultBlockSpecs.heading,
          table: defaultBlockSpecs.table,
        },
        styleSpecs: defaultStyleSpecs,
      }),
    })
    const keys = slashItemsFor(editor, "", []).map((item) => item.key)
    expect(keys).toContain("table")
    expect(keys).toContain("paragraph")
    expect(keys).not.toContain("file")
  })

  it("matches the body editor schema it ships with", () => {
    installDomShims()
    const editor = BlockNoteEditor.create({ schema: blockNoteSchema })
    const keys = slashItemsFor(editor, "", []).map((item) => item.key)
    expect(keys).toContain("paragraph")
    expect(keys).toContain("heading_4")
    expect(keys).toContain("heading_5")
    expect(keys).toContain("heading_6")
  })
})
