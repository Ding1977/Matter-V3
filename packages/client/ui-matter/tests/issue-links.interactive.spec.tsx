// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IssueDetailDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { installDomShims } from "./dom-env.ts"
import { IssueLinks } from "../src/client/views/IssueLinks.tsx"
import { IssueLinksDialog } from "../src/client/views/IssueLinksDialog.tsx"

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
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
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

async function renderLinks(props: Parameters<typeof IssueLinks>[0]): Promise<() => void> {
  await act(async () => {
    root.render(<IssueLinks {...props} />)
  })
  await flush()
  return () => undefined
}

function popover(): HTMLElement | null {
  return document.querySelector('[role="dialog"][aria-label="关联文档"]')
}

describe("IssueLinks", () => {
  it("renders a read-only list when no source is supplied", async () => {
    await renderLinks({ links: [{ documentId: "DOC-3", role: "deliverable" }, { documentId: "DOC-5", role: "decision" }], t })
    const rows = container.querySelectorAll("li")
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain("DOC-3")
    expect(rows[0].textContent).toContain("交付物")
    expect(rows[1].textContent).toContain("决策")
    expect(container.querySelector("button")).toBeNull()
    expect(container.textContent).not.toContain("关联文档")
  })

  it("shows the empty hint when there are no links and no write source", async () => {
    await renderLinks({ links: [], t })
    expect(container.textContent).toContain("还没有关联文档")
  })

  it("removes a non-deliverable link, keeps deliverables locked, and refreshes the detail", async () => {
    const updated = vi.fn()
    const detail = { issue: { id: "ISS-18" }, assignees: [], links: [{ documentId: "DOC-3", role: "deliverable" }, { documentId: "DOC-5", role: "decision" }] } as unknown as IssueDetailDto
    const unlinkDocument = vi.fn(async () => true)
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      unlinkDocument,
      get: vi.fn(async () => ({ ...detail, links: [{ documentId: "DOC-3", role: "deliverable" }] })),
    }
    await renderLinks({
      links: detail.links, t, source, issueId: "ISS-18", onDetailUpdated: updated,
    })
    const rows = container.querySelectorAll("li")
    expect(rows[0].querySelector('button[aria-label*="移除"]')).toBeNull()
    const remove = rows[1].querySelector<HTMLButtonElement>('button[aria-label*="移除"]')
    expect(remove).toBeTruthy()
    expect(remove?.getAttribute("aria-label")).toContain("DOC-5")
    expect(remove?.getAttribute("title")).toBe("移除关联 DOC-5")
    await click(remove)
    await flush()
    expect(unlinkDocument).toHaveBeenCalledWith({ issueId: "ISS-18", documentId: "DOC-5", role: "decision" })
    expect(source.get).toHaveBeenCalledWith("ISS-18")
    expect(updated).toHaveBeenCalledTimes(1)
    expect(updated.mock.calls[0][0].links).toEqual([{ documentId: "DOC-3", role: "deliverable" }])
  })

  it("reports a failed unlink without clearing the list", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      unlinkDocument: vi.fn(async () => { throw new Error("unlink offline") }),
      get: vi.fn(async () => ({ issue: { id: "ISS-18" }, assignees: [], links: [] })) as unknown as MatterIssueSource["get"],
    }
    const updated = vi.fn()
    await renderLinks({
      links: [{ documentId: "DOC-5", role: "decision" }], t, source, issueId: "ISS-18", onDetailUpdated: updated,
    })
    await click(container.querySelector('button[aria-label*="移除"]'))
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("unlink offline")
    expect(updated).not.toHaveBeenCalled()
    expect(container.querySelectorAll("li")).toHaveLength(1)
  })

  it("opens the popover, loads linkable documents, adds a link and closes on success", async () => {
    const updated = vi.fn()
    const linkDocument = vi.fn(async () => undefined)
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      linkDocument,
      get: vi.fn(async () => ({ issue: { id: "ISS-18" }, assignees: [], links: [{ documentId: "DOC-3", role: "deliverable" }, { documentId: "DOC-8", role: "reference" }] })) as unknown as MatterIssueSource["get"],
    }
    await renderLinks({ links: [{ documentId: "DOC-3", role: "deliverable" }], t, source, issueId: "ISS-18", onDetailUpdated: updated })
    const add = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("关联文档"))
    await click(add)
    await flush()
    const panel = popover()
    expect(panel).toBeTruthy()
    // Only doc-kind documents (not folders) are selectable.
    const options = Array.from(panel?.querySelectorAll('select[aria-label="选择要关联的文档"] option') ?? [])
    expect(options.length).toBeGreaterThan(0)
    expect(options.some((option) => option.textContent?.includes("DOC-1"))).toBe(false)
    await choose(panel?.querySelector('select[aria-label="选择要关联的文档"]'), "DOC-8")
    await choose(panel?.querySelector('select[aria-label="关联角色"]'), "reference")
    await click(panel?.querySelector("button"))
    await flush()
    expect(linkDocument).toHaveBeenCalledWith({ issueId: "ISS-18", documentId: "DOC-8", role: "reference" })
    expect(source.get).toHaveBeenCalledWith("ISS-18")
    expect(updated).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it("shows a duplicate-link error and keeps the popover open", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      get: vi.fn(),
    }
    await renderLinks({ links: [{ documentId: "DOC-8", role: "reference" }], t, source, issueId: "ISS-18", onDetailUpdated: vi.fn() })
    await click(Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("关联文档")))
    await flush()
    const panel = popover()
    await choose(panel?.querySelector('select[aria-label="选择要关联的文档"]'), "DOC-8")
    await choose(panel?.querySelector('select[aria-label="关联角色"]'), "reference")
    await click(panel?.querySelector("button"))
    await flush()
    expect(panel?.textContent).toContain("已关联")
    expect(popover()).toBeTruthy()
  })

  it("reports a failed link add from the backend and keeps the popover open", async () => {
    const source: MatterIssueSource = {
      ...createSampleIssueSource(),
      linkDocument: vi.fn(async () => { throw new Error("link offline") }),
      get: vi.fn(),
    }
    await renderLinks({ links: [], t, source, issueId: "ISS-18", onDetailUpdated: vi.fn() })
    await click(Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("关联文档")))
    await flush()
    const panel = popover()
    await click(panel?.querySelector("button"))
    await flush()
    expect(panel?.querySelector('[role="alert"]')?.textContent).toContain("link offline")
    expect(popover()).toBeTruthy()
  })

  it("integrates with the sample source: add a reference link then remove it", async () => {
    const source = createSampleIssueSource()
    let current = await source.get("ISS-18")
    const updated = vi.fn((detail: IssueDetailDto) => { current = detail })
    const render = async (): Promise<void> => {
      await act(async () => {
        root.render(<IssueLinks links={current.links} t={t} source={source} issueId="ISS-18" onDetailUpdated={updated} />)
      })
      await flush()
    }
    await render()
    expect(current.links.some((link) => link.documentId === "DOC-8" && link.role === "reference")).toBe(false)
    const beforeRev = current.issue.rev
    await click(Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("关联文档")))
    await flush()
    const panel = popover()
    await choose(panel?.querySelector('select[aria-label="选择要关联的文档"]'), "DOC-8")
    await choose(panel?.querySelector('select[aria-label="关联角色"]'), "reference")
    await click(panel?.querySelector("button"))
    await flush()
    expect(updated).toHaveBeenCalledTimes(1)
    expect(current.issue.rev).toBe(beforeRev + 1)
    expect(current.links).toContainEqual({ documentId: "DOC-8", role: "reference" })
    await render()
    const row = container.querySelector('li[data-link-document="DOC-8"][data-link-role="reference"]')
    expect(row).toBeTruthy()
    await click(row?.querySelector('button[aria-label*="移除"]'))
    await flush()
    expect(current.links).not.toContainEqual({ documentId: "DOC-8", role: "reference" })
    // The deliverable link on the issue stays and has no remove button.
    expect(current.links).toContainEqual({ documentId: "DOC-3", role: "deliverable" })
    expect(container.querySelector('li[data-link-role="deliverable"] button[aria-label*="移除"]')).toBeNull()
  })
})

describe("IssueLinksDialog", () => {
  it("renders the linked-documents surface as a modal and closes on Escape, mask or close button", async () => {
    const onClose = vi.fn()
    const source = createSampleIssueSource()
    await act(async () => {
      root.render(
        <IssueLinksDialog
          links={[{ documentId: "DOC-3", role: "deliverable" }]}
          t={t}
          source={source}
          issueId="ISS-18"
          onClose={onClose}
        />,
      )
    })
    await flush()
    const dialog = document.querySelector<HTMLElement>('[role="dialog"][aria-label="关联文档"]')
    expect(dialog?.getAttribute("aria-modal")).toBe("true")
    expect(document.querySelector("[data-matter-links-dialog]")).toBeTruthy()
    expect(dialog?.textContent).toContain("DOC-3")
    expect(dialog?.textContent).toContain("交付物")
    expect(Array.from(dialog?.querySelectorAll("button") ?? []).some((button) => button.textContent?.includes("关联文档"))).toBe(true)

    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) })
    expect(onClose).toHaveBeenCalledTimes(1)

    await click(dialog?.querySelector('button[aria-label="关闭"]'))
    expect(onClose).toHaveBeenCalledTimes(2)

    const mask = document.querySelector<HTMLElement>("[data-matter-links-dialog] > [aria-hidden='true']")
    await click(mask)
    expect(onClose).toHaveBeenCalledTimes(3)
  })
})
