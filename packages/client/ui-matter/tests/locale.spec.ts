import { describe, expect, it, vi } from "vitest"
import { en, zh } from "../src/client/locale.ts"

describe("matter.panel dictionaries", () => {
  it("keeps the zh and en key sets identical", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})
