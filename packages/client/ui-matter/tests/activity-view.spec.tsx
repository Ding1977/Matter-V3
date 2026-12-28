// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DocumentDto, IssueActivityItemDto, IssueActivityPageDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { IssueActivityBlock } from "../src/client/detail/IssueActivityBlock.tsx"
import {
  ACTIVITY_EVENT_DESCRIPTORS,
  activityActorOf,
  describeActivityEvent,
  formatActivityRelativeTime,
  formatActivityTime,
  parseActivityPayload,
} from "../src/client/detail/activity-events.ts"
import {
  activityKindRendererOf,
  registerActivityKind,
} from "../src/client/detail/activity-registry.tsx"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

function item(seq: number, eventType: string, payload?: Record<string, unknown>, extra: Partial<IssueActivityItemDto> = {}): IssueActivityItemDto {
  return {
    id: `matter:activity:${String(seq)}`,
    source: "matter",
    kind: "event",
    eventType,
    seq,
    actorId: "owner",
    at: Date.UTC(2026, 11, 19, 8, seq),
    ...(payload === undefined ? {} : { payloadJson: JSON.stringify(payload) }),
    ...extra,
  }
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.innerHTML = ""
  vi.restoreAllMocks()
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

describe("activity event descriptors and extension registry", () => {
  it("describes every local issue activity event type and falls back for unknown future events", () => {
    expect(Object.keys(ACTIVITY_EVENT_DESCRIPTORS).sort()).toEqual([
      "bots/report", "bots/step",
      "document/changed", "document/content", "document/created", "document/deleted", "document/linked",
      "document/moved", "document/permission-granted", "document/permission-revoked", "document/rebuilt", "document/unlinked",
      "issue/assigned", "issue/changed", "issue/content", "issue/created", "issue/external-conflict",
      "issue/restored", "issue/status", "issue/trashed", "link/created", "link/removed",
      "project/archived", "project/changed", "project/created", "project/purged",
      "project/restored", "project/trashed", "project/unarchived",
    ])
    const status = describeActivityEvent(item(1, "issue/status", { fields: { status: { from: "todo", to: "in_progress" } } }), t)
    expect(status).toMatchObject({ summary: t("activityChangedStatus"), iconKey: "status", tone: "business" })
    expect(status.changes?.[0]).toMatchObject({ label: t("field_status"), from: t("status_todo"), to: t("status_in_progress"), rawFrom: "todo", rawTo: "in_progress" })
    const done = describeActivityEvent(item(2, "issue/status", { fields: { status: { from: "in_review", to: "done" } } }), t)
    expect(done.tone).toBe("success")
    const priority = describeActivityEvent(item(3, "issue/changed", { fields: { priority: "p1" } }), t)
    expect(priority.changes?.[0]).toMatchObject({ kind: "priority", rawTo: "p1" })
    const unknown = describeActivityEvent(item(4, "issue/future-event", { secret: "never displayed" }), t)
    expect(unknown).toEqual({ summary: t("activityUnknown"), iconKey: "generic", tone: "neutral" })
    expect(JSON.stringify(unknown)).not.toContain("future-event")
  })

  it("describes bot timeline step and report events with bounded detail", () => {
    const step = describeActivityEvent(item(1, "bots/step", {
      sourceKind: "dsh-todo", sourceId: "s:1:0", content: "读代码", status: "active",
      sessionId: "s", seq: 9, index: 0, at: 1_000, progress: { done: 1, total: 3 },
    }), t)
    expect(step).toMatchObject({ summary: t("activityBotStep"), tone: "business", detail: "读代码" })
    expect(step.changes).toEqual([
      { label: t("activityFieldStep"), to: t("activityBotStep_active"), kind: "plain" },
      { label: t("activityFieldProgress"), to: "1/3", kind: "plain" },
    ])
    const done = describeActivityEvent(item(2, "bots/step", { content: "写测试", status: "done" }), t)
    expect(done.tone).toBe("success")
    const blocked = describeActivityEvent(item(3, "bots/step", { content: "等审批", status: "blocked" }), t)
    expect(blocked.tone).toBe("warning")
    const report = describeActivityEvent(item(4, "bots/report", {
      sourceKind: "dsh-report", sourceId: "wr_1:3", summary: "done", status: "failed",
      evidence: [{ kind: "file", ref: "a.ts" }], workerRunId: "wr_1", at: 1_100,
    }), t)
    expect(report).toMatchObject({ summary: t("activityBotReport"), tone: "danger", detail: "done", iconKey: "conflict" })
    expect(report.changes?.[0]).toMatchObject({ label: t("activityFieldReport"), to: t("activityBotReport_failed") })
    const succeeded = describeActivityEvent(item(5, "bots/report", { summary: "ok", status: "succeeded" }), t)
    expect(succeeded.tone).toBe("success")
    // Actor stays the agent badge for `dsh:` ids.
    expect(activityActorOf(item(6, "bots/step", {}, { actorId: "dsh:sess-1" }), t)).toMatchObject({ agent: true, label: t("activityActorAgent") })
  })

  it("describes project activity events with localized field changes", () => {
    const created = describeActivityEvent(item(1, "project/created", { title: "交付项目", key: "PRJ-9" }), t)
    expect(created).toMatchObject({ summary: t("projectActivityEvent_project_created"), iconKey: "created", tone: "neutral" })
    expect(created.changes?.[0]).toMatchObject({ label: t("field_title"), to: "交付项目" })
    const changed = describeActivityEvent(item(2, "project/changed", {
      fields: {
        status: { from: "planned", to: "active" },
        members: { from: ["U1"], to: ["U1", "U2"] },
        priority: { from: "none", to: "p1" },
      },
    }), t)
    expect(changed).toMatchObject({ summary: t("projectActivityEvent_project_changed"), iconKey: "pencil", tone: "neutral" })
    expect(changed.changes?.[0]).toMatchObject({ label: t("field_status"), from: t("projectStatus_planned"), to: t("projectStatus_active") })
    expect(changed.changes?.[1]).toMatchObject({ label: t("projectMembers"), from: "U1", to: "U1, U2" })
    expect(changed.changes?.[2]).toMatchObject({ label: t("field_priority"), from: t("priority_none"), to: t("priority_p1") })
    expect(describeActivityEvent(item(3, "project/trashed"), t)).toMatchObject({ summary: t("projectActivityEvent_project_trashed"), tone: "muted" })
    expect(describeActivityEvent(item(4, "project/unarchived"), t)).toMatchObject({ summary: t("projectActivityEvent_project_unarchived"), tone: "success" })
  })

  it("describes document status/label diffs and relation events with document field labels", () => {
    const changed = describeActivityEvent(item(1, "document/changed", {
      fields: {
        status: { from: "proposed", to: "implemented" },
        labels: { from: [], to: ["评审"] },
      },
    }), t)
    expect(changed.summary).toContain("状态（周期）")
    expect(changed.summary).toContain("标签")
    expect(changed.changes?.[0]).toMatchObject({ label: t("docStatusLabel"), from: t("docStatus_proposed"), to: t("docStatus_implemented") })
    expect(changed.changes?.[1]).toMatchObject({ label: t("field_labels"), to: "评审" })
    expect(changed.tone).toBe("success")
    const linked = describeActivityEvent(item(2, "document/linked", { targetDocumentId: "DOC-2", relationType: "related" }), t)
    expect(linked.summary).toBe(t("activityDocumentLinked"))
    const granted = describeActivityEvent(item(3, "document/permission-granted", { memberId: "USR-2" }), t)
    expect(granted.summary).toBe(t("activityDocumentPermissionGranted"))
  })

  it("keeps malformed and non-object payloads harmless and resolves actor labels without guessing names", () => {
    expect(parseActivityPayload({ payloadJson: "{broken" })).toEqual({})
    expect(parseActivityPayload({ payloadJson: "[1,2]" })).toEqual({})
    expect(parseActivityPayload({})).toEqual({})
    expect(activityActorOf({ actorId: "owner" }, t)).toEqual({ label: t("activityActorOwner"), agent: false, system: false })
    expect(activityActorOf({ actorId: "dsh:session-7" }, t)).toEqual({ label: t("activityActorAgent"), agent: true, system: false })
    expect(activityActorOf({ actorId: "USR-77", actorName: "林默" }, t)).toEqual({ label: "林默", agent: false, system: false })
    expect(activityActorOf({ actorId: "USR-77" }, t)).toEqual({ label: "USR-77", agent: false, system: false })
    expect(formatActivityTime(Date.UTC(2026, 11, 19, 8, 5))).toMatch(/^2026-12-19 \d{2}:05$/)
    expect(formatActivityTime(Number.NaN)).toBe("—")
  })

  it("formats activity timestamps as relative age while keeping the exact time for the title", () => {
    const now = Date.UTC(2026, 11, 21, 12, 0)
    expect(formatActivityRelativeTime(now - 20_000, now, t)).toBe("刚刚")
    expect(formatActivityRelativeTime(now - 8 * 60_000, now, t)).toBe("8 分钟前")
    expect(formatActivityRelativeTime(now - 3 * 3_600_000, now, t)).toBe("3 小时前")
    expect(formatActivityRelativeTime(now - 2 * 86_400_000, now, t)).toBe("2 天前")
    expect(formatActivityRelativeTime(now - 65 * 86_400_000, now, t)).toBe("2 个月前")
    expect(formatActivityRelativeTime(now - 800 * 86_400_000, now, t)).toBe("2 年前")
    expect(formatActivityRelativeTime(now + 60_000, now, t)).toBe("刚刚")
    expect(formatActivityRelativeTime(Number.NaN, now, t)).toBe("—")
  })

  it("registers renderers by normalized kind and removes only its own registration", () => {
    const original = activityKindRendererOf("event")
    expect(original).toBeTypeOf("function")
    const Custom = () => <span>custom-kind</span>
    const dispose = registerActivityKind("custom-demo", Custom)
    expect(activityKindRendererOf("custom-demo")).toBe(Custom)
    const other = () => <span>other</span>
    const disposeOther = registerActivityKind("custom-demo", other)
    dispose()
    expect(activityKindRendererOf("custom-demo")).toBe(other)
    disposeOther()
    expect(activityKindRendererOf("custom-demo")).toBeUndefined()
    expect(activityKindRendererOf("event")).toBe(original)
    expect(() => registerActivityKind("  ", other)).toThrow(/must not be blank/)
  })
})

describe("IssueActivityBlock", () => {
  it("renders newest-first compact events with status/priority icons, actor and time", async () => {
    const sample = createSampleIssueSource()
    const detail = await sample.get("ISS-18")
    await act(async () => {
      root.render(<IssueActivityBlock source={sample} issueId="ISS-18" t={t} />)
    })
    await flush()
    expect(detail.issue.status).toBe("in_progress")
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-activity-item]"))
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0]?.dataset["activityEvent"]).toBeTruthy()
    expect(rows.some(row => row.dataset["activityIcon"] === "status" || row.dataset["activityIcon"] === "priority")).toBe(true)
    expect(container.textContent).toContain(t("activityActorOwner"))
    expect(container.textContent).toContain(t("activityChangedStatus"))
    expect(container.querySelector('[data-activity-status="in_progress"]')).toBeTruthy()
    expect(container.querySelectorAll("time").length).toBe(rows.length)
    for (const time of Array.from(container.querySelectorAll("time"))) {
      expect(time.textContent).toMatch(/刚刚|前$/)
      expect(time.getAttribute("title")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    }
  })

  it("shows the age of an event against the current clock", async () => {
    const sample = createSampleIssueSource()
    const now = Date.UTC(2026, 11, 21, 12, 0)
    vi.spyOn(Date, "now").mockReturnValue(now)
    const source: MatterIssueSource = {
      ...sample,
      getIssueActivity: () => Promise.resolve({ items: [item(1, "issue/created", undefined, { at: now - 8 * 60_000 })] }),
    }
    await act(async () => { root.render(<IssueActivityBlock source={source} issueId="ISS-18" t={t} />) })
    await flush()
    const time = container.querySelector("time")
    expect(time?.textContent).toBe("8 分钟前")
    expect(time?.getAttribute("title")).toMatch(/^2026-12-21 \d{2}:52$/)
  })

  it("loads earlier pages on demand and appends without duplicates", async () => {
    const sample = createSampleIssueSource()
    const all = Array.from({ length: 12 }, (_, index) => item(12 - index, "issue/changed", { fields: { title: `T${String(12 - index)}` } }))
    const calls: unknown[] = []
    const pageOf = (request: { issueId: string; limit?: number; beforeSeq?: number }): IssueActivityPageDto => {
      calls.push(request)
      const filtered = request.beforeSeq === undefined ? all : all.filter(entry => entry.seq < request.beforeSeq!)
      const limit = request.limit ?? 20
      const page = filtered.slice(0, limit)
      const oldest = page.at(-1)
      return { items: page, ...(filtered.length > page.length && oldest !== undefined ? { nextBeforeSeq: oldest.seq } : {}) }
    }
    const source: MatterIssueSource = { ...sample, getIssueActivity: (request) => Promise.resolve(pageOf(request)) }
    await act(async () => { root.render(<IssueActivityBlock source={source} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(8)
    const older = Array.from(container.querySelectorAll("button")).find(button => button.textContent?.includes(t("activityShowEarlier")))
    await click(older)
    await flush()
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(12)
    expect(calls).toEqual([
      { issueId: "ISS-18", limit: 8 },
      { issueId: "ISS-18", limit: 8, beforeSeq: 5 },
    ])
    expect(container.textContent).not.toContain(t("activityShowEarlier"))
  })

  it("renders project activity through the same block and refreshes on project events", async () => {
    const sample = createSampleIssueSource()
    let listener: ((change: { kind: string; id: string }) => void) | undefined
    let calls = 0
    const source: MatterIssueSource = {
      ...sample,
      listProjectActivity: () => {
        calls += 1
        return Promise.resolve({
          items: calls === 1
            ? [item(1, "project/created", { title: "交付项目", key: "PRJ-9" })]
            : [item(2, "project/changed", { fields: { status: { from: "planned", to: "active" } } }, { at: Date.UTC(2026, 11, 19, 9) }), item(1, "project/created", { title: "交付项目", key: "PRJ-9" })],
        })
      },
      subscribeChanges: (next) => {
        listener = next
        return () => { listener = undefined }
      },
    }
    await act(async () => { root.render(<IssueActivityBlock source={source} projectId="PRJ-9" t={t} />) })
    await flush()
    expect(container.querySelector('[data-activity-scope="project"]')).toBeTruthy()
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(1)
    expect(container.querySelector("[data-activity-event]")?.getAttribute("data-activity-event")).toBe("project/created")
    expect(container.textContent).toContain(t("projectActivityEvent_project_created"))
    await act(async () => { listener?.({ kind: "project", id: "PRJ-9" }) })
    await flush()
    expect(calls).toBe(2)
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(2)
    expect(container.textContent).toContain(t("projectActivityEvent_project_changed"))
    expect(container.textContent).toContain(t("projectStatus_active"))
  })

  it("shows honest unavailable, empty, error and unsupported-kind states", async () => {
    const sample = createSampleIssueSource()
    const { getIssueActivity: _omitted, ...withoutActivity } = sample
    void _omitted
    await act(async () => { root.render(<IssueActivityBlock source={withoutActivity} issueId="ISS-21" t={t} />) })
    await flush()
    expect(container.querySelector('[data-activity-state="unavailable"]')?.textContent).toBe(t("activityUnavailable"))

    const emptySource: MatterIssueSource = { ...sample, getIssueActivity: () => Promise.resolve({ items: [] }) }
    await act(async () => { root.render(<IssueActivityBlock source={emptySource} issueId="ISS-21" t={t} />) })
    await flush()
    expect(container.querySelector('[data-activity-state="empty"]')?.textContent).toBe(t("activityEmpty"))

    const failThenPass = vi.fn()
      .mockRejectedValueOnce(new Error("activity source offline"))
      .mockResolvedValueOnce({ items: [item(1, "issue/created")] })
    const retrySource: MatterIssueSource = { ...sample, getIssueActivity: failThenPass }
    await act(async () => { root.render(<IssueActivityBlock source={retrySource} issueId="ISS-21" t={t} />) })
    await flush()
    expect(container.querySelector('[data-activity-state="error"]')?.textContent).toContain("activity source offline")
    const retry = Array.from(container.querySelectorAll("button")).find(button => button.textContent?.trim() === t("retry"))
    await click(retry)
    await flush()
    expect(failThenPass).toHaveBeenCalledTimes(2)
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(1)

    const futureSource: MatterIssueSource = {
      ...sample,
      getIssueActivity: () => Promise.resolve({ items: [item(9, "future/kind", undefined, { kind: "future-kind" })] }),
    }
    await act(async () => { root.render(<IssueActivityBlock source={futureSource} issueId="ISS-21" t={t} />) })
    await flush()
    expect(container.textContent).toContain(t("activityUnsupportedKind"))
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(1)
    expect(container.querySelector('[data-activity-kind="future-kind"]')?.getAttribute("data-activity-item")).toBe("matter:activity:9")
  })

  it("renders document activity with the document summary and refreshes on document and reset events", async () => {
    const sample = createSampleIssueSource()
    const document: DocumentDto = {
      workspaceId: "default",
      kind: "doc",
      source: "matter",
      path: "/DOC-1",
      id: "DOC-1",
      title: "规范评审稿",
      status: "implemented",
      labels: ["评审"],
      visibility: "workspace",
      createdBy: "USR-1",
      authorName: "林默",
      rev: 1,
      contentRev: 1,
      createdAt: Date.UTC(2026, 11, 18, 8),
      updatedAt: Date.UTC(2026, 11, 19, 8),
    }
    let listener: ((change: { kind: string; id: string }) => void) | undefined
    let calls = 0
    const source: MatterIssueSource = {
      ...sample,
      getDocumentActivity: () => {
        calls += 1
        return Promise.resolve({
          items: calls === 1
            ? [item(1, "document/created")]
            : [item(2, "document/changed", { fields: { status: { from: "proposed", to: "implemented" } } }), item(1, "document/created")],
        })
      },
      subscribeChanges: (next) => {
        listener = next
        return () => { listener = undefined }
      },
    }
    await act(async () => { root.render(<IssueActivityBlock source={source} documentId="DOC-1" document={document} t={t} />) })
    await flush()
    expect(container.querySelector("[data-document-activity]")).toBeTruthy()
    expect(container.querySelector("[data-document-activity-summary]")?.textContent).toContain("林默")
    expect(container.querySelector("[data-document-activity-summary]")?.textContent).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/)
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(1)
    expect(container.textContent).toContain(t("activityDocumentCreated"))
    await act(async () => { listener?.({ kind: "document", id: "DOC-1" }) })
    await flush()
    expect(calls).toBe(2)
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(2)
    expect(container.textContent).toContain(t("activityUpdatedFields", { fields: t("docStatusLabel") }))
    expect(container.querySelector('[data-activity-status="implemented"]')).toBeNull()
    await act(async () => { listener?.({ kind: "reset", id: "" }) })
    await flush()
    expect(calls).toBe(3)
  })

  it("refreshes relative activity time when the sixty-second clock ticks", async () => {
    const sample = createSampleIssueSource()
    const start = Date.UTC(2026, 11, 21, 12, 0)
    let tick: (() => void) | undefined
    vi.spyOn(Date, "now").mockReturnValue(start)
    vi.spyOn(globalThis, "setInterval").mockImplementation(((handler: () => void) => {
      tick = handler
      return 1 as unknown as ReturnType<typeof setInterval>
    }) as typeof setInterval)
    vi.spyOn(globalThis, "clearInterval").mockImplementation(() => undefined)
    const source: MatterIssueSource = {
      ...sample,
      getIssueActivity: () => Promise.resolve({ items: [item(1, "issue/created", undefined, { at: start - 20_000 })] }),
    }
    await act(async () => { root.render(<IssueActivityBlock source={source} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelector("time")?.textContent).toBe(t("time_now"))
    vi.mocked(Date.now).mockReturnValue(start + 2 * 3_600_000)
    await act(async () => { tick?.() })
    await flush()
    expect(container.querySelector("time")?.textContent).toBe(`2${t("time_hours")}`)
  })

  it("refreshes when an issue event invalidates the activity read", async () => {
    const sample = createSampleIssueSource()
    let listener: ((change: { kind: string; id: string }) => void) | undefined
    let calls = 0
    const source: MatterIssueSource = {
      ...sample,
      getIssueActivity: () => {
        calls += 1
        return Promise.resolve({ items: calls === 1 ? [item(1, "issue/created")] : [item(2, "issue/status", { fields: { status: { from: "backlog", to: "todo" } } }), item(1, "issue/created")] })
      },
      subscribeChanges: (next) => {
        listener = next
        return () => { listener = undefined }
      },
    }
    await act(async () => { root.render(<IssueActivityBlock source={source} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(1)
    await act(async () => { listener?.({ kind: "issue", id: "ISS-18" }) })
    await flush()
    expect(calls).toBe(2)
    expect(container.querySelectorAll("[data-activity-item]")).toHaveLength(2)
    expect(container.textContent).toContain(t("activityChangedStatus"))
    await act(async () => { listener?.({ kind: "issue", id: "ISS-OTHER" }) })
    await flush()
    expect(calls).toBe(2)
  })
})
