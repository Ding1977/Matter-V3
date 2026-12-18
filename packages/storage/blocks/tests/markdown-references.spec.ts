import { describe, expect, it } from "vitest"
import {
  extractMarkdownReferences,
  headingSlugs,
  parseLinkTarget,
  readMarkdown,
  resolveRepoPath,
} from "../src/index.ts"

describe("repository Markdown references", () => {
  it("computes GitHub-style heading slugs, deduplicating repeats", () => {
    expect(headingSlugs(["规范", "交付与验收", "交付与验收", "What's new?", "A_B `code` [link](x)"])).toEqual([
      "规范", "交付与验收", "交付与验收-1", "whats-new", "a_b-code-link",
    ])
  })

  it("extracts only links outside code and records headings as sections", () => {
    const md = [
      "# 规范",
      "先读 [交付计划](交付计划.md#里程碑) 和 [ADR](../adr/001.md)，再看 [网页](https://example.com/a_b?x=1)。",
      "行内 `[不是链接](x.md)` 与 ``[也不是](y.md)`` 忽略。",
      "```md",
      "[代码块里](z.md)",
      "# 不是标题",
      "```",
      "~~删除~~ [同页](#规范) ![图片](p.png) [![徽章](b.svg)](https://example.com/badge)",
      "## 下一步",
      "见 [Later](later.md)。",
      "~~~",
      "[波浪围栏里](w.md)",
      "~~~",
    ].join("\n")
    const { headings, references } = readMarkdown(md)
    expect(headings).toEqual([
      { slug: "规范", text: "规范", line: 1 },
      { slug: "下一步", text: "下一步", line: 9 },
    ])
    expect(references.map(ref => [ref.authorText, ref.href, ref.line, ref.section])).toEqual([
      ["交付计划", "交付计划.md#里程碑", 2, "规范"],
      ["ADR", "../adr/001.md", 2, "规范"],
      ["网页", "https://example.com/a_b?x=1", 2, "规范"],
      ["同页", "#规范", 8, "规范"],
      ["徽章", "https://example.com/badge", 8, "规范"],
      ["Later", "later.md", 10, "下一步"],
    ])
    expect(references[0]?.target).toEqual({ kind: "repo", path: "交付计划.md", anchor: "里程碑" })
    expect(references[2]?.target).toEqual({ kind: "url", ref: "https://example.com/a_b?x=1" })
    expect(references[3]?.target).toEqual({ kind: "anchor", anchor: "规范" })
    expect(references[5]?.snippet).toBe("见 [Later](later.md)。")
  })

  it("accepts raw HTML in repository notes without rejecting them or rewriting the source", () => {
    const md = [
      "---",
      "title: 工作流",
      "---",
      "# 工作流",
      "<details>",
      "<summary>展开看细节</summary>",
      "",
      "必须读 [仓库规范](规范.md) 并遵守 <a id=\"legacy\"></a> 锚点。",
      "</details>",
      "| 列 | 链接 |",
      "|---|---|",
      "| a | [子目录说明](sub/README.md) |",
    ].join("\r\n")
    const before = md
    const refs = extractMarkdownReferences(md)
    expect(refs.map(ref => ref.href)).toEqual(["规范.md", "sub/README.md"])
    expect(refs.map(ref => ref.line)).toEqual([8, 12])
    expect(md).toBe(before)
  })

  it("resolves repository-relative paths and parses matter links", () => {
    expect(resolveRepoPath("docs/subsystems/pm.md", "../architecture.md")).toBe("docs/architecture.md")
    expect(resolveRepoPath("docs/AGENTS.md", "./子目录/../规范.md#a")).toBe("docs/规范.md#a")
    expect(resolveRepoPath("docs/pm.md", "../../outside.md")).toBeUndefined()
    expect(resolveRepoPath("docs/pm.md", "#anchor")).toBe("docs/pm.md")
    expect(parseLinkTarget("matter://doc/DOC-1#b-2")).toEqual({ kind: "doc", ref: "DOC-1" })
    expect(parseLinkTarget("matter://issue/ISS-3")).toEqual({ kind: "issue", ref: "ISS-3" })
    expect(parseLinkTarget("https://example.com/x")).toEqual({ kind: "url", ref: "https://example.com/x" })
  })

  it("returns no references from a document with none", () => {
    expect(extractMarkdownReferences("<details><summary>x</summary></details>\n纯文本与 `code [x](y)`\n")).toEqual([])
  })
})
