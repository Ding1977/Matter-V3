// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { MatterIssueSource, UpdateIssueRequest } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  installDomShims()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.localStorage.clear()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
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

/** Find a button by its accessible label. */
function buttonByLabel(label: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((button) => button.getAttribute("aria-label") === label)
}

/** Set the controlled title input the way a user typing would. */
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

/** Source around the sample, recording title updates. */
function recordingSource(calls: UpdateIssueRequest[]): MatterIssueSource {
  const sample = createSampleIssueSource()
  const original = sample.updateIssue
  if (original === undefined) throw new Error("sample updateIssue missing")
  return {
    ...sample,
    updateIssue: (request) => {
      calls.push(request)
      return original(request)
    },
  }
}

/** Open one issue's detail. */
async function openDetail(source: MatterIssueSource, issueId = "ISS-21"): Promise<void> {
  await act(async () => {
    root.render(<IssueDetailView source={source} t={t} issueId={issueId} />)
  })
  await flush()
}

describe("issue detail title", () => {
  it("shows only the title in the header: no issue id and no status dot", async () => {
    await openDetail(createSampleIssueSource())
    const header = container.querySelector<HTMLElement>('[data-ui-template="header"]')
    expect(header?.textContent).toContain("P3.5 工单列表接入右栏")
    expect(header?.textContent).not.toContain("ISS-21")
    expect(header?.querySelector("[data-status]")).toBeNull()
  })

  it("edits the title in place and saves it through updateIssue", async () => {
    const calls: UpdateIssueRequest[] = []
    await openDetail(recordingSource(calls))

    await click(buttonByLabel(t("editField", { field: t("field_title") })))
    const input = container.querySelector<HTMLInputElement>(`input[aria-label="${t("field_title")}"]`)
    expect(input).toBeTruthy()
    await type(input as HTMLInputElement, "新标题")
    await act(async () => {
      input?.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(calls[0]).toMatchObject({ issueId: "ISS-21", baseRev: 1, patch: { title: "新标题" } })
    const header = container.querySelector<HTMLElement>('[data-ui-template="header"]')
    expect(header?.textContent).toContain("新标题")
    expect(header?.textContent).not.toContain("ISS-21")
  })

  it("cancels with Escape and writes nothing for an empty or unchanged draft", async () => {
    const calls: UpdateIssueRequest[] = []
    await openDetail(recordingSource(calls))

    await click(buttonByLabel(t("editField", { field: t("field_title") })))
    let input = container.querySelector<HTMLInputElement>(`input[aria-label="${t("field_title")}"]`)
    await act(async () => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
    })
    expect(container.querySelector(`input[aria-label="${t("field_title")}"]`)).toBeNull()
    expect(calls).toHaveLength(0)

    await click(buttonByLabel(t("editField", { field: t("field_title") })))
    input = container.querySelector<HTMLInputElement>(`input[aria-label="${t("field_title")}"]`)
    await type(input as HTMLInputElement, "   ")
    await act(async () => {
      input?.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(calls).toHaveLength(0)
    expect(container.querySelector<HTMLElement>('[data-ui-template="header"]')?.textContent).toContain("P3.5 工单列表接入右栏")
  })

  it("keeps the editor open with the error when the title save fails", async () => {
    const sample = createSampleIssueSource()
    const source: MatterIssueSource = {
      ...sample,
      updateIssue: () => Promise.reject(new Error("issue/conflict: stale revision")),
    }
    await openDetail(source)
    await click(buttonByLabel(t("editField", { field: t("field_title") })))
    const input = container.querySelector<HTMLInputElement>(`input[aria-label="${t("field_title")}"]`)
    await type(input as HTMLInputElement, "冲突标题")
    await act(async () => {
      input?.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(container.textContent).toContain("issue/conflict")
    expect(container.querySelector(`input[aria-label="${t("field_title")}"]`)).toBeTruthy()
  })
})
