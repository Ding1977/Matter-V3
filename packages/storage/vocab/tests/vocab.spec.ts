import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  DOCUMENT_LINK_ROLES,
  DOCUMENT_NODE_KINDS,
  DOCUMENT_SOURCES,
  DOCUMENT_VISIBILITIES,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  ISSUE_TYPES,
  MAX_DOCUMENT_DEPTH,
  PROJECT_HEALTHS,
  PROJECT_STATUSES,
  REPO_DOCUMENT_LIFECYCLES,
  VOCABULARIES,
} from "../src/index.ts"

const SOURCE = readFileSync(join(import.meta.dirname, "..", "src", "index.ts"), "utf8")
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")

describe("@matter/vocab", () => {
  it("keeps the source free of every import form", () => {
    expect(CODE).not.toMatch(/^\s*import\b/m)
    expect(CODE).not.toMatch(/\brequire\s*\(/)
    expect(CODE).not.toMatch(/\bimport\s*\(/)
    expect(CODE).not.toMatch(/^\s*export\b[^\n]*\bfrom\b/m)
  })

  it("lists every vocabulary with unique, non-empty literal values", () => {
    for (const [name, values] of Object.entries(VOCABULARIES)) {
      expect(values.length, name).toBeGreaterThan(0)
      for (const value of values) {
        expect(typeof value, name).toBe("string")
        expect(value.trim(), name).not.toBe("")
      }
      expect(new Set(values).size, name).toBe(values.length)
    }
  })

  it("pins the status set the product and GitHub mirror must agree on", () => {
    expect([...ISSUE_STATUSES]).toEqual([
      "backlog",
      "todo",
      "in_progress",
      "in_review",
      "done",
      "canceled",
      "duplicate",
    ])
    expect([...ISSUE_TYPES]).toEqual(["feature", "bug", "task"])
    expect([...ISSUE_PRIORITIES]).toEqual(["p0", "p1", "p2", "p3", "none"])
    expect([...PROJECT_STATUSES]).toEqual(["planned", "active", "paused", "completed", "archived"])
    expect([...PROJECT_HEALTHS]).toEqual(["on-track", "at-risk", "off-track"])
  })

  it("pins the document vocabularies including all ten link roles", () => {
    expect([...DOCUMENT_SOURCES]).toEqual(["matter", "repo"])
    expect([...DOCUMENT_NODE_KINDS]).toEqual(["folder", "doc"])
    expect([...DOCUMENT_VISIBILITIES]).toEqual(["inherit", "workspace", "private"])
    expect([...REPO_DOCUMENT_LIFECYCLES]).toEqual(["proposed", "implemented", "rejected", "archived"])
    expect([...DOCUMENT_LINK_ROLES]).toEqual([
      "proposal",
      "decision",
      "spec",
      "plan",
      "report",
      "reference",
      "deliverable",
      "review",
      "postmortem",
      "upgrade-guide",
    ])
    expect(MAX_DOCUMENT_DEPTH).toBe(8)
  })

  it("keeps deliverable among the link roles so the close gate can find it", () => {
    expect(DOCUMENT_LINK_ROLES).toContain("deliverable")
  })
})
