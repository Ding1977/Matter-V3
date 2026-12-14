// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, describe, expect, it } from "vitest"
import { DetailTemplate } from "../src/client/templates/index.ts"

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface Mounted {
  readonly container: HTMLDivElement
  readonly root: Root
}

const mounted: Mounted[] = []

/**
 * Mount one tree inside `act` so effects settle before assertions.
 * @param node - React node.
 * @returns the container and root.
 */
async function mount(node: Parameters<Root["render"]>[0]): Promise<Mounted> {
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => { root.render(node) })
  const entry = { container, root }
  mounted.push(entry)
  return entry
}

afterEach(async () => {
  for (const entry of mounted.splice(0)) {
    await act(async () => { entry.root.unmount() })
    entry.container.remove()
  }
})

describe("DetailTemplate", () => {
  it("renders the loading slot while the load is pending", async () => {
    const { container } = await mount(
      <DetailTemplate<{ title: string }>
        resourceKey="a"
        load={() => new Promise(() => undefined)}
        loading={<span>正在加载</span>}
      />,
    )
    expect(container.querySelector('[data-detail-state="loading"]')).not.toBeNull()
    expect(container.textContent).toContain("正在加载")
  })

  it("renders the found state with title, properties and body", async () => {
    const { container } = await mount(
      <DetailTemplate<{ title: string }>
        resourceKey="a"
        load={() => ({ title: "标题甲" })}
        title={({ data }) => <h1>{data.title}</h1>}
        properties={() => ({ heading: "属性", rows: [{ key: "status", label: "状态", value: "待办" }] })}
        body={() => ({ content: <p>正文甲</p> })}
      />,
    )
    expect(container.querySelector('[data-detail-state="found"]')).not.toBeNull()
    expect(container.querySelector('[data-state="ready"]')).not.toBeNull()
    expect(container.querySelector("h1")?.textContent).toBe("标题甲")
    expect(container.querySelector('[data-detail-region="properties"]')?.textContent).toContain("状态")
    expect(container.querySelector('[data-detail-unit="body"]')?.textContent).toBe("正文甲")
  })

  it("renders none when load resolves to undefined", async () => {
    const { container } = await mount(
      <DetailTemplate<{ title: string }> resourceKey="a" load={() => undefined} none={<span>不存在</span>} />,
    )
    expect(container.querySelector('[data-detail-state="none"]')).not.toBeNull()
    expect(container.textContent).toContain("不存在")
  })

  it("renders error, not none, when load rejects", async () => {
    const { container } = await mount(
      <DetailTemplate<{ title: string }>
        resourceKey="a"
        load={() => { throw new Error("boom") }}
        none={<span>不存在</span>}
        error={() => <span>加载失败</span>}
      />,
    )
    expect(container.querySelector('[data-detail-state="error"]')).not.toBeNull()
    expect(container.textContent).toContain("加载失败")
    expect(container.textContent).not.toContain("不存在")
  })

  it("retries the load when the error slot calls back", async () => {
    let attempts = 0
    const { container } = await mount(
      <DetailTemplate<{ title: string }>
        resourceKey="a"
        load={() => {
          attempts += 1
          if (attempts === 1) throw new Error("boom")
          return { title: "第二次" }
        }}
        error={(retry) => <button type="button" onClick={retry}>重试</button>}
        title={({ data }) => <h1>{data.title}</h1>}
      />,
    )
    expect(container.querySelector('[data-detail-state="error"]')).not.toBeNull()
    await act(async () => {
      container.querySelector("button")?.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    expect(container.querySelector('[data-detail-state="found"]')).not.toBeNull()
    expect(container.querySelector("h1")?.textContent).toBe("第二次")
  })
})
