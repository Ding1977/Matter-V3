// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DocumentReferencesDto, IssueReferencesDto, ProjectionNodeDto } from "@matter/references-controller/types"
import type { DocumentDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { DocumentBodyBlock } from "../src/client/detail/DocumentBodyBlock.tsx"
import { IssueReferenceBody } from "../src/client/views/IssueReferenceBody.tsx"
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
})

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

function buttonWith(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes(text))
}

function doc(id: string, title: string, kind = "doc", extra: Partial<DocumentDto> = {}): DocumentDto {
  return {
    id, workspaceId: "default", title, kind, source: "matter", path: `/${id}`, visibility: "workspace",
    rev: 1, contentRev: 1, createdAt: 1765000000000, updatedAt: 1765000000000, ...extra,
  }
}

const REPO_DOC = doc("DOC-1", "规格文档", "doc", { source: "repo", repoPath: "docs/spec.md", md: "old markdown" })

function documentRefs(nodes: readonly ProjectionNodeDto[], contentStatus = "ok"): DocumentReferencesDto {
  return {
    status: "ok", id: "DOC-1", kind: "doc", source: "matter", title: "规格文档", visibility: "workspace",
    contentStatus, nodes, outgoing: [], incoming: [], deliverables: [],
  }
}

function issueRefs(nodes: readonly ProjectionNodeDto[], contentStatus = "ok"): IssueReferencesDto {
  return {
    status: "ok", id: "ISS-1", title: "测试工单", issueType: "task", issueStatus: "todo",
    contentStatus, nodes, outgoing: [], incoming: [], linkedDocuments: [],
  }
}

describe("DocumentBodyBlock repository projection", () => {
  it("renders the host projection for a repository document when the source offers it", async () => {
    const getDocumentReferences = vi.fn(async () => documentRefs([
      { kind: "heading", level: 2, inline: [{ kind: "text", text: "概览" }] },
      { kind: "paragraph", inline: [{ kind: "text", text: "引用：", marks: ["bold"] }, { kind: "link", href: "https://example.com", text: "外部资料" }] },
      { kind: "unsupported", blockType: "fileRef", text: "ASSET-1" },
    ]))
    const source: MatterIssueSource = { ...createSampleIssueSource(), getDocumentReferences }
    await act(async () => { root.render(<DocumentBodyBlock source={source} document={REPO_DOC} t={t} onDocumentUpdated={() => undefined} />) })
    await flush()
    expect(getDocumentReferences).toHaveBeenCalledWith("DOC-1")
    const body = container.querySelector('[data-projection-body="true"]')!
    expect(body.textContent).toContain("概览")
    expect(body.textContent).toContain("引用：")
    expect(body.textContent).toContain("外部资料")
    expect(body.textContent).toContain("fileRef")
    expect(body.textContent).toContain("ASSET-1")
    expect(container.textContent).not.toContain("old markdown")
    expect(container.querySelector('[data-doc-body-source="repo"]')?.textContent).toContain("只读")
  })

  it("falls back to the cached Markdown projection when the source has no references surface", async () => {
    const source: MatterIssueSource = { ...createSampleIssueSource() }
    delete source.getDocumentReferences
    const docWithMd = doc("DOC-1", "规格文档", "doc", { source: "repo", repoPath: "docs/spec.md", md: "## 标题\n普通正文" })
    await act(async () => { root.render(<DocumentBodyBlock source={source} document={docWithMd} t={t} onDocumentUpdated={() => undefined} />) })
    await flush()
    expect(container.querySelector('[data-projection-body="true"]')).toBeNull()
    expect(container.textContent).toContain("普通正文")
  })

  it("shows an unavailable notice without leaking cached Markdown", async () => {
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => ({ status: "unavailable" }))
    const source: MatterIssueSource = { ...createSampleIssueSource(), getDocumentReferences }
    await act(async () => { root.render(<DocumentBodyBlock source={source} document={REPO_DOC} t={t} onDocumentUpdated={() => undefined} />) })
    await flush()
    expect(container.querySelector('[data-projection-body="true"]')).toBeNull()
    expect(container.querySelector("[data-doc-body-unavailable]")?.textContent).toBe(t("projectionUnavailable"))
    expect(container.textContent).not.toContain("old markdown")
  })

  it("shows a source-unavailable notice with retry and recovers on a later read", async () => {
    let attempt = 0
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => {
      attempt += 1
      return attempt === 1 ? documentRefs([], "source-unavailable") : documentRefs([{ kind: "paragraph", inline: [{ kind: "text", text: "恢复后的正文" }] }])
    })
    const source: MatterIssueSource = { ...createSampleIssueSource(), getDocumentReferences }
    await act(async () => { root.render(<DocumentBodyBlock source={source} document={REPO_DOC} t={t} onDocumentUpdated={() => undefined} />) })
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("正文暂时读不出来")
    await click(buttonWith("重试"))
    await flush()
    expect(getDocumentReferences).toHaveBeenCalledTimes(2)
    expect(container.textContent).toContain("恢复后的正文")
  })

  it("shows a load failure with retry when the projection request rejects", async () => {
    let attempt = 0
    const getDocumentReferences = vi.fn(async (): Promise<DocumentReferencesDto> => {
      attempt += 1
      if (attempt === 1) throw new Error("projection offline")
      return documentRefs([{ kind: "paragraph", inline: [{ kind: "text", text: "重试成功" }] }])
    })
    const source: MatterIssueSource = { ...createSampleIssueSource(), getDocumentReferences }
    await act(async () => { root.render(<DocumentBodyBlock source={source} document={REPO_DOC} t={t} onDocumentUpdated={() => undefined} />) })
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("projection offline")
    await click(buttonWith("重试"))
    await flush()
    expect(container.textContent).toContain("重试成功")
  })

  it("ignores a late projection response after switching the document", async () => {
    let resolveFirst: ((value: DocumentReferencesDto) => void) | undefined
    const getDocumentReferences = vi.fn((id: string): Promise<DocumentReferencesDto> => {
      if (id === "DOC-1" && resolveFirst === undefined) {
        return new Promise((resolve) => { resolveFirst = resolve })
      }
      if (id === "DOC-1") return Promise.resolve(documentRefs([{ kind: "paragraph", inline: [{ kind: "text", text: "第二篇已读" }] }]))
      return Promise.resolve({ ...documentRefs([{ kind: "paragraph", inline: [{ kind: "text", text: "DOC-2 正文" }] }]), id: "DOC-2", title: "第二篇" })
    })
    const doc1 = doc("DOC-1", "第一篇", "doc", { source: "repo", repoPath: "docs/a.md", md: "a" })
    const doc2 = doc("DOC-2", "第二篇", "doc", { source: "repo", repoPath: "docs/b.md", md: "b" })
    const source: MatterIssueSource = { ...createSampleIssueSource(), getDocumentReferences }
    await act(async () => { root.render(<DocumentBodyBlock source={source} document={doc1} t={t} onDocumentUpdated={() => undefined} />) })
    await flush()
    await act(async () => { root.render(<DocumentBodyBlock source={source} document={doc2} t={t} onDocumentUpdated={() => undefined} />) })
    await flush()
    expect(container.querySelector('[data-projection-body="true"]')?.textContent).toContain("DOC-2 正文")
    await act(async () => { resolveFirst?.(documentRefs([{ kind: "paragraph", inline: [{ kind: "text", text: "迟到的 DOC-1 正文" }] }])) })
    await flush()
    expect(container.textContent).toContain("DOC-2 正文")
    expect(container.textContent).not.toContain("迟到的 DOC-1 正文")
  })

  it("shows the document empty hint when the projection is ok but carries no nodes", async () => {
    const getDocumentReferences = vi.fn(async () => documentRefs([]))
    const source: MatterIssueSource = { ...createSampleIssueSource(), getDocumentReferences }
    await act(async () => { root.render(<DocumentBodyBlock source={source} document={REPO_DOC} t={t} onDocumentUpdated={() => undefined} />) })
    await flush()
    expect(container.textContent).toContain(t("docEmptyBody"))
    expect(container.querySelector('[data-projection-body="true"]')).toBeNull()
  })
})

describe("IssueReferenceBody", () => {
  const nodes: readonly ProjectionNodeDto[] = [{ kind: "paragraph", inline: [{ kind: "text", text: "宿主投影正文" }] }]

  it("falls back to plain Markdown when the source has no getIssueReferences", async () => {
    const source: MatterIssueSource = { ...createSampleIssueSource() }
    delete source.getIssueReferences
    await act(async () => { root.render(<IssueReferenceBody source={source} issueId="ISS-18" md={"## 标题\n普通正文"} t={t} />) })
    await flush()
    expect(container.textContent).toContain("标题")
    expect(container.textContent).toContain("普通正文")
  })

  it("renders the host projection when available", async () => {
    const getIssueReferences = vi.fn(async () => issueRefs(nodes))
    const source: MatterIssueSource = { ...createSampleIssueSource(), getIssueReferences }
    await act(async () => { root.render(<IssueReferenceBody source={source} issueId="ISS-1" md="旧正文" t={t} />) })
    await flush()
    expect(getIssueReferences).toHaveBeenCalledWith("ISS-1")
    expect(container.textContent).toContain("宿主投影正文")
    expect(container.textContent).not.toContain("旧正文")
  })

  it("shows unavailable and source-unavailable explicitly", async () => {
    const unavailable: MatterIssueSource = { ...createSampleIssueSource(), getIssueReferences: async () => ({ status: "unavailable" }) }
    await act(async () => { root.render(<IssueReferenceBody source={unavailable} issueId="ISS-1" md="旧正文" t={t} />) })
    await flush()
    expect(container.querySelector('[data-issue-references-status="unavailable"]')?.textContent).toBe("看不到这份内容，可能不存在，也可能没有权限")
    expect(container.textContent).not.toContain("旧正文")
    const broken: MatterIssueSource = { ...createSampleIssueSource(), getIssueReferences: async () => issueRefs([], "source-unavailable") }
    await act(async () => { root.render(<IssueReferenceBody source={broken} issueId="ISS-1" md="旧正文" t={t} />) })
    await flush()
    expect(container.querySelector('[data-projection-status="source-unavailable"]')).not.toBeNull()
    expect(container.textContent).not.toContain("旧正文")
  })

  it("shows a load failure with retry when the request rejects", async () => {
    let attempt = 0
    const getIssueReferences = vi.fn(async (): Promise<IssueReferencesDto> => {
      attempt += 1
      if (attempt === 1) throw new Error("issue projection offline")
      return issueRefs(nodes)
    })
    const source: MatterIssueSource = { ...createSampleIssueSource(), getIssueReferences }
    await act(async () => { root.render(<IssueReferenceBody source={source} issueId="ISS-1" md="旧正文" t={t} />) })
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("issue projection offline")
    await click(buttonWith("重试"))
    await flush()
    expect(container.textContent).toContain("宿主投影正文")
  })
})
