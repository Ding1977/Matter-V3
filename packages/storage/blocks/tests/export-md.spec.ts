import { describe, expect, it } from "vitest"
import { exportMarkdown, inlineToMarkdown, type Block } from "../src/index.ts"

const inline = (text: string) => [{ type: "text" as const, text }]

describe("exportMarkdown", () => {
  it("renders the basic prose group", () => {
    const blocks: Block[] = [
      { id: "h", rev: 1, type: "heading", level: 2, inline: inline("标题") },
      { id: "p", rev: 1, type: "paragraph", inline: inline("正文") },
      { id: "u", rev: 1, type: "bulletList", items: [inline("一"), inline("二")] },
      { id: "o", rev: 1, type: "orderedList", items: [inline("一")], start: 3 },
      { id: "t", rev: 1, type: "todo", checked: true, inline: inline("完成") },
      { id: "q", rev: 1, type: "quote", inline: inline("引用") },
      { id: "d", rev: 1, type: "divider" },
      { id: "c", rev: 1, type: "code", code: "const a = 1", language: "ts" },
      { id: "i", rev: 1, type: "image", url: "https://example.test/a.png", caption: "图" },
    ]

    expect(exportMarkdown(blocks)).toBe([
      "## 标题", "", "正文", "", "- 一\n- 二", "", "3. 一", "",
      "- [x] 完成", "", "> 引用", "", "---", "", "```ts\nconst a = 1\n```", "",
      "![图](https://example.test/a.png)",
    ].join("\n"))
  })

  it("renders product and extended blocks with matter references", () => {
    const blocks: Block[] = [
      { id: "ir", rev: 1, type: "issueRef", ref: "ISS-1" },
      { id: "dr", rev: 1, type: "docRef", ref: "DOC-1" },
      { id: "v", rev: 1, type: "view", ref: "V-1" },
      { id: "a", rev: 1, type: "attachment", asset: "asset-9", name: "spec.pdf" },
      { id: "to", rev: 1, type: "toc" },
      { id: "br", rev: 1, type: "breadcrumb" },
      { id: "m", rev: 1, type: "math", tex: "a^2 + b^2" },
      { id: "tp", rev: 1, type: "template", ref: "T-1", name: "模板" },
      { id: "em", rev: 1, type: "embed", url: "https://example.test/embed" },
    ]
    const markdown = exportMarkdown(blocks)

    expect(markdown).toContain("[ISS-1](matter://issue/ISS-1)")
    expect(markdown).toContain("[DOC-1](matter://doc/DOC-1)")
    expect(markdown).toContain("[视图 V-1](matter://view/V-1)")
    expect(markdown).toContain("[spec.pdf](matter://asset/asset-9)")
    expect(markdown).toContain("<!-- toc -->")
    expect(markdown).toContain("<!-- breadcrumb -->")
    expect(markdown).toContain("$$\na^2 + b^2\n$$")
    expect(markdown).toContain("[模板](matter://template/T-1)")
    expect(markdown).toContain("[embed](https://example.test/embed)")
  })

  it("renders a callout as a GitHub alert and a table with escaped pipes", () => {
    const blocks: Block[] = [
      { id: "c", rev: 1, type: "callout", tone: "warn", inline: inline("小心") },
      { id: "t", rev: 1, type: "table", rows: [["列 1", "列 2"], ["a|b", "c"]] },
    ]
    const markdown = exportMarkdown(blocks)
    expect(markdown).toContain("> [!WARNING]\n> 小心")
    expect(markdown).toContain("| 列 1 | 列 2 |")
    expect(markdown).toContain("| a\\|b | c |")
  })

  it("flattens columns, keeps toggle details, and marks a synced block", () => {
    const blocks: Block[] = [
      { id: "col", rev: 1, type: "columns", children: [
        { id: "c1", rev: 1, type: "paragraph", inline: inline("左") },
        { id: "c2", rev: 1, type: "paragraph", inline: inline("右") },
      ] },
      { id: "tg", rev: 1, type: "toggle", title: "更多", children: [
        { id: "t1", rev: 1, type: "paragraph", inline: inline("内部") },
      ] },
      { id: "sb", rev: 1, type: "syncedBlock", ref: "ISS-1", children: [
        { id: "s1", rev: 1, type: "paragraph", inline: inline("同步内容") },
      ] },
    ]
    const markdown = exportMarkdown(blocks)

    expect(markdown).toContain("  左")
    expect(markdown).toContain("  右")
    expect(markdown).toContain("<summary>更多</summary>")
    expect(markdown).toContain("  内部")
    expect(markdown).toContain("<!-- synced from matter://block/ISS-1 -->")
    expect(markdown).toContain("  同步内容")
  })

  it("renders mentions as self-contained links and drops marks Markdown cannot carry", () => {
    expect(inlineToMarkdown([
      { type: "mention", memberId: "mem-7", label: "张三" },
      { type: "text", text: "x", marks: [{ type: "bold" }, { type: "underline" }, { type: "color", value: "#f00" }] },
      { type: "hardBreak" },
      { type: "text", text: "y" },
    ])).toBe("[@张三](#member/mem-7)**x**  \ny")
  })

  it("grows the code fence past the longest backtick run", () => {
    const markdown = exportMarkdown([{ id: "c", rev: 1, type: "code", code: "a ``` b" }])
    expect(markdown.startsWith("````")).toBe(true)
    expect(markdown.endsWith("````")).toBe(true)
  })

  it("prefixes id comments when asked", () => {
    const markdown = exportMarkdown([
      { id: "p1", rev: 1, type: "paragraph", inline: inline("x") },
      { id: "tg", rev: 1, type: "toggle", title: "t", children: [
        { id: "p2", rev: 1, type: "paragraph", inline: inline("y") },
      ] },
    ], { withIds: true })

    expect(markdown).toContain("<!--bk:p1:paragraph-->")
    expect(markdown).toContain("<!--bk:tg:toggle-->")
    expect(markdown).toContain("  <!--bk:p2:paragraph-->")
  })

  it("returns an empty string for an empty tree", () => {
    expect(exportMarkdown([])).toBe("")
  })
})
