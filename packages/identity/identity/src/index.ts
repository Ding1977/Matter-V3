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
import { StorageError, type MatterDb, type UserRecord } from "@matter/storage"
import type { MemberKind, MemberRole } from "@matter/vocab"

/** Clock override, mainly for tests. */
export type Clock = () => number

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

/** Identity operations bound to one database. */
export interface IdentityService {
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
   * Remove one member from a workspace.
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
        if (tx.workspaces.getMember(input.workspaceId, input.userId) === undefined) {
          throw new StorageError("storage/not-found", `no member ${input.userId} in ${input.workspaceId}`)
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
        const removed = tx.workspaces.deleteMember(input.workspaceId, input.userId)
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
  }
}
