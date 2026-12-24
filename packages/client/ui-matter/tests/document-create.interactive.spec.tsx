// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CreateDocumentRequest, DocumentDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { MatterCentralPage } from "../src/client/views/MatterCentralPage.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
  window.history.replaceState(null, "", "/")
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

async function wait(ms: number): Promise<void> {
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms) }) })
  await flush()
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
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

function buttonWith(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button"))
    .find((button) => button.textContent?.includes(text) || button.getAttribute("aria-label") === text)
}

function createBackButton(): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>("[data-matter-create-topbar] nav button")
}

function createTitleInput(): HTMLInputElement | null {
  return container.querySelector<HTMLInputElement>("[data-doc-create-title]")
}

type EditorHost = HTMLElement & {
  editor?: {
    editorView?: {
      dispatch: (tr: unknown) => void
      state: { tr: { insertText: (text: string) => unknown } }
    }
  }
}

async function typeInEditor(text: string): Promise<void> {
  const editable = container.querySelector<EditorHost>(".tiptap.ProseMirror")
  expect(editable).toBeTruthy()
  const view = editable?.editor?.editorView
  expect(view).toBeTruthy()
  await act(async () => {
    editable?.focus()
    view?.dispatch(view.state.tr.insertText(text))
    await new Promise((resolve) => { setTimeout(resolve, 30) })
  })
}

async function renderDocs(source: MatterIssueSource): Promise<void> {
  await act(async () => {
    root.render(<MatterCentralPage domain="docs" source={source} sourceKind="sample" t={t} />)
  })
  await flush()
}

describe("full-page document create", () => {
  it("opens a full-page create view instead of a dialog and keeps the list mounted hidden", async () => {
    const source = createSampleIssueSource()
    await renderDocs(source)
    await click(container.querySelector('[data-matter-action="create-document"]'))
    await flush()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(container.querySelector('[data-matter-document-create]')).toBeTruthy()
    expect(container.querySelector('[data-doc-create-title]')?.getAttribute("placeholder")).toBe(t("docUntitledTitle"))
    const fields = container.querySelector("[data-ui-template=fields]")?.textContent ?? ""
    expect(fields).toContain(t("field_labels"))
    expect(fields).toContain(t("docAddLabel"))
    expect(fields).not.toContain(t("docKindLabel"))
    expect(fields).not.toContain(t("docSourceLabel"))
    expect(fields).not.toContain(t("docParentDoc"))
    expect(fields).not.toContain(t("docVisibilityLabel"))
    expect(fields).not.toContain(t("docCreatedBy"))
    expect(fields).not.toContain(t("docCreatedAt"))
    expect(fields).not.toContain(t("docUpdatedAt"))
    expect(container.querySelector(".bn-editor")).toBeTruthy()
    expect(container.querySelector("[data-matter-workspace-pane]")?.className).toContain("pagePaneHidden")
    expect(window.location.search).toContain("doc=new")
  })

  it("returns without creating when the title and body are empty", async () => {
    const sample = createSampleIssueSource()
    const createDocument = vi.fn((request: CreateDocumentRequest) => sample.createDocument!(request))
    const source: MatterIssueSource = { ...sample, createDocument }
    const before = (await source.listDocuments?.())?.length ?? 0
    await renderDocs(source)
    await click(container.querySelector('[data-matter-action="create-document"]'))
    await flush()
    await click(createBackButton())
    await flush()
    await wait(950)
    expect(createDocument).not.toHaveBeenCalled()
    expect((await source.listDocuments?.())?.length).toBe(before)
    expect(container.querySelector("[data-matter-document-create]")).toBeNull()
    expect(window.location.search).not.toContain("doc=")
  })

  it("creates once on immediate return and shows the document in the refreshed list", async () => {
    const sample = createSampleIssueSource()
    const requests: CreateDocumentRequest[] = []
    const createDocument = vi.fn((request: CreateDocumentRequest) => {
      requests.push(request)
      return sample.createDocument!(request)
    })
    const source: MatterIssueSource = { ...sample, createDocument }
    await renderDocs(source)
    await click(container.querySelector('[data-matter-action="create-document"]'))
    await flush()
    await type(createTitleInput(), "新建页标题")
    await click(createBackButton())
    await flush()
    await wait(900)
    expect(createDocument).toHaveBeenCalledTimes(1)
    expect(requests[0]).toMatchObject({ kind: "doc", source: "matter", title: "新建页标题" })
    expect(requests[0]?.requestId).toBeTruthy()
    expect(container.querySelector("[data-doc-row]:last-of-type")).toBeTruthy()
    expect(container.textContent).toContain("新建页标题")
    expect(window.location.search).not.toContain("doc=")
  })
})

describe("document create content and routing", () => {
  it("does not create after typing and deleting the title", async () => {
    const sample = createSampleIssueSource()
    const createDocument = vi.fn((request: CreateDocumentRequest) => sample.createDocument!(request))
    const source: MatterIssueSource = { ...sample, createDocument }
    await renderDocs(source)
    await click(container.querySelector('[data-matter-action="create-document"]'))
    await flush()
    await type(createTitleInput(), "临时标题")
    await type(createTitleInput(), "")
    await click(createBackButton())
    await flush()
    await wait(950)
    expect(createDocument).not.toHaveBeenCalled()
    expect(container.querySelector("[data-matter-document-create]")).toBeNull()
  })

  it("creates from body content alone with the untitled fallback title", async () => {
    const sample = createSampleIssueSource()
    const requests: CreateDocumentRequest[] = []
    const createDocument = vi.fn((request: CreateDocumentRequest) => {
      requests.push(request)
      return sample.createDocument!(request)
    })
    const source: MatterIssueSource = { ...sample, createDocument }
    await renderDocs(source)
    await click(container.querySelector('[data-matter-action="create-document"]'))
    await flush()
    await typeInEditor("只有正文")
    await click(createBackButton())
    await flush()
    await wait(900)
    expect(createDocument).toHaveBeenCalledTimes(1)
    expect(requests[0]).toMatchObject({ kind: "doc", source: "matter", title: t("docUntitledTitle") })
    expect(requests[0]?.blocksJson).toContain("只有正文")
    expect(container.textContent).toContain(t("docUntitledTitle"))
  })
})

describe("document create autosave, deep link and failure", () => {
  it("replaces ?doc=new with the created id, does not duplicate, and reopens detail after refresh", async () => {
    const sample = createSampleIssueSource()
    const createDocument = vi.fn((request: CreateDocumentRequest) => sample.createDocument!(request))
    const source: MatterIssueSource = { ...sample, createDocument }
    const before = (await source.listDocuments?.())?.length ?? 0
    window.history.replaceState(null, "", "/?doc=new")
    await renderDocs(source)
    expect(container.querySelector("[data-matter-document-create]")).toBeTruthy()
    await type(createTitleInput(), "刷新恢复文档")
    await wait(950)
    expect(createDocument).toHaveBeenCalledTimes(1)
    const search = new URLSearchParams(window.location.search)
    const createdId = search.get("doc")
    expect(createdId).toBeTruthy()
    expect(createdId).not.toBe("new")
    expect(search.has("parent")).toBe(false)
    await wait(950)
    expect(createDocument).toHaveBeenCalledTimes(1)
    expect((await source.listDocuments?.())?.length).toBe(before + 1)
    expect(container.querySelector("[data-matter-document-create]")).toBeTruthy()

    act(() => { root.unmount() })
    root = createRoot(container)
    await renderDocs(source)
    await flush()
    expect(container.querySelector("[data-matter-detail-kind=document]")?.textContent).toContain("刷新恢复文档")
    expect(container.querySelector("[data-matter-document-create]")).toBeNull()
  })

  it("shows a visible save error, keeps the draft, retries with the same requestId and creates one document", async () => {
    const sample = createSampleIssueSource()
    const requestIds: string[] = []
    let attempts = 0
    const createDocument = vi.fn((request: CreateDocumentRequest) => {
      requestIds.push(request.requestId)
      attempts += 1
      if (attempts === 1) return Promise.reject(new Error("disk full"))
      return sample.createDocument!(request)
    })
    const source: MatterIssueSource = { ...sample, createDocument }
    const before = (await source.listDocuments?.())?.length ?? 0
    await renderDocs(source)
    await click(container.querySelector('[data-matter-action="create-document"]'))
    await flush()
    await type(createTitleInput(), "重试文档")
    await click(createBackButton())
    await flush()
    await flush()
    expect(container.querySelector("[data-matter-document-create]")).toBeTruthy()
    const alert = container.querySelector("[data-doc-create-error]")
    expect(alert?.textContent).toContain("disk full")
    expect(createDocument).toHaveBeenCalledTimes(1)
    await click(alert?.querySelector("button"))
    await flush()
    await flush()
    expect(createDocument).toHaveBeenCalledTimes(2)
    expect(requestIds[0]).toBe(requestIds[1])
    expect(container.querySelector("[data-doc-create-error]")).toBeNull()
    await click(createBackButton())
    await flush()
    await wait(900)
    expect(container.querySelector("[data-matter-document-create]")).toBeNull()
    expect(container.textContent).toContain("重试文档")
    expect(createDocument).toHaveBeenCalledTimes(2)
    expect((await source.listDocuments?.())?.length).toBe(before + 1)
  })

  it("removes the subdocument entry and ignores legacy ?parent deep links", async () => {
    const sample = createSampleIssueSource()
    const requests: CreateDocumentRequest[] = []
    const createDocument = vi.fn((request: CreateDocumentRequest) => {
      requests.push(request)
      return sample.createDocument!(request)
    })
    const source: MatterIssueSource = { ...sample, createDocument }
    window.history.replaceState(null, "", "/?doc=DOC-1")
    await renderDocs(source)
    await flush()
    expect(container.querySelector('[data-matter-action="create-subdocument"]')).toBeNull()
    expect(container.querySelector("[data-doc-relations-block]")).toBeNull()
    expect(container.querySelector('[data-detail-block="relations"]')).toBeNull()

    window.history.replaceState(null, "", "/?doc=new&parent=DOC-1")
    act(() => { root.unmount() })
    root = createRoot(container)
    await renderDocs(source)
    await flush()
    await type(createTitleInput(), "无父页面")
    await click(createBackButton())
    await flush()
    await wait(900)
    expect(createDocument).toHaveBeenCalledTimes(1)
    expect(requests[0]).toMatchObject({ kind: "doc", source: "matter", title: "无父页面" })
    expect(requests[0]).not.toHaveProperty("parentId")
  })
})

describe("document create follow-up autosave", () => {
  it("keeps saving title and body through updateDocument and updateDocumentContent after first create", async () => {
    const sample = createSampleIssueSource()
    const createDocument = vi.fn((request: CreateDocumentRequest) => sample.createDocument!(request))
    const updateDocument = vi.fn((request: Parameters<NonNullable<MatterIssueSource["updateDocument"]>>[0]) => sample.updateDocument!(request))
    const updateDocumentContent = vi.fn((request: Parameters<NonNullable<MatterIssueSource["updateDocumentContent"]>>[0]) => sample.updateDocumentContent!(request))
    const source: MatterIssueSource = { ...sample, createDocument, updateDocument, updateDocumentContent }
    await renderDocs(source)
    await click(container.querySelector('[data-matter-action="create-document"]'))
    await flush()
    await type(createTitleInput(), "自动保存标题")
    await wait(950)
    expect(createDocument).toHaveBeenCalledTimes(1)
    await type(createTitleInput(), "自动保存标题二")
    await typeInEditor("追加正文")
    await wait(950)
    expect(createDocument).toHaveBeenCalledTimes(1)
    expect(updateDocument).toHaveBeenCalledWith(expect.objectContaining({
      baseRev: 1,
      patch: { title: "自动保存标题二" },
    }))
    expect(updateDocumentContent).toHaveBeenCalledWith(expect.objectContaining({
      baseContentRev: 1,
      blocksJson: expect.stringContaining("追加正文"),
    }))
  })
})
