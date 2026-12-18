// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DocumentReferencesDto, ProjectionNodeDto } from "@matter/references-controller/types"
import type { IssueDetailDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"
import { IssueLinks } from "../src/client/views/IssueLinks.tsx"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.querySelectorAll('[role="dialog"]').forEach((node) => { node.remove() })
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function refs(id: string, title: string, nodes: readonly ProjectionNodeDto[], contentStatus = "ok"): DocumentReferencesDto {
  return {
    status: "ok", id, kind: "doc", source: "matter", title, visibility: "workspace",
    contentStatus, nodes, outgoing: [], incoming: [], deliverables: [],
  }
}

function para(text: string): ProjectionNodeDto {
  return { kind: "paragraph", inline: [{ kind: "text", text }] }
}

function withRefs(getDocumentReferences: MatterIssueSource["getDocumentReferences"]): MatterIssueSource {
  return { ...createSampleIssueSource(), getDocumentReferences }
}

interface ControlledCall {
  readonly id: string
  readonly d: { promise: Promise<DocumentReferencesDto>; resolve: (value: DocumentReferencesDto) => void; reject: (reason: unknown) => void }
  settled: boolean
}

/** A references port whose reads stay pending until the test settles them by document id. */
function controlledRefs(): {
  getDocumentReferences: ReturnType<typeof vi.fn<(id: string) => Promise<DocumentReferencesDto>>>
  last: (id: string) => ControlledCall | undefined
  settle: (dto: DocumentReferencesDto) => void
} {
  const calls: ControlledCall[] = []
  const getDocumentReferences = vi.fn((id: string): Promise<DocumentReferencesDto> => {
    const entry = deferred<DocumentReferencesDto>()
    calls.push({ id, d: entry, settled: false })
    return entry.promise
  })
  return {
    getDocumentReferences,
    last: (id) => [...calls].reverse().find((call) => call.id === id),
    // Settle every read still waiting for this document: title reads on mount and any open body read.
    settle: (dto) => {
      if (dto.status !== "ok") return
      for (const call of calls) {
        if (call.settled || call.id !== dto.id) continue
        call.settled = true
        call.d.resolve(dto)
      }
    },
  }
}

const LINKS: IssueDetailDto["links"] = [
  { documentId: "DOC-3", role: "deliverable" },
  { documentId: "DOC-5", role: "decision" },
]

async function renderLinks(props: Parameters<typeof IssueLinks>[0]): Promise<void> {
  await act(async () => { root.render(<IssueLinks {...props} />) })
  await flush()
}

function row(documentId: string, role?: string): HTMLElement | null {
  return container.querySelector(`li[data-link-document="${documentId}"]${role === undefined ? "" : `[data-link-role="${role}"]`}`)
}

function toggle(documentId: string, role?: string): HTMLButtonElement | null {
  return row(documentId, role)?.querySelector<HTMLButtonElement>("button[data-link-toggle]") ?? null
}

function body(documentId: string): HTMLElement | null {
  return row(documentId)?.querySelector<HTMLElement>("[data-link-body]") ?? null
}

describe("IssueLinks expandable document bodies", () => {
  it("shows each linked document's title and role, with collapsed bodies by default", async () => {
    const getDocumentReferences = vi.fn(async (id: string) => id === "DOC-3"
      ? refs("DOC-3", "交付提案", [para("提案正文")])
      : refs("DOC-5", "架构决策记录", [para("决策正文")]))
    await renderLinks({ links: LINKS, t, source: withRefs(getDocumentReferences), issueId: "ISS-18" })
    expect(row("DOC-3")?.textContent).toContain("交付提案")
    expect(row("DOC-3")?.textContent).toContain("DOC-3")
    expect(row("DOC-3")?.textContent).toContain("交付物")
    expect(row("DOC-5")?.textContent).toContain("架构决策记录")
    expect(row("DOC-5")?.textContent).toContain("决策")
    // Titles come from the reader-filtered projection, not from a document list.
    expect(getDocumentReferences).toHaveBeenCalledWith("DOC-3")
    expect(getDocumentReferences).toHaveBeenCalledWith("DOC-5")
    const expand = toggle("DOC-5")
    expect(expand).toBeTruthy()
    expect(expand?.getAttribute("aria-expanded")).toBe("false")
    expect(expand?.textContent).toBe("展开正文")
    expect(body("DOC-5")).toBeNull()
    expect(container.textContent).not.toContain("提案正文")
    expect(container.textContent).not.toContain("决策正文")
  })

  it("expands a read-only projected body in place, without writing to the issue or copying it into links", async () => {
    let current: IssueDetailDto = await createSampleIssueSource().get("ISS-18")
    const updateContent = vi.fn(async () => current.issue)
    const base = createSampleIssueSource()
    const getDocumentReferences = vi.fn(async (id: string) => refs(id, "架构决策记录", [
      { kind: "heading", level: 2, inline: [{ kind: "text", text: "背景" }] },
      para("规范要求所有写入只经过一个入口。"),
      { kind: "code", language: "ts", code: "const one = true" },
      { kind: "list", ordered: false, items: [{ inline: [{ kind: "text", text: "只读展示" }] }] },
    ]))
    const source: MatterIssueSource = { ...base, getDocumentReferences, updateContent }
    const linksBefore = structuredClone(current.links)
    await renderLinks({ links: current.links, t, source, issueId: "ISS-18", onDetailUpdated: (detail) => { current = detail } })
    await click(toggle("DOC-5", "decision"))
    await flush()
    const expand = toggle("DOC-5", "decision")
    expect(expand?.getAttribute("aria-expanded")).toBe("true")
    expect(expand?.textContent).toBe("收起正文")
    const panel = body("DOC-5")
    expect(panel).toBeTruthy()
    expect(panel?.querySelector('[data-link-body-status="ready"]')).not.toBeNull()
    expect(panel?.querySelector('[data-projection-body="true"]')).not.toBeNull()
    expect(panel?.textContent).toContain("背景")
    expect(panel?.textContent).toContain("规范要求所有写入只经过一个入口。")
    expect(panel?.textContent).toContain("const one = true")
    expect(panel?.textContent).toContain("只读展示")
    // The expanded body lives inside its own row only.
    expect(row("DOC-3")?.querySelector("[data-link-body]")).toBeNull()
    expect(row("DOC-5")?.querySelector("[data-link-body]")).toBe(panel)
    // In-place read: no link writes, no detail refresh, and the issue links are unchanged.
    expect(getDocumentReferences).toHaveBeenCalledWith("DOC-5")
    expect(updateContent).not.toHaveBeenCalled()
    expect(base.get).toBeDefined()
    expect(current.links).toEqual(linksBefore)
    expect(current.links.every((link) => Object.keys(link).sort().join(",") === "documentId,role")).toBe(true)
    // No editable body surface inside the expanded panel.
    expect(panel?.querySelector("textarea, input, [contenteditable='true'], select")).toBeNull()
  })

  it("collapses a body again and re-reads the source on every expand", async () => {
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => refs("DOC-5", "规范", [para("第一版正文")]))
    await renderLinks({ links: LINKS, t, source: withRefs(getDocumentReferences), issueId: "ISS-18" })
    await click(toggle("DOC-5"))
    await flush()
    expect(body("DOC-5")?.textContent).toContain("第一版正文")
    getDocumentReferences.mockImplementation(async () => refs("DOC-5", "规范（已更新）", [para("第二版正文")]))
    await click(toggle("DOC-5"))
    await flush()
    expect(body("DOC-5")).toBeNull()
    expect(toggle("DOC-5")?.getAttribute("aria-expanded")).toBe("false")
    await click(toggle("DOC-5"))
    await flush()
    expect(body("DOC-5")?.textContent).toContain("第二版正文")
    expect(body("DOC-5")?.textContent).not.toContain("第一版正文")
    expect(row("DOC-5")?.textContent).toContain("规范（已更新）")
  })

  it("follows source edits when the reader refreshes an expanded body", async () => {
    let version = 0
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => version === 0
      ? refs("DOC-5", "仓库规范", [para("旧规范：先提交再评审。")])
      : refs("DOC-5", "仓库规范", [para("新规范：先评审再提交。")]))
    await renderLinks({ links: LINKS, t, source: withRefs(getDocumentReferences), issueId: "ISS-18" })
    await click(toggle("DOC-5"))
    await flush()
    expect(body("DOC-5")?.textContent).toContain("旧规范：先提交再评审。")
    expect(body("DOC-5")?.querySelector("button[data-link-refresh]")).toBeTruthy()
    version = 1
    const callsBefore = getDocumentReferences.mock.calls.length
    await click(row("DOC-5")?.querySelector("button[data-link-refresh]"))
    await flush()
    expect(getDocumentReferences.mock.calls.length).toBe(callsBefore + 1)
    expect(getDocumentReferences).toHaveBeenLastCalledWith("DOC-5")
    expect(toggle("DOC-5")?.getAttribute("aria-expanded")).toBe("true")
    expect(body("DOC-5")?.textContent).toContain("新规范：先评审再提交。")
    expect(body("DOC-5")?.textContent).not.toContain("旧规范")
  })

  it("shows a loading hint and then a recoverable error when the read fails", async () => {
    const pending = deferred<DocumentReferencesDto>()
    const getDocumentReferences = vi.fn(async (id: string): Promise<DocumentReferencesDto> => {
      if (id === "DOC-3") return refs("DOC-3", "交付提案", [para("提案")])
      return pending.promise
    })
    await renderLinks({ links: LINKS, t, source: withRefs(getDocumentReferences), issueId: "ISS-18" })
    await click(toggle("DOC-5"))
    expect(body("DOC-5")?.querySelector('[data-link-body-status="loading"]')?.textContent).toContain("正在读取")
    await act(async () => { pending.reject(new Error("references offline")) })
    await flush()
    const alert = body("DOC-5")?.querySelector('[role="alert"][data-link-body-status="error"]')
    expect(alert?.textContent).toContain("读取失败")
    expect(alert?.textContent).toContain("references offline")
    // The row and its role stay visible while the body fails.
    expect(row("DOC-5")?.textContent).toContain("DOC-5")
    expect(row("DOC-5")?.textContent).toContain("决策")
    expect(body("DOC-5")?.querySelector("button[data-link-refresh]")).toBeNull()
    getDocumentReferences.mockImplementation(async () => refs("DOC-5", "架构决策记录", [para("重试后的正文")]))
    await click(alert?.querySelector("button"))
    await flush()
    expect(body("DOC-5")?.textContent).toContain("重试后的正文")
    expect(row("DOC-5")?.textContent).toContain("架构决策记录")
    expect(body("DOC-5")?.querySelector('[role="alert"]')).toBeNull()
  })

  it("keeps the row visible when the projection is unavailable and lets a retry recover", async () => {
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => ({ status: "unavailable" }))
    await renderLinks({ links: LINKS, t, source: withRefs(getDocumentReferences), issueId: "ISS-18" })
    expect(row("DOC-5")?.textContent).toContain("DOC-5")
    expect(row("DOC-5")?.textContent).toContain("决策")
    expect(toggle("DOC-5")?.getAttribute("aria-expanded")).toBe("false")
    await click(toggle("DOC-3"))
    await flush()
    const notice = body("DOC-3")?.querySelector('[data-link-body-status="unavailable"]')
    expect(notice?.textContent).toContain("看不到这份内容")
    expect(row("DOC-3")?.textContent).toContain("DOC-3")
    expect(row("DOC-3")?.textContent).toContain("交付物")
    expect(row("DOC-3")?.textContent).not.toContain("交付提案")
    // No content and no refresh control while unavailable.
    expect(body("DOC-3")?.querySelector("button")).toBeNull()
    getDocumentReferences.mockImplementation(async () => refs("DOC-3", "交付提案", [para("现在能读了")]))
    await click(toggle("DOC-3"))
    await flush()
    await click(toggle("DOC-3"))
    await flush()
    expect(body("DOC-3")?.textContent).toContain("现在能读了")
    expect(row("DOC-3")?.textContent).toContain("交付提案")
  })

  it("surfaces a source-unavailable body with a retry that re-reads the host projection", async () => {
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => refs("DOC-5", "仓库规范", [], "source-unavailable"))
    await renderLinks({ links: LINKS, t, source: withRefs(getDocumentReferences), issueId: "ISS-18" })
    await click(toggle("DOC-5"))
    await flush()
    const alert = body("DOC-5")?.querySelector('[role="alert"][data-link-body-status="source-unavailable"]')
    expect(alert?.textContent).toContain("正文暂时读不出来")
    expect(alert?.textContent).toContain("重试")
    expect(row("DOC-5")?.textContent).toContain("仓库规范")
    expect(row("DOC-5")?.textContent).toContain("决策")
    getDocumentReferences.mockImplementation(async () => refs("DOC-5", "仓库规范", [para("修复后的正文")]))
    await click(alert?.querySelector("button"))
    await flush()
    expect(body("DOC-5")?.textContent).toContain("修复后的正文")
    expect(body("DOC-5")?.querySelector('[data-link-body-status="source-unavailable"]')).toBeNull()
  })

  it("shows an empty-body hint for a readable document with no nodes", async () => {
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => refs("DOC-5", "空白记录", []))
    await renderLinks({ links: LINKS, t, source: withRefs(getDocumentReferences), issueId: "ISS-18" })
    await click(toggle("DOC-5"))
    await flush()
    expect(body("DOC-5")?.querySelector('[data-link-body-status="empty"]')?.textContent).toContain("还没有内容")
    expect(row("DOC-5")?.textContent).toContain("空白记录")
    expect(body("DOC-5")?.querySelector('[data-projection-body="true"]')).toBeNull()
    expect(body("DOC-5")?.querySelector('[role="alert"]')).toBeNull()
  })

  it("keeps the plain id list without an expand control when the source has no references surface", async () => {
    const source = createSampleIssueSource()
    await renderLinks({ links: LINKS, t, source, issueId: "ISS-18" })
    expect(container.querySelectorAll("li")).toHaveLength(2)
    expect(toggle("DOC-5")).toBeNull()
    expect(container.querySelector("[data-link-toggle]")).toBeNull()
    expect(container.textContent).not.toContain("展开正文")
    // Existing write controls are untouched.
    expect(container.querySelector('button[aria-label*="移除"]')).not.toBeNull()
  })

  it("expands different documents independently, each with its own body", async () => {
    const pendingSecond = deferred<DocumentReferencesDto>()
    const getDocumentReferences = vi.fn(async (id: string): Promise<DocumentReferencesDto> => {
      if (id === "DOC-3") return refs("DOC-3", "交付提案", [para("提案的内容")])
      if (id === "DOC-8") return pendingSecond.promise
      return refs(id, "其他文档", [para("其他内容")])
    })
    await renderLinks({
      links: [{ documentId: "DOC-3", role: "deliverable" }, { documentId: "DOC-8", role: "reference" }],
      t, source: withRefs(getDocumentReferences), issueId: "ISS-18",
    })
    await click(toggle("DOC-3"))
    await click(toggle("DOC-8"))
    await flush()
    expect(body("DOC-3")?.textContent).toContain("提案的内容")
    expect(body("DOC-8")?.querySelector('[data-link-body-status="loading"]')).not.toBeNull()
    await act(async () => { pendingSecond.resolve(refs("DOC-8", "实现方案", [para("方案的内容")])) })
    await flush()
    expect(body("DOC-8")?.textContent).toContain("方案的内容")
    expect(row("DOC-8")?.textContent).toContain("实现方案")
    expect(body("DOC-3")?.textContent).toContain("提案的内容")
    expect(body("DOC-3")?.textContent).not.toContain("方案的内容")
    // Collapsing one keeps the other open.
    await click(toggle("DOC-3"))
    await flush()
    expect(body("DOC-3")).toBeNull()
    expect(body("DOC-8")?.textContent).toContain("方案的内容")
  })

  it("ignores a late read after collapse or after the row unmounts", async () => {
    const controlled = controlledRefs()
    await renderLinks({ links: [{ documentId: "DOC-5", role: "decision" }, { documentId: "DOC-8", role: "reference" }], t, source: withRefs(controlled.getDocumentReferences), issueId: "ISS-18" })
    // Settle the title reads made on mount.
    controlled.settle(refs("DOC-5", "规范", [para("第一版")]))
    await flush()
    await click(toggle("DOC-5"))
    const bodyCall = controlled.last("DOC-5")
    await click(toggle("DOC-5"))
    await act(async () => { bodyCall?.d.resolve(refs("DOC-5", "迟到的标题", [para("迟到的正文")])) })
    await flush()
    expect(body("DOC-5")).toBeNull()
    expect(row("DOC-5")?.textContent).toContain("规范")
    expect(row("DOC-5")?.textContent).not.toContain("迟到的标题")
    expect(container.textContent).not.toContain("迟到的正文")
    // Now unmount a row while its read is still pending.
    await click(toggle("DOC-8"))
    const unmountedCall = controlled.last("DOC-8")
    await act(async () => {
      root.render(<IssueLinks links={[{ documentId: "DOC-5", role: "decision" }]} t={t} source={withRefs(controlled.getDocumentReferences)} issueId="ISS-18" />)
    })
    await act(async () => { unmountedCall?.d.resolve(refs("DOC-8", "卸载后的标题", [para("卸载后的正文")])) })
    await flush()
    expect(row("DOC-8")).toBeNull()
    expect(container.textContent).not.toContain("卸载后的标题")
  })

  it("keeps a stale refresh from overwriting a newer read after collapsing and expanding again", async () => {
    const controlled = controlledRefs()
    await renderLinks({ links: LINKS, t, source: withRefs(controlled.getDocumentReferences), issueId: "ISS-18" })
    controlled.settle(refs("DOC-5", "规范", [para("初始正文")]))
    await flush()
    await click(toggle("DOC-5"))
    const first = controlled.last("DOC-5")
    await act(async () => { first?.d.resolve(refs("DOC-5", "规范", [para("初始正文")])) })
    await flush()
    expect(body("DOC-5")?.textContent).toContain("初始正文")
    // Start a refresh; while it is in flight the refresh control is hidden.
    await click(row("DOC-5")?.querySelector("button[data-link-refresh]"))
    const stale = controlled.last("DOC-5")
    expect(stale).not.toBe(first)
    expect(body("DOC-5")?.querySelector('[data-link-body-status="loading"]')).not.toBeNull()
    expect(body("DOC-5")?.querySelector("button[data-link-refresh]")).toBeNull()
    expect(body("DOC-5")?.textContent).not.toContain("初始正文")
    // Collapse and expand again: the stale refresh must not write over the newest read.
    await click(toggle("DOC-5"))
    await click(toggle("DOC-5"))
    const newest = controlled.last("DOC-5")
    expect(newest).not.toBe(stale)
    await act(async () => { newest?.d.resolve(refs("DOC-5", "规范", [para("最新正文")])) })
    await flush()
    expect(body("DOC-5")?.textContent).toContain("最新正文")
    await act(async () => { stale?.d.resolve(refs("DOC-5", "过期标题", [para("过期正文")])) })
    await flush()
    expect(body("DOC-5")?.textContent).toContain("最新正文")
    expect(body("DOC-5")?.textContent).not.toContain("过期正文")
    expect(row("DOC-5")?.textContent).not.toContain("过期标题")
  })
})
