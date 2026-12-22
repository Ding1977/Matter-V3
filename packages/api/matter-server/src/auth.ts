/**
 * Bearer token authentication for the standalone Matter service.
 *
 * Every business request resolves a personal access token to a workspace
 * membership on each call: revocation or a role change applies to the next
 * request immediately. The token itself is never stored or logged.
 *
 * @module @matter/matter-server/auth
 */

import type { IncomingMessage } from "node:http"
import type { IdentityService } from "@matter/identity"
import type { MemberRole } from "@matter/vocab"
import type { ActorContext } from "@matter/storage"

/** One authenticated caller. */
export interface AuthenticatedCaller {
  /** Account id from the verified token. */
  readonly userId: string
  /** Personal token id, for audit and revocation diagnostics. */
  readonly tokenId: string
  /** Workspace the role was resolved in. */
  readonly workspaceId: string
  /** Workspace role driving policy. */
  readonly role: MemberRole
  /** Token scopes; empty means the token carries the full role. */
  readonly scopes: readonly string[]
  /** Domain actor built from the caller, never from request fields. */
  readonly actor: ActorContext
}

/**
 * Read the bearer token from an authorization header value.
 * @param value - raw authorization header.
 * @returns the token, or `undefined` when absent or not Bearer.
 */
export function bearerOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const match = /^Bearer\s+(.+)$/i.exec(value.trim())
  const token = match?.[1]?.trim()
  return token === undefined || token === "" ? undefined : token
}

/**
 * Authenticate one request against the configured workspace.
 * @param identity - identity service over the Matter database.
 * @param workspaceId - workspace acted in.
 * @param req - incoming request.
 * @returns the caller, or `undefined` when the token is missing, invalid, revoked or has no membership.
 */
export function authenticate(identity: IdentityService, workspaceId: string, req: IncomingMessage): AuthenticatedCaller | undefined {
  const header = req.headers.authorization
  const token = bearerOf(typeof header === "string" ? header : header?.[0])
  if (token === undefined) return undefined
  const verified = identity.verifyPersonalToken({ token })
  if (verified === undefined) return undefined
  const principal = identity.resolvePrincipal({ workspaceId, userId: verified.userId })
  if (principal === undefined) return undefined
  return {
    userId: verified.userId,
    tokenId: verified.tokenId,
    workspaceId,
    role: principal.role,
    scopes: verified.scopes,
    actor: { kind: "member", actorId: verified.userId, workspaceId },
  }
}
