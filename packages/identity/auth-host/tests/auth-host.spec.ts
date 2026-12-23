import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { AuthenticationProvider, ConnectionTrustRequest } from "@deepseek-ai/dsh-client-connection"
import { afterEach, describe, expect, it } from "vitest"
import { createIdentityService, type IdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { MatterDb } from "@matter/storage"
import { apply } from "../src/index.ts"

const dirs: string[] = []

/** Registry stand-in that captures the provider the plugin registers. */
interface FakeAuth {
  readonly providers: AuthenticationProvider[]
  register(provider: AuthenticationProvider): () => void
}

/**
 * Host a plugin with a fake authentication registry.
 * @returns the database, identity helper and the captured provider.
 */
function host(): {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly ctx: Context
  readonly provider: () => AuthenticationProvider | undefined
  readonly policies: readonly string[]
} {
  const dir = mkdtempSync(join(tmpdir(), "matter-auth-host-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default", now: () => 1_000 })
  const fake: FakeAuth = {
    providers: [],
    register(provider) {
      fake.providers.push(provider)
      return () => {
        const index = fake.providers.indexOf(provider)
        if (index >= 0) fake.providers.splice(index, 1)
      }
    },
  }
  ctx.provide("connection.authentication", fake as never)
  ctx.provide("matterDb", db)
  const policies: string[] = []
  ctx.provide("remoteAccess", {
    registerPolicy: (kind: string) => {
      policies.push(kind)
      return () => undefined
    },
  } as never)
  const identity = createIdentityService(db, { now: () => 1_000 })
  apply(ctx, { workspaceId: "WS-1", now: () => 1_000 })
  return { db, identity, ctx, provider: () => fake.providers[0], policies }
}

/**
 * Seed an owner account and an active PAT for it.
 * @param identity - identity service.
 * @returns the plaintext token.
 */
function seedToken(identity: IdentityService): string {
  const owner = identity.createOwner({
    requestId: "setup", email: "owner@example.com", name: "Owner", workspaceSlug: "w", workspaceName: "W",
    password: "s3cret-pass",
  })
  return identity.createPersonalToken({ requestId: "pat-1", userId: owner.id, name: "CI", scopes: ["issue.write"] }).token
}

/**
 * One request carrying headers.
 * @param headers - plain object headers.
 * @returns the trust request.
 */
function requestWith(headers: Record<string, string>): ConnectionTrustRequest {
  return { headers }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("matter-auth-host", () => {
  it("registers exactly one provider and the matter-member policy", () => {
    const { db, provider, policies } = host()
    expect(provider()).toBeDefined()
    expect(policies).toEqual(["matter-member"])
    db.close()
  })

  it("ignores a request without a bearer header", () => {
    const { db, provider } = host()
    expect(provider()?.authenticate(requestWith({}))).toBeUndefined()
    expect(provider()?.authenticate(requestWith({ authorization: "Basic abc" }))).toBeUndefined()
    db.close()
  })

  it("admits a valid PAT as a matter-member Peer", () => {
    const { db, identity, provider } = host()
    const token = seedToken(identity)
    const peer = provider()?.authenticate({ headers: new Headers({ authorization: `Bearer ${token}` }) })
    expect(peer).toBeDefined()
    expect(peer?.principal).toEqual({
      kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "owner",
      tokenId: "PAT-1", scopes: ["issue.write"],
    })
    db.close()
  })

  it("carries channel scopes on PAT principals and leaves session principals scope-free", () => {
    const { db, identity, provider } = host()
    const owner = identity.createOwner({
      requestId: "scoped-owner", email: "scoped@example.com", name: "Scoped", workspaceSlug: "scoped", workspaceName: "Scoped", password: "pw-123456",
    })
    const workerPat = identity.createPersonalToken({ requestId: "worker-pat", userId: owner.id, name: "Worker", scopes: ["channel.work"] }).token
    const emptyPat = identity.createPersonalToken({ requestId: "empty-pat", userId: owner.id, name: "Conventional", scopes: [] }).token
    expect((provider()?.authenticate(requestWith({ authorization: `Bearer ${workerPat}` }))?.principal as { scopes?: readonly string[] } | undefined)?.scopes).toEqual(["channel.work"])
    expect((provider()?.authenticate(requestWith({ authorization: `Bearer ${emptyPat}` }))?.principal as Record<string, unknown>).scopes).toBeUndefined()
    const session = identity.login({ email: "scoped@example.com", password: "pw-123456" })
    expect(session).toBeDefined()
    if (session === undefined) return
    expect((provider()?.authenticate(requestWith({ cookie: `matter_session=${session.token}` }))?.principal as Record<string, unknown>).scopes).toBeUndefined()
    db.close()
  })

  it("rejects an unknown token", () => {
    const { db, identity, provider } = host()
    seedToken(identity)
    expect(provider()?.authenticate(requestWith({ authorization: "Bearer nope" }))).toBeUndefined()
    db.close()
  })

  it("stops admitting after the token is revoked", () => {
    const { db, identity, provider } = host()
    const token = seedToken(identity)
    expect(provider()?.authenticate(requestWith({ authorization: `Bearer ${token}` }))).toBeDefined()
    // Revoke directly through the same store the provider reads.
    db.transaction((tx) => {
      const tokenRow = tx.sessions.listTokens("USR-1")[0]
      if (tokenRow !== undefined) tx.sessions.revokeToken(tokenRow.id, 2_000)
    })
    expect(provider()?.authenticate(requestWith({ authorization: `Bearer ${token}` }))).toBeUndefined()
    db.close()
  })

  it("admits a browser session cookie as a matter-member Peer and stops after logout", () => {
    const { db, identity, provider } = host()
    seedToken(identity)
    const session = identity.login({ email: "owner@example.com", password: "s3cret-pass" })
    expect(session).toBeDefined()
    if (session === undefined) return
    const cookie = `matter_session=${session.token}`
    const peer = provider()?.authenticate(requestWith({ cookie }))
    expect(peer?.principal).toEqual({ kind: "matter-member", memberId: "USR-1", workspaceId: "WS-1", role: "owner" })
    expect(provider()?.authenticate(requestWith({ cookie: "matter_session=nope" }))).toBeUndefined()

    identity.logout({ sessionId: session.sessionId })
    expect(provider()?.authenticate(requestWith({ cookie }))).toBeUndefined()
    db.close()
  })

  it("registers auth routes when a webserver is present", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-auth-host-web-"))
    dirs.push(dir)
    const ctx = new Context()
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default", now: () => 1_000 })
    const fake: FakeAuth = {
      providers: [],
      register(provider) {
        fake.providers.push(provider)
        return () => undefined
      },
    }
    ctx.provide("connection.authentication", fake as never)
    ctx.provide("matterDb", db)
    ctx.provide("remoteAccess", { registerPolicy: () => () => undefined } as never)
    const routes = new Map<string, { readonly auth?: string; handler: unknown }>()
    ctx.provide("webServer", {
      protocol: "https:",
      register(route: { readonly path: string; readonly auth?: string; readonly handler: unknown }) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    } as never)
    apply(ctx, { workspaceId: "WS-1", now: () => 1_000 })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect([...routes.keys()].sort()).toEqual([
      "/matter/auth/invites",
      "/matter/auth/invites/accept",
      "/matter/auth/login",
      "/matter/auth/logout",
      "/matter/auth/me",
      "/matter/auth/password",
      "/matter/auth/setup",
    ])
    expect(routes.get("/matter/auth/setup")?.auth).toBe("anonymous")
    await ctx.fiber.dispose()
    expect(routes.size).toBe(0)
    db.close()
  })

  it("rejects a PAT whose account is not a member of the workspace", () => {
    const ctxDir = mkdtempSync(join(tmpdir(), "matter-auth-host-nonmember-"))
    dirs.push(ctxDir)
    const ctx = new Context()
    const db = openMatterDb({ file: join(ctxDir, "matter.sqlite"), workspaceId: "default", now: () => 1_000 })
    const fake: FakeAuth = {
      providers: [],
      register(provider) {
        fake.providers.push(provider)
        return () => undefined
      },
    }
    ctx.provide("connection.authentication", fake as never)
    ctx.provide("matterDb", db)
    ctx.provide("remoteAccess", { registerPolicy: () => () => undefined } as never)
    const identity = createIdentityService(db, { now: () => 1_000 })
    const stranger = identity.createOwner({
      requestId: "other", email: "stranger@example.com", name: "Stranger",
      workspaceSlug: "other", workspaceName: "Other", password: "pw-123456",
    })
    const token = identity.createPersonalToken({ requestId: "p", userId: stranger.id, name: "CI", scopes: [] }).token
    apply(ctx, { workspaceId: "default", now: () => 1_000 })
    // The stranger belongs to WS-2, not the workspace this provider serves.
    const admitted = fake.providers[0]?.authenticate(requestWith({ authorization: `Bearer ${token}` }))
    expect(admitted === undefined).toBe(true)
    db.close()
  })
})
