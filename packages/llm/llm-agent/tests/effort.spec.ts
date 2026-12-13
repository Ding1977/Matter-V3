import { describe, expect, it } from "vitest"
import { resolveEffort, toReasoningInfo, validateEffortMapping } from "../src/effort.ts"
import { AgentFailureError } from "../src/failure.ts"
import type { EffortMapping } from "../src/contract.ts"

const MAPPING: EffortMapping = {
  efforts: [
    { id: "low", name: "Low", wire: "light" },
    { id: "high", name: "High", wire: "high" },
    { id: "off", name: "Off", wire: null },
  ],
  defaultEffort: "low",
}

describe("effort mapping", () => {
  it("uses the default when the request names no effort", () => {
    expect(resolveEffort(MAPPING)?.id).toBe("low")
  })

  it("returns the vendor wire value for an explicit effort", () => {
    expect(resolveEffort(MAPPING, "high")?.wire).toBe("high")
    expect(resolveEffort(MAPPING, "off")?.wire).toBeNull()
  })

  it("rejects an effort the catalog does not offer", () => {
    expect(() => resolveEffort(MAPPING, "max")).toThrowError(AgentFailureError)
  })

  it("projects ids and names into the DSH reasoning vocabulary", () => {
    expect(toReasoningInfo(MAPPING)).toEqual({
      efforts: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
        { id: "off", name: "Off" },
      ],
      defaultEffort: "low",
    })
  })

  it("rejects duplicate ids and a missing default", () => {
    expect(validateEffortMapping({
      efforts: [
        { id: "low", name: "Low", wire: "low" },
        { id: "low", name: "Other", wire: "low" },
      ],
      defaultEffort: "high",
    }, "efforts")).toEqual([
      "efforts: defaultEffort \"high\" is not listed",
      "efforts: duplicate effort \"low\"",
    ])
  })
})
