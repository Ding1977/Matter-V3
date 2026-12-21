// @vitest-environment jsdom
import { act, useState } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { MatterIssueSource } from "../src/client/contract/index.ts"
import { createTranslator } from "../src/client/locale.ts"
import { createSampleIssueSource } from "../src/client/sample.ts"
import { ColorPicker } from "../src/client/components/ColorPicker.tsx"
import { LabelsPicker } from "../src/client/components/LabelsPicker.tsx"
import { useLabelCatalog } from "../src/client/components/useLabelCatalog.ts"
import { IssueDetailView } from "../src/client/views/IssueDetailView.tsx"
import { LABEL_COLORS } from "@matter/vocab"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.body.querySelectorAll('[role="dialog"]').forEach((node) => { node.remove() })
  vi.restoreAllMocks()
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
  await act(async () => { element?.dispatchEvent(new MouseEvent("click", { bubbles: true })) })
}

async function fill(input: HTMLInputElement | null | undefined, value: string): Promise<void> {
  expect(input).toBeTruthy()
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set
    setter?.call(input, value)
    input?.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("label system controls", () => {
  it("picks colors only from the shared system palette with no free-form hex input", async () => {
    const onChange = vi.fn()
    await act(async () => { root.render(<ColorPicker label={t("labelColorLabel")} value="blue" t={t} onChange={onChange} />) })
    await click(container.querySelector('button[aria-label="颜色"]'))
    const swatches = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-label="颜色"] button'))
    expect(swatches).toHaveLength(LABEL_COLORS.length)
    expect(document.body.querySelector('[role="dialog"] input')).toBeNull()
    expect(swatches.find(button => button.getAttribute("aria-label") === "蓝")?.getAttribute("aria-pressed")).toBe("true")
    await click(swatches.find(button => button.getAttribute("aria-label") === "红"))
    expect(onChange).toHaveBeenCalledWith("red")
  })

  it("groups system and custom labels, creates a colored custom label and archives it without touching issue values", async () => {
    const sample = createSampleIssueSource()
    const calls: string[] = []
    const source: MatterIssueSource = {
      ...sample,
      listLabels: () => { calls.push("list"); return sample.listLabels!() },
      createLabel: (request) => { calls.push("create"); return sample.createLabel!(request) },
      updateLabel: (request) => { calls.push("update"); return sample.updateLabel!(request) },
      deleteLabel: (request) => { calls.push("delete"); return sample.deleteLabel!(request) },
    }
    function Harness(): React.ReactNode {
      const [selected, setSelected] = useState<readonly string[]>([])
      const catalog = useLabelCatalog(source)
      const [open, setOpen] = useState(false)
      return (
        <LabelsPicker
          source={source}
          value={selected}
          onChange={setSelected}
          customLabels={catalog.labels}
          onCustomLabelsChange={catalog.setLabels}
          t={t}
          open={open}
          onOpenChange={setOpen}
          triggerLabel={t("field_labels")}
        />
      )
    }
    await act(async () => { root.render(<Harness />) })
    await flush()
    expect(calls).toContain("list")
    await click(container.querySelector('button[aria-label="标签"]'))
    await flush()
    const menuText = document.querySelector('[role="menu"]')?.textContent ?? ""
    expect(menuText).toContain(t("labelSystemGroup"))
    expect(menuText).toContain("阻塞")

    await click(Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')).find(b => b.textContent?.trim() === "阻塞"))
    await flush()
    expect(container.querySelector('button[aria-label="标签"]')?.textContent).toContain("阻塞")

    await click(Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === t("labelManage")))
    await flush()
    const manager = document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="管理标签"]')
    expect(manager).toBeTruthy()
    const listBefore = await source.listLabels!()
    expect(listBefore.some(label => label.name === "客户端")).toBe(true)

    await fill(manager?.querySelector('input[aria-label="新标签名称"]'), "发布")
    await click(manager?.querySelector<HTMLButtonElement>('button[aria-label="颜色"]'))
    await flush()
    await click(document.body.querySelector<HTMLButtonElement>('[role="dialog"][aria-label="颜色"] button[aria-label="红"]'))
    await act(async () => { manager?.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })) })
    await flush()
    const listAfter = await source.listLabels!()
    const created = listAfter.find(label => label.name === "发布")
    expect(created).toMatchObject({ color: "red", archived: false })
    expect(manager?.textContent).toContain("发布")

    const deleteButton = manager?.querySelector<HTMLButtonElement>(`button[aria-label="${t("labelDelete")} 发布"]`)
    await click(deleteButton)
    await flush()
    const archived = (await source.listLabels!()).find(label => label.name === "发布")
    expect(archived?.archived).toBe(true)
    expect(manager?.textContent).not.toContain("发布")
    const issues = await sample.list()
    expect(issues.some(issue => issue.labels.includes("发布"))).toBe(false)
    expect(calls).toEqual(expect.arrayContaining(["create", "delete"]))
  })
})

describe("detail property pickers", () => {
  it("colors the selected type capsule like its menu option and saves area/label toggles immediately", async () => {
    const source = createSampleIssueSource()
    await act(async () => { root.render(<IssueDetailView source={source} t={t} issueId="ISS-18" />) })
    await flush()
    await flush()

    const typeTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="编辑类型"]')
    expect(typeTrigger).toBeTruthy()
    const typeLabel = typeTrigger?.textContent?.trim() ?? ""
    const triggerDot = container.querySelector<HTMLElement>('[data-prop="type"] [class*="dot"]')?.getAttribute("style")
    await click(typeTrigger)
    await flush()
    const typeItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .find(button => button.textContent?.trim() === typeLabel)
    expect(typeItem).toBeTruthy()
    expect(typeItem?.querySelector<HTMLElement>('[style*="background"]')?.getAttribute("style")).toBe(triggerDot)
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) })
    await flush()

    await click(container.querySelector('button[aria-label="编辑领域"]'))
    await flush()
    let menu = document.body.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).toBeTruthy()
    expect(Array.from(menu?.querySelectorAll("button") ?? []).some(button => button.textContent?.trim() === t("save"))).toBe(false)
    await click(Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
      .find(button => button.textContent?.trim() === "architecture"))
    await flush()
    await flush()
    expect(container.querySelector('[data-prop="areas"]')?.textContent).toContain("architecture")
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })) })
    await flush()

    await click(container.querySelector('button[aria-label="编辑标签"]'))
    await flush()
    menu = document.body.querySelector<HTMLElement>('[role="menu"]')
    expect(menu).toBeTruthy()
    expect(Array.from(menu?.querySelectorAll("button") ?? []).some(button => button.textContent?.trim() === t("save"))).toBe(false)
    await click(Array.from(menu?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
      .find(button => button.textContent?.trim() === "阻塞"))
    await flush()
    await flush()
    expect(container.querySelector('[data-prop="labels"]')?.textContent).toContain("阻塞")
  })
})
