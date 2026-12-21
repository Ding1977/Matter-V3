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

/** Dispatch one keydown on the focused element so document listeners receive it. */
async function pressKey(key: string): Promise<void> {
  const target = document.activeElement
  expect(target).toBeTruthy()
  await act(async () => {
    target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }))
  })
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
async function openProperties(source: MatterIssueSource, issueId = "ISS-21"): Promise<void> {
  await act(async () => {
    root.render(<IssueDetailView source={source} t={t} issueId={issueId} />)
  })
  await flush()
}

/** Find the value input inside the open property menu by its accessible label. */
function inputByLabel(label: string): HTMLInputElement | undefined {
  return Array.from(document.body.querySelectorAll<HTMLInputElement>("input"))
    .find((input) => input.getAttribute("aria-label") === label)
}

/** Set one controlled input's value the way a user typing would. */
async function type(input: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

/** Submit the form that holds the given input. */
async function submit(input: HTMLInputElement): Promise<void> {
  await act(async () => {
    input.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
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

  it("edits a text field through the Input inside the value menu", async () => {
    const sample = createSampleIssueSource()
    const patchCalls: unknown[] = []
    const originalUpdate = sample.updateIssue
    if (originalUpdate === undefined) throw new Error("sample updateIssue missing")
    const source: MatterIssueSource = {
      ...sample,
      updateIssue: (request) => {
        patchCalls.push(request)
        return originalUpdate(request)
      },
    }
    await openProperties(source)

    await click(buttonByLabel(t("editField", { field: t("field_project") })))
    const input = inputByLabel(t("field_project"))
    expect(input).toBeTruthy()
    expect(document.activeElement).toBe(input)
    await type(input as HTMLInputElement, "PRJ-1")
    await submit(input as HTMLInputElement)
    await flush()
    expect(patchCalls[0]).toMatchObject({ issueId: "ISS-21", baseRev: 1, patch: { projectId: "PRJ-1" } })
    expect(container.textContent).toContain("PRJ-1")
  })

  it("opens the status picker with the shared official Menu, walks with arrow keys and returns focus on Escape", async () => {
    await openProperties(createSampleIssueSource())
    const trigger = buttonByLabel(t("editField", { field: t("field_status") }))
    expect(trigger).toBeTruthy()
    await click(trigger)
    const menu = document.body.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).toBeTruthy()
    const items = Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
    expect(items.length).toBeGreaterThan(1)
    expect(trigger?.getAttribute("aria-haspopup")).toBe("menu")
    expect(trigger?.getAttribute("aria-expanded")).toBe("true")
    expect(items[0]?.querySelector("svg")).toBeTruthy()
    expect(items.some((item) => item.querySelector('svg[class*="check"]') !== null)).toBe(true)
    const search = document.body.querySelector<HTMLInputElement>('[role="searchbox"], [data-search-field] input')
    expect(search).toBeTruthy()
    expect(document.activeElement).toBe(search)

    await pressKey("ArrowDown")
    expect(document.activeElement).toBe(items[0])
    await pressKey("ArrowDown")
    expect(document.activeElement).toBe(items[1])
    await pressKey("ArrowUp")
    expect(document.activeElement).toBe(items[0])
    await pressKey("ArrowUp")
    expect(document.activeElement).toBe(items[items.length - 1])

    await pressKey("Escape")
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it("searches detail property options through the shared SelectMenu search field", async () => {
    await openProperties(createSampleIssueSource())
    await click(buttonByLabel(t("editField", { field: t("field_status") })))
    const search = document.body.querySelector<HTMLInputElement>('[role="searchbox"], [data-search-field] input')
    expect(search).toBeTruthy()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
      setter?.call(search, "进行")
      search?.dispatchEvent(new Event("input", { bubbles: true }))
    })
    await flush()
    const labels = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .map((item) => item.textContent?.trim())
    expect(labels).toEqual([t("status_in_progress")])
    await pressKey("Escape")
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
  })

  it("renders the GitHub issue number and outbound link from externalLinks", async () => {
    const sample = createSampleIssueSource()
    const originalGet = sample.get
    const source: MatterIssueSource = {
      ...sample,
      get: async (issueId) => {
        const detail = await originalGet(issueId)
        return {
          ...detail,
          issue: {
            ...detail.issue,
            externalLinks: [{
              provider: "github",
              kind: "issue",
              externalId: "42",
              url: "https://github.com/Ding1977/Matter-V3/issues/42",
            }],
          },
        }
      },
    }
    await openProperties(source)
    const link = container.querySelector<HTMLAnchorElement>('a[data-external-issue="github"]')
    expect(link).toBeTruthy()
    expect(link?.textContent).toContain("#42")
    expect(link?.getAttribute("href")).toBe("https://github.com/Ding1977/Matter-V3/issues/42")
    expect(link?.getAttribute("target")).toBe("_blank")
    expect(link?.getAttribute("rel")).toContain("noreferrer")
    expect(container.textContent).toContain(t("field_github"))
  })

  it("edits a date from the shared calendar picker", async () => {
    const sample = createSampleIssueSource()
    const patchCalls: unknown[] = []
    const originalUpdate = sample.updateIssue
    if (originalUpdate === undefined) throw new Error("sample updateIssue missing")
    const source: MatterIssueSource = {
      ...sample,
      updateIssue: (request) => {
        patchCalls.push(request)
        return originalUpdate(request)
      },
    }
    await openProperties(source, "ISS-18")

    await click(buttonByLabel(t("editField", { field: t("field_due") })))
    await flush()
    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
    expect(dialog).toBeTruthy()
    expect(buttonByLabel("2026-12-18", dialog ?? undefined)?.getAttribute("data-selected")).toBe("true")
    await click(buttonByLabel("2026-12-25", document.body))
    await flush()
    expect(patchCalls[0]).toMatchObject({ issueId: "ISS-18", patch: { dueDate: "2026-12-25" } })
    expect(container.textContent).toContain("2026-12-25")
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })

  it("links a project milestone by id through the same-project picker", async () => {
    const sample = createSampleIssueSource()
    const calls: Array<{ readonly issueId: string; readonly baseRev: number; readonly patch: Readonly<Record<string, unknown>> }> = []
    const updateIssue = sample.updateIssue
    if (updateIssue === undefined) throw new Error("sample updateIssue missing")
    const source: MatterIssueSource = {
      ...sample,
      updateIssue: (request) => {
        calls.push({ issueId: request.issueId, baseRev: request.baseRev, patch: request.patch as Readonly<Record<string, unknown>> })
        return updateIssue(request)
      },
    }
    await openProperties(source)
    await flush()
    await click(buttonByLabel(t("editField", { field: t("field_milestone") })))
    await flush()
    await click(buttonWithText("知识库上线"))
    await flush()
    expect(calls).toEqual([{ issueId: "ISS-21", baseRev: 1, patch: { milestoneId: "MIL-2" } }])
    expect(container.textContent).toContain("知识库上线")

    await click(buttonByLabel(t("editField", { field: t("field_milestone") })))
    await flush()
    await click(buttonWithText(t("field_noMilestone")))
    await flush()
    expect(calls[1]).toEqual({ issueId: "ISS-21", baseRev: 2, patch: { milestoneId: null } })
    expect((await source.get("ISS-21")).issue.milestoneId).toBeUndefined()
  })
})
