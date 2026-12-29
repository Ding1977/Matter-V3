import { describe, expect, it } from "vitest"
import { parseBlockArray, type Block, type InlineNode } from "../src/index.ts"
import { DEFAULT_EMAIL_THEME, renderEmailHtml } from "../src/render-html.ts"

const inline = (text: string) => [{ type: "text" as const, text }]

/** One valid block of every one of the 28 schema types. */
function allBlocks(): readonly Block[] {
  return parseBlockArray([
    { id: "p", rev: 1, type: "paragraph", inline: inline("段落正文") },
    { id: "h", rev: 1, type: "heading", level: 2, inline: inline("标题") },
    { id: "ul", rev: 1, type: "bulletList", items: [inline("项目一"), inline("项目二")] },
    { id: "ol", rev: 1, type: "orderedList", start: 3, items: [inline("第三项")] },
    { id: "td", rev: 1, type: "todo", checked: true, inline: inline("待办") },
    { id: "q", rev: 1, type: "quote", inline: inline("引用文字") },
    { id: "d", rev: 1, type: "divider" },
    { id: "c", rev: 1, type: "code", code: "let a = 1", language: "ts" },
    { id: "img", rev: 1, type: "image", url: "https://example.test/pic.png", caption: "图片说明" },
    { id: "ir", rev: 1, type: "issueRef", ref: "ISS-1" },
    { id: "dr", rev: 1, type: "docRef", ref: "DOC-1" },
    { id: "mm", rev: 1, type: "mermaid", code: "graph TD; A-->B;", caption: "流程图" },
    { id: "co", rev: 1, type: "callout", tone: "warn", inline: inline("注意") },
    { id: "tb", rev: 1, type: "table", rows: [["列一", "列二"], ["甲", "乙"]] },
    { id: "vw", rev: 1, type: "view", ref: "V-1" },
    { id: "vid", rev: 1, type: "video", url: "https://example.test/v.mp4", caption: "演示视频" },
    { id: "aud", rev: 1, type: "audio", url: "https://example.test/a.mp3", caption: "音频" },
    { id: "pdf", rev: 1, type: "pdf", url: "https://example.test/a.pdf", page: 2 },
    { id: "bm", rev: 1, type: "bookmark", url: "https://example.test/page", caption: "书签" },
    { id: "att", rev: 1, type: "attachment", asset: "asset-1", name: "报告.pdf", mime: "application/pdf" },
    { id: "cols", rev: 1, type: "columns", children: [{ id: "col-p", rev: 1, type: "paragraph", inline: inline("分栏内容") }] },
    { id: "math", rev: 1, type: "math", tex: "a^2 + b^2" },
    { id: "toc", rev: 1, type: "toc" },
    { id: "bc", rev: 1, type: "breadcrumb" },
    { id: "sync", rev: 1, type: "syncedBlock", ref: "block-1", children: [{ id: "sync-p", rev: 1, type: "paragraph", inline: inline("同步块内容") }] },
    { id: "tpl", rev: 1, type: "template", ref: "T-1", name: "周报模板" },
    { id: "emb", rev: 1, type: "embed", url: "https://example.test/embed", html: "<script>alert(1)</script>" },
    { id: "tg", rev: 1, type: "toggle", title: "折叠标题", children: [{ id: "tg-p", rev: 1, type: "paragraph", inline: inline("折叠内容") }] },
  ])
}

describe("renderEmailHtml", () => {
  it("renders a standalone table-layout document with inline styles only", () => {
    const html = renderEmailHtml([{ id: "p", rev: 1, type: "paragraph", inline: inline("Hello") }], { title: "主题 <x>" })
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true)
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).toContain('name="viewport"')
    expect(html).toContain("<title>主题 &lt;x&gt;</title>")
    expect(html).toContain('<table role="presentation" width="100%"')
    expect(html).toContain("max-width:600px")
    expect(html).toContain("width:100%")
    expect(html).toContain("padding:28px 32px")
    expect(html).not.toContain("<style")
    expect(html).not.toContain("class=")
    expect(html).not.toContain("<script")
    expect(html).not.toContain("<link")
  })

  it("maps all 28 block types without dropping content", () => {
    const html = renderEmailHtml(allBlocks())
    for (const text of [
      "段落正文", "<h2", "标题", "<ul", "项目一", '<ol start="3"', "第三项", "☑", "待办",
      "<blockquote", "引用文字", "<hr", "<pre", "let a = 1", 'data-language="ts"',
      '<img src="https://example.test/pic.png"', "图片说明", "Issue ISS-1", "Document DOC-1",
      "graph TD; A--&gt;B;", "流程图", "注意", "<table", "列一", "甲", "View V-1",
      "演示视频", "音频", "Page 2", "书签", "报告.pdf", "application/pdf", "分栏内容",
      "a^2 + b^2", "Table of contents", "Breadcrumb", "同步块内容", "周报模板",
      "https://example.test/embed", "折叠标题", "折叠内容",
    ]) {
      expect(html, text).toContain(text)
    }
    // embed.html is never emitted as markup or text.
    expect(html).not.toContain("<script>alert(1)</script>")
    expect(html).not.toContain("alert(1)")
  })

  it("renders inline marks, colors, mentions, links, inline code and hard breaks", () => {
    const inlineRich: InlineNode[] = [
      { type: "text", text: "粗体", marks: [{ type: "bold" }, { type: "italic" }, { type: "underline" }, { type: "strike" }, { type: "code" }] },
      { type: "text", text: "彩色", marks: [{ type: "color", value: "#e03131" }] },
      { type: "text", text: "坏色", marks: [{ type: "color", value: "red;background:url(javascript:alert(1))" }] },
      { type: "mention", memberId: "m-1", label: "张三" },
      { type: "link", href: "https://example.test/a?x=1&y=2", children: [{ type: "text", text: "链接" }] },
      { type: "code", text: "const x = 1" },
      { type: "hardBreak" },
      { type: "text", text: "下一行" },
    ]
    const html = renderEmailHtml([{ id: "p", rev: 1, type: "paragraph", inline: inlineRich }])
    expect(html).toContain("<strong><em><u><s><code")
    expect(html).toContain(">粗体</code></s></u></em></strong>")
    expect(html).toContain('<span style="color:#e03131;">彩色</span>')
    expect(html).toContain("坏色")
    expect(html).not.toContain("background:url")
    expect(html).toContain("@张三")
    expect(html).toContain('href="https://example.test/a?x=1&amp;y=2"')
    expect(html).toContain(">链接</a>")
    expect(html).toContain("const x = 1")
    expect(html).toContain("<br>下一行")
  })

  it("escapes every text and attribute and rejects dangerous protocols", () => {
    const html = renderEmailHtml(parseBlockArray([
      { id: "p", rev: 1, type: "paragraph", inline: [
        { type: "text", text: `<script>alert("x")</script> & 'q'` },
        { type: "link", href: "javascript:alert(1)", children: [{ type: "text", text: "危险链接" }] },
        { type: "link", href: "data:text/html,<b>x</b>", children: [{ type: "text", text: "数据链接" }] },
        { type: "link", href: "https://example.test/x\" onclick=\"evil()", children: [{ type: "text", text: "带引号" }] },
      ] },
      { id: "img1", rev: 1, type: "image", url: "javascript:alert(1)", caption: `<b>图</b>` },
      { id: "img2", rev: 1, type: "image", url: "data:image/png;base64,AAAA", caption: "数据图" },
      { id: "c", rev: 1, type: "code", code: "<script>evil()</script>", language: '"><script>' },
    ]))
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39;")
    expect(html).not.toContain("<script>")
    expect(html).not.toContain("javascript:")
    expect(html).not.toContain("data:text")
    expect(html).not.toContain("data:image")
    expect(html).toContain("危险链接")
    expect(html).toContain("数据链接")
    expect(html).toContain("带引号")
    expect(html).not.toContain('onclick="evil()')
    // Runtime data that bypassed schema validation still cannot break out of attributes.
    const runtimeStart = renderEmailHtml([{
      id: "ol", rev: 1, type: "orderedList",
      start: '1"><script>alert(1)</script>' as unknown as number,
      items: [[{ type: "text", text: "列表项" }]],
    }])
    expect(runtimeStart).toContain('start="1&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"')
    expect(runtimeStart).not.toContain("<script>")
    expect(html).toContain("&lt;b&gt;图&lt;/b&gt;")
    expect(html).toContain("&lt;script&gt;evil()&lt;/script&gt;")
    expect(html).toContain('data-language="&quot;&gt;&lt;script&gt;"')
    expect(html).not.toContain("<b>图</b>")
  })

  it("blocks network images and adds a strict CSP in preview, keeping outgoing mail unchanged", () => {
    const blocks = parseBlockArray([
      { id: "img", rev: 1, type: "image", url: "https://tracker.example/pixel.png", caption: "追踪图" },
      { id: "cid", rev: 1, type: "image", url: "cid:inline-1" },
    ])

    const outgoing = renderEmailHtml(blocks)
    expect(outgoing).toContain('src="https://tracker.example/pixel.png"')
    expect(outgoing).not.toContain("Content-Security-Policy")

    const preview = renderEmailHtml(blocks, { preview: true })
    expect(preview).toContain('http-equiv="Content-Security-Policy"')
    expect(preview).toContain("default-src 'none'")
    expect(preview).toContain('name="referrer" content="no-referrer"')
    expect(preview).not.toContain('<img src="https://tracker.example/pixel.png"')
    expect(preview).toContain('data-preview-blocked="image"')
    expect(preview).toContain('data-blocked-src="https://tracker.example/pixel.png"')
    expect(preview).toContain('src="cid:inline-1"')
  })

  it("keeps relative URLs as text unless resolveUrl produces a whitelisted absolute URL", () => {
    const blocks = parseBlockArray([
      { id: "p", rev: 1, type: "paragraph", inline: [
        { type: "link", href: "/docs/guide", children: [{ type: "text", text: "相对链接" }] },
        { type: "link", href: "mailto:team@example.test", children: [{ type: "text", text: "邮件" }] },
        { type: "link", href: "tel:+123456", children: [{ type: "text", text: "电话" }] },
      ] },
      { id: "img", rev: 1, type: "image", url: "/assets/a.png", caption: "相对图" },
    ])
    const without = renderEmailHtml(blocks)
    expect(without).not.toContain('href="/docs/guide"')
    expect(without).toContain("相对链接")
    expect(without).toContain('href="mailto:team@example.test"')
    expect(without).toContain('href="tel:+123456"')
    expect(without).not.toContain('<img src="/assets/a.png"')
    expect(without).toContain("相对图")

    const withResolver = renderEmailHtml(blocks, {
      resolveUrl: url => url.startsWith("/") ? `https://example.test${url}` : undefined,
    })
    expect(withResolver).toContain('href="https://example.test/docs/guide"')
    expect(withResolver).toContain('src="https://example.test/assets/a.png"')

    const rejected = renderEmailHtml(blocks, { resolveUrl: () => "javascript:alert(1)" })
    expect(rejected).not.toContain("javascript:")
    expect(rejected).not.toContain('href="javascript')
    expect(rejected).not.toContain("<img src=\"javascript")
  })

  it("accepts cid images while rejecting cid links", () => {
    const html = renderEmailHtml(parseBlockArray([
      { id: "img", rev: 1, type: "image", url: "cid:inline-1" },
      { id: "p", rev: 1, type: "paragraph", inline: [
        { type: "link", href: "cid:inline-1", children: [{ type: "text", text: "cid 链接" }] },
      ] },
    ]))
    expect(html).toContain('<img src="cid:inline-1"')
    expect(html).not.toContain('href="cid:inline-1"')
  })

  it("overrides only valid theme colors and defaults to a neutral light palette", () => {
    const block: Block[] = [{ id: "p", rev: 1, type: "paragraph", inline: inline("文字") }]
    const custom = renderEmailHtml(block, { theme: { pageBg: "#fafafa", link: "red;background:url(x)" } })
    expect(custom).toContain("background-color:#fafafa")
    expect(custom).toContain(`background-color:${DEFAULT_EMAIL_THEME.surfaceBg}`)
    expect(custom).not.toContain("background:url")
    expect(DEFAULT_EMAIL_THEME.pageBg).toBe("#f3f4f6")
    expect(DEFAULT_EMAIL_THEME.surfaceBg).toBe("#ffffff")
  })

  it("renders an empty tree as a valid document shell", () => {
    const html = renderEmailHtml([])
    expect(html).toContain("<!DOCTYPE html>")
    expect(html).toContain("max-width:600px")
    expect(html).toContain("</html>")
  })

  it("escapes unknown block types into readable text", () => {
    const html = renderEmailHtml([{ id: "x", rev: 1, type: "futureBlock", html: "<script>x</script>" } as unknown as Block])
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;")
    expect(html).not.toContain("<script>x</script>")
  })

  it("falls back to heading level 1 for non-finite levels", () => {
    const html = renderEmailHtml([
      { id: "nan", rev: 1, type: "heading", level: Number.NaN, inline: inline("非有限标题") },
      { id: "inf", rev: 1, type: "heading", level: Number.POSITIVE_INFINITY, inline: inline("无穷标题") },
    ] as unknown as Block[])
    expect(html).toContain("<h1")
    expect(html).toContain("非有限标题")
    expect(html).toContain("无穷标题")
    expect(html).not.toContain("NaN")
    expect(html).not.toContain("Infinity")
  })

  it("labels a pdf link with its file name rather than the full URL", () => {
    const html = renderEmailHtml([
      { id: "pdf", rev: 1, type: "pdf", url: "https://example.test/files/report.pdf?download=1#page=2", page: 3 },
      { id: "pdf-query", rev: 1, type: "pdf", url: "?download=1" },
    ])
    expect(html).toContain(">report.pdf</a>")
    expect(html).toContain("Page 3")
    expect(html).toContain(">PDF</span>")
  })
})
