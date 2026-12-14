import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { IssueDetailTemplate } from "../src/client/templates/index.ts"

/**
 * 渲染一个最小详情页。
 * @param extra - 覆盖模板入参。
 * @returns 静态 HTML。
 */
function render(extra: Partial<Parameters<typeof IssueDetailTemplate>[0]> = {}): string {
  return renderToStaticMarkup(
    <IssueDetailTemplate
      title="接入 issue Remote 端口"
      meta="ISS-3"
      fields={[
        { key: "status", label: "状态", value: "进行中" },
        { key: "priority", label: "优先级", value: "高" },
      ]}
      body={<p>正文</p>}
      {...extra}
    />,
  )
}

describe("IssueDetailTemplate", () => {
  it("renders the header, field list, and body anchors", () => {
    const html = render()
    expect(html).toContain('data-ui-template="header"')
    expect(html).toContain('data-ui-template="fields"')
    expect(html).toContain('data-ui-template="body"')
    expect(html).toContain('data-state="ready"')
  })

  it("renders one row per field with its label and value", () => {
    const html = render()
    expect(html).toContain("状态")
    expect(html).toContain("进行中")
    expect(html).toContain("优先级")
    expect(html).toContain("高")
  })

  it("keeps a placeholder row when a field has no value", () => {
    const html = render({ fields: [{ key: "due", label: "截止" }] })
    expect(html).toContain("截止")
    expect(html).toContain("—")
  })

  it("omits the aside column when no section is given", () => {
    const html = render()
    expect(html).not.toContain('data-ui-template="aside"')
  })

  it("renders aside sections with their titles", () => {
    const html = render({
      aside: [
        { key: "assignee", title: "指派", content: "我" },
        { key: "deliverables", title: "交付物", content: "无" },
      ],
    })
    expect(html).toContain('data-ui-template="aside"')
    expect(html).toContain("指派")
    expect(html).toContain("交付物")
  })

  it("renders the loading state instead of the body", () => {
    const html = render({ state: "loading", loading: "正在加载…" })
    expect(html).toContain('data-state="loading"')
    expect(html).toContain('data-ui-template="state"')
    expect(html).not.toContain('data-ui-template="body"')
  })

  it("does not disguise an error as an empty result", () => {
    const html = render({ state: "error", error: "加载失败", empty: "没有内容" })
    expect(html).toContain("加载失败")
    expect(html).not.toContain("没有内容")
  })

  it("carries the owner data anchors on the root", () => {
    const html = render({ containerProps: { "data-matter-detail": "issue" } })
    expect(html).toContain('data-matter-detail="issue"')
  })
})
