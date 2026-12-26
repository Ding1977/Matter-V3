/**
 * In-process Bots metrics for §16.13. Labels are rendered as Prometheus-style
 * `name{label=value}` keys in the snapshot; values are numeric only and never
 * carry message bodies, payloads, or secrets.
 */

/** Minimal logger surface used by wake and scheduler services. */
export interface BotsLogger {
  info?(message: string, ...args: unknown[]): void
  warn?(message: string, ...args: unknown[]): void
  debug?(message: string, ...args: unknown[]): void
}

function labelKey(name: string, labels?: Readonly<Record<string, string>>): string {
  if (labels === undefined) return name
  const entries = Object.entries(labels).filter(([, value]) => value.length > 0).sort(([left], [right]) => left.localeCompare(right))
  if (entries.length === 0) return name
  return `${name}{${entries.map(([key, value]) => `${key}=${value}`).join(',')}}`
}

/** Minimal process-local counter/gauge registry. */
export class BotsMetrics {
  private readonly values = new Map<string, number>()

  /**
   * Increment one counter.
   * @param name - metric name.
   * @param by - positive increment.
   * @param labels - optional label set.
   */
  increment(name: string, by: number = 1, labels?: Readonly<Record<string, string>>): void {
    const key = labelKey(name, labels)
    this.values.set(key, (this.values.get(key) ?? 0) + by)
  }

  /**
   * Set one gauge value.
   * @param name - metric name.
   * @param value - current numeric value.
   * @param labels - optional label set.
   */
  set(name: string, value: number, labels?: Readonly<Record<string, string>>): void {
    this.values.set(labelKey(name, labels), value)
  }

  /**
   * Read one metric value.
   * @param name - metric name.
   * @param labels - optional label set.
   * @returns current value, or 0 when never set.
   */
  get(name: string, labels?: Readonly<Record<string, string>>): number {
    return this.values.get(labelKey(name, labels)) ?? 0
  }

  /** Snapshot all process-local metric values. */
  snapshot(): Readonly<Record<string, number>> {
    return Object.fromEntries([...this.values.entries()].sort(([left], [right]) => left.localeCompare(right)))
  }
}
