/**
 * Storage-key normalization for provider and model identities. These are the
 * only functions that may build a catalog key; other packages reuse them.
 *
 * @module @matter/llm-catalog-kit/keys
 */

const MAX_PROVIDER_LENGTH = 128
const MAX_MODEL_LENGTH = 256

/** Reject a key part that cannot be represented safely as one path segment. */
function assertKeyPart(value: string, label: "provider" | "model", maxLength: number): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} id must be a non-empty string`)
  }
  if (value.length > maxLength) {
    throw new Error(`${label} id must be at most ${String(maxLength)} characters`)
  }
  if (value === "." || value === "..") {
    throw new Error(`${label} id must not be "." or ".."`)
  }
  if (value.includes("\0")) {
    throw new Error(`${label} id must not contain a NUL character`)
  }
  return value
}

/** Canonical, path-safe storage key for one provider. */
export function providerKeyOf(provider: string): string {
  return encodeURIComponent(assertKeyPart(provider, "provider", MAX_PROVIDER_LENGTH))
}

/** Canonical, path-safe storage key for one model within a provider. */
export function modelKeyOf(provider: string, model: string): string {
  return `${providerKeyOf(provider)}/${encodeURIComponent(assertKeyPart(model, "model", MAX_MODEL_LENGTH))}`
}
