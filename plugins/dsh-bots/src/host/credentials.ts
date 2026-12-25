/**
 * Credential lookup helpers shared by S5b adapters and Automations.
 *
 * Secrets are resolved on demand from `ctx.credentials` (or an injected test
 * resolver); they are never stored in config, domain rows, logs, or errors.
 */
import type { Context } from '@deepseek-ai/cordis'
import { getHostService } from './home-session.ts'

interface CredentialsLike {
  resolve?(ref: string): Promise<{ readonly value?: string } | string | undefined> | { readonly value?: string } | string | undefined
}

/** Optional resolver override for tests or a deployment-provided credential seam. */
export type CredentialResolver = (ref: string) => Promise<string | undefined> | string | undefined

/** Normalize a credentials service result to a trimmed non-empty string or undefined. */
export function credentialValueOf(resolved: unknown): string | undefined {
  if (typeof resolved === 'string') {
    const trimmed = resolved.trim()
    return trimmed.length === 0 ? undefined : trimmed
  }
  if (typeof resolved === 'object' && resolved !== null && 'value' in resolved) {
    const value = (resolved as { readonly value?: unknown }).value
    if (typeof value === 'string') {
      const trimmed = value.trim()
      return trimmed.length === 0 ? undefined : trimmed
    }
  }
  return undefined
}

/**
 * Resolve one credential reference without ever throwing or logging the value.
 * @param ctx - plugin context that may provide `credentials`.
 * @param ref - non-secret credential reference name.
 * @param override - optional injected resolver.
 * @returns trimmed token value, or undefined when unavailable.
 */
export async function resolveCredential(
  ctx: Context | unknown,
  ref: string,
  override?: CredentialResolver,
): Promise<string | undefined> {
  if (typeof ref !== 'string' || ref.trim().length === 0) return undefined
  try {
    if (override !== undefined) return credentialValueOf(await override(ref))
    const credentials = getHostService<CredentialsLike>(ctx, 'credentials')
    if (credentials?.resolve === undefined) return undefined
    return credentialValueOf(await credentials.resolve(ref))
  } catch {
    return undefined
  }
}

/** Alias used by S5b adapters and Automations. */
export const resolveCredentialRef = resolveCredential
