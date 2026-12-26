// @vitest-environment jsdom
import { act, type ReactNode } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { projectMarkdownBodyWithLocators } from "@matter/references-controller"
import type {
  DocumentDeliverableDto,
  DocumentReferencesAvailableDto,
  DocumentReferencesDto,
  IncomingReferenceDto,
  IssueLinkedDocumentDto,
  IssueReferencesAvailableDto,
  IssueReferencesDto,
  OutgoingReferenceDto,
  ProjectionNodeDto,
  ProjectionNodeLocatorDto,
} from "@matter/references-controller/types"
import type { DocumentDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator, en as enDictionary } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { DocumentDetailView } from "../src/client/views/DocumentDetailView.tsx"
import { ReferenceLists, locateReference } from "../src/client/views/ReferenceLists.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
const en = createTranslator(enDictionary)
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

async function render(node: ReactNode): Promise<void> {
  await act(async () => { root.render(node) })
  await flush()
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

function heading(text: string): ProjectionNodeDto {
  return { kind: "heading", level: 2, inline: [{ kind: "text", text }] }
}

function outgoing(extra: Partial<OutgoingReferenceDto> = {}): OutgoingReferenceDto {
  return {
    targetKind: "document", targetId: "DOC-9", anchor: "", origin: "docRef", locator: "p1", line: 0, ordinal: 0,
    authorText: "提案甲", snippet: "参见提案甲", status: "ok", targetTitle: "提案甲", ...extra,
  }
}

function incoming(extra: Partial<IncomingReferenceDto> = {}): IncomingReferenceDto {
  return {
    sourceKind: "document", sourceId: "DOC-2", sourceTitle: "会议纪要", origin: "link", anchor: "", locator: "3", line: 3, ordinal: 0,
    authorText: "规格", snippet: "按规格实现", ...extra,
  }
}

function deliverable(extra: Partial<DocumentDeliverableDto> = {}): DocumentDeliverableDto {
  return { issueId: "ISS-7", role: "deliverable", title: "实现反查列表", issueType: "task", issueStatus: "in_progress", ...extra }
}

function linked(extra: Partial<IssueLinkedDocumentDto> = {}): IssueLinkedDocumentDto {
  return { documentId: "DOC-3", role: "deliverable", title: "交付清单", kind: "doc", source: "matter", ...extra }
}

function docDto(extra: Partial<DocumentReferencesAvailableDto> = {}): DocumentReferencesAvailableDto {
  return {
    status: "ok", id: "DOC-1", kind: "doc", source: "matter", title: "规格文档", visibility: "workspace",
    contentStatus: "ok", nodes: [para("规格正文")], nodeLocators: [{ locator: "b1", line: 0 }],
    outgoing: [], incoming: [], deliverables: [], ...extra,
  }
}

function issueDto(extra: Partial<IssueReferencesAvailableDto> = {}): IssueReferencesAvailableDto {
  return {
    status: "ok", id: "ISS-1", title: "实现反查", issueType: "task", issueStatus: "in_progress",
    contentStatus: "ok", nodes: [para("工单正文")], nodeLocators: [{ locator: "b1", line: 0 }],
    outgoing: [], incoming: [], linkedDocuments: [], ...extra,
  }
}

function sampleWith(ports: Partial<MatterIssueSource>): MatterIssueSource {
  return { ...createSampleIssueSource(), ...ports }
}

describe("ReferenceLists grouping and labels", () => {
  it("renders nothing at all when every group is empty", async () => {
    await render(<ReferenceLists dto={docDto()} t={t} />)
    expect(container.innerHTML).toBe("")
    await render(<ReferenceLists dto={issueDto()} t={t} />)
    expect(container.innerHTML).toBe("")

    const getDocumentReferences = vi.fn(async () => docDto())
    const repoDoc: DocumentDto = { id: "DOC-1", workspaceId: "default", title: "规格文档", kind: "doc", source: "repo", repoPath: "docs/spec.md", path: "/DOC-1", visibility: "workspace", rev: 1, contentRev: 1, createdAt: 1, updatedAt: 1, md: "规格正文" }
    const source = sampleWith({
      getDocument: async () => repoDoc,
      listDocuments: async () => [repoDoc],
      getDocumentReferences,
    })
    await render(<DocumentDetailView source={source} t={t} documentId="DOC-1" />)
    expect(container.querySelector('[data-projection-body="true"]')?.textContent).toContain("规格正文")
    expect(container.querySelector("[data-reference-lists]")).toBeNull()
    expect(container.querySelector('[data-references-section]')).toBeNull()
  })

  it("shows only the groups that have rows and labels positions, origins and kinds in Chinese and English", async () => {
    const dto = docDto({
      outgoing: [outgoing()],
      incoming: [incoming()],
      deliverables: [deliverable()],
    })
    await render(<ReferenceLists dto={dto} t={t} />)
    expect(Array.from(container.querySelectorAll("[data-references-section]")).map((node) => node.getAttribute("data-references-section"))).toEqual(["outgoing", "incoming"])
    expect(container.querySelector('[data-references-section="deliverables"]')).toBeNull()
    expect(container.querySelector('[data-reference-entry="deliverable"]')).toBeNull()
    expect(container.querySelector('[data-references-section="linked"]')).toBeNull()
    const out = container.querySelector('[data-reference-entry="outgoing"]')!
    expect(out.textContent).toContain("文档")
    expect(out.textContent).toContain("提案甲")
    expect(out.textContent).toContain("DOC-9")
    expect(out.textContent).toContain("文档引用")
    expect(out.textContent).toContain("参见提案甲")
    expect(out.querySelector("[data-reference-position]")?.textContent).toBe("正文中")
    const inc = container.querySelector('[data-reference-entry="incoming"]')!
    expect(inc.textContent).toContain("会议纪要")
    expect(inc.textContent).toContain("DOC-2")
    expect(inc.textContent).toContain("正文链接")
    expect(inc.querySelector("[data-reference-position]")?.textContent).toBe("第 3 行")
    expect(inc.querySelector("[data-reference-jump]")?.textContent).toBe("按规格实现")
    expect(container.querySelector('[data-reference-entry="deliverable"]')).toBeNull()

    await render(<ReferenceLists dto={dto} t={en} />)
    expect(container.querySelector('[data-reference-entry="outgoing"]')?.textContent).toContain("Document reference")
    expect(container.querySelector('[data-reference-entry="incoming"]')?.textContent).toContain("Line 3")
  })

  it("omits the deliverables group from a document projection and shows the empty state when it is the only group", async () => {
    await render(<ReferenceLists dto={docDto({ deliverables: [deliverable()] })} t={t} />)
    expect(container.innerHTML).toBe("")
    expect(container.querySelector('[data-references-section="deliverables"]')).toBeNull()
    expect(container.querySelector('[data-reference-entry="deliverable"]')).toBeNull()

    const getDocumentReferences = vi.fn(async () => docDto({ deliverables: [deliverable()] }))
    const repoDoc: DocumentDto = { id: "DOC-1", workspaceId: "default", title: "规格文档", kind: "doc", source: "repo", repoPath: "docs/spec.md", path: "/DOC-1", visibility: "workspace", rev: 1, contentRev: 1, createdAt: 1, updatedAt: 1, md: "规格正文" }
    const source = sampleWith({
      getDocument: async () => repoDoc,
      listDocuments: async () => [repoDoc],
      getDocumentReferences,
    })
    await render(<DocumentDetailView source={source} t={t} documentId="DOC-1" />)
    expect(container.querySelector("[data-reference-lists]")).toBeNull()
    expect(container.querySelector('[data-references-section="deliverables"]')).toBeNull()
    expect(container.querySelector('[data-reference-lists-empty="true"]')).toBeTruthy()
  })

  it("shows linked documents on a work item with their role and neutral fallbacks for unknown values", async () => {
    const dto = issueDto({
      outgoing: [outgoing({ targetKind: "issue", origin: "syncedBlock", status: "mystery", targetTitle: undefined, authorText: "", targetId: "ISS-99" })],
      linkedDocuments: [linked(), linked({ documentId: "DOC-4", title: "升级说明", role: "mystery-role", kind: "folder", source: "repo" })],
    })
    await render(<ReferenceLists dto={dto} t={t} />)
    expect(Array.from(container.querySelectorAll("[data-references-section]")).map((node) => node.getAttribute("data-references-section"))).toEqual(["outgoing", "linked"])
    const out = container.querySelector('[data-reference-entry="outgoing"]')!
    expect(out.querySelector("[data-reference-origin-label]")?.textContent).toBe("其他引用")
    expect(out.querySelector("[data-reference-status-label]")?.textContent).toBe("目标暂时不可用")
    expect(out.textContent).not.toContain("syncedBlock")
    expect(out.textContent).not.toContain("mystery")
    expect(out.textContent).not.toContain("文档引用")
    expect(out.querySelector("[data-reference-target-title]")).toBeNull()
    const rows = Array.from(container.querySelectorAll('[data-reference-entry="linked"]'))
    expect(rows[0]?.textContent).toContain("交付物")
    expect(rows[0]?.textContent).toContain("DOC-3")
    expect(rows[1]?.textContent).toContain("升级说明")
    expect(rows[1]?.querySelector("[data-reference-role-label]")?.textContent).toBe("关联")
    expect(rows[1]?.textContent).not.toContain("mystery")
    expect(rows[1]?.textContent).not.toContain("document_link")
    expect(container.textContent).not.toContain("document_link")
  })

  it("never shows a target title or external link when resolution did not succeed", async () => {
    const dto = docDto({
      outgoing: [
        outgoing({ status: "target-deleted", targetTitle: "不应泄露的标题", authorText: "已删文档" }),
        outgoing({ status: "anchor-invalid", targetTitle: "不应泄露的标题2", authorText: "断链文档", locator: "p2" }),
        outgoing({ status: "unavailable", targetTitle: "不应泄露的标题3", authorText: "无权文档", targetId: "DOC-7" }),
        outgoing({ status: "source-unavailable", targetTitle: "不应泄露的标题4", authorText: "正文坏了", targetId: "DOC-8" }),
        outgoing({ targetKind: "url", targetId: "javascript:alert(1)", status: "ok", targetTitle: undefined, authorText: "坏链接" }),
        outgoing({ targetKind: "url", targetId: "https://example.com/doc", status: "ok", targetTitle: undefined, authorText: "外部资料", origin: "link" }),
      ],
    })
    await render(<ReferenceLists dto={dto} t={t} />)
    const rows = Array.from(container.querySelectorAll('[data-reference-entry="outgoing"]'))
    expect(rows).toHaveLength(6)
    expect(rows[0]?.textContent).toContain("目标已删除")
    expect(rows[1]?.textContent).toContain("找不到对应的位置")
    expect(rows[2]?.textContent).toContain("目标暂时不可用")
    expect(rows[3]?.textContent).toContain("目标正文读不出来")
    for (const leaked of ["不应泄露的标题", "不应泄露的标题2", "不应泄露的标题3", "不应泄露的标题4"]) {
      expect(container.textContent).not.toContain(leaked)
    }
    expect(container.querySelectorAll("a[href]")).toHaveLength(1)
    const link = container.querySelector("a[href]")!
    expect(link.getAttribute("href")).toBe("https://example.com/doc")
    expect(link.getAttribute("rel")).toContain("noreferrer")
    expect(rows[4]?.querySelector("a")).toBeNull()
    expect(rows[0]?.querySelector("a")).toBeNull()
    // Visible-only: the list renders exactly the given rows and asks for nothing else.
    expect(rows[2]?.getAttribute("data-reference-target-id")).toBe("DOC-7")
    expect(rows[5]?.textContent).toContain("外部资料")
  })
})

describe("locateReference", () => {
  const starts: readonly ProjectionNodeLocatorDto[] = [
    { locator: "1", line: 1 },
    { locator: "3", line: 3 },
    { locator: "6", line: 6 },
    { locator: "10", line: 10 },
  ]

  it("prefers an exact locator match and rejects mismatched lines or missing positions", () => {
    expect(locateReference({ locator: "6", line: 6 }, 4, starts)).toEqual({ status: "located", index: 2, match: "exact", line: 6 })
    expect(locateReference({ locator: "3", line: 4 }, 4, starts)).toEqual({ status: "located", index: 1, match: "line-range", line: 3 })
    expect(locateReference({ locator: "b7", line: 0 }, 4, [{ locator: "b7", line: 0 }, { locator: "b8", line: 0 }, { locator: "b9", line: 0 }, { locator: "b10", line: 0 }])).toEqual({ status: "located", index: 0, match: "exact", line: 0 })
    expect(locateReference({ locator: "b9", line: 0 }, 4, starts)).toEqual({ status: "unlocated", reason: "not-found" })
    expect(locateReference({ locator: "3", line: 3 }, 4, undefined)).toEqual({ status: "unlocated", reason: "no-positions" })
    expect(locateReference({ locator: "3", line: 3 }, 4, starts.slice(0, 2))).toEqual({ status: "unlocated", reason: "no-positions" })
    expect(locateReference({ locator: "11", line: 12 }, 4, starts)).toEqual({ status: "located", index: 3, match: "line-range", line: 10 })
    // A citation line that starts no projected node still belongs to the node whose range contains it.
    expect(locateReference({ locator: "4", line: 4 }, 4, starts)).toEqual({ status: "located", index: 1, match: "line-range", line: 3 })
    // A line before the first node belongs to no node, and a numeric locator with line 0 never matches by range.
    expect(locateReference({ locator: "2", line: 2 }, 1, [{ locator: "3", line: 3 }])).toEqual({ status: "unlocated", reason: "not-found" })
    expect(locateReference({ locator: "4", line: 0 }, 4, starts)).toEqual({ status: "unlocated", reason: "not-found" })
    expect(locateReference({ locator: "1", line: 1 }, 0, [])).toEqual({ status: "unlocated", reason: "no-positions" })
  })

  it("aligns real Markdown projections so a citation later inside a multi-line node lands on that node", () => {
    const md = [
      "# 标题",            // 1 heading
      "",                  // 2
      "第一段第一行",       // 3 paragraph start
      "第一段第二行，见[规格](matter://doc/DOC-1)", // 4 citation line inside the paragraph
      "",                  // 5
      "- 列表项一",         // 6 list
      "  续行",            // 7 paragraph (projected as its own node)
      "",                  // 9
      "> 引用第一行",       // 9 quote start
      "> 引用第二行，见[工单](matter://issue/ISS-1)", // 10
    ].join("\n")
    const projection = projectMarkdownBodyWithLocators(md)
    expect(projection.contentStatus).toBe("ok")
    expect(projection.nodeLocators).toEqual([
      { locator: "1", line: 1 }, { locator: "3", line: 3 }, { locator: "6", line: 6 },
      { locator: "7", line: 7 }, { locator: "9", line: 9 },
    ])
    expect(locateReference({ locator: "4", line: 4 }, projection.nodes.length, projection.nodeLocators)).toEqual({ status: "located", index: 1, match: "line-range", line: 3 })
    expect(locateReference({ locator: "10", line: 10 }, projection.nodes.length, projection.nodeLocators)).toEqual({ status: "located", index: 4, match: "line-range", line: 9 })
    expect(projection.nodes[1]).toMatchObject({ kind: "paragraph" })
  })
})

describe("incoming citation jump", () => {
  it("requests only the citing family, highlights the exact located node and scrolls it into view", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView")
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => docDto({
      nodes: [heading("纪要"), para("按规格实现")],
      nodeLocators: [{ locator: "h", line: 0 }, { locator: "p", line: 0 }],
    }))
    const getIssueReferences = vi.fn(async (): Promise<IssueReferencesDto> => issueDto())
    await render(<ReferenceLists dto={docDto({ incoming: [incoming({ locator: "p", line: 0 })] })} source={sampleWith({ getDocumentReferences, getIssueReferences })} t={t} />)
    expect(getDocumentReferences).not.toHaveBeenCalled()
    expect(getIssueReferences).not.toHaveBeenCalled()
    expect(container.querySelector("[data-reference-jump-body]")).toBeNull()

    await click(container.querySelector("[data-reference-jump]"))
    expect(getDocumentReferences).toHaveBeenCalledTimes(1)
    expect(getDocumentReferences).toHaveBeenCalledWith("DOC-2")
    expect(getIssueReferences).not.toHaveBeenCalled()
    const hint = container.querySelector("[data-reference-jump-hint]")!
    expect(hint.getAttribute("data-reference-jump-hint")).toBe("exact")
    expect(hint.textContent).toContain("已定位")
    const focused = container.querySelector('[data-projection-focused="true"]')!
    expect(focused.tagName).toBe("P")
    expect(focused.textContent).toBe("按规格实现")
    expect(focused.getAttribute("data-projection-locator")).toBe("p")
    expect(focused.classList.length).toBeGreaterThan(0)
    expect(container.querySelectorAll('[data-projection-focused="true"]')).toHaveLength(1)
    expect(scroll).toHaveBeenCalledWith({ block: "center" })
    const calls = scroll.mock.calls.length
    // Clicking the same snippet again jumps to the same node once more.
    await click(container.querySelector("[data-reference-jump]"))
    expect(getDocumentReferences).toHaveBeenCalledTimes(1)
    expect(scroll.mock.calls.length).toBe(calls + 1)
    expect(container.querySelectorAll('[data-projection-focused="true"]')).toHaveLength(1)
    scroll.mockRestore()
  })

  it("falls back to the node whose line range contains a later-line citation and says so", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView")
    const projection = projectMarkdownBodyWithLocators("# 纪要\n\n第一段第一行\n第一段第二行，见[规格](matter://doc/DOC-1)\n\n尾段")
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => docDto({ nodes: projection.nodes, nodeLocators: projection.nodeLocators }))
    await render(<ReferenceLists dto={issueDto({ incoming: [incoming({ sourceKind: "document", sourceId: "DOC-2", locator: "4", line: 4 })] })} source={sampleWith({ getDocumentReferences })} t={t} />)
    await click(container.querySelector("[data-reference-jump]"))
    expect(getDocumentReferences).toHaveBeenCalledWith("DOC-2")
    const hint = container.querySelector("[data-reference-jump-hint]")!
    expect(hint.getAttribute("data-reference-jump-hint")).toBe("line-range")
    expect(hint.textContent).toBe("引用写在这个从第 3 行开始的正文里")
    const focused = container.querySelector('[data-projection-focused="true"]')!
    expect(focused.tagName).toBe("P")
    expect(focused.textContent).toBe("第一段第一行第一段第二行，见规格")
    expect(container.querySelectorAll('[data-projection-focused="true"]')).toHaveLength(1)
    expect(scroll).toHaveBeenLastCalledWith({ block: "center" })
    scroll.mockRestore()
  })

  it("asks the issue port for an issue source and reports a missing position without guessing a node", async () => {
    const scroll = vi.spyOn(Element.prototype, "scrollIntoView")
    scroll.mockClear()
    const getIssueReferences = vi.fn(async (): Promise<IssueReferencesDto> => issueDto({
      nodes: [para("工单第一行"), para("工单第二行")],
      // Old host: no node positions at all.
    }))
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => docDto())
    await render(<ReferenceLists dto={docDto({ incoming: [incoming({ sourceKind: "issue", sourceId: "ISS-5", sourceTitle: "实现工单", locator: "p2", line: 0 })] })} source={sampleWith({ getIssueReferences, getDocumentReferences })} t={t} />)
    await click(container.querySelector("[data-reference-jump]"))
    expect(getIssueReferences).toHaveBeenCalledWith("ISS-5")
    expect(getDocumentReferences).toHaveBeenCalledTimes(0)
    expect(getIssueReferences).toHaveBeenCalledTimes(1)
    expect(container.querySelector("[data-reference-jump-status]")?.getAttribute("data-reference-jump-status")).toBe("unlocated")
    expect(container.querySelector("[data-reference-jump-hint]")?.getAttribute("data-reference-jump-hint")).toBe("unlocated")
    expect(container.textContent).toContain("定位不到引用所在的节点")
    expect(container.querySelector('[data-projection-focused="true"]')).toBeNull()
    expect(container.querySelector('[data-projection-body="true"]')?.textContent).toContain("工单第一行")
    expect(scroll).not.toHaveBeenCalled()

    // Known positions but no node for the locator: still no focus.
    await render(<ReferenceLists dto={docDto({ incoming: [incoming({ sourceKind: "issue", sourceId: "ISS-6", sourceTitle: "另一个工单", locator: "missing", line: 0 })] })} source={sampleWith({ getIssueReferences: vi.fn(async () => issueDto({ nodes: [para("正文")], nodeLocators: [{ locator: "b1", line: 0 }] })), getDocumentReferences })} t={t} />)
    await click(container.querySelector("[data-reference-jump]"))
    expect(container.querySelector("[data-reference-jump-hint]")?.getAttribute("data-reference-jump-hint")).toBe("unlocated")
    expect(container.querySelector('[data-projection-focused="true"]')).toBeNull()
    expect(scroll).not.toHaveBeenCalled()
    scroll.mockRestore()
  })

  it("handles loading, rejection with retry, and re-reads the citing body on each jump", async () => {
    const first = deferred<DocumentReferencesDto>()
    const second = deferred<DocumentReferencesDto>()
    const getDocumentReferences = vi.fn<() => Promise<DocumentReferencesDto>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    await render(<ReferenceLists dto={docDto({ incoming: [incoming({ locator: "b1", line: 0 })] })} source={sampleWith({ getDocumentReferences })} t={t} />)
    const row = container.querySelector('[data-reference-entry="incoming"]')!
    // The first click on the snippet opens the read.
    await act(async () => { container.querySelector("[data-reference-jump]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(row.querySelector('[data-reference-jump-state="loading"]')?.textContent).toBe("正在读取…")
    // A second click while loading does not start a duplicate read.
    await act(async () => { container.querySelector("[data-reference-jump]")!.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(getDocumentReferences).toHaveBeenCalledTimes(1)
    await act(async () => { first.reject(new Error("offline")) })
    await flush()
    expect(row.querySelector('[data-reference-jump-state="error"]')?.textContent).toContain("读取失败：offline")

    // Retry reads again and this time shows the body.
    await click(row.querySelector("[data-reference-retry]"))
    expect(getDocumentReferences).toHaveBeenCalledTimes(2)
    expect(row.querySelector('[data-reference-jump-state="loading"]')).toBeTruthy()
    await act(async () => { second.resolve(docDto()) })
    await flush()
    expect(row.querySelector('[data-projection-focused="true"]')?.textContent).toBe("规格正文")
    expect(row.querySelector("[data-reference-jump-state]")).toBeNull()

    // Reopening the row reads the citing body again rather than serving the earlier copy.
    await click(row.querySelector("[data-reference-incoming-toggle]"))
    expect(row.querySelector("[data-reference-jump-body]")).toBeNull()
    await click(row.querySelector("[data-reference-incoming-toggle]"))
    expect(getDocumentReferences).toHaveBeenCalledTimes(3)
  })

  it("shows unavailable, unreadable source, empty body and unsupported-source states clearly", async () => {
    let attempt = 0
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => {
      attempt += 1
      if (attempt === 1) return { status: "unavailable" }
      if (attempt === 2) return docDto({ contentStatus: "source-unavailable", nodes: [], nodeLocators: [] })
      if (attempt === 3) return docDto({ nodes: [], nodeLocators: [] })
      return docDto()
    })
    await render(<ReferenceLists dto={docDto({ incoming: [incoming({ locator: "b1", line: 0 })] })} source={sampleWith({ getDocumentReferences })} t={t} />)
    const row = () => container.querySelector('[data-reference-entry="incoming"]')!
    await click(container.querySelector("[data-reference-jump]"))
    expect(row().querySelector('[data-reference-jump-state="unavailable"]')?.textContent).toContain("看不到这份内容")
    await click(row().querySelector("[data-reference-retry]"))
    expect(row().querySelector('[data-reference-jump-state="source-unavailable"]')?.textContent).toContain("正文暂时读不出来")
    await click(row().querySelector("[data-reference-retry]"))
    expect(row().querySelector('[data-reference-jump-state="empty"]')?.textContent).toContain("来源正文目前是空的")
    // An empty body has nothing to jump to; closing and reopening the row reads again.
    await click(row().querySelector("[data-reference-incoming-toggle]"))
    await click(row().querySelector("[data-reference-incoming-toggle]"))
    expect(row().querySelector('[data-projection-focused="true"]')).toBeTruthy()

    // A source without the port, or an unknown source family, says it cannot open it.
    await render(<ReferenceLists dto={docDto({ incoming: [incoming()] })} source={sampleWith({ getDocumentReferences: undefined })} t={t} />)
    await click(container.querySelector("[data-reference-jump]"))
    expect(container.querySelector('[data-reference-jump-state="unsupported"]')?.textContent).toContain("不支持展开这份来源")
    await render(<ReferenceLists dto={docDto({ incoming: [incoming()] })} t={t} />)
    await click(container.querySelector("[data-reference-jump]"))
    expect(container.querySelector('[data-reference-jump-state="unsupported"]')).toBeTruthy()
    await render(<ReferenceLists dto={docDto({ incoming: [incoming({ sourceKind: "mystery" })] })} source={sampleWith({ getDocumentReferences })} t={t} />)
    await click(container.querySelector("[data-reference-jump]"))
    expect(container.querySelector('[data-reference-jump-state="unsupported"]')).toBeTruthy()
  })

  it("collapses and drops a late response, and keeps each incoming row independent", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<DocumentReferencesDto>>>()
    const getDocumentReferences = vi.fn((id: string) => {
      const entry = deferred<DocumentReferencesDto>()
      pending.set(id, entry)
      return entry.promise
    })
    const rows = [incoming({ sourceId: "DOC-2", sourceTitle: "甲纪要" }), incoming({ sourceId: "DOC-3", sourceTitle: "乙纪要" })]
    await render(<ReferenceLists dto={docDto({ incoming: rows })} source={sampleWith({ getDocumentReferences })} t={t} />)
    const toggles = Array.from(container.querySelectorAll("[data-reference-incoming-toggle]"))
    expect(toggles).toHaveLength(2)
    await click(toggles[0])
    expect(container.querySelector("[data-reference-jump-body]")).toBeTruthy()
    // Collapsing while loading invalidates the answer: it must not reopen the row.
    await click(toggles[0])
    expect(container.querySelector("[data-reference-jump-body]")).toBeNull()
    await act(async () => { pending.get("DOC-2")!.resolve(docDto({ id: "DOC-2", nodes: [para("迟到正文")] })) })
    await flush()
    expect(container.querySelector("[data-reference-jump-body]")).toBeNull()
    expect(container.textContent).not.toContain("迟到正文")
    // Opening one row does not open the other.
    await click(toggles[1])
    const open = container.querySelectorAll("[data-reference-jump-body]")
    expect(open).toHaveLength(1)
    expect(open[0]?.textContent).toContain("正在读取…")
    await act(async () => { pending.get("DOC-3")!.resolve(docDto({ id: "DOC-3", nodes: [para("乙纪要正文")] })) })
    await flush()
    expect(container.querySelectorAll("[data-reference-jump-body]")).toHaveLength(1)
    expect(container.querySelector("[data-reference-jump-body]")?.textContent).toContain("乙纪要正文")
  })

  it("drops in-flight reads on unmount and on source change", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<DocumentReferencesDto>>>()
    const getDocumentReferences = vi.fn((id: string) => {
      const entry = deferred<DocumentReferencesDto>()
      pending.set(id, entry)
      return entry.promise
    })
    const first = sampleWith({ getDocumentReferences })
    await render(<ReferenceLists dto={docDto({ incoming: [incoming()] })} source={first} t={t} />)
    await click(container.querySelector("[data-reference-jump]"))
    const second = sampleWith({ getDocumentReferences })
    await render(<ReferenceLists dto={docDto({ incoming: [incoming()] })} source={second} t={t} />)
    expect(container.querySelector("[data-reference-jump-body]")).toBeNull()
    await act(async () => { pending.get("DOC-2")!.resolve(docDto({ nodes: [para("旧源迟到正文")] })) })
    await flush()
    expect(container.textContent).not.toContain("旧源迟到正文")
    await click(container.querySelector("[data-reference-jump]"))
    expect(container.querySelector('[data-reference-jump-state="loading"]')).toBeTruthy()
    act(() => { root.unmount() })
    await act(async () => { pending.get("DOC-2")!.resolve(docDto({ nodes: [para("卸载后正文")] })) })
    await flush()
    expect(container.innerHTML).toBe("")
    // afterEach unmounts again; use a fresh root so the finalizer is harmless.
    root = createRoot(container)
  })
})

describe("document viewer reference area", () => {
  it("shows lists under the projected body, refreshes with a new document, and keeps them when only the body is unreadable", async () => {
    const doc1: DocumentDto = { id: "DOC-1", workspaceId: "default", title: "规格文档", kind: "doc", source: "repo", repoPath: "docs/a.md", path: "/DOC-1", visibility: "workspace", rev: 1, contentRev: 1, createdAt: 1, updatedAt: 1, md: "规格正文" }
    const doc2: DocumentDto = { id: "DOC-2", workspaceId: "default", title: "会议纪要", kind: "doc", source: "repo", repoPath: "docs/b.md", path: "/DOC-2", visibility: "workspace", rev: 1, contentRev: 1, createdAt: 1, updatedAt: 1, md: "会议正文" }
    const getDocumentReferences = vi.fn(async (id: string): Promise<DocumentReferencesDto> => id === "DOC-1"
      ? docDto({ outgoing: [outgoing()], incoming: [incoming()], deliverables: [deliverable()] })
      : docDto({ id: "DOC-2", title: "会议纪要", contentStatus: "source-unavailable", nodes: [], nodeLocators: [], outgoing: [outgoing({ targetKind: "issue", targetId: "ISS-9", targetTitle: "跟随工单", authorText: "工单" })] }))
    const source = sampleWith({
      getDocument: async (id: string) => id === "DOC-1" ? doc1 : doc2,
      listDocuments: async () => [doc1, doc2],
      getDocumentReferences,
    })
    await render(<DocumentDetailView source={source} t={t} documentId="DOC-1" />)
    const viewer = container
    expect(viewer.querySelector('[data-projection-body="true"]')?.textContent).toContain("规格正文")
    const area = viewer.querySelector("[data-reference-lists]")!
    expect(area.querySelector('[data-references-section="outgoing"]')?.textContent).toContain("提案甲")
    expect(area.querySelector('[data-references-section="incoming"]')?.textContent).toContain("会议纪要")
    expect(area.querySelector('[data-references-section="deliverables"]')).toBeNull()
    expect(area.textContent).not.toContain("实现反查列表")
    // The projected body stays before the lists.
    const body = viewer.querySelector('[data-projection-body="true"]')!
    expect(body.compareDocumentPosition(area) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await render(<DocumentDetailView source={source} t={t} documentId="DOC-2" />)
    expect(viewer.querySelector('[role="alert"]')?.textContent).toContain("正文暂时读不出来")
    expect(viewer.textContent).toContain("会议纪要")
    // Even when only the body could not be read, the relations the host sent still appear.
    expect(viewer.querySelector('[data-reference-lists]')?.textContent).toContain("跟随工单")
    expect(viewer.querySelector('[data-references-section="deliverables"]')).toBeNull()
  })
})
