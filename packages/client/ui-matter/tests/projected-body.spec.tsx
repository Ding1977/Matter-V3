// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { ProjectionNodeDto } from "@matter/references-controller/types"
import { createTranslator, en as enDictionary } from "../src/client/locale.ts"
import { ProjectedBody } from "../src/client/views/ProjectedBody.tsx"
import { installDomShims } from "./dom-env.ts"

const t = createTranslator()
const en = createTranslator(enDictionary)
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  installDomShims()
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

async function render(props: Parameters<typeof ProjectedBody>[0]): Promise<void> {
  await act(async () => { root.render(<ProjectedBody {...props} />) })
}

function text(): string {
  return container.textContent ?? ""
}

/** CSS Modules class names are hashed in jsdom, so locate a paragraph by its data attribute. */
function paragraph(): HTMLParagraphElement | null {
  return container.querySelector('[data-projection-node="paragraph"]')
}

describe("ProjectedBody", () => {
  it("renders headings, paragraphs, ordered and unordered lists, todo, quote, code", async () => {
    const nodes: ProjectionNodeDto[] = [
      { kind: "heading", level: 1, inline: [{ kind: "text", text: "一级标题" }] },
      { kind: "heading", level: 3, inline: [{ kind: "text", text: "三级标题" }] },
      { kind: "heading", level: 6, inline: [{ kind: "text", text: "六级标题" }] },
      { kind: "paragraph", inline: [{ kind: "text", text: "普通段落" }] },
      { kind: "list", ordered: false, items: [{ inline: [{ kind: "text", text: "甲" }] }, { inline: [{ kind: "text", text: "乙" }] }] },
      { kind: "list", ordered: true, start: 3, items: [{ inline: [{ kind: "text", text: "丙" }] }] },
      { kind: "todo", checked: true, inline: [{ kind: "text", text: "已完成" }] },
      { kind: "todo", checked: false, inline: [{ kind: "text", text: "待办" }] },
      { kind: "quote", inline: [{ kind: "text", text: "引用一句" }] },
      { kind: "code", code: "const a = 1\nconst b = 2", language: "ts" },
      { kind: "divider" },
    ]
    await render({ nodes, contentStatus: "ok", t })
    expect(container.querySelector("h1")?.textContent).toBe("一级标题")
    expect(container.querySelector("h3")?.textContent).toBe("三级标题")
    expect(container.querySelector("h6")?.textContent).toBe("六级标题")
    expect(paragraph()?.textContent).toBe("普通段落")
    expect(container.querySelector("ul")?.textContent).toBe("甲乙")
    const ol = container.querySelector("ol")
    expect(ol?.getAttribute("start")).toBe("3")
    expect(ol?.textContent).toBe("丙")
    const boxes = [...container.querySelectorAll('input[type="checkbox"]')] as HTMLInputElement[]
    expect(boxes).toHaveLength(2)
    expect(boxes[0]?.checked).toBe(true)
    expect(boxes[1]?.checked).toBe(false)
    expect(boxes[0]?.disabled).toBe(true)
    expect(container.querySelector("blockquote")?.textContent).toBe("引用一句")
    expect(container.querySelector("pre code")?.textContent).toBe("const a = 1\nconst b = 2")
    expect(container.querySelector("pre")?.getAttribute("data-language")).toBe("ts")
    expect(container.querySelector("hr")).not.toBeNull()
  })

  it("renders inline marks: bold, italic, underline, strike, code, colour and hard breaks", async () => {
    const nodes: ProjectionNodeDto[] = [{
      kind: "paragraph",
      inline: [
        { kind: "text", text: "粗", marks: ["bold"] },
        { kind: "text", text: "斜", marks: ["italic"] },
        { kind: "text", text: "下划线", marks: ["underline"] },
        { kind: "text", text: "删除线", marks: ["strike"] },
        { kind: "code", text: "行内码", marks: ["code"] },
        { kind: "text", text: "红色", marks: [], color: "#c00" },
        { kind: "text", text: "粗斜", marks: ["bold", "italic"] },
        { kind: "hardBreak" },
        { kind: "mention", memberId: "USR-2", label: "小明", text: "@小明" },
      ],
    }]
    await render({ nodes, contentStatus: "ok", t })
    const p = paragraph()
    expect(p?.querySelector("strong")?.textContent).toBe("粗")
    expect(p?.querySelector("em")?.textContent).toBe("斜")
    expect(p?.querySelector("u")?.textContent).toBe("下划线")
    expect(p?.querySelector("s")?.textContent).toBe("删除线")
    expect(p?.querySelector("code")?.textContent).toBe("行内码")
    const colored = [...(p?.querySelectorAll("span[style]") ?? [])].find((el) => el.textContent === "红色")
    expect(colored).toBeTruthy()
    expect((colored as HTMLElement).style.color).toBe("rgb(204, 0, 0)")
    const nested = [...(p?.querySelectorAll("strong em, em strong") ?? [])]
    expect(nested.some((el) => el.textContent === "粗斜")).toBe(true)
    expect(p?.querySelector("br")).not.toBeNull()
    const mention = p?.querySelector("[data-member-id]")
    expect(mention?.getAttribute("data-member-id")).toBe("USR-2")
    expect(mention?.textContent).toBe("@小明")
  })

  it("keeps links clickable with their href and label; empty href stays literal text", async () => {
    const nodes: ProjectionNodeDto[] = [{
      kind: "paragraph",
      inline: [
        { kind: "link", href: "https://example.com/a#sec", text: "示例" },
        { kind: "text", text: "与" },
        { kind: "link", href: "", text: "没有地址" },
        { kind: "text", text: "与" },
        { kind: "link", text: "缺地址字段" },
      ],
    }]
    await render({ nodes, contentStatus: "ok", t })
    const links = [...container.querySelectorAll("a")]
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/a#sec")
    expect(links[0]?.textContent).toBe("示例")
    expect(links[0]?.getAttribute("target")).toBe("_blank")
    expect(links[0]?.getAttribute("rel")).toContain("noreferrer")
    expect(text()).toContain("没有地址")
    expect(text()).toContain("缺地址字段")
  })

  it("renders tables with header row, images with captions, callouts with tone", async () => {
    const nodes: ProjectionNodeDto[] = [
      { kind: "table", rows: [{ cells: ["列一", "列二"] }, { cells: ["甲", "乙"] }, { cells: ["丙", "丁", "多出的"] }] },
      { kind: "image", url: "https://example.com/a.png", caption: "配图" },
      { kind: "image", url: "https://example.com/b.png" },
      { kind: "callout", tone: "warn", inline: [{ kind: "text", text: "注意" }] },
      { kind: "callout", tone: "unknown-tone", inline: [{ kind: "text", text: "未知语气" }] },
    ]
    await render({ nodes, contentStatus: "ok", t })
    expect([...container.querySelectorAll("th")].map((el) => el.textContent)).toEqual(["列一", "列二"])
    const rows = [...container.querySelectorAll("tbody tr")]
    expect(rows).toHaveLength(2)
    expect([...rows[0]!.querySelectorAll("td")].map((el) => el.textContent)).toEqual(["甲", "乙"])
    expect(rows[1]?.textContent).toBe("丙丁多出的")
    const images = [...container.querySelectorAll("img")]
    expect(images).toHaveLength(2)
    expect(images[0]?.getAttribute("src")).toBe("https://example.com/a.png")
    expect(images[0]?.getAttribute("alt")).toBe("配图")
    expect(container.querySelector("figcaption")?.textContent).toBe("配图")
    expect(images[1]?.getAttribute("alt")).toBe("")
    const callouts = [...container.querySelectorAll('[role="note"]')]
    expect(callouts[0]?.getAttribute("data-tone")).toBe("warn")
    expect(callouts[0]?.textContent).toBe("注意")
    expect(callouts[1]?.getAttribute("data-tone")).toBe("unknown-tone")
  })

  it("shows unsupported block type and literal text instead of dropping it", async () => {
    const nodes: ProjectionNodeDto[] = [
      { kind: "unsupported", blockType: "fileRef", text: "ASSET-9" },
      { kind: "unsupported", blockType: "diagram" },
      { kind: "mystery", text: "未知节点原文" },
      { kind: "unsupported" },
    ]
    await render({ nodes, contentStatus: "ok", t })
    const boxes = [...container.querySelectorAll("[data-projection-unsupported]")]
    expect(boxes).toHaveLength(4)
    expect(boxes[0]?.getAttribute("data-projection-unsupported")).toBe("fileRef")
    expect(boxes[0]?.textContent).toContain("fileRef")
    expect(boxes[0]?.textContent).toContain("ASSET-9")
    expect(boxes[1]?.textContent).toContain("diagram")
    expect(boxes[2]?.getAttribute("data-projection-unsupported")).toBe("mystery")
    expect(boxes[2]?.textContent).toContain("未知节点原文")
    expect(boxes[3]?.textContent).toContain("unsupported")
  })

  it("renders toggle titles as visible text and keeps following children", async () => {
    const nodes: ProjectionNodeDto[] = [
      { kind: "toggle", inline: [{ kind: "text", text: "折叠标题" }] },
      { kind: "paragraph", inline: [{ kind: "text", text: "折叠里的正文" }] },
    ]
    await render({ nodes, contentStatus: "ok", t })
    expect(container.querySelector("[data-toggle]")?.textContent).toBe("折叠标题")
    expect(text()).toContain("折叠里的正文")
  })

  it("shows an explicit notice when the stored body is unreadable", async () => {
    await render({ nodes: [], contentStatus: "source-unavailable", t })
    const notice = container.querySelector('[data-projection-status="source-unavailable"]')
    expect(notice?.textContent).toBe(t("projectionSourceUnavailable"))
    expect(notice).not.toBeNull()
    expect(container.querySelector("[data-projection-body]")).toBeNull()
  })

  it("shows the empty hint for empty ok bodies and tolerates missing optional fields", async () => {
    await render({ nodes: [], contentStatus: "ok", t })
    expect(text()).toBe(t("descriptionEmpty"))
    await render({ nodes: [{ kind: "paragraph" }, { kind: "list" }, { kind: "table", rows: [] }, { kind: "todo", inline: [] }], contentStatus: "ok", t })
    expect(paragraph()?.textContent).toBe("")
    expect(container.querySelector("ul")).toBeNull()
    expect(container.querySelector("table")).toBeNull()
    expect(container.querySelector('input[type="checkbox"]')).not.toBeNull()
  })

  it("renders author text literally without interpreting HTML", async () => {
    const nodes: ProjectionNodeDto[] = [
      { kind: "paragraph", inline: [{ kind: "text", text: "<img src=x onerror=alert(1)>" }] },
      { kind: "paragraph", inline: [{ kind: "link", href: "javascript:alert(1)", text: "危险链接" }] },
    ]
    await render({ nodes, contentStatus: "ok", t })
    expect(text()).toContain("<img src=x onerror=alert(1)>")
    expect(container.querySelector("img")).toBeNull()
    expect(text()).toContain("危险链接")
    expect(container.querySelectorAll("a")).toHaveLength(0)
  })

  it("uses the English dictionary for notices when overrides are supplied", async () => {
    await render({ nodes: [], contentStatus: "source-unavailable", t: en })
    expect(container.textContent).toBe("This body can’t be read right now; it may be damaged or missing")
    await render({ nodes: [], contentStatus: "ok", t: en })
    expect(container.textContent).toBe("No description")
  })

  it("renders non-web link schemes as literal text rather than anchors", async () => {
    const nodes: ProjectionNodeDto[] = [{
      kind: "paragraph",
      inline: [
        { kind: "link", href: "javascript:alert(1)", text: "脚本链接" },
        { kind: "link", href: "mailto:ops@example.com", text: "邮件" },
        { kind: "link", href: "  https://example.com/x  ", text: "首尾空白" },
      ],
    }]
    await render({ nodes, contentStatus: "ok", t })
    const links = [...container.querySelectorAll("a")]
    expect(links.map((el) => el.getAttribute("href"))).toEqual(["mailto:ops@example.com", "  https://example.com/x  "])
    expect(text()).toContain("脚本链接")
  })
})
