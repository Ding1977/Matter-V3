// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DocumentReferencesDto, IssueReferencesAvailableDto, IssueReferencesDto, ProjectionNodeDto } from "@matter/references-controller/types"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { IssueReferencesBlock } from "../src/client/detail/IssueReferencesBlock.tsx"
import { installDomShims } from "./dom-env.ts"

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
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function para(text: string): ProjectionNodeDto {
  return { kind: "paragraph", inline: [{ kind: "text", text }] }
}

function issueRefs(extra: Partial<IssueReferencesAvailableDto> = {}): IssueReferencesDto {
  return {
    status: "ok", id: "ISS-1", title: "实现反查", issueType: "task", issueStatus: "in_progress",
    contentStatus: "ok", nodes: [para("工单正文")], nodeLocators: [{ locator: "b1", line: 0 }],
    outgoing: [{
      targetKind: "document", targetId: "DOC-9", anchor: "", origin: "docRef", locator: "b1", line: 0, ordinal: 0,
      authorText: "设计稿", snippet: "见设计稿", status: "ok", targetTitle: "设计稿",
    }],
    incoming: [{
      sourceKind: "document", sourceId: "DOC-3", sourceTitle: "交付清单", origin: "link", anchor: "", locator: "5", line: 5, ordinal: 0,
      authorText: "实现反查", snippet: "按工单实现反查列表",
    }],
    linkedDocuments: [{ documentId: "DOC-3", role: "deliverable", title: "交付清单", kind: "doc", source: "matter" }],
    ...extra,
  }
}

function withIssueRefs(ports: Partial<MatterIssueSource>): MatterIssueSource {
  return { ...createSampleIssueSource(), ...ports }
}

async function renderDetail(source: MatterIssueSource, issueId = "ISS-18"): Promise<void> {
  await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId={issueId} />) })
  await flush()
  await flush()
}

function blockIds(): (string | null)[] {
  return Array.from(container.querySelectorAll("[data-detail-block]")).map((node) => node.getAttribute("data-detail-block"))
}

function referencesBlock(): HTMLElement | null {
  return container.querySelector<HTMLElement>('[data-detail-block="references"]')
}

describe("IssueReferencesBlock in the detail page", () => {
  it("is offered only when the source serves issue references and sits at the end of the page", async () => {
    const getIssueReferences = vi.fn(async () => issueRefs())
    await renderDetail(withIssueRefs({ getIssueReferences }))
    expect(blockIds()).toEqual(["properties", "body", "sessions", "review", "activity", "timeline", "references"])
    const block = referencesBlock()!
    expect(block.querySelector('[data-detail-block-toggle="references"]')?.textContent).toContain(t("detailTabReferences"))
    expect(getIssueReferences).toHaveBeenCalledWith("ISS-18")
    expect(block.querySelector('[data-issue-references-block="ready"]')).toBeTruthy()
    // The body stays owned by the body block above; the references block only lists relations.
    expect(block.querySelector('[data-projection-body="true"]')).toBeNull()
    expect(block.textContent).not.toContain("工单正文")
    // The body block is still present above the terminal references block.
    expect(blockIds()).toEqual(["properties", "body", "sessions", "review", "activity", "timeline", "references"])
    expect(block.querySelector("[data-reference-lists]")).toBeTruthy()
    // Outgoing citations, incoming citations and linked documents are listed as separate groups, not drawn as a graph.
    expect(Array.from(block.querySelectorAll("[data-references-section]")).map((node) => node.getAttribute("data-references-section"))).toEqual(["outgoing", "incoming", "linked"])
    expect(block.querySelector('[data-reference-entry="outgoing"]')?.textContent).toContain("设计稿")
    expect(block.querySelector('[data-reference-entry="incoming"]')?.textContent).toContain("交付清单")
    const linked = block.querySelector('[data-reference-entry="linked"]')!
    expect(linked.textContent).toContain("交付清单")
    expect(linked.textContent).toContain("DOC-3")
    expect(linked.textContent).toContain("交付物")
    expect(linked.textContent).toContain("文档关联")
    // Body links and document links stay distinguishable: only the linked row carries the relation tag.
    expect(block.querySelector('[data-reference-entry="incoming"]')?.getAttribute("data-reference-relation")).toBeNull()
    expect(block.querySelectorAll('[data-reference-relation="document-link"]')).toHaveLength(1)
    expect(block.querySelector("svg[data-graph], canvas, [data-reference-graph]")).toBeNull()
  })

  it("keeps the previous block order when the source has no issue references port", async () => {
    await renderDetail(createSampleIssueSource())
    expect(blockIds()).toEqual(["properties", "body", "sessions", "review", "activity", "timeline"])
    expect(referencesBlock()).toBeNull()
  })

  it("collapses the references block from its head toggle without unmounting the content", async () => {
    const getIssueReferences = vi.fn(async () => issueRefs())
    await renderDetail(withIssueRefs({ getIssueReferences }))
    const block = referencesBlock()!
    const toggle = block.querySelector<HTMLButtonElement>('[data-detail-block-toggle="references"]')
    const content = block.querySelector<HTMLElement>('[data-detail-block-content="references"]')
    expect(toggle?.getAttribute("aria-expanded")).toBe("true")
    expect(toggle?.getAttribute("aria-label")).toBe(t("detailBlockCollapse", { block: t("detailTabReferences") }))
    expect(content?.hidden).toBe(false)
    await click(toggle)
    expect(toggle?.getAttribute("aria-expanded")).toBe("false")
    expect(toggle?.getAttribute("aria-label")).toBe(t("detailBlockExpand", { block: t("detailTabReferences") }))
    expect(content?.hidden).toBe(true)
    expect(block.querySelector('[data-issue-references-block="ready"]')).toBeTruthy()
    await click(toggle)
    expect(content?.hidden).toBe(false)
  })

  it("distinguishes proposals, specs and deliverables that cite the work item by origin and role", async () => {
    const getIssueReferences = vi.fn(async () => issueRefs({
      outgoing: [],
      linkedDocuments: [
        { documentId: "DOC-10", role: "proposal", title: "方案提案", kind: "doc", source: "matter" },
        { documentId: "DOC-11", role: "spec", title: "接口规范", kind: "doc", source: "repo" },
        { documentId: "DOC-12", role: "deliverable", title: "发布清单", kind: "folder", source: "matter" },
      ],
      incoming: [
        { sourceKind: "document", sourceId: "DOC-10", sourceTitle: "方案提案", origin: "docRef", anchor: "", locator: "proposal", line: 0, ordinal: 0, authorText: "实现反查", snippet: "实现反查的提案" },
        { sourceKind: "issue", sourceId: "ISS-30", sourceTitle: "修复定位", origin: "issueRef", anchor: "", locator: "b2", line: 0, ordinal: 0, authorText: "实现反查", snippet: "工单里引用它" },
      ],
    }))
    await renderDetail(withIssueRefs({ getIssueReferences }))
    const block = referencesBlock()!
    const linked = Array.from(block.querySelectorAll('[data-reference-entry="linked"]')).map((node) => node.textContent ?? "")
    expect(linked[0]).toContain("方案提案")
    expect(linked[0]).toContain("提案")
    expect(linked[1]).toContain("接口规范")
    expect(linked[1]).toContain("规格")
    expect(linked[2]).toContain("发布清单")
    expect(linked[2]).toContain("交付物")
    expect(linked[2]).toContain("文件夹")
    const inc = Array.from(block.querySelectorAll('[data-reference-entry="incoming"]')).map((node) => node.textContent ?? "")
    expect(inc[0]).toContain("文档引用")
    expect(inc[0]).toContain("正文中")
    expect(inc[1]).toContain("工单引用")
    expect(inc[1]).toContain("修复定位")
    expect(inc[1]).toContain("ISS-30")
  })

  it("shows loading, an error with retry, unavailable, unreadable body and empty relations without inventing rows", async () => {
    const first = deferred<IssueReferencesDto>()
    const second = deferred<IssueReferencesDto>()
    const getIssueReferences = vi.fn<() => Promise<IssueReferencesDto>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    await act(async () => { root.render(<IssueReferencesBlock source={withIssueRefs({ getIssueReferences })} issueId="ISS-18" t={t} />) })
    expect(container.querySelector('[data-issue-references-block="loading"]')?.textContent).toBe("正在读取…")
    await act(async () => { first.reject(new Error("offline")) })
    await flush()
    expect(container.querySelector('[data-issue-references-block="error"]')?.textContent).toContain("读取失败：offline")
    expect(container.querySelector("[data-reference-lists]")).toBeNull()
    await click(container.querySelector("[data-issue-references-retry]"))
    expect(getIssueReferences).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-issue-references-block="loading"]')).toBeTruthy()
    await act(async () => { second.resolve({ status: "unavailable" }) })
    await flush()
    expect(container.querySelector('[data-issue-references-block="unavailable"]')?.textContent).toContain("看不到这份内容")
    expect(container.querySelector("[data-reference-lists]")).toBeNull()
    expect(container.querySelector('[data-projection-body="true"]')).toBeNull()

    const unreadable = vi.fn(async (): Promise<IssueReferencesDto> => issueRefs({
      contentStatus: "source-unavailable", nodes: [], nodeLocators: [],
      outgoing: [], linkedDocuments: [],
    }))
    await act(async () => { root.render(<IssueReferencesBlock source={withIssueRefs({ getIssueReferences: unreadable })} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelector('[data-issue-references-content="source-unavailable"]')?.textContent).toContain("正文暂时读不出来")
    expect(container.querySelector("[data-reference-lists]")?.textContent).toContain("交付清单")
    expect(container.querySelector('[data-projection-body="true"]')).toBeNull()

    const empty = vi.fn(async (): Promise<IssueReferencesDto> => issueRefs({ outgoing: [], incoming: [], linkedDocuments: [] }))
    await act(async () => { root.render(<IssueReferencesBlock source={withIssueRefs({ getIssueReferences: empty })} issueId="ISS-18" t={t} />) })
    await flush()
    expect(container.querySelector("[data-reference-lists]")).toBeNull()
    expect(container.querySelector("[data-references-section]")).toBeNull()
    expect(container.querySelector("[data-reference-lists-empty]")?.textContent).toBe("暂无")
  })

  it("re-reads when the work item switches, ignores late answers, and clears on unmount", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<IssueReferencesDto>>>()
    const getIssueReferences = vi.fn((id: string) => {
      const entry = deferred<IssueReferencesDto>()
      pending.set(id, entry)
      return entry.promise
    })
    const source = withIssueRefs({ getIssueReferences })
    await act(async () => { root.render(<IssueReferencesBlock source={source} issueId="ISS-18" t={t} />) })
    expect(getIssueReferences).toHaveBeenLastCalledWith("ISS-18")
    await act(async () => { root.render(<IssueReferencesBlock source={source} issueId="ISS-20" t={t} />) })
    expect(getIssueReferences).toHaveBeenLastCalledWith("ISS-20")
    // The answer for the previous work item arrives late and must not appear.
    await act(async () => { pending.get("ISS-18")!.resolve(issueRefs({ id: "ISS-18", nodes: [para("旧工单正文")], outgoing: [], incoming: [], linkedDocuments: [] })) })
    await flush()
    expect(container.textContent).not.toContain("旧工单正文")
    expect(container.querySelector('[data-issue-references-block="loading"]')).toBeTruthy()
    await act(async () => { pending.get("ISS-20")!.resolve(issueRefs({ id: "ISS-20", outgoing: [], incoming: [], linkedDocuments: [{ documentId: "DOC-20", role: "spec", title: "新工单的规范", kind: "doc", source: "matter" }] })) })
    await flush()
    expect(container.textContent).toContain("新工单的规范")
    expect(container.textContent).not.toContain("设计稿")
    expect(container.textContent).not.toContain("交付清单")
    expect(container.querySelector('[data-reference-lists]')?.getAttribute("data-reference-for")).toBe("ISS-20")
    const inFlight = deferred<IssueReferencesDto>()
    getIssueReferences.mockReturnValueOnce(inFlight.promise)
    await act(async () => { root.render(<IssueReferencesBlock source={source} issueId="ISS-21" t={t} />) })
    act(() => { root.unmount() })
    await act(async () => { inFlight.resolve(issueRefs({ id: "ISS-21", nodes: [para("卸载后正文")] })) })
    await flush()
    expect(container.innerHTML).toBe("")
    root = createRoot(container)
  })

  it("jumps from a citing document's incoming row to the located node inside the detail page", async () => {
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => ({
      status: "ok", id: "DOC-3", kind: "doc", source: "matter", title: "交付清单", visibility: "workspace",
      contentStatus: "ok",
      nodes: [para("清单开头"), { kind: "heading", level: 2, inline: [{ kind: "text", text: "交付项" }] }, para("交付项正文")],
      nodeLocators: [{ locator: "10", line: 10 }, { locator: "14", line: 14 }, { locator: "16", line: 16 }],
      outgoing: [], incoming: [], deliverables: [],
    }))
    // The host reports the citation on line 15, a continuation line inside the heading node that starts on line 14.
    const base = issueRefs()
    if (base.status !== "ok") throw new Error("fixture must be available")
    const citing: IssueReferencesDto = { ...base, incoming: [{ ...base.incoming[0]!, locator: "15", line: 15 }] }
    const source = withIssueRefs({ getIssueReferences: vi.fn(async () => citing), getDocumentReferences })
    await renderDetail(source)
    const block = referencesBlock()!
    await click(block.querySelector("[data-reference-jump]"))
    await flush()
    expect(getDocumentReferences).toHaveBeenCalledWith("DOC-3")
    const focused = block.querySelector('[data-projection-focused="true"]')
    expect(focused?.tagName).toBe("H2")
    expect(focused?.textContent).toBe("交付项")
    expect(focused?.getAttribute("data-projection-line")).toBe("14")
    expect(block.querySelector('[data-reference-jump-hint="line-range"]')?.textContent).toBe("引用写在这个从第 14 行开始的正文里")
  })
})
