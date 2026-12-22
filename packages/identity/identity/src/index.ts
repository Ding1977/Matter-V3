/**
 * Identity domain.
 *
 * Accounts, workspaces and memberships, plus the two hashing seams the rest of
 * the stack depends on: passwords (slow, salted) and tokens (fast, opaque).
 *
 * ## Why the password algorithm is a seam
 *
 * The identity note asks for Argon2id. Node ships `scrypt`, not Argon2, and a
 * native addon would add a per-platform binary to both CI legs for a function
 * that is called on login only. {@link PasswordHasher} is therefore an interface
 * with one implementation; swapping in Argon2id later is one file and no schema
 * change, because the stored value already carries its algorithm and parameters.
 *
 * ## Tokens are never stored
 *
 * Session and personal-access tokens are random secrets; only
 * `sha256(secret)` reaches the database. A token hash is looked up by unique
 * index, and the plaintext exists in exactly one place: the response that
 * created it.
 *
 * @module @matter/identity
 */

import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto"
import type { MembershipCache } from "@matter/authorize"
import type { Principal as DshPrincipal } from "@deepseek-ai/dsh-typert-protocol"
import { StorageError, type ActorContext, type MatterDb, type UserRecord, type WorkspaceRecord } from "@matter/storage"
import { isTokenScope, MEMBER_ROLES, type MemberKind, type MemberRole } from "@matter/vocab"

/** Clock override, mainly for tests. */
export type Clock = () => number

/**
 * The Matter member identity a Remote call speaks for.
 *
 * Declared through `PrincipalMap` so the DSH gateway can carry it on
 * `invocation.peer.principal` without any wire field setting it: the Host code
 * that creates the Peer fixes it.
 */
export interface MatterMemberPrincipal {
  readonly kind: "matter-member"
  /** Account id (`USR-<n>`). */
  readonly memberId: string
  /** Workspace the role is held in. */
  readonly workspaceId: string
  /** Workspace role; the authorization input. */
  readonly role: MemberRole
  /** Personal token id when the Peer authenticated with a PAT rather than a session. */
  readonly tokenId?: string
  /** Token scopes when the PAT carries a non-empty narrowing list; absent means full role. */
  readonly scopes?: readonly string[]
}

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface PrincipalMap {
    /** A signed-in Matter member acting in one workspace. */
    "matter-member": MatterMemberPrincipal
  }
}

/** Failure codes raised while mapping a principal. */
export type PrincipalErrorCode =
  /** The caller carries a principal kind Matter does not know. */
  | "identity/unknown-principal"

/** Principal-mapping failure carrying a stable code. */
export class PrincipalError extends Error {
  /** Stable machine-routable failure code; route on this, never parse the message. */
  readonly code: PrincipalErrorCode

  /**
   * @param code - stable failure code.
   * @param message - human-readable detail; never parsed.
   */
  constructor(code: PrincipalErrorCode, message: string) {
    super(message)
    this.code = code
    this.name = new.target.name
  }
}

/**
 * Map one Remote invocation to the ActorContext the domain expects.
 *
 * - No invocation (in-process call, tests, direct plugin use) and the `owner`
 *   principal both answer the deployment owner, exactly as before principals existed.
 * - A `matter-member` principal answers a `member` actor with its own workspace.
 * - Any other principal kind fails loudly: silently degrading to owner would hand
 *   a stranger the deployment.
 * @param invocation - `ctx.invocation`, `undefined` outside a Remote call.
 * @param fallback - owner actor used when no non-owner principal is present.
 * @returns the actor context.
 */
export function actorOfInvocation(
  invocation: { readonly peer: { readonly principal: DshPrincipal } } | undefined,
  fallback: ActorContext,
): ActorContext {
  const principal = invocation?.peer.principal
  if (principal === undefined || principal.kind === "owner") return fallback
  if (principal.kind === "matter-member") {
    const member = principal as MatterMemberPrincipal
    return { kind: "member", actorId: member.memberId, workspaceId: member.workspaceId }
  }
  throw new PrincipalError("identity/unknown-principal", `principal kind "${String((principal as { kind?: unknown }).kind)}" is not supported by Matter`)
}

function workspaceDetails(workspace: WorkspaceRecord): WorkspaceDetails {
  return {
    workspaceId: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    ...(workspace.settings === undefined ? {} : { settings: workspace.settings }),
    createdAt: workspace.createdAt,
    updatedAt: workspace.updatedAt,
  }
}

/** Options shared by every identity operation. */
export interface IdentityOptions {
  /** Clock override. */
  readonly now?: Clock
  /** Password hasher; defaults to {@link scryptPasswordHasher}. */
  readonly passwords?: PasswordHasher
  /**
   * Membership cache shared with the gateway. When supplied, every role change
   * and removal invalidates the principal, so a revoked member stops working on
   * the next decision instead of after a TTL.
   */
  readonly memberships?: MembershipCache
}

/** One password hash as stored: algorithm, parameters, salt and digest. */
export interface PasswordHash {
  readonly algorithm: string
  /** CPU/memory parameters, serialized so a future default change stays verifiable. */
  readonly parameters: Readonly<Record<string, number>>
  /** Salt, hex. */
  readonly salt: string
  /** Digest, hex. */
  readonly digest: string
}

/** Password hashing seam. */
export interface PasswordHasher {
  /**
   * Hash one password with a fresh salt.
   * @param password - plaintext.
   * @returns the stored form.
   */
  hash(password: string): string
  /**
   * Verify one password against a stored form.
   * @param password - plaintext.
   * @param stored - value previously returned by {@link PasswordHasher.hash}.
   * @returns whether the password matches.
   */
  verify(password: string, stored: string): boolean
}

/** Invitation lifetime: seven days. */
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** Session lifetime: thirty days. */
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000

/** scrypt parameters: N=16384, r=8, p=1 (OWASP baseline), 32-byte digest. */
const SCRYPT = { N: 16_384, r: 8, p: 1, keylen: 32 } as const

/**
 * scrypt-based hasher. Records its parameters so a future uplift can verify old
 * hashes before rewriting them.
 */
export const scryptPasswordHasher: PasswordHasher = {
  hash(password) {
    const salt = randomBytes(16).toString("hex")
    const digest = scryptSync(password, salt, SCRYPT.keylen, {
      N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p,
    }).toString("hex")
    const stored: PasswordHash = {
      algorithm: "scrypt",
      parameters: { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen },
      salt,
      digest,
    }
    return JSON.stringify(stored)
  },
  verify(password, stored) {
    const parsed = parseHash(stored)
    if (parsed === undefined || parsed.algorithm !== "scrypt") return false
    const expected = Buffer.from(parsed.digest, "hex")
    const actual = scryptSync(password, parsed.salt, expected.length, {
      N: parsed.parameters.N ?? SCRYPT.N,
      r: parsed.parameters.r ?? SCRYPT.r,
      p: parsed.parameters.p ?? SCRYPT.p,
    })
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  },
}

/**
 * Parse a stored password hash.
 * @param stored - JSON produced by a hasher.
 * @returns the parsed hash, or `undefined` when malformed.
 */
function parseHash(stored: string): PasswordHash | undefined {
  try {
    const value = JSON.parse(stored) as Partial<PasswordHash>
    if (typeof value.salt !== "string" || typeof value.digest !== "string") return undefined
    return {
      algorithm: value.algorithm ?? "unknown",
      parameters: value.parameters ?? {},
      salt: value.salt,
      digest: value.digest,
    }
  } catch {
    return undefined
  }
}

/** Minimum password length enforced by every password-setting path (8 characters). */
export const PASSWORD_MIN_LENGTH = 8

/**
 * Enforce the password policy on a new plaintext password.
 *
 * Existing passwords hashed before the policy still verify at login; only
 * creating an owner, setting a password, resetting or accepting an invite with
 * a new password pass through this check.
 * @param password - candidate plaintext.
 */
export function assertPasswordPolicy(password: string): void {
  if (typeof password !== "string" || password.length < PASSWORD_MIN_LENGTH) {
    throw new StorageError("storage/invalid-request", `password must be at least ${String(PASSWORD_MIN_LENGTH)} characters`)
  }
  if (password.length > 256) {
    throw new StorageError("storage/invalid-request", "password must be at most 256 characters")
  }
}

/**
 * Whether one member holds an explicit per-resource grant.
 *
 * Grants open `granted` cells (`document.viewPrivate` and later channel/team
 * resources) within the caller's workspace role and token scope; revoking a row
 * takes effect on the next read.
 * @param db - database handle.
 * @param input - workspace, resource, member and action.
 * @returns whether the grant row exists.
 */
export function hasResourceGrant(
  db: MatterDb,
  input: {
    readonly workspaceId: string
    readonly resourceKind: string
    readonly resourceId: string
    readonly memberId: string
    readonly action: string
  },
): boolean {
  return db.read(tx => tx.resourceGrants.has(
    input.workspaceId,
    input.resourceKind,
    input.resourceId,
    input.memberId,
    input.action,
  ))
}

/**
 * Hash an opaque token for storage.
 * @param secret - plaintext token.
 * @returns the hex digest.
 */
export function hashToken(secret: string): string {
  return createHash("sha256").update(secret).digest("hex")
}

/**
 * Generate an opaque token.
 * @param bytes - entropy size; 32 bytes is the default and is not configurable per call site.
 * @returns the hex secret.
 */
export function createToken(bytes = 32): string {
  return randomBytes(bytes).toString("hex")
}

/** Fields accepted when creating the deployment owner. */
export interface CreateOwnerInput {
  /** Request id; a retry returns the first result. */
  readonly requestId: string
  /** Owner email. */
  readonly email: string
  /** Owner display name. */
  readonly name: string
  /** Workspace slug; also the workspace's URL identity. */
  readonly workspaceSlug: string
  /** Workspace display name. */
  readonly workspaceName: string
  /** Initial password; omitted leaves the account password-less (PAT only). */
  readonly password?: string
}

/** Fields accepted when creating a workspace. */
export interface CreateWorkspaceInput {
  readonly requestId: string
  readonly name: string
  readonly slug: string
  /** Account that becomes the workspace owner. */
  readonly ownerUserId: string
}

/** Fields accepted when adding a member. */
export interface AddMemberInput {
  readonly requestId: string
  readonly workspaceId: string
  readonly email: string
  readonly name: string
  readonly role: MemberRole
  /** Defaults to `human`. */
  readonly kind?: MemberKind
}

/** One member with its account fields joined. */
export interface MemberView {
  readonly workspaceId: string
  readonly userId: string
  readonly email: string
  readonly name: string
  readonly role: MemberRole
  readonly kind: MemberKind
  readonly status: string
}

/** Result of resolving a principal inside a workspace. */
export interface Principal {
  readonly userId: string
  readonly workspaceId: string
  readonly role: MemberRole
}

/** One pending or accepted invitation without its token hash. */
export interface InviteView {
  readonly inviteId: string
  readonly workspaceId: string
  readonly email: string
  readonly role: MemberRole
  readonly expiresAt: number
  readonly acceptedAt: number | undefined
  readonly createdBy: string
  readonly createdAt: number
}

/** One personal token without its hash; never carries the plaintext secret. */
export interface PersonalTokenView {
  readonly tokenId: string
  readonly userId: string
  readonly name: string
  readonly scopes: readonly string[]
  readonly expiresAt: number | undefined
  readonly revokedAt: number | undefined
  readonly createdAt: number
}

/** One login session without its token hash. */
export interface SessionView {
  readonly sessionId: string
  readonly userId: string
  readonly expiresAt: number
  readonly revokedAt: number | undefined
  readonly createdAt: number
}

/** One external account binding view. */
export interface ExternalIdentityView {
  readonly memberId: string
  readonly provider: string
  readonly externalId: string
  readonly login: string | undefined
  readonly verifiedAt: number | undefined
}

/** Fields accepted when linking an external identity. */
export interface LinkExternalIdentityInput {
  readonly memberId: string
  readonly provider: string
  readonly externalId: string
  readonly login?: string
  readonly verifiedAt?: number
}

/** One workspace (organization) without membership data. */
export interface WorkspaceDetails {
  readonly workspaceId: string
  readonly name: string
  readonly slug: string
  readonly settings?: Readonly<Record<string, unknown>>
  readonly createdAt: number
  readonly updatedAt: number
}

/** Fields accepted when updating workspace (organization) settings. */
export interface UpdateWorkspaceInput {
  readonly workspaceId: string
  readonly name?: string
  readonly settings?: Readonly<Record<string, unknown>>
}

/** Identity operations bound to one database. */
export interface IdentityService {
  /**
   * Read one workspace's organization profile.
   * @param workspaceId - workspace id.
   * @returns the profile, or `undefined`.
   */
  getWorkspace(workspaceId: string): WorkspaceDetails | undefined
  /**
   * Update one workspace's display name and/or settings. The slug is immutable.
   * @param input - workspace and patch fields.
   * @returns the updated profile.
   */
  updateWorkspace(input: UpdateWorkspaceInput): WorkspaceDetails
  /**
   * Create the deployment owner: account, workspace and owner membership.
   * @param input - emails, names, slug and optional password.
   * @returns the created account.
   */
  createOwner(input: CreateOwnerInput): UserRecord
  /**
   * Create a workspace owned by an existing account.
   * @param input - name, slug and owner.
   * @returns the workspace id.
   */
  createWorkspace(input: CreateWorkspaceInput): string
  /**
   * Add an account to a workspace, creating the account when the email is new.
   * @param input - email, name, role and kind.
   * @returns the joined member view.
   */
  addMember(input: AddMemberInput): MemberView
  /**
   * Change one member's role.
   * @param input - workspace, account and new role.
   */
  setRole(input: { readonly workspaceId: string; readonly userId: string; readonly role: MemberRole }): void
  /**
   * Remove one member from a workspace, revoking their sessions and tokens.
   * @param input - workspace and account.
   * @returns whether a row was removed.
   */
  removeMember(input: { readonly workspaceId: string; readonly userId: string }): boolean
  /**
   * List a workspace's members with account fields joined.
   * @param workspaceId - workspace id.
   * @returns members.
   */
  listMembers(workspaceId: string): readonly MemberView[]
  /**
   * Set a new password for one account, enforcing the password policy, and
   * revoke every session and personal token in the same transaction.
   * @param input - account id and new plaintext password.
   * @returns how many sessions and tokens were revoked.
   */
  setPassword(input: {
    readonly userId: string
    readonly password: string
  }): { readonly userId: string; readonly revokedSessions: number; readonly revokedTokens: number }
  /**
   * Enable or disable one account; disabling revokes all sessions and tokens.
   * @param input - workspace, account and target status.
   * @returns the updated member view.
   */
  setAccountStatus(input: {
    readonly workspaceId: string
    readonly userId: string
    readonly status: "active" | "disabled"
  }): MemberView
  /**
   * List a workspace's invitations without token hashes.
   * @param workspaceId - workspace id.
   * @returns invite views.
   */
  listInvites(workspaceId: string): readonly InviteView[]
  /**
   * Delete one pending invitation in a workspace.
   * @param input - workspace and invite id.
   * @returns whether a pending row was removed.
   */
  revokeInvite(input: { readonly workspaceId: string; readonly inviteId: string }): boolean
  /**
   * List one account's login sessions without token hashes.
   * @param userId - account id.
   * @returns session views.
   */
  listSessions(userId: string): readonly SessionView[]
  /**
   * Revoke one session that belongs to the given account.
   * @param input - account and session id.
   * @returns whether the session exists for that account.
   */
  revokeSession(input: { readonly userId: string; readonly sessionId: string }): boolean
  /**
   * Resolve a principal: the role a user holds in one workspace.
   * @param input - workspace and account.
   * @returns the principal, or `undefined` when not a member or the account is disabled.
   */
  resolvePrincipal(input: { readonly workspaceId: string; readonly userId: string }): Principal | undefined
  /**
   * Verify an account's password.
   * @param input - email and plaintext.
   * @returns the account when the password matches and the account is active.
   */
  authenticate(input: { readonly email: string; readonly password: string }): UserRecord | undefined
  /**
   * Issue an invitation. The plaintext token is returned once and never stored.
   * @param input - workspace, email, role, issuer and optional lifetime.
   * @returns invite id, plaintext token and expiry.
   */
  createInvite(input: {
    readonly requestId: string
    readonly workspaceId: string
    readonly email: string
    readonly role: MemberRole
    readonly createdBy: string
    readonly ttlMs?: number
  }): { readonly inviteId: string; readonly token: string; readonly expiresAt: number }
  /**
   * Redeem an invitation: create the account when needed, add the membership and
   * mark the invite accepted. A token can be redeemed once.
   * @param input - plaintext invite token, display name and optional password.
   * @returns the created (or reused) account and the granted role.
   */
  acceptInvite(input: {
    readonly token: string
    readonly name: string
    readonly password?: string
  }): { readonly userId: string; readonly workspaceId: string; readonly role: MemberRole }
  /**
   * Authenticate and open a session.
   * @param input - email, password and optional lifetime.
   * @returns session id, plaintext token and expiry, or `undefined` on bad credentials.
   */
  login(input: {
    readonly email: string
    readonly password: string
    readonly ttlMs?: number
  }): { readonly sessionId: string; readonly token: string; readonly expiresAt: number } | undefined
  /**
   * Verify a session token.
   * @param input - plaintext token.
   * @returns the account id and session id, or `undefined` when expired or revoked.
   */
  verifySession(input: { readonly token: string }): { readonly userId: string; readonly sessionId: string } | undefined
  /**
   * Revoke one session.
   * @param input - session id.
   */
  logout(input: { readonly sessionId: string }): void
  /**
   * Revoke every live session of one account.
   * @param input - account id.
   * @returns how many sessions were revoked.
   */
  logoutAll(input: { readonly userId: string }): number
  /**
   * Create a personal access token. The plaintext secret is returned once.
   * @param input - account, label, scopes and optional lifetime.
   * @returns token id, plaintext secret and optional expiry.
   */
  createPersonalToken(input: {
    readonly requestId: string
    readonly userId: string
    readonly name: string
    readonly scopes: readonly string[]
    readonly ttlMs?: number
  }): { readonly tokenId: string; readonly token: string; readonly expiresAt: number | undefined }
  /**
   * Link a verified external identity to an existing active human member. Never auto-creates users;
   * an external id already linked to a different member is a conflict and is never reassigned.
   * @param input - provider name, verified provider subject, optional login label, member and workspace.
   * @returns the persisted verified binding.
   */
  linkExternalIdentity(input: {
    readonly userId: string
    readonly workspaceId: string
    readonly provider: string
    readonly externalId: string
    readonly login?: string
  }): { readonly memberId: string; readonly provider: string; readonly externalId: string; readonly login?: string; readonly verifiedAt: number }
  /**
   * Open a Matter browser session only for an already linked, verified external identity whose
   * active human account is a member of the requested workspace. Unknown/unlinked/disabled
   * identities fail closed and no account is provisioned.
   * @param input - provider, verified external subject, workspace and optional session lifetime.
   * @returns Matter session token or `undefined`.
   */
  loginWithExternalIdentity(input: {
    readonly workspaceId: string
    readonly provider: string
    readonly externalId: string
    readonly ttlMs?: number
  }): { readonly userId: string; readonly sessionId: string; readonly token: string; readonly expiresAt: number } | undefined
  /**
   * List one account's external bindings for self-service identity management. Returns only
   * provider/subject/login/verification metadata, never credentials or session material.
   * @param userId - owning account.
   * @returns verified and unverified external bindings.
   */
  listExternalIdentities(userId: string): readonly { readonly provider: string; readonly externalId: string; readonly login?: string; readonly verifiedAt?: number }[]
  /**
   * Remove one external binding owned by this account. Passwordless accounts cannot remove
   * their only verified external sign-in method (storage/conflict); unknown/foreign bindings return false.
   * Existing Matter sessions are not revoked by unlinking; they are revoked by normal logout/disable.
   * @param input - owner account, provider and provider-side subject.
   * @returns whether the binding was removed.
   */
  unlinkExternalIdentity(input: {
    readonly userId: string
    readonly provider: string
    readonly externalId: string
  }): boolean
  /**
   * Verify a personal access token.
   * @param input - plaintext token.
   * @returns account id, token id and scopes, or `undefined` when expired or revoked.
   */
  verifyPersonalToken(input: {
    readonly token: string
  }): { readonly userId: string; readonly tokenId: string; readonly scopes: readonly string[] } | undefined
  /**
   * List one account's personal tokens without hashes or secrets.
   * @param userId - account id.
   * @returns token views.
   */
  listPersonalTokens(userId: string): readonly PersonalTokenView[]
  /**
   * Revoke one personal token owned by the caller.
   * @param input - owner account and token id.
   * @returns whether the token was revoked.
   */
  revokePersonalToken(input: { readonly userId: string; readonly tokenId: string }): boolean
  /**
   * Replace one live personal token with a fresh one, revoking the old token in
   * the same transaction.
   * @param input - owner account, old token id, label, scopes and optional lifetime.
   * @returns the new token id, plaintext secret (once), expiry and revoked token id.
   */
  rotatePersonalToken(input: {
    readonly requestId: string
    readonly userId: string
    readonly tokenId: string
    readonly name: string
    readonly scopes: readonly string[]
    readonly ttlMs?: number
  }): {
    readonly tokenId: string
    readonly token: string
    readonly expiresAt: number | undefined
    readonly previousTokenId: string
  }

}

/**
 * Bind identity operations to one database.
 * @param db - open Matter database.
 * @param options - clock and password hasher overrides.
 * @returns the service.
 */
export function createIdentityService(db: MatterDb, options: IdentityOptions = {}): IdentityService {
  const now = options.now ?? Date.now
  const passwords = options.passwords ?? scryptPasswordHasher
  const memberships = options.memberships

  return {
    createOwner(input) {
      return db.transaction((tx) => {
        const cached = tx.idempotency.get("identity", input.requestId)
        if (cached !== undefined) {
          const userId = JSON.parse(cached) as string
          const existing = tx.users.get(userId)
          if (existing === undefined) throw new StorageError("storage/not-found", `no user ${userId}`)
          return existing
        }
        const at = now()
        if (input.password !== undefined) assertPasswordPolicy(input.password)
        const user: UserRecord = {
          id: `USR-${String(tx.sequences.next("user"))}`,
          email: input.email,
          name: input.name,
          passwordHash: input.password === undefined ? undefined : passwords.hash(input.password),
          status: "active",
          kind: "human",
          createdAt: at,
          updatedAt: at,
        }
        tx.users.insert({
          id: user.id,
          email: user.email,
          name: user.name,
          ...(user.passwordHash === undefined ? {} : { passwordHash: user.passwordHash }),
          status: user.status,
          kind: user.kind,
          createdAt: at,
        })
        const workspaceId = `WS-${String(tx.sequences.next("workspace"))}`
        tx.workspaces.insertWorkspace({
          id: workspaceId,
          name: input.workspaceName,
          slug: input.workspaceSlug,
          createdAt: at,
        })
        tx.workspaces.upsertMember({ workspaceId, userId: user.id, role: "owner", at })
        tx.idempotency.put("identity", input.requestId, JSON.stringify(user.id), at)
        return user
      })
    },

    createWorkspace(input) {
      return db.transaction((tx) => {
        const at = now()
        const workspaceId = `WS-${String(tx.sequences.next("workspace"))}`
        tx.workspaces.insertWorkspace({ id: workspaceId, name: input.name, slug: input.slug, createdAt: at })
        tx.workspaces.upsertMember({
          workspaceId,
          userId: input.ownerUserId,
          role: "owner",
          at,
        })
        tx.idempotency.put("identity", input.requestId, JSON.stringify(workspaceId), at)
        return workspaceId
      })
    },

    addMember(input) {
      return db.transaction((tx) => {
        const at = now()
        const existing = tx.users.findByEmail(input.email)
        const userId = existing?.id ?? `USR-${String(tx.sequences.next("user"))}`
        if (existing === undefined) {
          tx.users.insert({
            id: userId,
            email: input.email,
            name: input.name,
            status: "active",
            kind: input.kind ?? "human",
            createdAt: at,
          })
        }
        tx.workspaces.upsertMember({ workspaceId: input.workspaceId, userId, role: input.role, at })
        memberships?.invalidate(userId)
        const user = tx.users.get(userId)
        if (user === undefined) throw new StorageError("storage/not-found", `no user ${userId}`)
        return {
          workspaceId: input.workspaceId,
          userId,
          email: user.email,
          name: user.name,
          role: input.role,
          kind: user.kind as MemberKind,
          status: user.status,
        }
      })
    },

    setRole(input) {
      db.transaction((tx) => {
        if (!(MEMBER_ROLES as readonly string[]).includes(input.role)) {
          throw new StorageError("storage/invalid-request", `unknown member role: ${String(input.role)}`)
        }
        const current = tx.workspaces.getMember(input.workspaceId, input.userId)
        if (current === undefined) {
          throw new StorageError("storage/not-found", `no member ${input.userId} in ${input.workspaceId}`)
        }
        if (current.role === "owner" && input.role !== "owner") {
          const owners = tx.workspaces.listMembers(input.workspaceId).filter(member => member.role === "owner")
          if (owners.length <= 1) {
            throw new StorageError("storage/conflict", `cannot demote the last owner of ${input.workspaceId}`)
          }
        }
        tx.workspaces.upsertMember({
          workspaceId: input.workspaceId,
          userId: input.userId,
          role: input.role,
          at: now(),
        })
        memberships?.invalidate(input.userId)
      })
    },

    removeMember(input) {
      return db.transaction((tx) => {
        const current = tx.workspaces.getMember(input.workspaceId, input.userId)
        if (current === undefined) {
          memberships?.invalidate(input.userId)
          return false
        }
        if (current.role === "owner") {
          const owners = tx.workspaces.listMembers(input.workspaceId).filter(member => member.role === "owner")
          if (owners.length <= 1) {
            throw new StorageError("storage/conflict", `cannot remove the last owner of ${input.workspaceId}`)
          }
        }
        const removed = tx.workspaces.deleteMember(input.workspaceId, input.userId)
        if (removed) {
          const at = now()
          tx.sessions.revokeSessionsForUser(input.userId, at)
          tx.sessions.revokeTokensForUser(input.userId, at)
        }
        // Revoke even when no row was removed: the caller may hold a snapshot.
        memberships?.invalidate(input.userId)
        return removed
      })
    },

    listMembers(workspaceId) {
      return db.read((tx) => tx.workspaces.listMembers(workspaceId).flatMap((member) => {
        const user = tx.users.get(member.userId)
        if (user === undefined) return []
        return [{
          workspaceId: member.workspaceId,
          userId: member.userId,
          email: user.email,
          name: user.name,
          role: member.role as MemberRole,
          kind: user.kind as MemberKind,
          status: user.status,
        }]
      }))
    },

    setPassword(input) {
      assertPasswordPolicy(input.password)
      return db.transaction((tx) => {
        const user = tx.users.get(input.userId)
        if (user === undefined) throw new StorageError("storage/not-found", `no user ${input.userId}`)
        const at = now()
        tx.users.setPasswordHash(input.userId, passwords.hash(input.password), at)
        const revokedSessions = tx.sessions.revokeSessionsForUser(input.userId, at)
        const revokedTokens = tx.sessions.revokeTokensForUser(input.userId, at)
        memberships?.invalidate(input.userId)
        return { userId: input.userId, revokedSessions, revokedTokens }
      })
    },

    setAccountStatus(input) {
      if (input.status !== "active" && input.status !== "disabled") {
        throw new StorageError("storage/invalid-request", `unknown account status: ${String(input.status)}`)
      }
      return db.transaction((tx) => {
        const member = tx.workspaces.getMember(input.workspaceId, input.userId)
        if (member === undefined) throw new StorageError("storage/not-found", `no member ${input.userId} in ${input.workspaceId}`)
        const user = tx.users.get(input.userId)
        if (user === undefined) throw new StorageError("storage/not-found", `no user ${input.userId}`)
        if (input.status === "disabled" && member.role === "owner") {
          const activeOwners = tx.workspaces.listMembers(input.workspaceId).filter((candidate) => {
            if (candidate.role !== "owner" || candidate.userId === input.userId) return false
            return tx.users.get(candidate.userId)?.status === "active"
          })
          if (activeOwners.length === 0) {
            throw new StorageError("storage/conflict", `cannot disable the last active owner of ${input.workspaceId}`)
          }
        }
        const at = now()
        tx.users.setStatus(input.userId, input.status, at)
        if (input.status === "disabled") {
          tx.sessions.revokeSessionsForUser(input.userId, at)
          tx.sessions.revokeTokensForUser(input.userId, at)
        }
        memberships?.invalidate(input.userId)
        return {
          workspaceId: member.workspaceId,
          userId: input.userId,
          email: user.email,
          name: user.name,
          role: member.role as MemberRole,
          kind: user.kind as MemberKind,
          status: input.status,
        }
      })
    },

    getWorkspace(workspaceId) {
      return db.read((tx) => {
        const workspace = tx.workspaces.getWorkspace(workspaceId)
        return workspace === undefined ? undefined : workspaceDetails(workspace)
      })
    },

    updateWorkspace(input) {
      const name = input.name === undefined ? undefined : input.name.trim()
      if (name !== undefined && (name === "" || name.length > 120)) {
        throw new StorageError("storage/invalid-request", "workspace name must be 1..120 characters")
      }
      if (input.settings !== undefined && (typeof input.settings !== "object" || Array.isArray(input.settings))) {
        throw new StorageError("storage/invalid-request", "workspace settings must be a JSON object")
      }
      const patch: { readonly name?: string; readonly settings?: Readonly<Record<string, unknown>> } = {
        ...(name === undefined ? {} : { name }),
        ...(input.settings === undefined ? {} : { settings: input.settings }),
      }
      return db.transaction((tx) => {
        const updated = tx.workspaces.updateWorkspace(input.workspaceId, patch, now())
        if (updated === undefined) throw new StorageError("storage/not-found", `no workspace ${input.workspaceId}`)
        return workspaceDetails(updated)
      })
    },

    listInvites(workspaceId) {
      return db.read((tx) => tx.workspaces.listInvites(workspaceId).map(invite => ({
        inviteId: invite.id,
        workspaceId: invite.workspaceId,
        email: invite.email,
        role: invite.role as MemberRole,
        expiresAt: invite.expiresAt,
        acceptedAt: invite.acceptedAt,
        createdBy: invite.createdBy,
        createdAt: invite.createdAt,
      })))
    },

    revokeInvite(input) {
      return db.transaction((tx) => {
        const invite = tx.workspaces.listInvites(input.workspaceId).find(row => row.id === input.inviteId)
        if (invite === undefined) return false
        if (invite.acceptedAt !== undefined) {
          throw new StorageError("storage/conflict", `invite ${input.inviteId} was already accepted`)
        }
        return tx.workspaces.deleteInvite(input.workspaceId, input.inviteId)
      })
    },

    listSessions(userId) {
      return db.read((tx) => tx.sessions.listSessions(userId).map(session => ({
        sessionId: session.id,
        userId: session.userId,
        expiresAt: session.expiresAt,
        revokedAt: session.revokedAt,
        createdAt: session.createdAt,
      })))
    },

    revokeSession(input) {
      return db.transaction((tx) => {
        const owned = tx.sessions.listSessions(input.userId).some(session => session.id === input.sessionId)
        if (!owned) return false
        tx.sessions.revokeSession(input.sessionId, now())
        return true
      })
    },

    resolvePrincipal(input) {
      const cached = memberships?.get(input.userId, input.workspaceId)
      if (cached !== undefined) {
        return { userId: cached.principalId, workspaceId: cached.workspaceId, role: cached.role }
      }
      const principal = db.read((tx) => {
        const member = tx.workspaces.getMember(input.workspaceId, input.userId)
        if (member === undefined) return undefined
        const user = tx.users.get(input.userId)
        if (user === undefined || user.status !== "active") return undefined
        return {
          userId: input.userId,
          workspaceId: input.workspaceId,
          role: member.role as MemberRole,
        }
      })
      if (principal !== undefined) {
        memberships?.set({
          principalId: principal.userId,
          workspaceId: principal.workspaceId,
          role: principal.role,
        })
      }
      return principal
    },

    authenticate(input) {
      return db.read((tx) => {
        const user = tx.users.findByEmail(input.email)
        if (user === undefined || user.status !== "active") return undefined
        if (user.passwordHash === undefined) return undefined
        return passwords.verify(input.password, user.passwordHash) ? user : undefined
      })
    },

    createInvite(input) {
      return db.transaction((tx) => {
        const at = now()
        const cached = tx.idempotency.get("invite", input.requestId)
        if (cached !== undefined) {
          // A retried invite must not mint a second token: the first plaintext is
          // already gone, so the caller has to reuse the link it was given.
          throw new StorageError("storage/conflict", `invite ${input.requestId} was already issued`)
        }
        const token = createToken()
        const expiresAt = at + (input.ttlMs ?? INVITE_TTL_MS)
        const inviteId = `INV-${String(tx.sequences.next("invite"))}`
        tx.workspaces.insertInvite({
          id: inviteId,
          workspaceId: input.workspaceId,
          email: input.email,
          role: input.role,
          tokenHash: hashToken(token),
          expiresAt,
          createdBy: input.createdBy,
          createdAt: at,
        })
        tx.idempotency.put("invite", input.requestId, JSON.stringify(inviteId), at)
        return { inviteId, token, expiresAt }
      })
    },

    acceptInvite(input) {
      if (input.password !== undefined) assertPasswordPolicy(input.password)
      return db.transaction((tx) => {
        const at = now()
        const invite = tx.workspaces.findInvite(hashToken(input.token))
        if (invite === undefined) throw new StorageError("storage/not-found", "invite token is unknown")
        if (invite.acceptedAt !== undefined) throw new StorageError("storage/conflict", "invite was already accepted")
        if (invite.expiresAt <= at) throw new StorageError("storage/conflict", "invite expired")
        const existing = tx.users.findByEmail(invite.email)
        const userId = existing?.id ?? `USR-${String(tx.sequences.next("user"))}`
        if (existing === undefined) {
          tx.users.insert({
            id: userId,
            email: invite.email,
            name: input.name,
            ...(input.password === undefined ? {} : { passwordHash: passwords.hash(input.password) }),
            status: "active",
            kind: "human",
            createdAt: at,
          })
        } else if (input.password !== undefined && existing.passwordHash === undefined) {
          tx.users.setPasswordHash(userId, passwords.hash(input.password), at)
        }
        tx.workspaces.upsertMember({
          workspaceId: invite.workspaceId,
          userId,
          role: invite.role,
          at,
        })
        tx.workspaces.acceptInvite(invite.id, at)
        memberships?.invalidate(userId)
        return { userId, workspaceId: invite.workspaceId, role: invite.role as MemberRole }
      })
    },

    login(input) {
      const secret = createToken()
      const tokenHash = hashToken(secret)
      const session = db.transaction((tx) => {
        const at = now()
        const user = tx.users.findByEmail(input.email)
        if (user === undefined || user.status !== "active" || user.passwordHash === undefined) return undefined
        if (!passwords.verify(input.password, user.passwordHash)) return undefined
        const sessionId = `SES-${String(tx.sequences.next("session"))}`
        const expiresAt = at + (input.ttlMs ?? SESSION_TTL_MS)
        tx.sessions.insertSession({ id: sessionId, userId: user.id, tokenHash, expiresAt, createdAt: at })
        return { sessionId, token: secret, expiresAt }
      })
      return session
    },

    verifySession(input) {
      return db.read((tx) => {
        const session = tx.sessions.findSession(hashToken(input.token))
        if (session === undefined) return undefined
        if (session.revokedAt !== undefined) return undefined
        if (session.expiresAt <= now()) return undefined
        const user = tx.users.get(session.userId)
        if (user === undefined || user.status !== "active") return undefined
        return { userId: session.userId, sessionId: session.id }
      })
    },

    logout(input) {
      db.transaction((tx) => { tx.sessions.revokeSession(input.sessionId, now()) })
    },

    logoutAll(input) {
      return db.transaction((tx) => tx.sessions.revokeSessionsForUser(input.userId, now()))
    },

    createPersonalToken(input) {
      const unknown = input.scopes.find((scope) => !isTokenScope(scope))
      if (unknown !== undefined) {
        throw new StorageError("storage/invalid-request", `unknown token scope ${unknown}; use a value from @matter/vocab TOKEN_SCOPES`)
      }
      return db.transaction((tx) => {
        const at = now()
        const cached = tx.idempotency.get("token", input.requestId)
        if (cached !== undefined) {
          throw new StorageError("storage/conflict", `token ${input.requestId} was already issued`)
        }
        const secret = createToken()
        const tokenId = `PAT-${String(tx.sequences.next("personal_token"))}`
        const expiresAt = input.ttlMs === undefined ? undefined : at + input.ttlMs
        tx.sessions.insertToken({
          id: tokenId,
          userId: input.userId,
          name: input.name,
          scopes: input.scopes,
          tokenHash: hashToken(secret),
          ...(expiresAt === undefined ? {} : { expiresAt }),
          createdAt: at,
        })
        tx.idempotency.put("token", input.requestId, JSON.stringify(tokenId), at)
        return { tokenId, token: secret, expiresAt }
      })
    },

    linkExternalIdentity(input) {
      return db.transaction((tx) => {
        const provider = input.provider.trim()
        const externalId = input.externalId.trim()
        if (provider === "" || provider.length > 128) throw new StorageError("storage/invalid-request", "external identity provider must be 1..128 characters")
        if (externalId === "" || externalId.length > 255) throw new StorageError("storage/invalid-request", "external identity subject must be 1..255 characters")
        const login = input.login?.trim()
        if (login !== undefined && login.length > 255) throw new StorageError("storage/invalid-request", "external identity login must be at most 255 characters")
        const user = tx.users.get(input.userId)
        if (user === undefined || user.status !== "active" || user.kind !== "human") {
          throw new StorageError("storage/not-found", `no active human member ${input.userId}`)
        }
        if (tx.workspaces.getMember(input.workspaceId, input.userId) === undefined) {
          throw new StorageError("storage/not-found", `no member ${input.userId} in ${input.workspaceId}`)
        }
        const existing = tx.externalIdentities.get(provider, externalId)
        if (existing !== undefined && existing.memberId !== input.userId) {
          throw new StorageError("storage/conflict", "external identity is already linked to another member")
        }
        const at = now()
        const persisted = { memberId: input.userId, provider, externalId, login: login === undefined || login === "" ? undefined : login, verifiedAt: at }
        tx.externalIdentities.upsert(persisted)
        return { memberId: persisted.memberId, provider: persisted.provider, externalId: persisted.externalId, ...(persisted.login === undefined ? {} : { login: persisted.login }), verifiedAt: at }
      })
    },

    loginWithExternalIdentity(input) {
      return db.transaction((tx) => {
        const binding = tx.externalIdentities.get(input.provider, input.externalId)
        if (binding === undefined || binding.verifiedAt === undefined || binding.memberId === undefined) return undefined
        const user = tx.users.get(binding.memberId)
        if (user === undefined || user.status !== "active" || user.kind !== "human") return undefined
        if (tx.workspaces.getMember(input.workspaceId, user.id) === undefined) return undefined
        const at = now()
        const secret = createToken()
        const sessionId = `SES-${String(tx.sequences.next("session"))}`
        const expiresAt = at + (input.ttlMs ?? SESSION_TTL_MS)
        tx.sessions.insertSession({ id: sessionId, userId: user.id, tokenHash: hashToken(secret), expiresAt, createdAt: at })
        return { userId: user.id, sessionId, token: secret, expiresAt }
      })
    },

    listExternalIdentities(userId) {
      return db.read((tx) => tx.externalIdentities.listForMember(userId).map((record) => ({
        provider: record.provider, externalId: record.externalId,
        ...(record.login === undefined ? {} : { login: record.login }),
        ...(record.verifiedAt === undefined ? {} : { verifiedAt: record.verifiedAt }),
      })))
    },

    unlinkExternalIdentity(input) {
      return db.transaction((tx) => {
        const provider = input.provider.trim()
        const externalId = input.externalId.trim()
        if (provider === "" || externalId === "") return false
        const user = tx.users.get(input.userId)
        if (user === undefined) return false
        const bindings = tx.externalIdentities.listForMember(input.userId)
        const target = bindings.find((record) => record.provider === provider && record.externalId === externalId)
        if (target === undefined) return false
        const hasAnotherVerifiedSignIn = bindings.some((record) => record.verifiedAt !== undefined && !(record.provider === provider && record.externalId === externalId))
        if (user.passwordHash === undefined && !hasAnotherVerifiedSignIn) {
          throw new StorageError("storage/conflict", "cannot unlink the only sign-in method of a passwordless account")
        }
        return tx.externalIdentities.remove(provider, externalId)
      })
    },

    verifyPersonalToken(input) {
      return db.read((tx) => {
        const token = tx.sessions.findToken(hashToken(input.token))
        if (token === undefined) return undefined
        if (token.revokedAt !== undefined) return undefined
        if (token.expiresAt !== undefined && token.expiresAt <= now()) return undefined
        const user = tx.users.get(token.userId)
        if (user === undefined || user.status !== "active") return undefined
        return { userId: token.userId, tokenId: token.id, scopes: token.scopes }
      })
    },

    listPersonalTokens(userId) {
      return db.read((tx) => tx.sessions.listTokens(userId).map(token => ({
        tokenId: token.id,
        userId: token.userId,
        name: token.name,
        scopes: token.scopes,
        expiresAt: token.expiresAt,
        revokedAt: token.revokedAt,
        createdAt: token.createdAt,
      })))
    },

    revokePersonalToken(input) {
      return db.transaction((tx) => {
        const owned = tx.sessions.listTokens(input.userId).some((token) => token.id === input.tokenId)
        if (!owned) return false
        tx.sessions.revokeToken(input.tokenId, now())
        return true
      })
    },

    rotatePersonalToken(input) {
      const unknown = input.scopes.find((scope) => !isTokenScope(scope))
      if (unknown !== undefined) {
        throw new StorageError("storage/invalid-request", `unknown token scope ${unknown}; use a value from @matter/vocab TOKEN_SCOPES`)
      }
      return db.transaction((tx) => {
        const at = now()
        const cached = tx.idempotency.get("token", input.requestId)
        if (cached !== undefined) {
          throw new StorageError("storage/conflict", `token ${input.requestId} was already issued`)
        }
        const previous = tx.sessions.listTokens(input.userId).find(token => token.id === input.tokenId)
        if (previous === undefined) {
          throw new StorageError("storage/not-found", `no token ${input.tokenId} for ${input.userId}`)
        }
        if (previous.revokedAt !== undefined) {
          throw new StorageError("storage/conflict", `token ${input.tokenId} is already revoked`)
        }
        const secret = createToken()
        const tokenId = `PAT-${String(tx.sequences.next("personal_token"))}`
        const expiresAt = input.ttlMs === undefined ? undefined : at + input.ttlMs
        tx.sessions.revokeToken(input.tokenId, at)
        tx.sessions.insertToken({
          id: tokenId,
          userId: input.userId,
          name: input.name,
          scopes: input.scopes,
          tokenHash: hashToken(secret),
          ...(expiresAt === undefined ? {} : { expiresAt }),
          createdAt: at,
        })
        tx.idempotency.put("token", input.requestId, JSON.stringify(tokenId), at)
        return { tokenId, token: secret, expiresAt, previousTokenId: input.tokenId }
      })
    },


  }
}
