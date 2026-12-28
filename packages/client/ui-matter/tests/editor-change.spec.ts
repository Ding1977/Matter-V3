import { describe, expect, it } from "vitest"
import { affectsEditorTarget, changeFollowUp } from "../src/client/editor/editor-change.ts"

describe("editor live-change helpers", () => {
  it("matches only the edited namespace and id, plus reset", () => {
    expect(affectsEditorTarget({ kind: "issue", id: "ISS-1" }, "ISS-1", false)).toBe(true)
    expect(affectsEditorTarget({ kind: "issue", id: "ISS-2" }, "ISS-1", false)).toBe(false)
    expect(affectsEditorTarget({ kind: "document", id: "ISS-1" }, "ISS-1", false)).toBe(false)
    expect(affectsEditorTarget({ kind: "document", id: "DOC-1" }, "DOC-1", true)).toBe(true)
    expect(affectsEditorTarget({ kind: "issue", id: "DOC-1" }, "DOC-1", true)).toBe(false)
    expect(affectsEditorTarget({ kind: "project", id: "DOC-1" }, "DOC-1", true)).toBe(false)
    expect(affectsEditorTarget({ kind: "reset", id: "" }, "DOC-1", true)).toBe(true)
    expect(affectsEditorTarget({ kind: "reset", id: "" }, "ISS-1", false)).toBe(true)
  })

  it("ignores changes while a save is in flight or autosave is blocked by a conflict", () => {
    expect(changeFollowUp({ saving: true, blocked: false })).toBe("ignore")
    expect(changeFollowUp({ saving: false, blocked: true })).toBe("ignore")
    expect(changeFollowUp({ saving: false, blocked: false })).toBe("check")
  })
})
