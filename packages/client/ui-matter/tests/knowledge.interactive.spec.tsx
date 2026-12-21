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
  it("renders the sample document tree, expands folders and opens a document body", async () => {
    await renderWorkspace(createSampleIssueSource())
    await click(tabWith("文档"))
    await flush()
    expect(container.textContent).toContain("5 篇文档")
    // Folders auto-expand on first load so every nested doc is visible.
    expect(container.querySelector('[data-doc-id="DOC-3"]')).toBeTruthy()
    expect(container.querySelector('[data-doc-id="DOC-7"]')).toBeTruthy()

    // Collapsing "客户端" hides its nested spec.
    const folderRow = container.querySelector('[data-doc-id="DOC-2"] button[aria-expanded]')
    await click(folderRow)
    expect(container.querySelector('[data-doc-id="DOC-3"]')).toBeNull()
    await click(folderRow)
    expect(container.querySelector('[data-doc-id="DOC-3"]')).toBeTruthy()

    // Open a repo document: metadata shows the repo path and the body projects Markdown.
    await click(container.querySelector('[data-doc-id="DOC-7"] button[aria-pressed]'))
    await flush()
    const viewer = container.querySelector('[data-matter-viewer="document"]')
    expect(viewer?.textContent).toContain("客户端 UI 总规划")
    expect(viewer?.textContent).toContain(".agents/notes/proposed/architecture/2026-12-14-client-ui-master-plan.md")
    expect(viewer?.textContent).toContain("视图只消费契约")
    expect(viewer?.textContent).toContain("数据源")
    // Copy the projected heading/list, not the raw Markdown hashes.
    expect(viewer?.textContent).not.toContain("## 分层")

    await click(viewer?.querySelector('button[aria-label="关闭文档"]'))
    expect(container.querySelector('[data-matter-viewer="document"]')).toBeNull()
  })

  it("creates a Matter folder and document through the dialog and reloads the tree", async () => {
    const created: DocumentDto[] = []
    const tree = (): readonly DocumentTreeNodeDto[] => [{ document: doc("DOC-1", "新目录", "folder"), children: created.filter((entry) => entry.parentId === "DOC-1").map((entry) => ({ document: entry, children: [] })) }]
    const createDocument = vi.fn((request: CreateDocumentRequest) => {
      const next = doc(request.kind === "folder" ? "DOC-1" : `DOC-${created.length + 1}`, request.title, request.kind, {
        parentId: request.parentId, path: request.parentId === undefined ? "/new" : `/${request.parentId}/new`, md: request.md, source: request.source,
      })
      created.push(next)
      return Promise.resolve(next)
    })
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      documentTree: vi.fn(() => Promise.resolve(tree())),
      createDocument,
    }
    await renderWorkspace(source)
    await click(tabWith("文档"))
    await flush()
    expect(source.documentTree).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("新目录")

    // Create a folder from the toolbar.
    await click(container.querySelector('[data-matter-action="create-folder"]'))
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).toBeTruthy()
    await choose(dialog?.querySelector('select[name="doc-kind"]'), "folder")
    await type(dialog?.querySelector('input[name="doc-title"]'), "交付物")
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(createDocument).toHaveBeenCalledWith(expect.objectContaining({ kind: "folder", source: "matter", title: "交付物" }))
    expect(createDocument.mock.calls[0][0]).not.toHaveProperty("md")
    expect(dialog?.isConnected).toBe(false)
    expect(container.textContent).toContain("已创建 交付物")

    // Create a doc under the existing folder.
    await click(container.querySelector('[data-matter-action="create-document"]'))
    dialog = document.querySelector<HTMLElement>('[role="dialog"]')
    await choose(dialog?.querySelector('select[name="doc-parent"]'), "DOC-1")
    await type(dialog?.querySelector('input[name="doc-title"]'), "接口说明")
    await type(dialog?.querySelector('textarea[name="doc-md"]'), "## 概览\n- 列表\n- 详情")
    await click(dialog?.querySelector<HTMLButtonElement>('button[type="submit"]'))
    await flush()
    expect(createDocument).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: "doc", source: "matter", title: "接口说明", parentId: "DOC-1", md: "## 概览\n- 列表\n- 详情",
    }))
    expect(source.documentTree).toHaveBeenCalledTimes(3)

    // The newly created doc can be opened and its body projected from getDocumentForEditor.
    const newDocRow = container.querySelector('[data-doc-id="DOC-2"] button[aria-pressed]')
    await click(newDocRow)
    await flush()
    expect(container.querySelector('[data-matter-viewer="document"]')?.textContent).toContain("接口说明")
  })

  it("validates repository document fields and sends repoId, repoPath and md", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      documentTree: () => Promise.resolve([]),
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
    // Missing repo fields are rejected locally.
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

  it("shows a body error with retry when reading the editor fails", async () => {
    let attempts = 0
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      getDocumentForEditor: vi.fn(async (id: string) => {
        attempts += 1
        if (attempts === 1) throw new Error("body offline")
        return { id, md: "## 恢复后的正文", blocksJson: "[]", contentRev: 1 }
      }),
    }
    await renderWorkspace(source)
    await click(tabWith("文档"))
    await flush()
    await click(container.querySelector('[data-doc-id="DOC-5"] button[aria-pressed]'))
    await flush()
    const viewer = container.querySelector('[data-matter-viewer="document"]')
    expect(viewer?.textContent).toContain("body offline")
    await click(buttonWith("重试"))
    await flush()
    expect(viewer?.textContent).toContain("恢复后的正文")
  })

  it("shows a load failure with retry for the document tree", async () => {
    let attempts = 0
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      documentTree: vi.fn(() => {
        attempts += 1
        if (attempts === 1) return Promise.reject(new Error("docs offline"))
        return Promise.resolve([{ document: doc("DOC-1", "恢复文档"), children: [] }])
      }),
    }
    await renderWorkspace(source)
    await click(tabWith("文档"))
    await flush()
    expect(container.textContent).toContain("docs offline")
    await click(buttonWith("重试"))
    await flush()
    expect(container.textContent).toContain("恢复文档")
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
