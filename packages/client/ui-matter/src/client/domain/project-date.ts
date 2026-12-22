/**
 * Readable project plan-date labels. A project date stores a civil date plus a
 * granularity (`ProjectDateResolution`); the label states only the precision
 * the plan actually claims, so a month-resolution start reads "2026 年 12 月"
 * instead of its canonical "2026-12-01" storage value.
 *
 * @module @matter/ui-matter/client/domain/project-date
 */

const EN_MONTHS: readonly string[] = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
]

/**
 * Format a project plan date for display at its stored granularity.
 * @param value - civil `YYYY-MM-DD`, or undefined/empty when unscheduled.
 * @param resolution - stored granularity; defaults to `day`.
 * @param locale - UI locale (Chinese when it starts with `zh`).
 * @returns a readable label, or the original value when it is not a valid civil date.
 */
export function projectPlanDateLabel(value: string | undefined, resolution: string | undefined, locale: string): string {
  if (value === undefined || value === "") return ""
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (match === null) return value
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return value
  const zh = locale.toLowerCase().startsWith("zh")
  switch (resolution ?? "day") {
    case "month":
      return zh ? `${String(year)} 年 ${String(month)} 月` : `${EN_MONTHS[month - 1]} ${String(year)}`
    case "quarter": {
      const quarter = Math.floor((month - 1) / 3) + 1
      return zh ? `${String(year)} 年 Q${String(quarter)}` : `Q${String(quarter)} ${String(year)}`
    }
    case "half_year": {
      const half = month <= 6 ? 1 : 2
      return zh ? `${String(year)} 年${half === 1 ? "上半年" : "下半年"}` : `H${String(half)} ${String(year)}`
    }
    case "year":
      return zh ? `${String(year)} 年` : String(year)
    default:
      return value
  }
}
