/**
 * Visible diagnostics for preflight, registration, and stream failures.
 *
 * Diagnostics never carry a credential value; callers pass already-redacted
 * text or use {@link redactSecrets} before adding an upstream message.
 *
 * @module @matter/llm-agent/diagnostics
 */

/** Stable diagnostic codes a host can route without parsing text. */
export type AgentDiagnosticCode =
  | "credential-missing"
  | "credential-invalid"
  | "catalog-empty"
  | "catalog-failed"
  | "duplicate-route"
  | "invalid-failure-table"
  | "invalid-retry-policy"
  | "invalid-effort"
  | "upstream-unavailable"
  | "quota-failed"
  | "registration-failed"
  | "stream-failed"

/** One visible diagnostic. */
export interface AgentDiagnostic {
  /** Severity used by settings and logs. */
  readonly level: "info" | "warn" | "error"
  /** Stable machine-routing code. */
  readonly code: AgentDiagnosticCode
  /** Human-readable summary with no secret material. */
  readonly message: string
  /** Route the diagnostic belongs to, when known. */
  readonly provider?: string
  /** ISO timestamp the diagnostic was recorded. */
  readonly at: string
}

/** Bounded in-memory diagnostic sink. */
export class AgentDiagnosticSink {
  private readonly entries: AgentDiagnostic[] = []
  private readonly now: () => Date
  private readonly limit: number

  /**
   * @param options - clock and retention limit.
   */
  constructor(options: { readonly now?: () => Date; readonly limit?: number } = {}) {
    this.now = options.now ?? (() => new Date())
    this.limit = options.limit ?? 100
  }

  /**
   * Record one diagnostic.
   * @param level - severity.
   * @param code - stable code.
   * @param message - redacted summary.
   * @param provider - optional route id.
   */
  add(
    level: AgentDiagnostic["level"],
    code: AgentDiagnosticCode,
    message: string,
    provider?: string,
  ): AgentDiagnostic {
    const diagnostic: AgentDiagnostic = {
      level,
      code,
      message,
      ...(provider === undefined ? {} : { provider }),
      at: this.now().toISOString(),
    }
    this.entries.push(diagnostic)
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit)
    return diagnostic
  }

  /** Snapshot of retained diagnostics in insertion order. */
  list(): readonly AgentDiagnostic[] {
    return [...this.entries]
  }

  /** Drop every retained diagnostic. */
  clear(): void {
    this.entries.length = 0
  }
}

/** Replace every non-empty secret occurrence in one diagnostic string. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let result = text
  for (const secret of secrets) {
    if (secret.length < 4) continue
    result = result.split(secret).join("[redacted]")
  }
  return result
}
