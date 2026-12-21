/**
 * Offline administration commands for the standalone Matter database.
 *
 * These helpers open the same SQLite file as the server and therefore refuse to
 * run while a live server lock exists. Plaintext personal tokens are returned
 * once to the caller and only their hash is stored.
 *
 * @module @matter/matter-server/admin
 */

import { randomUUID } from "node:crypto"
import { createIdentityService } from "@matter/identity"
import type { MemberKind, MemberRole } from "@matter/vocab"
import { openMatterDb } from "@matter/storage-sqlite"
import { assertNoServerRunning } from "./lock.ts"

/** Options shared by every admin command. */
export interface AdminBaseOptions {
  /** Database file path. */
  readonly dbFile: string
  /** Clock override, mainly for tests. */
  readonly now?: () => number
}

/** Options for `admin bootstrap`. */
export interface BootstrapOptions extends AdminBaseOptions {
  /** Workspace id the service will run with; defaults to `default`. */
  readonly workspaceId?: string
  /** Owner login email. */
  readonly email: string
  /** Owner display name. */
  readonly name: string
  /** Workspace display name; defaults to `Matter`. */
  readonly workspaceName?: string
  /** Workspace slug; defaults to a slug-safe workspace id. */
  readonly workspaceSlug?: string
}

/** Result of `admin bootstrap`. */
export interface BootstrapResult {
  /** Workspace id the owner was attached to and the server should be started with. */
  readonly workspaceId: string
  /** Created owner account id. */
  readonly userId: string
  /** Plaintext personal token, shown once. */
  readonly token: string
  /** Token id for later revocation. */
  readonly tokenId: string
}

/** Options for adding one member. */
export interface AddMemberOptions extends AdminBaseOptions {
  readonly workspaceId: string
  readonly email: string
  readonly name: string
  readonly role: MemberRole
  readonly kind?: MemberKind
}

/** Result of `admin member add`. */
export interface AddMemberResult {
  readonly workspaceId: string
  readonly userId: string
  readonly role: MemberRole
}

/** Options for issuing one personal token. */
export interface IssueTokenOptions extends AdminBaseOptions {
  readonly workspaceId: string
  /** Login email of an existing account. */
  readonly login: string
  /** Token label; defaults to `cli`. */
  readonly name?: string
}

/** Result of `admin token issue`. */
export interface IssueTokenResult {
  readonly workspaceId: string
  readonly userId: string
  readonly tokenId: string
  readonly token: string
}

/** Options for revoking one personal token. */
export interface RevokeTokenOptions extends AdminBaseOptions {
  readonly workspaceId: string
  readonly login: string
  readonly tokenId: string
}

/** Make a slug-safe workspace slug that is not taken. */
function freeWorkspaceSlug(dbFileCheck: (slug: string) => boolean, preferred: string): string {
  const base = preferred.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace"
  let candidate = base
  let suffix = 1
  while (dbFileCheck(candidate)) {
    suffix += 1
    candidate = `${base}-${String(suffix)}`
  }
  return candidate
}

/**
 * Create the first owner account and a personal token.
 *
 * The owner is attached to `workspaceId` (default `default`) so the service can
 * serve existing data written under that workspace id without moving rows.
 * @param options - database file, owner fields and target workspace.
 * @returns workspace, account and plaintext token.
 */
export function bootstrap(options: BootstrapOptions): BootstrapResult {
  assertNoServerRunning(options.dbFile)
  const workspaceId = options.workspaceId ?? "default"
  const now = options.now ?? Date.now
  const db = openMatterDb({ file: options.dbFile, workspaceId, ...(options.now === undefined ? {} : { now: options.now }) })
  try {
    const identity = createIdentityService(db, { now })
    if (db.read(tx => tx.users.count()) > 0) {
      throw new Error("database already has accounts; use `admin member add` or `admin token issue` instead")
    }
    const workspaceName = options.workspaceName ?? "Matter"
    const workspaceSlug = options.workspaceSlug ?? freeWorkspaceSlug(slug => db.read(tx => tx.workspaces.findWorkspaceBySlug(slug) !== undefined), `workspace-${workspaceId}`)
    const owner = identity.createOwner({
      requestId: `bootstrap-${randomUUID()}`,
      email: options.email,
      name: options.name,
      workspaceSlug,
      workspaceName,
    })
    const created = db.read(tx => tx.workspaces.findWorkspaceBySlug(workspaceSlug))
    if (created === undefined) throw new Error("bootstrap: owner workspace was not created")
    if (created.id !== workspaceId) {
      db.transaction((tx) => {
        const at = now()
        if (tx.workspaces.getWorkspace(workspaceId) === undefined) {
          const slug = freeWorkspaceSlug(candidate => tx.workspaces.findWorkspaceBySlug(candidate) !== undefined, `workspace-${workspaceId}`)
          tx.workspaces.insertWorkspace({ id: workspaceId, name: workspaceName, slug, createdAt: at })
        }
        tx.workspaces.upsertMember({ workspaceId, userId: owner.id, role: "owner", at })
      })
    }
    const issued = identity.createPersonalToken({
      requestId: `bootstrap-token-${randomUUID()}`,
      userId: owner.id,
      name: "admin-bootstrap",
      scopes: [],
    })
    return { workspaceId, userId: owner.id, token: issued.token, tokenId: issued.tokenId }
  } finally {
    db.close()
  }
}

/**
 * Add one member account to a workspace by email.
 * @param options - database, workspace, email, name, role and optional kind.
 * @returns the joined member identity.
 */
export function addMember(options: AddMemberOptions): AddMemberResult {
  assertNoServerRunning(options.dbFile)
  const now = options.now ?? Date.now
  const db = openMatterDb({ file: options.dbFile, workspaceId: options.workspaceId, ...(options.now === undefined ? {} : { now: options.now }) })
  try {
    const identity = createIdentityService(db, { now })
    if (db.read(tx => tx.workspaces.getWorkspace(options.workspaceId)) === undefined) {
      throw new Error(`workspace ${options.workspaceId} does not exist; run bootstrap first`)
    }
    const member = identity.addMember({
      requestId: `member-${randomUUID()}`,
      workspaceId: options.workspaceId,
      email: options.email,
      name: options.name,
      role: options.role,
      ...(options.kind === undefined ? {} : { kind: options.kind }),
    })
    return { workspaceId: member.workspaceId, userId: member.userId, role: member.role }
  } finally {
    db.close()
  }
}

/**
 * Issue one personal access token for an existing account.
 * @param options - database, workspace, login email and optional label.
 * @returns the plaintext token, shown once.
 */
export function issueToken(options: IssueTokenOptions): IssueTokenResult {
  assertNoServerRunning(options.dbFile)
  const now = options.now ?? Date.now
  const db = openMatterDb({ file: options.dbFile, workspaceId: options.workspaceId, ...(options.now === undefined ? {} : { now: options.now }) })
  try {
    const identity = createIdentityService(db, { now })
    const user = db.read(tx => tx.users.findByEmail(options.login))
    if (user === undefined) throw new Error(`no account with login ${options.login}`)
    if (identity.resolvePrincipal({ workspaceId: options.workspaceId, userId: user.id }) === undefined) {
      throw new Error(`account ${options.login} is not a member of workspace ${options.workspaceId}`)
    }
    const issued = identity.createPersonalToken({
      requestId: `token-${randomUUID()}`,
      userId: user.id,
      name: options.name ?? "cli",
      scopes: [],
    })
    return { workspaceId: options.workspaceId, userId: user.id, tokenId: issued.tokenId, token: issued.token }
  } finally {
    db.close()
  }
}

/**
 * Revoke one personal access token by id.
 * @param options - database, workspace, login and token id.
 * @returns whether a token was revoked.
 */
export function revokeToken(options: RevokeTokenOptions): boolean {
  assertNoServerRunning(options.dbFile)
  const now = options.now ?? Date.now
  const db = openMatterDb({ file: options.dbFile, workspaceId: options.workspaceId, ...(options.now === undefined ? {} : { now: options.now }) })
  try {
    const identity = createIdentityService(db, { now })
    const user = db.read(tx => tx.users.findByEmail(options.login))
    if (user === undefined) throw new Error(`no account with login ${options.login}`)
    return identity.revokePersonalToken({ userId: user.id, tokenId: options.tokenId })
  } finally {
    db.close()
  }
}
