// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IssueDetailDto, IssueDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { MatterPage } from "../src/client/views/MatterPage.tsx"
import { WorkspaceView } from "../src/client/views/WorkspaceView.tsx"

const t = createTranslator()

const ISSUE: IssueDto = {
  id: "ISS-1",
  workspaceId: "default",
  title: "关单验收",
  status: "todo",
  issueType: "task",
  priority: "p2",
  areas: [],
  labels: [],
  rev: 4,
  contentRev: 2,
  createdAt: 1,
  updatedAt: 1,
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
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
    for (let index = 0; index < 8; index += 1) await Promise.resolve()
  })
}

function buttonWith(text: string): HTMLButtonElement | undefined {
  return Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes(text))
}

function control(label: string): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | undefined {
  return Array.from(container.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(
    "input, select, textarea",
  )).find((element) => element.getAttribute("aria-label") === label)
}

async function setControlValue(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | undefined,
  value: string,
): Promise<void> {
  if (element === undefined) throw new Error("control is missing")
  const prototype = element instanceof HTMLSelectElement
    ? HTMLSelectElement.prototype
    : element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set
  await act(async () => {
    setter?.call(element, value)
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
  })
  await flush()
}

async function click(element: Element | null | undefined): Promise<void> {
  expect(element).toBeTruthy()
  await act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
  })
  await flush()
}

function dragEvent(type: string, dataTransfer: Record<string, unknown>): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, "dataTransfer", { value: dataTransfer })
  return event
}

describe("detail status changes", () => {
  it("moves to another status using baseRev, then re-reads before showing the result", async () => {
    let current = ISSUE
    const setStatus = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["setStatus"]>>[0]) => {
      current = { ...current, status: input.status, rev: current.rev + 1 }
      return current
    })
    const get = vi.fn(async () => ({ issue: current, assignees: [], links: [] }))
    const source: MatterIssueSource = { list: () => Promise.resolve([current]), get, setStatus }
    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId={ISSUE.id} />)
    })
    await flush()

    await setControlValue(control("更改状态"), "in_progress")
    expect(setStatus).toHaveBeenCalledWith({ issueId: "ISS-1", baseRev: 4, status: "in_progress" })
    expect(get).toHaveBeenCalledWith("ISS-1", { refresh: true })
    expect((control("更改状态") as HTMLSelectElement).value).toBe("in_progress")
  })

  it("keeps the authoritative write revision when the follow-up read fails", async () => {
    let current = ISSUE
    let failNextRead = false
    let readsToFail = 1
    const setStatus = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["setStatus"]>>[0]) => {
      current = { ...current, status: input.status, rev: current.rev + 1 }
      if (readsToFail > 0) {
        failNextRead = true
        readsToFail -= 1
      }
      return current
    })
    const get = vi.fn(async () => {
      if (failNextRead) {
        failNextRead = false
        throw Object.assign(new Error("read offline"), { code: "client/transport" })
      }
      return { issue: current, assignees: [], links: [] }
    })
    const source: MatterIssueSource = { list: () => Promise.resolve([current]), get, setStatus }
    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId={ISSUE.id} />)
    })
    await flush()

    await setControlValue(control("更改状态"), "in_progress")
    expect((control("更改状态") as HTMLSelectElement).value).toBe("in_progress")
    expect(container.textContent).toContain("工单已更新，但最新详情没有读到")

    await setControlValue(control("更改状态"), "in_review")
    expect(setStatus).toHaveBeenLastCalledWith({ issueId: "ISS-1", baseRev: 5, status: "in_review" })
    expect(container.textContent).not.toContain("工单已更新，但最新详情没有读到")
  })

  it("shows an actionable close gate and closes only after an explicit reason", async () => {
    let current = ISSUE
    const setStatus = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["setStatus"]>>[0]) => {
      if (input.status === "done" && (input.noDeliverableReason === undefined || input.noDeliverableReason === "")) {
        throw Object.assign(new Error("needs a deliverable or reason"), { code: "issue/deliverable-required" })
      }
      current = { ...current, status: input.status, rev: current.rev + 1 }
      return current
    })
    const get = vi.fn(async () => ({ issue: current, assignees: [], links: [] }))
    const source: MatterIssueSource = {
      list: () => Promise.resolve([current]),
      get,
      setStatus,
      documents: async () => { throw new Error("documents offline") },
    }
    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId={ISSUE.id} />)
    })
    await flush()

    await setControlValue(control("更改状态"), "done")
    expect(setStatus).toHaveBeenCalledWith({ issueId: "ISS-1", baseRev: 4, status: "done" })
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("完成工单前需要交付物或理由")
    expect(container.textContent).toContain("文档列表暂时读不到")
    expect((control("更改状态") as HTMLSelectElement).value).toBe("todo")

    await click(buttonWith("填写理由并关单"))
    expect(setStatus).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("请填写无交付物理由")

    await setControlValue(control("无交付物理由"), "这轮只验收界面，没有交付物")
    await click(buttonWith("填写理由并关单"))
    expect(setStatus).toHaveBeenLastCalledWith({
      issueId: "ISS-1",
      baseRev: 4,
      status: "done",
      noDeliverableReason: "这轮只验收界面，没有交付物",
    })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    expect((control("更改状态") as HTMLSelectElement).value).toBe("done")
  })

  it("links a deliverable first, re-reads its new revision, then closes", async () => {
    let current = ISSUE
    let links: IssueDetailDto["links"] = []
    let rev = 4
    const setStatus = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["setStatus"]>>[0]) => {
      if (!links.some((link) => link.role === "deliverable") && input.noDeliverableReason === undefined) {
        throw Object.assign(new Error("needs a deliverable or reason"), { code: "issue/deliverable-required" })
      }
      current = { ...current, status: input.status, rev: rev + 1 }
      rev += 1
      return current
    })
    const get = vi.fn(async () => ({ issue: { ...current, rev }, assignees: [], links }))
    const linkDocument = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["linkDocument"]>>[0]) => {
      links = [...links, { documentId: input.documentId, role: input.role }]
      rev += 1
    })
    const source: MatterIssueSource = {
      list: () => Promise.resolve([current]),
      get,
      setStatus,
      linkDocument,
      documents: async () => [{ id: "DOC-1", title: "交付文档" }],
    }
    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId={ISSUE.id} />)
    })
    await flush()
    await setControlValue(control("更改状态"), "done")

    expect(container.querySelector('[role="dialog"]')).toBeTruthy()
    await click(buttonWith("挂为交付物并关单"))
    expect(linkDocument).toHaveBeenCalledWith({ issueId: "ISS-1", documentId: "DOC-1", role: "deliverable" })
    const lastSetStatus = setStatus.mock.calls.at(-1)?.[0]
    expect(lastSetStatus).toEqual({ issueId: "ISS-1", baseRev: 5, status: "done" })
    expect(container.querySelector('[role="dialog"]')).toBeNull()
    const listText = Array.from(container.querySelectorAll("[data-matter-links] li"))
      .map((item) => item.textContent)
      .join(" ")
    expect(listText).toContain("交付文档")
    expect(listText).toContain("交付物")
  })
})

describe("list revision handoff", () => {
  it("refreshes the list revision after a detail link write so a following status move succeeds", async () => {
    let current = ISSUE
    let links: IssueDetailDto["links"] = []
    const list = vi.fn(async () => [current])
    const get = vi.fn(async () => ({ issue: current, assignees: [], links }))
    const linkDocument = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["linkDocument"]>>[0]) => {
      links = [...links, { documentId: input.documentId, role: input.role }]
      current = { ...current, rev: current.rev + 1 }
    })
    const setStatus = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["setStatus"]>>[0]) => {
      current = { ...current, status: input.status, rev: current.rev + 1 }
      return current
    })
    const source: MatterIssueSource = {
      list,
      get,
      linkDocument,
      unlinkDocument: async () => true,
      setStatus,
      projects: async () => [],
      documents: async () => [{ id: "DOC-1", title: "交付文档" }],
    }
    await act(async () => {
      root.render(<MatterPage source={source} sourceKind="remote" t={t} />)
    })
    await flush()
    // Open the work item from its row button rather than any header control.
    await click(Array.from(container.querySelectorAll("button"))
      .find((button) => button.textContent?.includes("ISS-1") && button.textContent.includes("关单验收")))
    await flush()
    await click(buttonWith("添加关联"))
    expect(current.rev).toBe(5)
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2)

    await click(buttonWith("返回列表"))
    await flush()
    expect(list.mock.calls.length).toBeGreaterThanOrEqual(2)
    await click(Array.from(container.querySelectorAll("button[role=tab]"))
      .find((button) => button.textContent?.trim() === "看板"))
    await setControlValue(control("移动工单 ISS-1"), "in_progress")
    expect(setStatus).toHaveBeenCalledWith({ issueId: "ISS-1", baseRev: 5, status: "in_progress" })
    expect(container.querySelector('section[data-status="in_progress"] button[data-issue-id="ISS-1"]')).toBeTruthy()
  })
})

describe("linked-document editor", () => {
  it("adds a link with a chosen role, then removes it and re-reads after each write", async () => {
    let detail: IssueDetailDto = {
      issue: { ...ISSUE, rev: 4 },
      assignees: [],
      links: [{ documentId: "DOC-1", role: "deliverable" }],
    }
    const get = vi.fn(async () => detail)
    const linkDocument = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["linkDocument"]>>[0]) => {
      detail = {
        ...detail,
        issue: { ...detail.issue, rev: detail.issue.rev + 1 },
        links: [...detail.links, { documentId: input.documentId, role: input.role }],
      }
    })
    const unlinkDocument = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["unlinkDocument"]>>[0]) => {
      detail = {
        ...detail,
        issue: { ...detail.issue, rev: detail.issue.rev + 1 },
        links: detail.links.filter((link) => !(link.documentId === input.documentId && link.role === input.role)),
      }
      return true
    })
    const source: MatterIssueSource = {
      list: () => Promise.resolve([detail.issue]),
      get,
      linkDocument,
      unlinkDocument,
      documents: async () => [{ id: "DOC-1", title: "交付文档" }, { id: "DOC-2", title: "参考文档" }],
    }
    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId="ISS-1" />)
    })
    await flush()

    expect(control("选择文档")?.value).toBe("DOC-2")
    await setControlValue(control("关联角色"), "reference")
    await click(buttonWith("添加关联"))
    expect(linkDocument).toHaveBeenCalledWith({ issueId: "ISS-1", documentId: "DOC-2", role: "reference" })
    expect(get).toHaveBeenCalledWith("ISS-1", { refresh: true })
    expect(Array.from(container.querySelectorAll("[data-matter-links] li")).map((item) => item.textContent).join(" "))
      .toContain("参考文档")
    expect(container.textContent).toContain("参考")

    const remove = container.querySelector('button[aria-label="移除 参考文档"]')
    await click(remove)
    expect(unlinkDocument).toHaveBeenCalledWith({ issueId: "ISS-1", documentId: "DOC-2", role: "reference" })
    const listText = Array.from(container.querySelectorAll("[data-matter-links] li")).map((item) => item.textContent).join(" ")
    expect(listText).toContain("交付文档")
    expect(listText).not.toContain("参考文档")
  })

  it("shows a link failure and keeps the existing link on screen", async () => {
    const detail: IssueDetailDto = {
      issue: { ...ISSUE, rev: 4 },
      assignees: [],
      links: [{ documentId: "DOC-1", role: "deliverable" }],
    }
    const linkDocument = vi.fn(async () => {
      throw Object.assign(new Error("document is unavailable"), { code: "gateway/bad-request" })
    })
    const source: MatterIssueSource = {
      list: async () => [detail.issue],
      get: async () => detail,
      linkDocument,
      unlinkDocument: async () => true,
      documents: async () => [{ id: "DOC-1", title: "交付文档" }, { id: "DOC-2", title: "参考文档" }],
    }
    await act(async () => {
      root.render(<IssueDetailView source={source} t={t} issueId="ISS-1" />)
    })
    await flush()
    await click(buttonWith("添加关联"))
    expect(linkDocument).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("关联文档失败")
    expect(container.textContent).toContain("document is unavailable")
    expect(Array.from(container.querySelectorAll("[data-matter-links] li"))
      .map((item) => item.textContent).join(" ")).toContain("交付文档")
  })
})

describe("board status movement", () => {
  it("always offers a move menu and a drag path; dropping on done opens the gate instead of completing", async () => {
    let current = ISSUE
    const setStatus = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["setStatus"]>>[0]) => {
      if (input.status === "done" && input.noDeliverableReason === undefined) {
        throw Object.assign(new Error("needs a deliverable or reason"), { code: "issue/deliverable-required" })
      }
      current = { ...current, status: input.status, rev: current.rev + 1 }
      return current
    })
    const get = vi.fn(async () => ({ issue: current, assignees: [], links: [] }))
    const source: MatterIssueSource = {
      list: async () => [current],
      get,
      setStatus,
      projects: async () => [],
      documents: async () => [],
    }
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    const boardTab = Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
      .find((button) => button.textContent?.trim() === "看板")
    await click(boardTab)

    expect(control("移动工单 ISS-1")).toBeTruthy()
    const card = container.querySelector<HTMLButtonElement>('button[data-issue-id="ISS-1"]')
    const wrapper = card?.closest('[draggable="true"]')
    expect(wrapper).toBeTruthy()
    const dataTransfer = {
      effectAllowed: "",
      dropEffect: "",
      setData: vi.fn(),
      getData: vi.fn(() => "ISS-1"),
    }
    await act(async () => {
      wrapper?.dispatchEvent(dragEvent("dragstart", dataTransfer))
    })
    await flush()
    const doneColumn = container.querySelector('section[data-status="done"]')
    expect(doneColumn).toBeTruthy()
    await act(async () => {
      doneColumn?.dispatchEvent(dragEvent("dragover", dataTransfer))
      doneColumn?.dispatchEvent(dragEvent("drop", dataTransfer))
    })
    await flush()

    expect(setStatus).toHaveBeenLastCalledWith({ issueId: "ISS-1", baseRev: 4, status: "done" })
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain("完成工单前需要交付物或理由")
    expect(container.querySelector('section[data-status="todo"] button[data-issue-id="ISS-1"]')).toBeTruthy()
    expect(container.querySelector('section[data-status="done"] button[data-issue-id="ISS-1"]')).toBeNull()

    await setControlValue(control("无交付物理由"), "看板拖到完成时没有交付物")
    await click(buttonWith("填写理由并关单"))
    expect(current.status).toBe("done")
    expect(container.querySelector('section[data-status="done"] button[data-issue-id="ISS-1"]')).toBeTruthy()
  })

  it("moves a card without a gate when dropped on a non-done column", async () => {
    let current = ISSUE
    const setStatus = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["setStatus"]>>[0]) => {
      current = { ...current, status: input.status, rev: current.rev + 1 }
      return current
    })
    const source: MatterIssueSource = {
      list: async () => [current],
      get: async () => ({ issue: current, assignees: [], links: [] }),
      setStatus,
      projects: async () => [],
    }
    await act(async () => {
      root.render(<WorkspaceView source={source} sourceKind="remote" t={t} onOpenIssue={() => undefined} />)
    })
    await flush()
    await click(Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="tab"]'))
      .find((button) => button.textContent?.trim() === "看板"))
    const wrapper = container.querySelector('button[data-issue-id="ISS-1"]')?.closest('[draggable="true"]')
    const dataTransfer = { effectAllowed: "", dropEffect: "", setData: vi.fn(), getData: vi.fn(() => "ISS-1") }
    await act(async () => { wrapper?.dispatchEvent(dragEvent("dragstart", dataTransfer)) })
    await flush()
    const column = container.querySelector('section[data-status="in_progress"]')
    await act(async () => {
      column?.dispatchEvent(dragEvent("dragover", dataTransfer))
      column?.dispatchEvent(dragEvent("drop", dataTransfer))
    })
    await flush()
    expect(setStatus).toHaveBeenCalledWith({ issueId: "ISS-1", baseRev: 4, status: "in_progress" })
    expect(container.querySelector('section[data-status="in_progress"] button[data-issue-id="ISS-1"]')).toBeTruthy()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })
})
