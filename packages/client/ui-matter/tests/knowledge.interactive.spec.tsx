// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CreateDocumentRequest, DocumentDto, DocumentTreeNodeDto, MatterIssueSource, ProjectDto } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"
import { WorkspaceView } from "../src/client/views/WorkspaceView.tsx"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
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
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
}

async function type(input: HTMLInputElement | HTMLTextAreaElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  const proto = input instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

async function choose(element: HTMLSelectElement | null | undefined, value: string): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set
    setter?.call(element, value)
    element?.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

function buttonWith(text: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.includes(text))
}

function tabWith(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    .find((button) => button.textContent?.trim() === text)
}

function tabs(): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
}

function project(id: string, key: string, title: string, status = "planned", priority?: string): ProjectDto {
  return {
    id, workspaceId: "default", key, title, status, priority, rev: 1, createdAt: 1765000000000, updatedAt: 1765000000000,
  }
}

function doc(id: string, title: string, kind = "doc", extra: Partial<DocumentDto> = {}): DocumentDto {
  return {
    id, workspaceId: "default", title, kind, source: "matter", path: `/${id}`, visibility: "inherit",
    rev: 1, contentRev: 1, createdAt: 1765000000000, updatedAt: 1765000000000, ...extra,
  }
}

async function renderWorkspace(source: MatterIssueSource): Promise<void> {
  await act(async () => {
    root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
  })
  await flush()
}

describe("WorkspaceView projects section", () => {
  it("lists projects from the source with key, status and priority; empty and failure states render", async () => {
    let mode: "list" | "empty" | "fail" = "list"
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listProjects: vi.fn(() => {
        if (mode === "fail") return Promise.reject(new Error("projects offline"))
        if (mode === "empty") return Promise.resolve([])
        return Promise.resolve([
          project("PRJ-1", "MATTER", "Matter 客户端 v2", "active", "p1"),
          project("PRJ-2", "DOCS", "文档与知识库接入", "planned", "p2"),
        ])
      }),
    }
    await renderWorkspace(source)
    await click(tabWith("项目"))
    await flush()
    expect(source.listProjects).toHaveBeenCalledTimes(1)
    expect(container.querySelector("[data-view-count]")?.textContent).toBe("2")
    const rows = container.querySelectorAll('[data-matter-list="projects"] [data-project-id]')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain("MATTER")
    expect(rows[0].textContent).toContain("Matter 客户端 v2")
    expect(rows[0].textContent).toContain("进行中")
    expect(rows[0].textContent).toContain("高")
    expect(rows[1].textContent).toContain("规划中")

    mode = "empty"
    await click(container.querySelector('button[aria-label="刷新"]'))
    await flush()
    expect(container.textContent).toContain("还没有项目")

    mode = "fail"
    await click(container.querySelector('button[aria-label="刷新"]'))
    await flush()
    expect(container.textContent).toContain("projects offline")
    expect(container.querySelector('[role="alert"]')).toBeTruthy()

    mode = "list"
    await click(buttonWith("重试"))
    await flush()
    expect(container.querySelectorAll('[data-project-id]')).toHaveLength(2)
  })

  it("creates a project from the dialog, validates the key and refreshes the list", async () => {
    const created: ProjectDto[] = []
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listProjects: vi.fn(() => Promise.resolve([...created])),
      createProject: vi.fn((request) => {
        expect(request.title).toBe("发布自动化")
        const next = project("PRJ-1", request.key ?? "PRJ1", request.title, "planned", request.priority)
        created.push(next)
        return Promise.resolve(next)
      }),
    }
    await renderWorkspace(source)
    await click(tabWith("项目"))
    await flush()
    expect(container.textContent).toContain("还没有项目")

    await click(buttonWith("新建项目"))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).toBeTruthy()
    expect(document.activeElement?.getAttribute("name")).toBe("project-title")

    // Empty title is rejected locally without calling the source.
    await click(buttonWith("新建项目") && dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("请输入项目名称")
    expect(source.createProject).not.toHaveBeenCalled()

    await type(dialog?.querySelector<HTMLInputElement>('input[name="project-title"]'), "发布自动化")
    await type(dialog?.querySelector<HTMLInputElement>('input[name="project-key"]'), "bad key")
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("2–16")
    expect(source.createProject).not.toHaveBeenCalled()

    await type(dialog?.querySelector<HTMLInputElement>('input[name="project-key"]'), "RELEASE")
    await click(dialog?.querySelector<HTMLButtonElement>(`button[aria-label="${t("field_priority")}"]`))
    await flush()
    const priorityOption = Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"))
      .find(button => button.textContent?.trim() === t("priority_p1"))
    await click(priorityOption)
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(source.createProject).toHaveBeenCalledWith(expect.objectContaining({
      title: "发布自动化", key: "RELEASE", priority: "p1", requestId: expect.any(String),
    }))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(container.textContent).toContain("已创建项目 发布自动化")
    expect(source.listProjects).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-project-id="PRJ-1"]')?.textContent).toContain("发布自动化")
    expect(container.querySelector('[data-project-id="PRJ-1"]')?.textContent).toContain("RELEASE")
  })

  it("keeps the project dialog open and reports the backend error when create fails", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listProjects: () => Promise.resolve([]),
      createProject: vi.fn(() => Promise.reject(new Error("project/conflict: key MATTER is taken"))),
    }
    await renderWorkspace(source)
    await click(tabWith("项目"))
    await flush()
    await click(buttonWith("新建项目"))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    await type(dialog?.querySelector('input[name="project-title"]'), "重复项目")
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("key MATTER is taken")
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
  })
})

describe("WorkspaceView documents section", () => {
  it("renders the shared document list with view tab, rows and tags", async () => {
    await renderWorkspace(createSampleIssueSource())
    await click(tabWith("文档"))
    await flush()
    const viewTabs = tabs().filter(tab => tab.textContent?.includes("全部"))
    expect(viewTabs.length).toBe(1)
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-doc-row]"))
    expect(rows).toHaveLength(5)
    const repoRow = container.querySelector<HTMLElement>('[data-doc-row="DOC-7"]')
    expect(repoRow?.textContent).toContain("客户端 UI 总规划")
    expect(repoRow?.textContent).toContain("仓库")
    expect(repoRow?.textContent).toContain("提案中")
    expect(container.querySelector('[data-matter-action="create-folder"]')).toBeNull()
  })

  it("creates a document through the dialog and reloads the list", async () => {
    const created: DocumentDto[] = []
    const listDocuments = vi.fn(() => Promise.resolve(created))
    const createDocument = vi.fn((request: CreateDocumentRequest) => {
      const next = doc(`DOC-${created.length + 1}`, request.title, request.kind, {
        parentId: request.parentId, path: `/${request.parentId ?? "root"}/DOC-${created.length + 1}`, md: request.md, source: request.source,
      })
      created.push(next)
      return Promise.resolve(next)
    })
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments, createDocument }
    await renderWorkspace(source)
    await click(tabWith("文档"))
    await flush()
    expect(listDocuments).toHaveBeenCalledTimes(1)

    await click(container.querySelector('[data-matter-action="create-document"]'))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).toBeTruthy()
    expect(dialog?.querySelector('select[name="doc-kind"]')).toBeNull()
    await type(dialog?.querySelector('input[name="doc-title"]'), "接口说明")
    await type(dialog?.querySelector('textarea[name="doc-md"]'), "## 概览\n- 列表\n- 详情")
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(createDocument).toHaveBeenCalledWith(expect.objectContaining({
      kind: "doc", source: "matter", title: "接口说明", md: "## 概览\n- 列表\n- 详情",
    }))
    expect(listDocuments).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[data-doc-row="DOC-1"]')?.textContent).toContain("接口说明")
  })

  it("renders the empty state and validates repository fields", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve([]),
      createDocument: vi.fn((request) => Promise.resolve(doc("DOC-1", request.title, request.kind, { source: request.source, repoId: request.repoId, repoPath: request.repoPath }))),
    }
    await renderWorkspace(source)
    await click(tabWith("文档"))
    await flush()
    expect(container.textContent).toContain("还没有文档")
    await click(container.querySelector('[data-matter-action="create-document"]'))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    await choose(dialog?.querySelector('select[name="doc-source"]'), "repo")
    await type(dialog?.querySelector('input[name="doc-title"]'), "仓库笔记")
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("仓库文档需要填写仓库 ID、仓库路径和 Markdown 正文")
    expect(source.createDocument).not.toHaveBeenCalled()

    await type(dialog?.querySelector('input[name="doc-repo-id"]'), "matter")
    await type(dialog?.querySelector('input[name="doc-repo-path"]'), "notes/guide.md")
    await type(dialog?.querySelector('textarea[name="doc-md"]'), "# Guide\ncontent")
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(source.createDocument).toHaveBeenCalledWith(expect.objectContaining({
      kind: "doc", source: "repo", title: "仓库笔记", repoId: "matter", repoPath: "notes/guide.md", md: "# Guide\ncontent",
    }))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it("keeps only the empty section message for deliverables and members", async () => {
    await renderWorkspace(createSampleIssueSource())
    await click(tabWith("交付物"))
    expect(container.textContent).toContain("交付物页面将在后续阶段接入")
    await click(tabWith("成员"))
    expect(container.textContent).toContain("成员页面将在后续阶段接入")
    expect(tabs().length).toBeGreaterThanOrEqual(5)
  })
})
