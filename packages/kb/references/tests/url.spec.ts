import { describe, expect, it } from "vitest"
import { decodeAnchor, normalizeUrlTarget, normalizeUrlWithoutAnchor } from "../src/index.ts"

describe("normalizeUrlTarget", () => {
  it.each([
    ["HTTPS://EXAMPLE.com:443/guide/#Sec%20A", "https://example.com/guide", "Sec A"],
    ["https://example.com/guide/#", "https://example.com/guide", ""],
    ["https://example.com/guide/", "https://example.com/guide", ""],
    ["https://example.com/guide/?q=1", "https://example.com/guide?q=1", ""],
    ["https://example.com/guide/?q=", "https://example.com/guide?q=", ""],
    ["https://example.com/guide/?", "https://example.com/guide", ""],
    ["https://example.com/", "https://example.com/", ""],
    ["https://example.com", "https://example.com/", ""],
    ["https://example.com:443/", "https://example.com/", ""],
    ["http://example.com:80/a/", "http://example.com/a", ""],
    ["https://example.com:8080/a/", "https://example.com:8080/a", ""],
    ["https://example.com/a/./b/../c/", "https://example.com/a/c", ""],
    ["https://example.com/A_b", "https://example.com/A_b", ""],
    ["https://example.com/a%2Fb/", "https://example.com/a%2Fb", ""],
    ["https://example.com/a/%E4%B8%AD?q=%E4%B8%AD#%E4%B8%AD", "https://example.com/a/%E4%B8%AD?q=%E4%B8%AD", "中"],
  ])("normalizes %s", (href, targetId, anchor) => {
    expect(normalizeUrlTarget(href)).toEqual({ targetId, anchor })
  })

  it("keeps everything after the first hash in the anchor", () => {
    expect(normalizeUrlTarget("https://example.com/a#a#b")).toEqual({ targetId: "https://example.com/a", anchor: "a#b" })
    expect(normalizeUrlTarget("https://example.com/a#Sec%20A?x=1")).toEqual({ targetId: "https://example.com/a", anchor: "Sec A?x=1" })
  })

  it("keeps a non-http scheme as written by the parser", () => {
    expect(normalizeUrlTarget("mailto:User@Example.com")).toEqual({ targetId: "mailto:User@Example.com", anchor: "" })
    expect(normalizeUrlTarget("custom://Host/Path/")).toEqual({ targetId: "custom://Host/Path", anchor: "" })
  })

  it("keeps unparseable text verbatim with no anchor", () => {
    expect(normalizeUrlTarget("not a url")).toEqual({ targetId: "not a url", anchor: "" })
    expect(normalizeUrlTarget("")).toEqual({ targetId: "", anchor: "" })
  })

  it("keeps an invalid fragment escape raw instead of dropping the target", () => {
    expect(normalizeUrlTarget("https://example.com/a#%ZZ")).toEqual({ targetId: "https://example.com/a", anchor: "%ZZ" })
    expect(decodeAnchor("Sec%20A")).toBe("Sec A")
    expect(decodeAnchor("%ZZ")).toBe("%ZZ")
    expect(decodeAnchor("")).toBe("")
  })
})

describe("normalizeUrlWithoutAnchor", () => {
  it("drops the fragment", () => {
    expect(normalizeUrlWithoutAnchor("https://example.com/a/#x")).toBe("https://example.com/a")
    expect(normalizeUrlWithoutAnchor("https://example.com/a/#")).toBe("https://example.com/a")
  })
})
