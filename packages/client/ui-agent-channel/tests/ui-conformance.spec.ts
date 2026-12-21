import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = fileURLToPath(new URL("../src/client/", import.meta.url))
const components = ["ChannelPanel.tsx", "ChannelPolicyEditor.tsx", "WebhookManagement.tsx", "UsageLedger.tsx", "DispatcherHealth.tsx"] as const
const read = (name: string): string => readFileSync(root + name, "utf8")
const css = read("AgentChannel.module.css")

describe("native Agent Channels frontend conformance", () => {
  it("uses DSH theme, radius, focus and frame geometry tokens without hard-coded colors or global tokens", () => {
    for (const token of [
      "--dsw-alias-label-primary", "--dsw-alias-label-secondary", "--dsw-alias-label-tertiary",
      "--dsw-alias-bg-base", "--dsw-alias-bg-layer-1", "--dsw-alias-bg-layer-2", "--dsw-alias-bg-mask-1",
      "--dsw-alias-border-l1", "--dsw-alias-border-l2", "--dsw-alias-border-l3", "--dsw-alias-border-l4",
      "--dsw-alias-state-business-primary", "--dsw-alias-state-warn-primary", "--dsw-alias-state-success-primary",
      "--dsw-alias-state-error-primary", "--dsw-alias-interactive-bg-hover", "--dsw-alias-interactive-bg-hover-danger",
      "--dsw-alias-button-primary-fill", "--dsw-alias-button-primary-hover", "--dsw-alias-label-primary-foreground",
      "--dsw-radius-sm", "--dsw-radius-md", "--dsw-radius-lg", "--dsw-radius-panel",
      "--dsw-elevation-prominent", "--dsw-mask-blur", "--dsw-focus-ring-width",
      "--dsw-font-family", "--ds-font-family-code", "--dsh-content-font-size",
      "--dsh-frame-top-clearance", "--dsh-frame-leading-clearance",
    ]) expect(css).toContain(`var(${token}`)
    // Package CSS consumes host roles only: no raw hex/rgb/hsl colors and no new global custom properties.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toMatch(/\brgba?\(|\bhsla?\(|\bCanvas(?:Text|Face)?\b/)
    expect(css).not.toMatch(/^\s*--[A-Za-z_][\w-]*\s*:/m)
    // Hover fills stay behind pointer-capable media queries.
    expect(css).toContain("@media (hover: hover)")
    expect(css).toContain("@media (pointer: coarse)")
    expect(css).toContain("@media (prefers-reduced-motion: reduce)")
    expect(css).toContain("@container agent-channel (max-width: 760px)")
  })

  it("uses CSS Module classes only, with no inline visual styles or compound selectors the DSH bundler would leave unscoped", () => {
    for (const name of components) {
      const source = read(name)
      expect(source).toContain('import css from "./AgentChannel.module.css"')
      expect(source).not.toMatch(/\bstyle=/)
      expect(source).not.toMatch(/\bCSSProperties\b/)
    }
    // The shared builder scopes `.class` selectors, not class suffixes after an element or another class.
    expect(css).not.toMatch(/[A-Za-z0-9_-]\.[A-Za-z_]/)
    const declared = new Set([...css.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(match => match[1]))
    const referenced = new Set<string>()
    for (const name of components) {
      for (const match of read(name).matchAll(/css\.([A-Za-z][\w]*)/g)) referenced.add(match[1] ?? "")
    }
    expect([...referenced].filter(name => !declared.has(name))).toEqual([])
    expect([...declared].filter(name => !referenced.has(name))).toEqual([])
  })

  it("never selects on localized text and styles inputs through stable data hooks", () => {
    expect(css).not.toMatch(/[\u3400-\u9fff]/)
    expect(css).not.toContain("aria-label")
    for (const hook of ["data-webhook-url-input", "data-webhook-events-input", "data-webhook-edit-url", "data-webhook-edit-events", "data-channel-policy-rule-name"]) {
      expect(css).toContain(`[${hook}]`)
      expect(components.some(name => read(name).includes(hook))).toBe(true)
    }
  })
})
