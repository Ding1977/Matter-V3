/**
 * Redaction and logging helpers. No log line, error message, or diagnostic
 * payload may carry a real provider key, virtual key, or bearer token.
 *
 * @module @matter/llm-gateway/logs
 */

/** A sink receiving one already-formatted log line. */
export type LogSink = (line: string) => void

/** Minimal logger passed through gateway services. */
export interface Logger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\b(?:vk|sk|pt|dt|jt)-[A-Za-z0-9_-]{6,}\b/g,
  /(Bearer\s+)[^\s"',}]+/gi,
  /(x-api-key["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
  /((?:api[_-]?key|authorization|token)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
]

/**
 * Remove credential-shaped values from arbitrary diagnostic text.
 * @param text - raw log or error message.
 * @param extraSecrets - exact secret values to redact in addition to patterns.
 * @returns text safe to log.
 */
export function redactSecrets(text: string, extraSecrets: readonly (string | undefined)[] = []): string {
  let out = String(text)
  for (const secret of extraSecrets) {
    if (typeof secret === "string" && secret.length >= 4) out = out.split(secret).join("[redacted]")
  }
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, "$1[redacted]")
  return out
}

/**
 * Truncate and redact a diagnostic message for logs or error details.
 * @param value - thrown value or message.
 * @param maxLength - maximum characters kept.
 * @param extraSecrets - exact secrets to redact too.
 */
export function safeMessage(value: unknown, maxLength = 200, extraSecrets: readonly (string | undefined)[] = []): string {
  const raw = value instanceof Error ? value.message : typeof value === "string" ? value : String(value)
  return redactSecrets(raw, extraSecrets).replace(/\s+/g, " ").trim().slice(0, maxLength)
}

/**
 * Create a redacting logger. Writes to stderr by default so stdout stays clean.
 * @param sink - optional line sink; defaults to `console.error`.
 */
export function createLogger(sink?: LogSink): Logger {
  const write = sink ?? ((line: string) => {
    process.stderr.write(`${redactSecrets(line)}\n`)
  })
  const emit = (level: string, message: string): void => {
    write(`[llm-gateway] ${level} ${redactSecrets(message)}`)
  }
  return {
    info: (message) => emit("info", message),
    warn: (message) => emit("warn", message),
    error: (message) => emit("error", message),
  }
}

/** Logger that drops every line, used by tests and embedded consumers. */
export const silentLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
}
