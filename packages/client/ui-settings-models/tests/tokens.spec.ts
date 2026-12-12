import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const source = readFileSync(
  fileURLToPath(new URL("../src/client/apply/ModelsSection.ts", import.meta.url)),
  "utf8",
)
const cssStart = source.indexOf("const css = `")
const cssEnd = source.indexOf("`\n\n/** One labeled card. */")
const css = source.slice(cssStart, cssEnd)
const markup = source.slice(cssEnd)

/** Class names the stylesheet declares. */
function declaredClasses(style: string): ReadonlySet<string> {
  return new Set([...style.matchAll(/\.(dsh-[a-z0-9-]+)/g)].map((match) => match[1] as string))
}

/** Class names the rendered markup references. */
function referencedClasses(component: string): ReadonlySet<string> {
  const names = new Set<string>()
  for (const match of component.matchAll(/"([^"]*)"/g)) {
    for (const name of (match[1] as string).split(/\s+/)) {
      if (name.startsWith("dsh-")) names.add(name)
    }
  }
  return names
}

describe("Models section styling", () => {
  it("reaches colors only through design tokens", () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\brgba?\(/)
    expect(css).not.toMatch(/\bhsla?\(/)
  })

  it("pairs full-round radii with the round corner shape", () => {
    const rules = css.split("}")
    for (const rule of rules) {
      if (!rule.includes("border-radius:999px")) continue
      expect(rule).toContain("corner-shape:round")
    }
  })

  it("takes every font shorthand from a role token", () => {
    for (const match of css.matchAll(/font:(?!inherit)([^;}]+)/g)) {
      expect(match[1]?.trim()).toMatch(/^var\(--dsw-font-/)
    }
  })

  it("never animates all properties", () => {
    expect(css).not.toMatch(/transition:\s*all\b/)
  })

  it("declares exactly the classes the markup uses", () => {
    const declared = declaredClasses(css)
    const referenced = referencedClasses(markup)
    expect([...declared].filter((name) => !referenced.has(name))).toEqual([])
    expect([...referenced].filter((name) => !declared.has(name))).toEqual([])
  })
})
