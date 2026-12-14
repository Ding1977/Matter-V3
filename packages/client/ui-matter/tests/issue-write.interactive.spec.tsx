// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { IssueDetailDto, IssueDto, MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { IssueContentEditor, IssueCreateDialog, IssueFieldEditor } from "../src/client/views/IssueForms.tsx"
import { MatterPage } from "../src/client/views/MatterPage.tsx"

const t = createTranslator()

const ISSUE: IssueDto = {
  id: "ISS-1",
  workspaceId: "default",
  title: "原始标题",
  status: "todo",
  issueType: "feature",
  priority: "p2",
  projectId: "PRJ-1",
  dueDate: "2026-12-20",
  milestone: "M1",
  kind: "design",
  areas: ["ui"],
  labels: ["frontend"],
  md: "# 原正文",
  rev: 4,
  contentRev: 6,
  createdAt: 1,
  updatedAt: 1,
}

const DETAIL: IssueDetailDto = { issue: ISSUE, assignees: [], links: [] }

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

/** Let chained promises settle inside act. */
async function flush(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 6; index += 1) await Promise.resolve()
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

/** Set a native control value through React's listener. */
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
}

async function submit(): Promise<void> {
  const form = container.querySelector("form")
  expect(form).toBeTruthy()
  await act(async () => {
    form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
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

describe("IssueCreateDialog", () => {
  it("requires a title, keeps a stable requestId across retries and keeps the draft on failure", async () => {
    let attempts = 0
    const create = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["create"]>>[0]) => {
      attempts += 1
      if (attempts === 1) throw Object.assign(new Error("offline"), { code: "client/transport" })
      return { ...ISSUE, id: "ISS-22", title: input.title, status: "todo" }
    })
    const source = { list: () => Promise.resolve([]), get: () => Promise.resolve(DETAIL), create } as MatterIssueSource
    const onCreated = vi.fn()
    await act(async () => {
      root.render(
        <IssueCreateDialog
          source={source}
          projects={[{ id: "PRJ-1", title: "Matter V3" }]}
          t={t}
          requestId="stable-request-id"
          onClose={() => undefined}
          onCreated={onCreated}
        />,
      )
    })
    await flush()

    await submit()
    expect(create).not.toHaveBeenCalled()
    expect(container.textContent).toContain("请填写标题")

    await setControlValue(control("标题"), "新建验收工单")
    await setControlValue(control("类型"), "bug")
    await setControlValue(control("优先级"), "p0")
    await setControlValue(control("项目"), "PRJ-1")
    await setControlValue(control("截止"), "2027-01-02")
    await setControlValue(control("里程碑"), "M2")
    await setControlValue(control("分类"), "bugfix")
    await setControlValue(control("区域"), "ui, api")
    await setControlValue(control("标签"), "backend, urgent")
    await setControlValue(control("正文（Markdown）"), "# 新工单\n\n验收正文")

    await submit()
    expect(create).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("创建失败")
    expect((control("标题") as HTMLInputElement).value).toBe("新建验收工单")

    await submit()
    expect(create).toHaveBeenCalledTimes(2)
    expect(create.mock.calls[0]?.[0]).toEqual(create.mock.calls[1]?.[0])
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      requestId: "stable-request-id",
      title: "新建验收工单",
      issueType: "bug",
      priority: "p0",
      projectId: "PRJ-1",
      dueDate: "2027-01-02",
      milestone: "M2",
      kind: "bugfix",
      areas: ["ui", "api"],
      labels: ["backend", "urgent"],
      md: "# 新工单\n\n验收正文",
    })
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "ISS-22" }))
  })

  it("does not call create on the read-only sample source", async () => {
    const source = { list: () => Promise.resolve([]), get: () => Promise.resolve(DETAIL) } as MatterIssueSource
    await act(async () => {
      root.render(
        <IssueCreateDialog source={source} projects={[]} t={t} requestId="req"
          onClose={() => undefined} onCreated={() => undefined} />,
      )
    })
    await setControlValue(control("标题"), "不会保存")
    await submit()
    expect(container.textContent).toContain("示例数据不可修改")
  })
})

describe("IssueFieldEditor", () => {
  it("sends all edited metadata fields under the field revision", async () => {
    const updateFields = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["updateFields"]>>[0]) => ({
      ...ISSUE,
      ...input.patch,
      rev: input.baseRev + 1,
    }))
    const source = { list: () => Promise.resolve([]), get: () => Promise.resolve(DETAIL), updateFields } as MatterIssueSource
    const onSaved = vi.fn()
    await act(async () => {
      root.render(
        <IssueFieldEditor source={source} issue={ISSUE} projects={[{ id: "PRJ-1", title: "Matter V3" }]}
          t={t} onClose={() => undefined} onSaved={onSaved} />,
      )
    })
    await flush()

    await setControlValue(control("标题"), "改后的标题")
    await setControlValue(control("优先级"), "p1")
    await setControlValue(control("项目"), "none")
    await setControlValue(control("截止"), "2027-01-10")
    await setControlValue(control("里程碑"), "M2")
    await setControlValue(control("分类"), "bugfix")
    await setControlValue(control("区域"), "api, ui")
    await setControlValue(control("标签"), "backend")
    await submit()

    expect(updateFields).toHaveBeenCalledWith({
      issueId: "ISS-1",
      baseRev: 4,
      patch: {
        title: "改后的标题",
        priority: "p1",
        projectId: null,
        dueDate: "2027-01-10",
        milestone: "M2",
        kind: "bugfix",
        areas: ["api", "ui"],
        labels: ["backend"],
      },
    })
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ title: "改后的标题", rev: 5 }))
  })

  it("keeps the draft on conflict, reloads the latest revision, then saves intentionally", async () => {
    const latestDetail: IssueDetailDto = {
      ...DETAIL,
      issue: { ...ISSUE, title: "别人的标题", rev: 9 },
    }
    let first = true
    const updateFields = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["updateFields"]>>[0]) => {
      if (first) {
        first = false
        throw Object.assign(new Error("stale revision"), { code: "issue/conflict" })
      }
      return { ...ISSUE, ...input.patch, title: "我的草稿", rev: input.baseRev + 1 }
    })
    const get = vi.fn(async () => latestDetail)
    const source = { list: () => Promise.resolve([]), get, updateFields } as MatterIssueSource
    const onSaved = vi.fn()
    const onLatest = vi.fn()
    await act(async () => {
      root.render(
        <IssueFieldEditor source={source} issue={ISSUE} projects={[]} t={t}
          onClose={() => undefined} onSaved={onSaved} onLatest={onLatest} />,
      )
    })
    await setControlValue(control("标题"), "我的草稿")
    await submit()

    expect(updateFields).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain("工单已被更新")
    expect((control("标题") as HTMLInputElement).value).toBe("我的草稿")
    expect(onSaved).not.toHaveBeenCalled()

    await click(buttonWith("重新读取"))
    expect(get).toHaveBeenCalledWith("ISS-1", { refresh: true })
    expect(onLatest).toHaveBeenCalledWith(latestDetail)
    expect((control("标题") as HTMLInputElement).value).toBe("我的草稿")
    expect(container.textContent).toContain("最新版本")

    await submit()
    expect(updateFields.mock.calls[1]?.[0]).toEqual({
      issueId: "ISS-1",
      baseRev: 9,
      patch: { title: "我的草稿" },
    })
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})

describe("IssueContentEditor", () => {
  it("does not report a rejected Markdown write as success and keeps the text", async () => {
    const updateContent = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("Markdown 解析失败"), { code: "gateway/bad-request" }))
      .mockResolvedValueOnce({ ...ISSUE, md: "# 我的新正文", contentRev: 7 })
    const source = {
      list: () => Promise.resolve([]),
      get: () => Promise.resolve(DETAIL),
      getForEditor: vi.fn(async () => ({ id: "ISS-1", md: "# 原正文", blocksJson: "[]", contentRev: 6 })),
      updateContent,
    } as MatterIssueSource
    const onSaved = vi.fn()
    await act(async () => {
      root.render(
        <IssueContentEditor source={source} issueId="ISS-1" t={t} onClose={() => undefined} onSaved={onSaved} />,
      )
    })
    await flush()
    const textarea = document.querySelector("textarea")
    expect(textarea?.value).toBe("# 原正文")
    await setControlValue(textarea ?? undefined, "# 我的新正文")
    await submit()

    expect(updateContent).toHaveBeenCalledWith({ issueId: "ISS-1", baseContentRev: 6, md: "# 我的新正文" })
    expect(onSaved).not.toHaveBeenCalled()
    expect(container.textContent).toContain("保存失败")
    expect(container.textContent).toContain("Markdown 解析失败")
    expect(document.querySelector("textarea")?.value).toBe("# 我的新正文")

    await submit()
    expect(updateContent).toHaveBeenCalledTimes(2)
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ md: "# 我的新正文", contentRev: 7 }))
  })

  it("keeps the body draft on conflict, reloads contentRev, and can use the latest text explicitly", async () => {
    const getForEditor = vi.fn()
      .mockResolvedValueOnce({ id: "ISS-1", md: "# 原正文", blocksJson: "[]", contentRev: 6 })
      .mockResolvedValueOnce({ id: "ISS-1", md: "# 他人新稿", blocksJson: "[]", contentRev: 10 })
    const updateContent = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("stale content"), { code: "issue/conflict" }))
      .mockResolvedValueOnce({ ...ISSUE, md: "# 我的新正文", contentRev: 11 })
    const source = {
      list: () => Promise.resolve([]),
      get: () => Promise.resolve(DETAIL),
      getForEditor,
      updateContent,
    } as MatterIssueSource
    await act(async () => {
      root.render(
        <IssueContentEditor source={source} issueId="ISS-1" t={t} onClose={() => undefined} onSaved={() => undefined} />,
      )
    })
    await flush()
    await setControlValue(document.querySelector("textarea") ?? undefined, "# 我的新正文")
    await submit()

    expect(container.textContent).toContain("工单已被更新")
    expect(document.querySelector("textarea")?.value).toBe("# 我的新正文")
    await click(buttonWith("重新读取"))
    expect(getForEditor).toHaveBeenLastCalledWith("ISS-1", { refresh: true })
    expect(document.querySelector("textarea")?.value).toBe("# 我的新正文")
    expect(container.textContent).toContain("最新版本内容")
    expect(container.textContent).toContain("# 他人新稿")

    await submit()
    expect(updateContent).toHaveBeenLastCalledWith({ issueId: "ISS-1", baseContentRev: 10, md: "# 我的新正文" })
  })
})

describe("MatterPage write round trip", () => {
  it("opens the newly created issue and returns to the refreshed list", async () => {
    let rows: IssueDto[] = []
    const created: IssueDto = { ...ISSUE, id: "ISS-2", title: "只写一次的新工单", status: "todo", rev: 1, contentRev: 1 }
    const create = vi.fn(async (input: Parameters<NonNullable<MatterIssueSource["create"]>>[0]) => {
      const next = { ...created, title: input.title, projectId: input.projectId }
      rows = [...rows, next]
      return next
    })
    const source: MatterIssueSource = {
      list: vi.fn(async () => rows),
      get: vi.fn(async (id: string) => {
        const found = rows.find((row) => row.id === id) ?? ISSUE
        return { issue: found, assignees: [], links: [] }
      }),
      create,
      projects: async () => [{ id: "PRJ-1", title: "Matter V3" }],
    }
    await act(async () => {
      root.render(<MatterPage source={source} sourceKind="remote" t={t} />)
    })
    await flush()
    await click(buttonWith("新建工单"))
    expect(container.querySelector('[role="dialog"]')).toBeTruthy()
    expect(Array.from(control("项目")?.querySelectorAll("option") ?? []).map((option) => option.textContent))
      .toContain("Matter V3")
    await setControlValue(control("项目"), "PRJ-1")
    await setControlValue(control("标题"), "只写一次的新工单")
    await submit()
    await flush()

    expect(create).toHaveBeenCalledTimes(1)
    expect(create.mock.calls[0]?.[0]).toMatchObject({ projectId: "PRJ-1" })
    expect(container.querySelector('[data-matter-detail="ISS-2"]')).toBeTruthy()
    expect(container.textContent).toContain("只写一次的新工单")
    await click(buttonWith("返回列表"))
    await flush()
    expect(container.textContent).toContain("ISS-2")
    expect(container.textContent).toContain("只写一次的新工单")
  })
})
