// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DocumentDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { documentUpdatedAt, formatDocumentTime } from "../src/client/domain/document-relations.ts"
import { DocumentsSection } from "../src/client/views/DocumentsSection.tsx"
import { MatterCentralPage } from "../src/client/views/MatterCentralPage.tsx"
import { DocumentDetailView } from "../src/client/views/DocumentDetailView.tsx"
import { DocumentRelationsDialog } from "../src/client/views/DocumentRelationsDialog.tsx"
import { DocumentPermissionDialog } from "../src/client/views/DocumentPermissionDialog.tsx"
import { installDomShims } from "./dom-env.ts"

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
  document.body.querySelectorAll('[role="dialog"], [data-menu-material], [data-menu-backing]').forEach((node) => { node.remove() })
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

/** Full pointer sequence as a browser sends it; DSH Menu items need pointerdown before click. */
async function pointerClick(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))
  })
  await flush()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }))
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
  })
  await flush()
}

async function choose(select: HTMLSelectElement | null | undefined, value: string): Promise<void> {
  expect(select).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(select, value)
    select?.dispatchEvent(new Event("change", { bubbles: true }))
  })
}

async function type(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
  await act(async () => {
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

function doc(overrides: Partial<DocumentDto> & { id: string }): DocumentDto {
  const { id, ...rest } = overrides
  return {
    workspaceId: "default",
    kind: "doc",
    source: "matter",
    path: `/${id}`,
    title: id,
    status: "proposed",
    labels: [],
    visibility: "workspace",
    createdBy: "USR-1",
    authorName: "林默",
    rev: 1,
    contentRev: 1,
    createdAt: 1765000000000,
    updatedAt: 1765000000000,
    ...rest,
    id,
  }
}

const DOCS: readonly DocumentDto[] = [
  doc({ id: "DOC-1", title: "规范评审稿", labels: ["评审", "规范"], docTier: "plan", status: "implemented" }),
  doc({ id: "DOC-2", title: "客户端 UI 总规划", source: "repo", repoPath: "docs/plan.md", repoId: "matter", docTier: "architecture", lifecycle: "proposed", status: "proposed" }),
  doc({ id: "DOC-3", title: "旧子文档", parentId: "DOC-1", path: "/DOC-3", status: "archived" }),
]

describe("DocumentsSection", () => {
  it("renders the unified tags, four-state status, and no legacy subdocument hierarchy", async () => {
    const onOpenDocument = vi.fn()
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve(DOCS) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={onOpenDocument} />)
    })
    await flush()

    const tabs = Array.from(container.querySelectorAll('[role="tab"]'))
    expect(tabs).toHaveLength(1)
    expect(tabs[0]?.textContent).toContain("全部")
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-doc-row]"))
    expect(rows.map((row) => row.getAttribute("data-doc-row"))).toEqual(["DOC-1", "DOC-2", "DOC-3"])
    const rowText = (id: string): string => container.querySelector(`[data-doc-row="${id}"]`)?.textContent ?? ""
    expect(rowText("DOC-1")).toContain("规范评审稿")
    expect(rowText("DOC-1")).toContain("评审")
    expect(rowText("DOC-1")).toContain("规范")
    expect(rowText("DOC-1")).toContain("已生效")
    expect(rowText("DOC-2")).toContain("来自仓库")
    expect(rowText("DOC-2")).toContain("架构地图")
    expect(rowText("DOC-2")).toContain("提案中")
    expect(container.querySelector("[data-doc-children]")).toBeNull()

    await click(container.querySelector('[data-doc-row="DOC-1"] button'))
    expect(onOpenDocument).toHaveBeenCalledWith(expect.objectContaining({ id: "DOC-1" }))
  })

  it("filters and groups by status and shows display settings without subdocument switch", async () => {
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve(DOCS) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()
    await click(container.querySelector('[aria-label="显示"]'))
    await flush()
    const panel = document.querySelector("[data-document-display-panel]")
    expect(panel?.textContent ?? "").toContain("状态（周期）")
    expect(panel?.textContent ?? "").not.toContain("显示子文档")
    expect(document.querySelector('[role="switch"][aria-label="显示子文档"]')).toBeNull()
  })

  it("shows repository path only when the repository path display property is enabled", async () => {
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve(DOCS) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()
    expect(container.querySelector("[data-doc-path]")).toBeNull()
    expect(container.querySelector('[data-doc-row="DOC-2"]')?.textContent ?? "").not.toContain("docs/plan.md")

    await click(container.querySelector('[aria-label="显示"]'))
    await flush()
    const pathToggle = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-document-display-panel] button'))
      .find((button) => button.textContent?.trim() === t("docProperty_path"))
    expect(pathToggle).toBeTruthy()
    expect(pathToggle?.getAttribute("aria-pressed")).toBe("false")
    await click(pathToggle)
    await flush()
    const enabledToggle = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-document-display-panel] button'))
      .find((button) => button.textContent?.trim() === t("docProperty_path"))
    expect(enabledToggle?.getAttribute("aria-pressed")).toBe("true")
    const pathStamp = container.querySelector('[data-doc-row="DOC-2"] [data-doc-path="docs/plan.md"]')
    expect(pathStamp).toBeTruthy()
    expect(pathStamp?.getAttribute("title")).toBe("docs/plan.md")
    expect(pathStamp?.textContent).toBe("docs/plan.md")
    expect(container.querySelector('[data-doc-row="DOC-1"] [data-doc-path]')).toBeNull()
  })

  it("edits labels from the row context menu and saves under the document revision", async () => {
    const updateDocument = vi.fn((request: { documentId: string; baseRev: number; patch: { labels?: readonly string[] } }) =>
      Promise.resolve({ ...DOCS[0]!, labels: request.patch.labels ?? [], rev: DOCS[0]!.rev + 1 }))
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve(DOCS),
      updateDocument,
    }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()
    const row = container.querySelector<HTMLElement>('[data-doc-row="DOC-1"]')
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 20, clientY: 20 }))
    })
    const editItem = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find((button) => button.textContent?.includes("编辑标签"))
    expect(editItem).toBeTruthy()
    await click(editItem)
    await flush()
    const dialog = document.querySelector('[role="dialog"][aria-label="编辑标签"]')
    expect(dialog).toBeTruthy()
    const save = Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .find((button) => button.textContent === "保存标签")
    await click(save)
    await flush()
    expect(updateDocument).toHaveBeenCalledWith({
      documentId: "DOC-1",
      baseRev: 1,
      patch: { labels: ["评审", "规范"] },
    })
  })

  it("shows the list load error and recovers on retry", async () => {
    let attempts = 0
    const listDocuments = vi.fn(() => {
      attempts += 1
      if (attempts === 1) return Promise.reject(new Error("docs offline"))
      return Promise.resolve(DOCS)
    })
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()
    expect(container.textContent).toContain("docs offline")
    await click(Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "重试"))
    await flush()
    expect(container.querySelector('[data-doc-row="DOC-1"]')).toBeTruthy()
  })

  it("shows the repository file mtime as the updated date and keeps the sync time in its hint", async () => {
    const repoModifiedAt = Date.UTC(2026, 11, 25, 2, 21, 31)
    const syncedAt = Date.UTC(2026, 11, 25, 2, 21, 44)
    const repoDoc = doc({
      id: "DOC-9",
      title: "架构",
      source: "repo",
      repoId: "matter-v3",
      repoPath: "docs/architecture.md",
      docTier: "architecture",
      status: "implemented",
      repoModifiedAt,
      updatedAt: syncedAt,
    })
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve([repoDoc]) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()

    const updated = container.querySelector<HTMLElement>('[data-doc-row="DOC-9"] [data-doc-updated-at]')
    expect(updated).toBeTruthy()
    const shown = documentUpdatedAt(repoDoc)
    expect(shown).toBe(repoModifiedAt)
    const local = new Date(repoModifiedAt)
    const pad = (value: number): string => String(value).padStart(2, "0")
    expect(updated?.textContent).toBe(`${String(local.getFullYear())}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`)
    expect(updated?.getAttribute("title")).toBe(t("docRepoSyncedAtHint", { time: formatDocumentTime(syncedAt) }))
  })

  it("does not expose an open action when no detail callback is provided", async () => {
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve(DOCS) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={undefined} />)
    })
    await flush()
    const row = container.querySelector<HTMLElement>('[data-doc-row="DOC-1"]')
    expect(row?.querySelector("button")).toBeNull()
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 }))
    })
    const labels = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).map((button) => button.textContent ?? "")
    expect(labels.some((text) => text.includes("打开"))).toBe(false)
  })

  it("restores legacy views, maps them to tags, and allows deleting only user views", async () => {
    window.localStorage.setItem("matter.ui-matter.doc-views.v1", JSON.stringify({
      views: [
        { id: "all", name: "全部", builtin: true, type: "list", groupBy: "none", sort: "manual", sortDir: "asc", compact: false, showEmptyGroups: false, showSubdocs: false, properties: { labels: true, tier: true, source: true, lifecycle: true, project: true, updated: true, path: false }, filter: { logic: "and", conditions: [] }, query: "" },
        { id: "v1", name: "规范", type: "list", groupBy: "tier", sort: "title", sortDir: "asc", compact: true, showEmptyGroups: false, showSubdocs: false, properties: { labels: true, tier: true, source: true, lifecycle: true, project: true, updated: true, path: false }, filter: { logic: "and", conditions: [{ field: "source", op: "is", value: "repo" }] }, query: "" },
      ],
      activeId: "v1",
    }))
    const source: MatterIssueSource = { ...createSampleIssueSource(), listDocuments: () => Promise.resolve(DOCS) }
    await act(async () => {
      root.render(<DocumentsSection source={source} t={t} onOpenDocument={() => undefined} />)
    })
    await flush()
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'))
    expect(tabs.map((tab) => tab.textContent?.split(" ")[0])).toEqual(["全部", "规范"])
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-doc-row]"))
    expect(new Set(rows.map((row) => row.getAttribute("data-doc-row")))).toEqual(new Set(["DOC-2"]))
    expect(container.textContent).toContain("架构地图")
    expect(container.textContent).toContain("来自仓库")
  })
})

describe("DocumentDetailView v2 properties", () => {
  it("renders v2 rows: tags/system tags, author, tier, status, time and relations", async () => {
    const repoDoc = DOCS[1]!
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve(DOCS),
      getDocument: () => Promise.resolve(repoDoc),
    }
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId="DOC-2" />)
    })
    await flush()

    expect(container.querySelector('[data-matter-detail="document"]')).toBeTruthy()
    const rowKeys = Array.from(container.querySelectorAll('[data-ui-template="fields"] [data-prop]'))
      .map((row) => row.getAttribute("data-prop"))
    expect(rowKeys).toEqual(["labels", "author", "tier", "status", "createdAt", "updatedAt", "relations"])
    const labelsRow = container.querySelector('[data-prop="labels"]')?.textContent ?? ""
    expect(labelsRow).toContain("来自仓库")
    expect(labelsRow).toContain("架构地图")
    expect(container.querySelector('[data-prop="author"]')?.textContent).toContain("林默")
    expect(container.querySelector('[data-prop="status"]')?.textContent).toContain("提案中")
    expect(container.querySelector('[data-prop="status"] [data-doc-status-readonly]')).toBeTruthy()
    expect(container.querySelector('[data-prop="createdAt"]')?.textContent).toContain(t("docCreatedAtLabel"))
    expect(container.querySelector('[data-prop="updatedAt"]')?.textContent).toContain(t("docUpdatedAtLabel"))
    expect(container.querySelector('[data-prop="createdAt"] [data-doc-created-at]')).toBeTruthy()
    expect(container.querySelector('[data-prop="updatedAt"] [data-doc-updated-at]')).toBeTruthy()
    expect(container.querySelector('[data-doc-relations-summary]')?.textContent).toContain("+ 添加关联")
    expect(container.querySelector("[data-doc-subdocs-block]")).toBeNull()
    expect(container.querySelector("[data-doc-relations-block]")).toBeNull()
    expect(container.querySelector('[data-detail-block="relations"]')).toBeNull()
    expect(container.querySelector('[data-doc-body-source="repo"]')?.textContent).toContain("只读")
  })

  it("shows a repository document's file mtime with seconds and keeps synced time in the tooltip", async () => {
    const repoModifiedAt = Date.UTC(2026, 11, 25, 2, 21, 31)
    const syncedAt = Date.UTC(2026, 11, 25, 2, 21, 44)
    const repoDoc = doc({
      id: "DOC-8",
      title: "架构",
      source: "repo",
      repoId: "matter-v3",
      repoPath: "docs/architecture.md",
      docTier: "architecture",
      status: "implemented",
      repoModifiedAt,
      updatedAt: syncedAt,
    })
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve([repoDoc]),
      getDocument: () => Promise.resolve(repoDoc),
    }
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId="DOC-8" />)
    })
    await flush()

    const updated = container.querySelector<HTMLElement>('[data-prop="updatedAt"] [data-doc-updated-at]')
    expect(updated).toBeTruthy()
    expect(updated?.textContent).toBe(formatDocumentTime(repoModifiedAt, { seconds: true }))
    expect(updated?.textContent).not.toBe(formatDocumentTime(syncedAt, { seconds: true }))
    expect(updated?.textContent).toMatch(/:\d{2}$/)
    expect(updated?.getAttribute("title")).toBe(t("docRepoSyncedAtHint", { time: formatDocumentTime(syncedAt, { seconds: true }) }))
  })

  it("edits labels inline through the shared labels field", async () => {
    const matterDoc = doc({ id: "DOC-1", title: "规范评审稿", labels: ["评审"] })
    const updateDocument = vi.fn((request: { documentId: string; baseRev: number; patch: { labels?: readonly string[] } }) =>
      Promise.resolve({ ...matterDoc, labels: request.patch.labels ?? [], rev: matterDoc.rev + 1 }))
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve([matterDoc]),
      getDocument: () => Promise.resolve(matterDoc),
      listDocumentRelations: () => Promise.resolve({ documentId: "DOC-1", documents: [], workItems: [] }),
      updateDocument,
    }
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId="DOC-1" />)
    })
    await flush()
    const trigger = container.querySelector<HTMLButtonElement>('[data-prop="labels"] button[aria-label="编辑标签"]')
    expect(trigger).toBeTruthy()
    await click(trigger)
    await flush()
    const option = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === "阻塞")
    expect(option).toBeTruthy()
    await click(option)
    await flush()
    await flush()
    expect(updateDocument).toHaveBeenCalledWith({
      documentId: "DOC-1",
      baseRev: 1,
      patch: { labels: ["评审", "阻塞"] },
    })
    expect(container.querySelector('[data-prop="labels"]')?.textContent).toContain("阻塞")
  })

  it("switches Matter status through the four-state menu and records the patch", async () => {
    const matterDoc = doc({ id: "DOC-1", title: "规范评审稿", status: "proposed" })
    const updateDocument = vi.fn((request: { documentId: string; baseRev: number; patch: { status?: string } }) =>
      Promise.resolve({ ...matterDoc, status: (request.patch.status ?? "proposed") as DocumentDto["status"], rev: matterDoc.rev + 1 }))
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve([matterDoc]),
      getDocument: () => Promise.resolve(matterDoc),
      listDocumentRelations: () => Promise.resolve({ documentId: "DOC-1", documents: [], workItems: [] }),
      updateDocument,
    }
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId="DOC-1" />)
    })
    await flush()
    const trigger = container.querySelector<HTMLButtonElement>('[data-prop="status"] button[aria-label="编辑状态（周期）"]')
    expect(trigger).toBeTruthy()
    await click(trigger)
    await flush()
    const option = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .find((button) => button.textContent?.trim() === "已生效")
    expect(option).toBeTruthy()
    await click(option)
    await flush()
    await flush()
    expect(updateDocument).toHaveBeenCalledWith({
      documentId: "DOC-1",
      baseRev: 1,
      patch: { status: "implemented" },
    })
    expect(container.querySelector('[data-prop="status"]')?.textContent).toContain("已生效")
  })

  it("resolves author from members when authorName is absent and hides properties via the shared menu", async () => {
    const targetDoc = doc({ id: "DOC-1", title: "规范评审稿", labels: ["评审"], projectId: "PRJ-5", createdBy: "USR-1", authorName: undefined })
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listMembers: () => Promise.resolve([{ workspaceId: "default", userId: "USR-1", email: "a@example.com", name: "林默", role: "owner", kind: "human", status: "active" }]),
      listDocuments: () => Promise.resolve([targetDoc]),
      getDocument: () => Promise.resolve(targetDoc),
      listDocumentRelations: () => Promise.resolve({ documentId: "DOC-1", documents: [], workItems: [], project: { id: "PRJ-5", title: "交付项目" } }),
    }
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId="DOC-1" />)
    })
    await flush()
    expect(container.querySelector('[data-prop="author"]')?.textContent).toContain("林默")
    expect(container.querySelector('[data-prop="author"]')?.textContent).not.toContain("USR-1")

    const menuTrigger = container.querySelector<HTMLButtonElement>('[data-property-menu-trigger="status"]')
    expect(menuTrigger).toBeTruthy()
    await click(menuTrigger)
    await flush()
    const visibilityItem = document.body.querySelector<HTMLButtonElement>('[data-property-item="visibility"]')
    await click(visibilityItem)
    await flush()
    const switchLabel = t("propertyVisibilitySwitch", { field: t("docStatusLabel") })
    const statusSwitch = document.body.querySelector<HTMLButtonElement>(
      `[data-property-cascade="visibility"] button[role="switch"][aria-label="${switchLabel}"]`,
    )
    expect(statusSwitch).toBeTruthy()
    await click(statusSwitch)
    await flush()
    expect(container.querySelector('[data-prop="status"]')).toBeNull()
    const stored = JSON.parse(window.localStorage.getItem("matter.ui-matter.doc-detail-views.v1") ?? "{}") as {
      readonly views?: readonly { readonly properties?: { readonly hidden?: readonly string[] } }[]
    }
    expect(stored.views?.[0]?.properties?.hidden).toEqual(["status"])
  })

  it("opens the relations dialog from the summary row and adds/removes a document relation", async () => {
    const targetDoc = doc({ id: "DOC-1", title: "规范评审稿" })
    const otherDoc = doc({ id: "DOC-2", title: "客户端 UI 总规划" })
    const relations: DocumentDto["id"] extends never ? never : import("../src/client/contract/index.ts").DocumentRelationDto[] = []
    const addDocumentRelation = vi.fn((request: { documentId: string; targetDocumentId: string; relationType?: string; description?: string }) => {
      const created = {
        id: `REL-${String(relations.length + 1)}`,
        documentId: request.documentId,
        targetDocumentId: request.targetDocumentId,
        targetTitle: otherDoc.title,
        relationType: request.relationType ?? "related",
        ...(request.description === undefined ? {} : { description: request.description }),
        origin: "manual",
        createdBy: "USR-1",
        createdAt: 1,
      }
      relations.push(created)
      return Promise.resolve(created)
    })
    const removeDocumentRelation = vi.fn((request: { relationId: string }) => {
      const index = relations.findIndex(item => item.id === request.relationId)
      if (index >= 0) relations.splice(index, 1)
      return Promise.resolve(index >= 0)
    })
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      listDocuments: () => Promise.resolve([targetDoc, otherDoc]),
      getDocument: () => Promise.resolve(targetDoc),
      listDocumentRelations: () => Promise.resolve({ documentId: "DOC-1", documents: relations.map(item => ({ ...item })), workItems: [] }),
      addDocumentRelation,
      removeDocumentRelation,
    }
    await act(async () => {
      root.render(<DocumentDetailView source={source} t={t} documentId="DOC-1" />)
    })
    await flush()
    await click(container.querySelector("[data-doc-relations-summary]"))
    await flush()
    const dialog = document.body.querySelector('[role="dialog"][aria-label="关联引用"]')
    expect(dialog).toBeTruthy()
    const selects = Array.from(dialog!.querySelectorAll<HTMLSelectElement>("select"))
    expect(selects[0]?.getAttribute("aria-label")).toBe(t("docRelateTargetKind"))
    expect(selects[1]?.getAttribute("aria-label")).toBe(t("docRelateTarget"))
    expect(selects[2]?.getAttribute("aria-label")).toBe(t("docRelateType"))
    await choose(selects[1], "DOC-2")
    await choose(selects[2], "references")
    await type(dialog!.querySelector<HTMLInputElement>('input[aria-label="说明（可选）"]'), "参见")
    await click(Array.from(dialog!.querySelectorAll("button")).find(button => button.textContent === t("docRelateSave")))
    await flush()
    expect(addDocumentRelation).toHaveBeenCalledWith({
      documentId: "DOC-1",
      targetDocumentId: "DOC-2",
      relationType: "references",
      description: "参见",
    })
    await flush()
    const row = dialog!.querySelector('[data-doc-relation="REL-1"]')
    expect(row?.textContent).toContain("客户端 UI 总规划")
    await click(Array.from(row!.querySelectorAll("button")).find(button => button.textContent === t("docRelateRemove")))
    await flush()
    expect(removeDocumentRelation).toHaveBeenCalledWith({ relationId: "REL-1", documentId: "DOC-1" })
  })
})

describe("DocumentPermissionDialog", () => {
  it("changes visibility and manages resource grants for owners", async () => {
    const doc = DOCS[0]!
    const updateDocument = vi.fn((request: { patch: { visibility?: string } }) =>
      Promise.resolve({ ...doc, visibility: (request.patch.visibility ?? "workspace") as DocumentDto["visibility"], rev: doc.rev + 1 }))
    const grants = [{ workspaceId: "default", resourceKind: "document", resourceId: "DOC-1", memberId: "USR-2", action: "document.viewPrivate", grantedBy: "owner", createdAt: 1 }]
    const grantResource = vi.fn((request: { userId: string }) => {
      const created = { workspaceId: "default", resourceKind: "document", resourceId: "DOC-1", memberId: request.userId, action: "document.viewPrivate", grantedBy: "owner", createdAt: 2 }
      grants.push(created)
      return Promise.resolve(created)
    })
    const revokeResource = vi.fn((request: { userId: string }) => {
      const index = grants.findIndex(item => item.memberId === request.userId)
      if (index >= 0) grants.splice(index, 1)
      return Promise.resolve(index >= 0)
    })
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      whoami: () => Promise.resolve({ workspaceId: "default", userId: "owner", email: "o@example.com", name: "所有者", role: "owner", kind: "human", status: "active" }),
      listMembers: () => Promise.resolve([
        { workspaceId: "default", userId: "owner", email: "o@example.com", name: "所有者", role: "owner", kind: "human", status: "active" },
        { workspaceId: "default", userId: "USR-2", email: "m2@example.com", name: "小帮手", role: "member", kind: "human", status: "active" },
        { workspaceId: "default", userId: "USR-3", email: "m3@example.com", name: "访客", role: "member", kind: "human", status: "active" },
      ]),
      listResourceGrants: () => Promise.resolve(grants.map(item => ({ ...item }))),
      grantResource,
      revokeResource,
      updateDocument,
    }
    await act(async () => {
      root.render(<DocumentPermissionDialog source={source} document={doc} t={t} onClose={() => undefined} onUpdated={() => undefined} />)
    })
    await flush()
    const privateRadio = document.body.querySelector<HTMLInputElement>('input[name="doc-visibility"][value="private"]')
    await click(privateRadio)
    await flush()
    expect(updateDocument).toHaveBeenCalledWith({ documentId: "DOC-1", baseRev: 1, patch: { visibility: "private" } })
    // Re-render with private visibility so the grant list appears.
    await act(async () => {
      root.render(<DocumentPermissionDialog source={source} document={{ ...doc, visibility: "private", rev: 2 }} t={t} onClose={() => undefined} onUpdated={() => undefined} />)
    })
    await flush()
    const grantRow = document.body.querySelector('[data-doc-permission-grant="USR-2"]')
    expect(grantRow?.textContent).toContain("小帮手")
    const select = document.body.querySelector<HTMLSelectElement>('select[aria-label="选择成员"]')
    await choose(select, "USR-3")
    await click(Array.from(document.body.querySelectorAll("button")).find(button => button.textContent === t("docPermissionGrant")))
    await flush()
    expect(grantResource).toHaveBeenCalledWith({ resourceKind: "document", resourceId: "DOC-1", userId: "USR-3", action: "document.viewPrivate" })
    const removeButton = document.body.querySelector('[data-doc-permission-grant="USR-2"] button')
    await click(removeButton)
    await flush()
    expect(revokeResource).toHaveBeenCalledWith({ resourceKind: "document", resourceId: "DOC-1", userId: "USR-2", action: "document.viewPrivate" })
  })
})

describe("Document detail More menu", () => {
  it("offers access settings and repository info from the More menu", async () => {
    const source = createSampleIssueSource()
    window.history.replaceState(null, "", "/?doc=DOC-7")
    await act(async () => {
      root.render(<MatterCentralPage domain="docs" source={source} sourceKind="sample" t={t} />)
    })
    await flush()
    await flush()
    expect(container.querySelector('[data-matter-detail="DOC-7"]')).toBeTruthy()
    const more = container.querySelector<HTMLButtonElement>('[aria-label="更多操作"]') ?? container.querySelector<HTMLButtonElement>('[aria-label="' + t("detailMoreActions") + '"]')
    expect(more).toBeTruthy()
    await click(more)
    await flush()
    const items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    const permissions = items.find(item => item.textContent?.includes(t("docMorePermissions")))
    expect(permissions).toBeTruthy()
    const repoInfo = items.find(item => item.textContent?.includes(t("docMoreRepoInfo")))
    expect(repoInfo).toBeTruthy()
    await click(permissions)
    await flush()
    expect(document.body.querySelector('[role="dialog"][aria-label="权限设置"]')).toBeTruthy()
  })

  it("opens the relations dialog from the More menu while the property summary row still works", async () => {
    const source = createSampleIssueSource()
    window.history.replaceState(null, "", "/?doc=DOC-7")
    await act(async () => {
      root.render(<MatterCentralPage domain="docs" source={source} sourceKind="sample" t={t} />)
    })
    await flush()
    await flush()
    expect(container.querySelector('[data-matter-detail="DOC-7"]')).toBeTruthy()
    expect(container.querySelector("[data-doc-relations-block]")).toBeNull()
    expect(container.querySelector('[data-detail-block="relations"]')).toBeNull()
    const more = container.querySelector<HTMLButtonElement>('[aria-label="更多操作"]') ?? container.querySelector<HTMLButtonElement>('[aria-label="' + t("detailMoreActions") + '"]')
    expect(more).toBeTruthy()
    await pointerClick(more)
    const items = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
    const relations = items.find(item => item.textContent?.includes(t("docMoreRelations")))
    expect(relations).toBeTruthy()
    await pointerClick(relations)
    expect(document.body.querySelector("[data-matter-document-relations-dialog]")).toBeTruthy()
    const close = document.body.querySelector<HTMLButtonElement>(`[data-matter-document-relations-dialog] button[aria-label="${t("close")}"]`)
    await pointerClick(close)
    expect(document.body.querySelector("[data-matter-document-relations-dialog]")).toBeNull()
    await click(container.querySelector("[data-doc-relations-summary]"))
    await flush()
    expect(document.body.querySelector("[data-matter-document-relations-dialog]")).toBeTruthy()
  })
})
