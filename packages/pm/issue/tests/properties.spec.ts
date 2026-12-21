import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import {
  createIssue,
  createIssueProperty,
  deleteIssueProperty,
  listIssueProperties,
  updateIssue,
  updateIssueProperty,
} from "../src/index.ts"

const dirs: string[] = []
let counter = 0
const actor: ActorContext = { kind: "member", actorId: "mem-1", workspaceId: "ws-1" }
const request = () => `req-${String(++counter)}`

function db(): MatterDb {
  const dir = mkdtempSync(join(tmpdir(), "matter-properties-"))
  dirs.push(dir)
  return openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: actor.workspaceId })
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Create one issue with an optional clock-free baseline. */
function seedIssue(handle: MatterDb) {
  return createIssue(handle, actor, { requestId: request(), title: "接入属性", issueType: "task" })
}

describe("issue custom properties", () => {
  it("creates, lists and validates workspace property definitions", () => {
    const handle = db()
    expect(listIssueProperties(handle, "ws-1")).toEqual([])
    const text = createIssueProperty(handle, actor, { name: " 备注 ", type: "text" })
    expect(text).toMatchObject({ id: "PRP-1", workspaceId: "ws-1", name: "备注", type: "text", options: [], position: 1 })
    const select = createIssueProperty(handle, actor, {
      name: "风险",
      type: "select",
      options: [" 高 ", "中", "高", ""],
    })
    expect(select).toMatchObject({ id: "PRP-2", type: "select", options: ["高", "中"] })
    const checkbox = createIssueProperty(handle, actor, { name: "已审核", type: "checkbox" })
    expect(checkbox).toMatchObject({ id: "PRP-3", type: "checkbox", options: [] })
    expect(listIssueProperties(handle, "ws-1").map(entry => entry.id)).toEqual(["PRP-1", "PRP-2", "PRP-3"])
    expect(listIssueProperties(handle, "other")).toEqual([])

    expect(() => createIssueProperty(handle, actor, { name: "备注", type: "number" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createIssueProperty(handle, actor, { name: "空选项", type: "select", options: [" "] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createIssueProperty(handle, actor, { name: "文本选项", type: "text", options: ["a"] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createIssueProperty(handle, actor, { name: "复选框选项", type: "checkbox", options: ["a"] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => createIssueProperty(handle, actor, { name: "未知", type: "formula" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("writes, clears and validates custom values under the issue revision", () => {
    const handle = db()
    const text = createIssueProperty(handle, actor, { name: "备注", type: "text" })
    const number = createIssueProperty(handle, actor, { name: "点数", type: "number" })
    const date = createIssueProperty(handle, actor, { name: "复查", type: "date" })
    const select = createIssueProperty(handle, actor, { name: "风险", type: "select", options: ["高", "中"] })
    const multi = createIssueProperty(handle, actor, { name: "平台", type: "multi", options: ["iOS", "Android", "Web"] })
    const checkbox = createIssueProperty(handle, actor, { name: "已审核", type: "checkbox" })
    const url = createIssueProperty(handle, actor, { name: "链接", type: "url" })
    const person = createIssueProperty(handle, actor, { name: "协作人", type: "person" })
    const relation = createIssueProperty(handle, actor, { name: "相关工单", type: "relation" })
    const issue = seedIssue(handle)

    const updated = updateIssue(handle, actor, {
      issueId: issue.id,
      baseRev: issue.rev,
      patch: {
        customFields: {
          [text.id]: "上线前复查",
          [number.id]: 3,
          [date.id]: "2026-12-31",
          [select.id]: "高",
          [multi.id]: ["Web", "iOS", "Web"],
          [checkbox.id]: true,
          [url.id]: "https://example.com/review",
          [person.id]: "小帮手",
          [relation.id]: "ISS-21",
        },
      },
    })
    expect(updated.rev).toBe(issue.rev + 1)
    expect(handle.read(tx => tx.issueProperties.values(issue.id))).toEqual({
      [text.id]: "上线前复查",
      [number.id]: 3,
      [date.id]: "2026-12-31",
      [select.id]: "高",
      [multi.id]: ["Web", "iOS"],
      [checkbox.id]: true,
      [url.id]: "https://example.com/review",
      [person.id]: "小帮手",
      [relation.id]: "ISS-21",
    })

    const cleared = updateIssue(handle, actor, {
      issueId: issue.id,
      baseRev: updated.rev,
      patch: {
        customFields: {
          [text.id]: null,
          [multi.id]: [],
          [select.id]: "中",
          [checkbox.id]: false,
          [url.id]: null,
        },
      },
    })
    expect(handle.read(tx => tx.issueProperties.values(issue.id))).toEqual({
      [number.id]: 3,
      [date.id]: "2026-12-31",
      [select.id]: "中",
      [multi.id]: [],
      [checkbox.id]: false,
      [person.id]: "小帮手",
      [relation.id]: "ISS-21",
    })

    const reject = (customFields: Record<string, string | number | boolean | readonly string[] | null>): void => {
      expect(() => updateIssue(handle, actor, { issueId: issue.id, baseRev: cleared.rev, patch: { customFields } }))
        .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    }
    reject({ [number.id]: "3" })
    reject({ [date.id]: "2026/12/31" })
    reject({ [select.id]: "低" })
    reject({ [multi.id]: ["iOS", "Linux"] })
    reject({ [checkbox.id]: "true" })
    reject({ [url.id]: 3 })
    reject({ [person.id]: false })
    reject({ [relation.id]: ["ISS-21"] })
    reject({ "PRP-999": "x" })
    // Failed writes roll back and leave every stored value untouched.
    expect(handle.read(tx => tx.issueProperties.values(issue.id))).toEqual({
      [number.id]: 3,
      [date.id]: "2026-12-31",
      [select.id]: "中",
      [multi.id]: [],
      [checkbox.id]: false,
      [person.id]: "小帮手",
      [relation.id]: "ISS-21",
    })
    handle.close()
  })

  it("updates a property type or options and clears stored values on definition changes", () => {
    const handle = db()
    const property = createIssueProperty(handle, actor, { name: "风险", type: "select", options: ["高", "中"] })
    const issue = seedIssue(handle)
    const withValue = updateIssue(handle, actor, {
      issueId: issue.id,
      baseRev: issue.rev,
      patch: { customFields: { [property.id]: "高" } },
    })
    const unchanged = updateIssueProperty(handle, actor, { propertyId: property.id, type: "select", options: ["高", "中"] })
    expect(unchanged).toEqual(property)
    expect(handle.read(tx => tx.issueProperties.values(issue.id))).toEqual({ [property.id]: "高" })

    const asText = updateIssueProperty(handle, actor, { propertyId: property.id, type: "text" })
    expect(asText).toMatchObject({ id: property.id, type: "text", options: [] })
    expect(handle.read(tx => tx.issueProperties.values(issue.id))).toEqual({})
    const withText = updateIssue(handle, actor, {
      issueId: issue.id,
      baseRev: withValue.rev,
      patch: { customFields: { [property.id]: "需要复核" } },
    })
    expect(handle.read(tx => tx.issueProperties.values(issue.id))).toEqual({ [property.id]: "需要复核" })

    const asCheckbox = updateIssueProperty(handle, actor, { propertyId: property.id, type: "checkbox" })
    expect(asCheckbox).toMatchObject({ id: property.id, type: "checkbox", options: [] })
    expect(handle.read(tx => tx.issueProperties.values(issue.id))).toEqual({})
    expect(withText.rev).toBe(withValue.rev + 1)
    expect(() => updateIssueProperty(handle, actor, { propertyId: "PRP-999", type: "text" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => updateIssueProperty(handle, actor, { propertyId: property.id, type: "formula" }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => updateIssueProperty(handle, actor, { propertyId: property.id, type: "select", options: [" "] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    expect(() => updateIssueProperty(handle, actor, { propertyId: property.id, type: "text", options: ["a"] }))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })

  it("removes a property together with every issue value stored under it", () => {
    const handle = db()
    const property = createIssueProperty(handle, actor, { name: "备注", type: "text" })
    const issue = seedIssue(handle)
    const updated = updateIssue(handle, actor, {
      issueId: issue.id,
      baseRev: issue.rev,
      patch: { customFields: { [property.id]: "待办" } },
    })
    expect(updated.rev).toBe(2)
    deleteIssueProperty(handle, actor, property.id)
    expect(listIssueProperties(handle, "ws-1")).toEqual([])
    expect(handle.read(tx => tx.issueProperties.values(issue.id))).toEqual({})
    expect(() => deleteIssueProperty(handle, actor, property.id))
      .toThrowError(expect.objectContaining({ code: "storage/invalid-request" }))
    handle.close()
  })
})
