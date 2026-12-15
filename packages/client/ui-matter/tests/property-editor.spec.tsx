// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { MatterIssueSource, SetStatusRequest } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  window.localStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.innerHTML = ""
})

/** Let promises settle inside act. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

/** Click one element inside act. */
async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

/** Find a button by accessible label in the issue container or portal. */
function buttonByLabel(label: string, scope: ParentNode = container): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll("button")).find((button) => button.getAttribute("aria-label") === label)
}

/** Find a button by visible text. */
function buttonWithText(text: string, scope: ParentNode = document.body): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll("button")).find((button) => button.textContent?.trim().includes(text))
}

/** Open one sample issue with its property blocks assembled on the page. */
async function openProperties(source: MatterIssueSource): Promise<void> {
  await act(async () => {
    root.render(<IssueDetailView source={source} t={t} issueId="ISS-21" />)
  })
  await flush()
}

describe("editable issue properties", () => {
  it("changes status through setStatus with the current base revision", async () => {
    const sample = createSampleIssueSource()
    const calls: SetStatusRequest[] = []
    const setStatus = sample.setStatus
    if (setStatus === undefined) throw new Error("sample setStatus missing")
    const source: MatterIssueSource = {
      ...sample,
      setStatus: (request) => {
        calls.push(request)
        return setStatus(request)
      },
    }
    await openProperties(source)

    await click(buttonByLabel(t("editField", { field: t("field_status") })))
    await click(buttonWithText("进行中"))
    await flush()
    expect(calls).toEqual([{ issueId: "ISS-21", baseRev: 1, status: "in_progress" }])
    expect(container.textContent).toContain("进行中")

    await click(buttonByLabel(t("editField", { field: t("field_status") })))
    await click(buttonWithText("已完成"))
    await flush()
    expect(calls[1]).toEqual({ issueId: "ISS-21", baseRev: 2, status: "done" })
  })

  it("updates priority fields and reloads the detail after a conflict", async () => {
    const sample = createSampleIssueSource()
    const patchCalls: unknown[] = []
    const getCalls: string[] = []
    const originalUpdate = sample.updateIssue
    if (originalUpdate === undefined) throw new Error("sample updateIssue missing")
    const originalGet = sample.get
    const source: MatterIssueSource = {
      ...sample,
      get: (issueId) => {
        getCalls.push(issueId)
        return originalGet(issueId)
      },
      updateIssue: (request) => {
        patchCalls.push(request)
        return originalUpdate(request)
      },
    }
    await openProperties(source)

    await click(buttonByLabel(t("editField", { field: t("field_priority") })))
    await click(buttonWithText("中"))
    await flush()
    expect(patchCalls[0]).toMatchObject({ issueId: "ISS-21", baseRev: 1, patch: { priority: "p2" } })
    expect(container.textContent).toContain("中")

    const conflictSource: MatterIssueSource = {
      ...source,
      setStatus: () => Promise.reject(new Error("issue/conflict: stale revision")),
    }
    await act(async () => {
      root.render(<IssueDetailView source={conflictSource} t={t} issueId="ISS-21" />)
    })
    await flush()
    await click(buttonByLabel(t("editField", { field: t("field_status") })))
    await click(buttonWithText("进行中"))
    await flush()
    expect(document.body.textContent).toContain("issue/conflict")
    expect(buttonWithText("重新加载")).toBeTruthy()
    await click(buttonWithText("重新加载"))
    await flush()
    expect(getCalls.length).toBeGreaterThan(0)
  })
})
