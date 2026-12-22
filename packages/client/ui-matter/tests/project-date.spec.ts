import { describe, expect, it } from "vitest"
import { projectPlanDateLabel } from "../src/client/domain/project-date.ts"

describe("projectPlanDateLabel", () => {
  it("renders day dates as their civil date", () => {
    expect(projectPlanDateLabel("2026-12-26", "day", "zh")).toBe("2026-12-26")
    expect(projectPlanDateLabel("2026-12-26", undefined, "en")).toBe("2026-12-26")
  })

  it("states only the precision claimed by coarser granularities", () => {
    expect(projectPlanDateLabel("2026-12-01", "month", "zh")).toBe("2026 年 12 月")
    expect(projectPlanDateLabel("2026-04-01", "quarter", "zh")).toBe("2026 年 Q2")
    expect(projectPlanDateLabel("2026-07-01", "half_year", "zh")).toBe("2026 年下半年")
    expect(projectPlanDateLabel("2026-01-01", "year", "zh")).toBe("2026 年")
    expect(projectPlanDateLabel("2026-12-01", "month", "en-US")).toBe("Dec 2026")
    expect(projectPlanDateLabel("2026-04-01", "quarter", "en-US")).toBe("Q2 2026")
    expect(projectPlanDateLabel("2026-07-01", "half_year", "en-US")).toBe("H2 2026")
    expect(projectPlanDateLabel("2026-01-01", "year", "en-US")).toBe("2026")
  })

  it("keeps missing or invalid dates harmless", () => {
    expect(projectPlanDateLabel(undefined, "month", "zh")).toBe("")
    expect(projectPlanDateLabel("", "day", "zh")).toBe("")
    expect(projectPlanDateLabel("not-a-date", "month", "zh")).toBe("not-a-date")
    expect(projectPlanDateLabel("2026-13-01", "month", "zh")).toBe("2026-13-01")
  })
})
