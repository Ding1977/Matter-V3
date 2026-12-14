/**
 * Failure normalization, table validation, and code-based classification.
 *
 * Classification matches a vendor-native code or HTTP status, never a
 * human-readable message. Unknown failures map to the table's non-retryable
 * fallback so a new vendor error cannot silently become retryable.
 *
 * @module @matter/llm-agent/failure
 */

import { LLM_FAILURE_CODES, RETRY_CODE_CHOICES } from "@deepseek-ai/dsh-llm"
import type { LlmFailure } from "@deepseek-ai/dsh-llm"
import type { AgentFailure, FailureRule, FailureTable } from "./contract.ts"

/** How the adapter treats one classified failure. */
export type FailureDisposition = "retry" | "terminal" | "account"

/** One failure after table matching. */
export interface ClassifiedFailure {
  /** DSH failure facts with the table-selected code. */
  readonly failure: LlmFailure
  /** Whether retry policy may select another attempt. */
  readonly disposition: FailureDisposition
  /** Rule that matched, or undefined when the fallback applied. */
  readonly rule?: FailureRule
}

/** Typed vendor failure carrying serializable facts. */
export class AgentFailureError extends Error {
  /** Serializable failure facts. */
  readonly failure: AgentFailure

  /**
   * @param failure - vendor failure facts.
   * @param options - optional cause.
   */
  constructor(failure: AgentFailure, options?: ErrorOptions) {
    super(failure.message, options)
    this.name = "AgentFailureError"
    this.failure = failure
  }
}

/** Whether a string is a DSH built-in code or an `HTTP_<status>` code. */
export function isKnownFailureCode(code: string): boolean {
  return Object.hasOwn(LLM_FAILURE_CODES, code) || /^HTTP_\d{3}$/.test(code)
}

/** Whether a code is explicitly offered as a retry choice. */
export function isRetryChoice(code: string): boolean {
  return (RETRY_CODE_CHOICES as readonly string[]).includes(code)
    || code === "HTTP_429"
    || /^HTTP_5\d\d$/.test(code)
}

/**
 * Extract serializable facts from any value thrown or yielded by an upstream.
 *
 * A thrown `DOMException` carries its reason in `name` and a numeric `code`,
 * so it never has a usable string code: `AbortSignal.timeout` and an aborted
 * fetch both arrive that way. Those two names map to the DSH codes that own
 * their retry behaviour instead of falling through to `UNKNOWN`.
 */
export function normalizeAgentFailure(error: unknown): AgentFailure {
  if (error instanceof AgentFailureError) return error.failure
  if (error !== null && typeof error === "object") {
    const code = Reflect.get(error, "code")
    const message = Reflect.get(error, "message")
    const status = Reflect.get(error, "status")
    const providerCode = Reflect.get(error, "providerCode")
    const retryAfterMs = Reflect.get(error, "retryAfterMs")
    const requestId = Reflect.get(error, "requestId")
    const name = Reflect.get(error, "name")
    const signalCode = typeof name === "string" ? SIGNAL_FAILURE_CODES[name] : undefined
    return {
      code: typeof code === "string" && code.length > 0
        ? code
        : signalCode ?? "UNKNOWN",
      message: typeof message === "string" && message.length > 0 ? message : "agent upstream failed",
      ...(typeof status === "number" ? { status } : {}),
      ...(typeof providerCode === "string" ? { providerCode } : {}),
      ...(typeof retryAfterMs === "number" ? { retryAfterMs } : {}),
      ...(typeof requestId === "string" ? { requestId } : {}),
    }
  }
  return { code: "UNKNOWN", message: String(error) }
}

/** Failure codes owned by the two `DOMException` names a request can raise. */
const SIGNAL_FAILURE_CODES: Readonly<Record<string, string>> = {
  TimeoutError: "TIMEOUT",
  AbortError: "ABORTED",
}

/** Validate one failure table before an upstream may register. */
export function validateFailureTable(table: FailureTable): string[] {
  const errors: string[] = []
  if (table.provider.trim() === "") errors.push("failure table provider must be non-empty")
  if (table.rules.length === 0) errors.push("failure table needs at least one rule")
  if (table.fallbackCode !== "UNKNOWN") errors.push("failure table fallbackCode must be UNKNOWN")
  const seen = new Set<string>()
  for (const [index, rule] of table.rules.entries()) {
    const label = `failure rule ${index}`
    if (!isKnownFailureCode(rule.code)) errors.push(`${label}: unknown failure code ${JSON.stringify(rule.code)}`)
    if (rule.providerCode === undefined && rule.status === undefined) {
      errors.push(`${label}: needs providerCode or status`)
    }
    if (rule.status !== undefined && (!Number.isInteger(rule.status) || rule.status < 100 || rule.status > 599)) {
      errors.push(`${label}: status must be an HTTP status`)
    }
    if (rule.retryable && !isRetryChoice(rule.code)) {
      errors.push(`${label}: ${rule.code} is not a retry choice`)
    }
    if (rule.accountFault !== undefined && rule.accountFault !== "rate-limit" && rule.retryable) {
      errors.push(`${label}: quota and auth faults cannot be retryable`)
    }
    const matcher = `${rule.providerCode ?? ""}|${rule.status ?? ""}`
    if (seen.has(matcher)) errors.push(`${label}: duplicate matcher`)
    seen.add(matcher)
  }
  return errors
}

/** Classify one failure against a validated table. */
export function classifyAgentFailure(table: FailureTable, error: unknown): ClassifiedFailure {
  const failure = normalizeAgentFailure(error)
  const rule = table.rules.find((candidate) => {
    if (candidate.providerCode !== undefined && candidate.providerCode !== failure.providerCode) return false
    if (candidate.status !== undefined && candidate.status !== failure.status) return false
    return true
  })
  const explicit = rule === undefined && failure.code !== "UNKNOWN" && isKnownFailureCode(failure.code)
  const code = rule?.code ?? (explicit ? failure.code : table.fallbackCode)
  const disposition: FailureDisposition = rule?.accountFault === "quota" || rule?.accountFault === "auth"
    ? "account"
    : rule?.retryable === true || (explicit && isRetryChoice(code))
      ? "retry"
      : "terminal"
  return {
    failure: {
      code,
      message: failure.message,
      ...(failure.status === undefined ? {} : { status: failure.status }),
      ...(failure.retryAfterMs === undefined ? {} : { providerRetryAfterMs: failure.retryAfterMs }),
      ...(failure.requestId === undefined ? {} : { requestId: failure.requestId as LlmFailure["requestId"] }),
    },
    disposition,
    ...(rule === undefined ? {} : { rule }),
  }
}
