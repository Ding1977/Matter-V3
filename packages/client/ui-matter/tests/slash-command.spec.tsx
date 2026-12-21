// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { bootBodyEditor } from "../src/client/editor/editor.ts"
import { slashItemsFor, type MatterSlashCommand } from "../src/client/editor/slash-menu.tsx"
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
    expect(byAlias.map((item) => item.key)).toEqual(["link_documents"])
    byAlias[0]?.onItemClick()
    expect(run).toHaveBeenCalledTimes(1)
  })
})
