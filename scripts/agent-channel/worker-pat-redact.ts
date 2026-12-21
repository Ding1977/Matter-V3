/**
 * Remove Worker PAT-shaped secrets from diagnostics before they reach stderr,
 * error messages or persisted rotation reports.
 *
 * Worker PATs are 32 random bytes rendered as 64 hex characters. A failed
 * `/usr/bin/security add-generic-password ... -w <token>` call echoes the full
 * command line in Node's error message and stderr, so every external error
 * text crosses this boundary before being logged or written to evidence.
 */
const REDACTED = "[redacted]"

/** Redact bearer tokens, long hex secrets and secret-valued assignments. */
export function redactWorkerPatText(text: string): string {
  return text
    .replace(
      /(["']?)([A-Za-z0-9_]*(?:token|secret|password|passwd|authorization|pat))\1(\s*[:=]\s*)(["']?)(?:(Bearer)\s+)?([^\s"',;}]+)\4/gi,
      (_match, quote: string, key: string, separator: string, valueQuote: string, bearer: string | undefined) =>
        `${quote}${key}${quote}${separator}${valueQuote}${bearer === undefined ? "" : `${bearer} `}${REDACTED}${valueQuote}`,
    )
    .replace(/\bBearer\s+[^\s"',;}]+/gi, `Bearer ${REDACTED}`)
    .replace(/(?<![0-9A-Fa-f])[0-9A-Fa-f]{32,}(?![0-9A-Fa-f])/g, REDACTED)
}
