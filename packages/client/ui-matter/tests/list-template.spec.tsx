import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ListTemplate, TemplateStateSlot } from "../src/client/templates/index.ts"

/**
 * 渲染一个最小列表。
 * @param extra - 覆盖模板入参。
 * @returns 静态 HTML。
 */
function render(extra: Partial<Parameters<typeof ListTemplate>[0]> = {}): string {
  return renderToStaticMarkup(
    <ListTemplate
      title="工单"
      count={2}
      rows={[
        { key: "ISS-1", title: "第一行" },
        { key: "ISS-2", title: "第二行" },
      ]}
      {...extra}
    />,
  )
}

describe("ListTemplate", () => {
  it("renders the page header, count, and one list root", () => {
    const html = render()
    expect(html).toContain('data-ui-template="header"')
    expect(html).toContain("工单")
    expect(html).toContain(">2<")
    expect(html).toContain('data-ui-template="list"')
    expect(html).toContain('data-density="normal"')
  })

  it("renders one row per key and keeps row anchors", () => {
    const html = render({
      rows: [
        { key: "ISS-1", title: "第一行", rowProps: { "data-row-id": "ISS-1" } },
        { key: "ISS-2", title: "第二行", trailing: "高" },
      ],
    })
    expect(html.match(/<li/g)).toHaveLength(2)
    expect(html).toContain('data-row-id="ISS-1"')
    expect(html).toContain("第二行")
    expect(html).toContain("高")
  })

  it("uses a button hit area when rows are clickable", () => {
    const html = render({ onRowClick: () => undefined })
    expect(html).toContain("<button")
  })

  it("does not render the body of a collapsed group", () => {
    const html = render({
      rows: undefined,
      groups: [
        { key: "todo", label: "待办", count: 1, collapsed: true, rows: [{ key: "ISS-1", title: "隐藏行" }] },
        { key: "done", label: "已完成", count: 1, rows: [{ key: "ISS-2", title: "可见行" }] },
      ],
    })
    expect(html).toContain("待办")
    expect(html).not.toContain("隐藏行")
    expect(html).toContain("可见行")
    expect(html).toContain('aria-expanded="false"')
  })

  it("renders only the state slot when the list is not ready", () => {
    const html = render({ state: "empty", empty: "还没有工单" })
    expect(html).toContain('data-ui-template="state"')
    expect(html).toContain("还没有工单")
    expect(html).not.toContain("<ul")
  })

  it("carries the compact density to the root", () => {
    expect(render({ density: "compact" })).toContain('data-density="compact"')
  })

  it("returns nothing when state is ready", () => {
    expect(renderToStaticMarkup(<TemplateStateSlot state="ready" empty="x" />)).toBe("")
  })
})
