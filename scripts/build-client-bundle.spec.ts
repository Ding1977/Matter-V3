import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

const dirs: string[] = []

/**
 * Build a throwaway package with one CSS Module and one component.
 * @returns the package directory and the bundle text.
 */
function buildFixture(): { readonly dir: string; readonly bundle: string } {
  const dir = mkdtempSync(join(tmpdir(), "matter-client-bundle-"))
  dirs.push(dir)
  mkdirSync(join(dir, "src"), { recursive: true })
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "@fixture/panel",
    private: true,
    type: "module",
    dsh: { client: { entry: "./src/index.ts", platform: "web", inject: [] } },
  }))
  writeFileSync(join(dir, "src", "panel.module.css"), [
    "/* 注释里的 .root 不该被当成选择器改写 */",
    ".root { color: red; }",
    ".row:hover { color: blue; }",
    "@media (max-width: 767px) { .title { flex: 1 1 0; } }",
    "",
  ].join("\n"))
  writeFileSync(join(dir, "src", "index.ts"), [
    'import css from "./panel.module.css"',
    'export const keys = css',
    'export const label = "面板"',
    "",
  ].join("\n"))
  execFileSync(process.execPath, [resolve("scripts/build-client-bundle.mjs"), dir], { cwd: resolve(".") })
  return { dir, bundle: readFileSync(join(dir, "lib", "client.js"), "utf8") }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("build-client-bundle", () => {
  it("wraps the script in the DSH module loader shape", () => {
    const { bundle } = buildFixture()
    expect(bundle.startsWith("window.__ModuleLoader__.load({")).toBe(true)
    expect(bundle).toContain('id:"@fixture/panel"')
    expect(bundle).toContain("factory:require=>{var module={exports:{}};")
    expect(bundle).toContain("return module.exports},")
  })

  it("publishes the stylesheet through meta().stylesheets", () => {
    const { bundle } = buildFixture()
    expect(bundle).toContain('meta:()=>({stylesheets:{')
    expect(bundle).toContain('"src/panel.module.css":{text:()=>')
  })

  it("scopes class names with one prefix per stylesheet and strips comments", () => {
    const { bundle } = buildFixture()
    const scope = bundle.match(/"([A-Z][A-Za-z]{5})_root"/)?.[1]
    expect(scope).toBeDefined()
    expect(bundle).toContain(`.${String(scope)}_root {`)
    expect(bundle).toContain(`.${String(scope)}_row:hover`)
    expect(bundle).toContain(`.${String(scope)}_title`)
    // 注释在产物里不保留：它引用的类名已被改写，留着只会误导。
    expect(bundle).not.toContain("注释里的")
    // 数字片段不是类选择器，不能被改写。
    expect(bundle).toContain("max-width: 767px")
  })

  it("exports the same mapping the stylesheet uses", () => {
    const { bundle } = buildFixture()
    const scope = bundle.match(/"([A-Z][A-Za-z]{5})_root"/)?.[1]
    expect(bundle).toMatch(new RegExp(`"root":\\s*"${String(scope)}_root"`))
    expect(bundle).toMatch(new RegExp(`"row":\\s*"${String(scope)}_row"`))
    expect(bundle).toMatch(new RegExp(`"title":\\s*"${String(scope)}_title"`))
  })

  it("fails loudly when the manifest has no client entry", () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-client-bundle-bad-"))
    dirs.push(dir)
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@fixture/bad", private: true }))
    expect(() => execFileSync(process.execPath, [resolve("scripts/build-client-bundle.mjs"), dir], {
      cwd: resolve("."),
      stdio: "pipe",
    })).toThrow()
  })
})
