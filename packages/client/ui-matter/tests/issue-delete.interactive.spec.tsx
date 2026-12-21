// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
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
  document.body.querySelectorAll('[role="dialog"], [data-matter-context-menu]').forEach((node) => { node.remove() })
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.querySelectorAll('[role="dialog"], [data-matter-context-menu]').forEach((node) => { node.remove() })
})

async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })) })
}

async function openIssueList(): Promise<void> {
  await act(async () => {
    root.render(<MatterCentralPage domain="issues" source={createSampleIssueSource()} sourceKind="sample" t={t} />)
  })
  await flush()
}

function rowButtonWith(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[data-matter-list="issues"] li button'))
    .find(button => button.textContent?.includes(text))
}

describe("issue deletion", () => {
  it("opens a right-click menu on list rows and moves an issue to Trash after confirmation", async () => {
    await openIssueList()
    expect(rowButtonWith("ISS-18")).toBeTruthy()
    const row = rowButtonWith("ISS-18")?.closest("li")
    expect(row).toBeTruthy()
    await act(async () => {
      row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 140 }))
    })
    await flush()
    const menu = document.body.querySelector<HTMLElement>("[data-matter-context-menu]")
    expect(menu).toBeTruthy()
    const labels = Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
      .map(button => button.textContent?.trim())
    expect(labels).toEqual([t("contextOpenIssue"), t("contextCopyLink"), t("contextCopyId"), t("contextDeleteIssue")])

    await click(Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
      .find(button => button.textContent?.trim() === t("contextDeleteIssue")))
    await flush()
    expect(document.body.querySelector("[data-matter-context-menu]")).toBeNull()
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="删除工单"]')
    expect(dialog).toBeTruthy()
    expect(dialog?.textContent).toContain("ISS-18")
    await click(Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])
      .find(button => button.textContent?.trim() === t("deleteIssueConfirmAction")))
    await flush()
    await flush()
    expect(document.body.querySelector('[role="dialog"][aria-label="删除工单"]')).toBeNull()
    expect(rowButtonWith("ISS-18")).toBeUndefined()
  })

  it("deletes the open issue from the detail more-actions menu and returns to the list", async () => {
    await openIssueList()
    await click(rowButtonWith("ISS-18"))
    await flush()
    const topbar = container.querySelector<HTMLElement>("[data-matter-detail-topbar]")
    expect(topbar?.textContent).toContain("ISS-18")
    await click(topbar?.querySelector('button[aria-label="更多操作"]'))
    await flush()
    const deleteItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent?.trim() === t("contextDeleteIssue"))
    expect(deleteItem).toBeTruthy()
    await click(deleteItem)
    await flush()
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="删除工单"]')
    expect(dialog).toBeTruthy()
    await click(Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? [])
      .find(button => button.textContent?.trim() === t("deleteIssueConfirmAction")))
    await flush()
    await flush()
    expect(container.querySelector('[data-matter-detail-view="open"]')).toBeNull()
    expect(rowButtonWith("ISS-18")).toBeUndefined()
  })
})
