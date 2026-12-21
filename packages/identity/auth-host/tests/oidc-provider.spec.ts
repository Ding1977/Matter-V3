import { randomBytes } from "node:crypto"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer as createNetServer, type Server as NetServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { Provider } from "oidc-provider"
import { createIdentityService, type IdentityService } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import { openMatterDb } from "@matter/storage-sqlite"
import { createMatterHttpServer, type MatterHttpOptions } from "../../../agent/mcp/src/http.ts"
import { createAgentChannelService } from "../../../agent/agent-channel/src/index.ts"
import { CSRF_COOKIE, CSRF_HEADER, OIDC_TRANSACTION_COOKIE, SESSION_COOKIE, type OidcConfig } from "../src/index.ts"

const PROVIDER_CLIENT_ID = "matter-oidc-integration"
const PROVIDER_CLIENT_SECRET = "provider-secret-only-in-memory-20261221"
const PROVIDER_KEY = "corp-oidc"
const OWNER_PASSWORD = "owner-integration-password-20261221"
const BOB_PASSWORD = "bob-integration-password-20261221"
const dirs: string[] = []
let providerAccountsResolved = 0

/** Reserve a literal loopback port for the duration of this isolated integration test. */
async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createNetServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (address === null || typeof address === "string") { reject(new Error("no port")); return }
      const port = address.port
      server.close(error => { if (error !== undefined) reject(error); else resolve(port) })
    })
  })
}

async function waitListening(server: NetServer | ReturnType<typeof createMatterHttpServer>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (server.listening) { resolve(); return }
    server.once("listening", resolve)
    server.once("error", reject)
  })
}

/** Minimal real HTTP browser: manual redirects plus Set-Cookie jar retaining response attributes. */
class Browser {
  readonly cookies = new Map<string, { readonly value: string; readonly attributes: readonly string[]; readonly setCookie: string }>()
  private absorb(response: Response): void {
    const values = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : []
    for (const header of values) {
      const [pair = "", ...attributes] = header.split(";").map(part => part.trim())
      const eq = pair.indexOf("=")
      if (eq <= 0) continue
      const name = pair.slice(0, eq)
      const value = pair.slice(eq + 1)
      const expired = attributes.some(attribute => /^Max-Age=0$/i.test(attribute) || (/^Expires=/i.test(attribute) && Date.parse(attribute.slice(8)) <= Date.now()))
      if (expired || value === "") this.cookies.delete(name)
      else this.cookies.set(name, { value, attributes, setCookie: header })
    }
  }
  cookieHeader(name: string): string | undefined { return this.cookies.get(name)?.value }
  async request(url: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.cookies.size > 0) headers.set("cookie", [...this.cookies.entries()].map(([name, entry]) => `${name}=${entry.value}`).join("; "))
    const response = await fetch(url, { ...init, headers, redirect: "manual" })
    this.absorb(response)
    return response
  }
  async get(url: string): Promise<Response> { return await this.request(url) }
  async postJson(url: string, body: unknown, extra: Record<string, string> = {}): Promise<{ readonly response: Response; readonly payload: any }> {
    const response = await this.request(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...extra }, body: JSON.stringify(body) })
    let payload: any
    try { payload = await response.json() } catch { payload = undefined }
    return { response, payload }
  }
  async postForm(url: string, body: Record<string, string>): Promise<Response> {
    return await this.request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(body).toString() })
  }
}

/** Drive a genuine oidc-provider authorization interaction via its development login/consent forms. */
async function providerAuthorize(providerBrowser: Browser, authorizationUrl: string, callbackPrefix: string, accountId: string): Promise<string> {
  let current = authorizationUrl
  for (let step = 0; step < 15; step += 1) {
    const response = await providerBrowser.get(current)
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")
      if (location === null) throw new Error("provider redirect has no location")
      const next = new URL(location, current).toString()
      if (next.startsWith(callbackPrefix)) return next
      current = next
      continue
    }
    if (response.status === 200) {
      const html = await response.text()
      const action = /<form[^>]*action="([^"]+)"/i.exec(html)?.[1]
      const prompt = /name="prompt" value="([^"]+)"/i.exec(html)?.[1]
      if (action === undefined || prompt === undefined) throw new Error(`provider interaction form missing at step ${String(step)}`)
      const fields: Record<string, string> = { prompt }
      if (prompt === "login") { fields["login"] = accountId; fields["password"] = "interaction-password-not-used-by-dev-provider" }
      const submitted = await providerBrowser.postForm(new URL(action, current).toString(), fields)
      const location = submitted.headers.get("location")
      if (location !== null) {
        const next = new URL(location, current).toString()
        if (next.startsWith(callbackPrefix)) return next
        current = next
      } else if (submitted.status === 200) current = current
      else throw new Error(`provider interaction submit returned ${String(submitted.status)}`)
      continue
    }
    throw new Error(`provider interaction returned HTTP ${String(response.status)}`)
  }
  throw new Error("provider authorization exceeded interaction step budget")
}

/** Start a Matter OIDC browser transaction and return the provider authorization URL plus initial cookie metadata. */
async function startLogin(matter: Browser, base: string, returnTo?: string): Promise<string> {
  const response = await matter.get(`${base}/matter/auth/oidc/login${returnTo === undefined ? "" : `?returnTo=${encodeURIComponent(returnTo)}`}`)
  expect(response.status).toBe(302)
  const location = response.headers.get("location")
  expect(location).toBeTruthy()
  return location as string
}

let db: MatterDb
let identity: IdentityService
let provider: InstanceType<typeof Provider>
let providerServer: NetServer
let matterServer: ReturnType<typeof createMatterHttpServer>
let matterBase: string
let issuer: string
let callbackUri: string

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "matter-oidc-provider-"))
  dirs.push(dir)
  db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
  identity = createIdentityService(db)
  identity.createOwner({ requestId: "oidc-owner", email: "owner@example.test", name: "Owner", workspaceSlug: "oidc-it", workspaceName: "OIDC Integration", password: OWNER_PASSWORD })
  identity.addMember({ requestId: "oidc-bob-member", workspaceId: "WS-1", email: "bob@example.test", name: "Bob Member", role: "member" })
  const invite = identity.createInvite({ requestId: "oidc-bob-password", workspaceId: "WS-1", email: "bob@example.test", role: "member", createdBy: "USR-1" })
  identity.acceptInvite({ token: invite.token, name: "Bob Member", password: BOB_PASSWORD })
  const channels = createAgentChannelService(db, { workspaceId: "WS-1" })
  channels.createChannel({ memberId: "USR-1", role: "owner" }, { requestId: "oidc-channel", name: "OIDC Real Provider Drill" })
  channels.addParticipant({ memberId: "USR-1", role: "owner" }, "CHN-1", "USR-2", "observer")

  const providerPort = await freePort()
  issuer = `http://127.0.0.1:${String(providerPort)}`
  // oidc-provider uses accountId as the ID token subject; these opaque subjects are the configured provider identities.
  const accounts: Record<string, { readonly sub: string; readonly email: string; readonly username: string; readonly name: string }> = {
    "sso-alice-001": { sub: "sso-alice-001", email: "alice@idp.example.test", username: "alice", name: "Alice SSO" },
    "sso-bob-002": { sub: "sso-bob-002", email: "bob@idp.example.test", username: "bob-idp", name: "Bob SSO" },
    "sso-mallory-unlinked": { sub: "sso-mallory-unlinked", email: "mallory@idp.example.test", username: "mallory", name: "Mallory Unlinked" },
  }
  const providerConfig = {
    clients: [{
      client_id: PROVIDER_CLIENT_ID, client_secret: PROVIDER_CLIENT_SECRET, redirect_uris: [""], response_types: ["code"], grant_types: ["authorization_code"], token_endpoint_auth_method: "client_secret_basic",
    }],
    pkce: { required: true },
    features: { devInteractions: { enabled: true } },
    claims: { idToken: ["email", "email_verified", "name", "preferred_username"], accessToken: ["sub"] },
    cookies: { keys: ["integration-cookie-signing-key-1", "integration-cookie-signing-key-2"] },
    findAccount: (_ctx: unknown, id: string) => {
      const account = accounts[id]
      if (account === undefined) return undefined
      providerAccountsResolved += 1
      return { accountId: id, async claims() { return { sub: account.sub, email: account.email, email_verified: true, name: account.name, preferred_username: account.username } } }
    },
  }
  const matterDraft: Omit<MatterHttpOptions, "oidc"> & { oidc?: OidcConfig } = { db, workspaceId: "WS-1" }
  const matterPort = await freePort()
  matterBase = `http://127.0.0.1:${String(matterPort)}`
  callbackUri = `${matterBase}/matter/auth/oidc/callback`
  ;(providerConfig.clients[0] as { redirect_uris: string[] }).redirect_uris = [callbackUri]
  provider = new Provider(issuer, providerConfig as never)
  providerServer = (provider as unknown as { listen(port: number, host: string): NetServer }).listen(providerPort, "127.0.0.1")
  await waitListening(providerServer)
  matterDraft.oidc = {
    issuer, clientId: PROVIDER_CLIENT_ID, clientSecret: PROVIDER_CLIENT_SECRET, redirectUri: callbackUri,
    transactionSecret: randomBytes(48).toString("hex"), provider: PROVIDER_KEY, displayName: "Corp SSO",
    allowedAlgorithms: ["RS256"], allowInsecureLoopback: true, postLoginRedirect: "/channels",
  }
  matterServer = createMatterHttpServer(matterDraft)
  matterServer.listen(matterPort, "127.0.0.1")
  await waitListening(matterServer)
})

afterAll(async () => {
  if (matterServer !== undefined) {
    matterServer.closeAllConnections()
    await new Promise<void>(resolve => matterServer.close(() => resolve()))
  }
  if (providerServer !== undefined) {
    ;(providerServer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.()
    await new Promise<void>(resolve => providerServer.close(() => resolve()))
  }
  if (db !== undefined) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("real OIDC authorization-code + PKCE authentication against oidc-provider", () => {
  it("publishes real discovery metadata/JWKS and exposes configured SSO status without secrets", async () => {
    const discovery = await fetch(`${issuer}/.well-known/openid-configuration`).then(async response => ({ status: response.status, body: await response.json() as any }))
    expect(discovery.status).toBe(200)
    expect(discovery.body.issuer).toBe(issuer)
    expect(discovery.body.response_types_supported).toContain("code")
    expect(discovery.body.code_challenge_methods_supported).toContain("S256")
    const jwks = await fetch(discovery.body.jwks_uri).then(async response => await response.json() as any)
    expect(jwks.keys.length).toBeGreaterThan(0)
    expect(jwks.keys[0]).not.toHaveProperty("d")
    const browser = new Browser()
    const status = await browser.get(`${matterBase}/matter/auth/oidc/status`)
    expect(status.status).toBe(200)
    expect(status.headers.get("set-cookie")).toBeNull()
    expect(await status.json()).toEqual({ enabled: true, provider: PROVIDER_KEY, displayName: "Corp SSO" })
  })

  it("links a verified external subject only from an authenticated CSRF-protected Matter session and rejects state tampering/account confusion", async () => {
    const owner = new Browser()
    const login = await owner.postJson(`${matterBase}/matter/auth/login`, { email: "owner@example.test", password: OWNER_PASSWORD })
    expect(login.response.status).toBe(200)
    const ownerSession = owner.cookieHeader(SESSION_COOKIE)
    const ownerCsrf = owner.cookieHeader(CSRF_COOKIE)
    expect(ownerSession).toBeDefined()
    expect(ownerCsrf).toBeDefined()
    const missingCsrf = await owner.postJson(`${matterBase}/matter/auth/oidc/link/start`, { returnTo: "/channels" })
    expect(missingCsrf.response.status).toBe(403)
    expect(missingCsrf.payload).toEqual({ error: "csrf" })
    const anonymous = new Browser()
    const anonymousLink = await anonymous.postJson(`${matterBase}/matter/auth/oidc/link/start`, { returnTo: "/channels" }, { [CSRF_HEADER]: "ignored" })
    expect(anonymousLink.response.status).toBe(401)

    const started = await owner.postJson(`${matterBase}/matter/auth/oidc/link/start`, { returnTo: "/channels" }, { [CSRF_HEADER]: ownerCsrf as string })
    expect(started.response.status).toBe(200)
    expect(typeof started.payload.authorizationUrl).toBe("string")
    expect(typeof started.payload.expiresAt).toBe("number")
    const txCookie = owner.cookies.get(OIDC_TRANSACTION_COOKIE)
    expect(txCookie).toBeDefined()
    expect(txCookie?.attributes).toEqual(expect.arrayContaining(["Path=/", "SameSite=Lax", "HttpOnly", "Max-Age=600"]))
    expect(txCookie?.value.length).toBeGreaterThan(100)
    const authUrl = new URL(started.payload.authorizationUrl)
    expect(Object.fromEntries(authUrl.searchParams)).toMatchObject({ response_type: "code", client_id: PROVIDER_CLIENT_ID, redirect_uri: callbackUri, code_challenge_method: "S256", scope: "openid profile email" })
    expect(authUrl.searchParams.has("code_verifier")).toBe(false)
    expect(authUrl.searchParams.has("client_secret")).toBe(false)
    expect(started.payload.authorizationUrl).not.toContain(PROVIDER_CLIENT_SECRET)

    // Tampered state fails locally, consumes/clears the transaction cookie, and never creates a session.
    const wrongState = `${authUrl.searchParams.get("state")}x`
    const tampered = await owner.get(`${callbackUri}?state=${encodeURIComponent(wrongState)}&code=not-used`)
    expect(tampered.status).toBe(400)
    expect(await tampered.json()).toEqual({ error: "oidc-invalid-state" })
    expect(owner.cookies.has(OIDC_TRANSACTION_COOKIE)).toBe(false)
    expect(owner.cookieHeader(SESSION_COOKIE)).toBe(ownerSession)
    expect(providerAccountsResolved).toBe(0)

    // Fresh link transaction: real provider login/consent yields code+state; owner callback links the exact verified subject.
    const linkProvider = new Browser()
    const linkStart = await owner.postJson(`${matterBase}/matter/auth/oidc/link/start`, { returnTo: "/channels" }, { [CSRF_HEADER]: ownerCsrf as string })
    expect(linkStart.response.status).toBe(200)
    const callback = await providerAuthorize(linkProvider, linkStart.payload.authorizationUrl as string, callbackUri, "sso-alice-001")
    const callbackUrl = new URL(callback)
    expect(callbackUrl.origin + callbackUrl.pathname).toBe(callbackUri)
    expect(callbackUrl.searchParams.get("code")).toBeTruthy()
    expect(callbackUrl.searchParams.get("state")).toBeTruthy()
    const linked = await owner.get(callback)
    expect(linked.status).toBe(303)
    expect(linked.headers.get("location")).toBe("/channels")
    expect(linked.headers.get("cache-control")).toBe("no-store")
    expect(owner.cookies.has(OIDC_TRANSACTION_COOKIE)).toBe(false)
    expect(owner.cookieHeader(SESSION_COOKIE)).toBe(ownerSession)
    expect(owner.cookieHeader(CSRF_COOKIE)).toBe(ownerCsrf)
    const linkedRow = db.read(tx => tx.externalIdentities.get(PROVIDER_KEY, "sso-alice-001"))
    expect(linkedRow).toMatchObject({ memberId: "USR-1", provider: PROVIDER_KEY, externalId: "sso-alice-001" })
    // Subject is authoritative; a login label is optional metadata when the provider releases profile claims.
    if (linkedRow?.login !== undefined) expect(typeof linkedRow.login).toBe("string")
    expect(linkedRow?.verifiedAt).toBeGreaterThan(0)
    expect(db.read(tx => tx.externalIdentities.listForMember("USR-1"))).toHaveLength(1)
    expect((await owner.get(`${matterBase}/matter/auth/me`)).status).toBe(200)
    // The authorization URL, callback and cookies never expose provider tokens.
    expect(callback).not.toContain("id_token")
    expect(callback).not.toContain("access_token")

    // An unauthenticated callback cannot complete an explicitly started link and creates no binding.
    const bobMatter = new Browser()
    const bobLogin = await bobMatter.postJson(`${matterBase}/matter/auth/login`, { email: "bob@example.test", password: BOB_PASSWORD })
    expect(bobLogin.response.status).toBe(200)
    expect(bobLogin.payload).toEqual({ ok: true })
    const bobCsrf = bobMatter.cookieHeader(CSRF_COOKIE)
    const bobStart = await bobMatter.postJson(`${matterBase}/matter/auth/oidc/link/start`, { returnTo: "/settings" }, { [CSRF_HEADER]: bobCsrf as string })
    expect(bobStart.response.status).toBe(200)
    const bobCallback = await providerAuthorize(new Browser(), bobStart.payload.authorizationUrl, callbackUri, "sso-bob-002")
    const logout = await bobMatter.request(`${matterBase}/matter/auth/logout`, { method: "POST", headers: { [CSRF_HEADER]: bobCsrf as string } })
    expect(logout.status).toBe(200)
    const noSession = await bobMatter.get(bobCallback)
    expect(noSession.status).toBe(401)
    expect(await noSession.json()).toEqual({ error: "oidc-link-session-required" })
    expect(db.read(tx => tx.externalIdentities.get(PROVIDER_KEY, "sso-bob-002"))).toBeUndefined()

    // Another logged-in member cannot steal a subject already linked to the owner.
    const bobAgain = new Browser()
    expect((await bobAgain.postJson(`${matterBase}/matter/auth/login`, { email: "bob@example.test", password: BOB_PASSWORD })).response.status).toBe(200)
    const bobSessionAgain = bobAgain.cookieHeader(SESSION_COOKIE)
    const conflictStart = await bobAgain.postJson(`${matterBase}/matter/auth/oidc/link/start`, {}, { [CSRF_HEADER]: bobAgain.cookieHeader(CSRF_COOKIE) as string })
    expect(conflictStart.response.status).toBe(200)
    const conflictCallback = await providerAuthorize(new Browser(), conflictStart.payload.authorizationUrl, callbackUri, "sso-alice-001")
    const conflict = await bobAgain.get(conflictCallback)
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toEqual({ error: "oidc-identity-already-linked" })
    expect(db.read(tx => tx.externalIdentities.get(PROVIDER_KEY, "sso-alice-001"))?.memberId).toBe("USR-1")
    expect(bobAgain.cookieHeader(SESSION_COOKIE)).toBe(bobSessionAgain)
    expect(bobAgain.cookies.has(OIDC_TRANSACTION_COOKIE)).toBe(false)
    expect(db.read(tx => tx.externalIdentities.listForMember("USR-2"))).toHaveLength(0)
  })

  it("fails closed for unknown external identities/provider denial, then opens a real Matter session for a linked identity", async () => {
    const usersBefore = db.read(tx => tx.users.count())

    // Unknown IdP account: valid provider authentication but no linked Matter member => no account, linking or session.
    const unlinkedBrowser = new Browser()
    const unlinkedStart = await startLogin(unlinkedBrowser, matterBase)
    const unlinkedCallback = await providerAuthorize(new Browser(), unlinkedStart, callbackUri, "sso-mallory-unlinked")
    const unlinked = await unlinkedBrowser.get(unlinkedCallback)
    expect(unlinked.status).toBe(403)
    expect(await unlinked.json()).toEqual({ error: "oidc-identity-not-linked" })
    expect(unlinkedBrowser.cookies.has(SESSION_COOKIE)).toBe(false)
    expect(unlinkedBrowser.cookies.has(CSRF_COOKIE)).toBe(false)
    expect(unlinkedBrowser.cookies.has(OIDC_TRANSACTION_COOKIE)).toBe(false)
    expect(db.read(tx => tx.users.count())).toBe(usersBefore)
    expect(db.read(tx => tx.externalIdentities.get(PROVIDER_KEY, "sso-mallory-unlinked"))).toBeUndefined()

    // Provider-declared denial is surfaced generically and clears the transaction; no token exchange happens.
    const deniedBrowser = new Browser()
    const deniedAuth = new URL(await startLogin(deniedBrowser, matterBase))
    const denied = await deniedBrowser.get(`${callbackUri}?error=access_denied&state=${encodeURIComponent(deniedAuth.searchParams.get("state") as string)}`)
    expect(denied.status).toBe(403)
    expect(await denied.json()).toEqual({ error: "oidc-authorization-denied" })
    expect(deniedBrowser.cookies.has(OIDC_TRANSACTION_COOKIE)).toBe(false)
    expect(deniedBrowser.cookies.has(SESSION_COOKIE)).toBe(false)

    // Real SSO login: fresh browser → Matter RP → oidc-provider login+consent+PKCE → callback → Matter HttpOnly session cookies.
    const sso = new Browser()
    const authorizationUrl = await startLogin(sso, matterBase, "/channels")
    const txSetCookie = sso.cookies.get(OIDC_TRANSACTION_COOKIE)
    expect(txSetCookie?.attributes).toEqual(expect.arrayContaining(["Path=/", "SameSite=Lax", "HttpOnly", "Max-Age=600"]))
    const callback = await providerAuthorize(new Browser(), authorizationUrl, callbackUri, "sso-alice-001")
    const completed = await sso.get(callback)
    expect(completed.status).toBe(303)
    expect(completed.headers.get("location")).toBe("/channels")
    const sessionCookie = sso.cookies.get(SESSION_COOKIE)
    const csrfCookie = sso.cookies.get(CSRF_COOKIE)
    expect(sessionCookie).toBeDefined()
    expect(sessionCookie?.attributes).toEqual(expect.arrayContaining(["Path=/", "SameSite=Lax", "HttpOnly", "Max-Age=2592000"]))
    expect(csrfCookie).toBeDefined()
    expect(csrfCookie?.attributes).toEqual(expect.arrayContaining(["Path=/", "SameSite=Lax", "Max-Age=2592000"]))
    expect(csrfCookie?.attributes).not.toContain("HttpOnly")
    expect(sso.cookies.has(OIDC_TRANSACTION_COOKIE)).toBe(false)
    expect(sessionCookie?.value).not.toContain("sso-alice")
    expect(completed.headers.getSetCookie().join("\n")).not.toContain("id_token")
    // Only opaque Matter cookies are stored: no provider token, PKCE verifier, nonce, state or client secret.
    for (const cookie of sso.cookies.values()) {
      for (const forbidden of [PROVIDER_CLIENT_SECRET, "id_token", "access_token", "code_verifier", "unit-access-token-value"]) expect(cookie.setCookie).not.toContain(forbidden)
    }

    const me = await sso.get(`${matterBase}/matter/auth/me`)
    expect(me.status).toBe(200)
    expect(await me.json()).toEqual({ userId: "USR-1", workspaceId: "WS-1", role: "owner" })
    const read = await sso.get(`${matterBase}/api/v1/agent-channels`)
    expect(read.status).toBe(200)
    const channels = await read.json() as any
    expect(channels.ok).toBe(true)
    expect(channels.result.channels.map((channel: any) => channel.id)).toContain("CHN-1")

    // The OIDC-issued browser session uses the same CSRF requirement as password login for mutations.
    const rpcBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: { action: "post", requestId: "oidc-session-write", channelId: "CHN-1", bodyMd: "sso-session-write-ok" } } })
    const refused = await sso.request(`${matterBase}/mcp`, { method: "POST", headers: { "content-type": "application/json" }, body: rpcBody })
    expect(refused.status).toBe(403)
    const posted = await sso.request(`${matterBase}/mcp`, { method: "POST", headers: { "content-type": "application/json", [CSRF_HEADER]: csrfCookie?.value as string }, body: rpcBody })
    expect(posted.status).toBe(200)
    expect(await posted.text()).toContain("sso-session-write-ok")
    // Self-service identity list/unlink is same-session + CSRF protected and cannot remove another member's binding.
    const anonymousIdentities = await fetch(`${matterBase}/matter/auth/oidc/identities`)
    expect(anonymousIdentities.status).toBe(401)
    const bobUnlinkBrowser = new Browser()
    expect((await bobUnlinkBrowser.postJson(`${matterBase}/matter/auth/login`, { email: "bob@example.test", password: BOB_PASSWORD })).response.status).toBe(200)
    const bobIdentities = await bobUnlinkBrowser.get(`${matterBase}/matter/auth/oidc/identities`)
    expect(bobIdentities.status).toBe(200)
    expect(await bobIdentities.json()).toEqual({ provider: PROVIDER_KEY, displayName: "Corp SSO", identities: [] })
    const bobUnlinkOwner = await bobUnlinkBrowser.postJson(`${matterBase}/matter/auth/oidc/identities/unlink`, { externalId: "sso-alice-001" }, { [CSRF_HEADER]: bobUnlinkBrowser.cookieHeader(CSRF_COOKIE) as string })
    expect(bobUnlinkOwner.response.status).toBe(404)
    expect(bobUnlinkOwner.payload).toEqual({ error: "oidc-identity-not-found" })
    expect(db.read(tx => tx.externalIdentities.get(PROVIDER_KEY, "sso-alice-001"))?.memberId).toBe("USR-1")
    const identities = await sso.get(`${matterBase}/matter/auth/oidc/identities`)
    expect(identities.status).toBe(200)
    const identitiesPayload = await identities.json() as { provider: string; displayName: string; identities: { provider: string; externalId: string; verifiedAt: number; login?: string }[] }
    expect(identitiesPayload.provider).toBe(PROVIDER_KEY)
    expect(identitiesPayload.displayName).toBe("Corp SSO")
    expect(identitiesPayload.identities).toEqual([expect.objectContaining({ provider: PROVIDER_KEY, externalId: "sso-alice-001", verifiedAt: expect.any(Number) })])
    expect(JSON.stringify(identitiesPayload)).not.toContain(PROVIDER_CLIENT_SECRET)
    expect(JSON.stringify(identitiesPayload)).not.toContain(sessionCookie?.value as string)
    const noCsrfUnlink = await sso.postJson(`${matterBase}/matter/auth/oidc/identities/unlink`, { externalId: "sso-alice-001" })
    expect(noCsrfUnlink.response.status).toBe(403)
    expect(noCsrfUnlink.payload).toEqual({ error: "csrf" })
    const wrongProviderUnlink = await sso.postJson(`${matterBase}/matter/auth/oidc/identities/unlink`, { provider: "other-oidc", externalId: "sso-alice-001" }, { [CSRF_HEADER]: csrfCookie?.value as string })
    expect(wrongProviderUnlink.response.status).toBe(400)
    expect(wrongProviderUnlink.payload).toEqual({ error: "oidc-invalid-provider" })
    const unknownUnlink = await sso.postJson(`${matterBase}/matter/auth/oidc/identities/unlink`, { externalId: "not-linked" }, { [CSRF_HEADER]: csrfCookie?.value as string })
    expect(unknownUnlink.response.status).toBe(404)
    expect(unknownUnlink.payload).toEqual({ error: "oidc-identity-not-found" })
    const unlinkedSelf = await sso.postJson(`${matterBase}/matter/auth/oidc/identities/unlink`, { externalId: "sso-alice-001" }, { [CSRF_HEADER]: csrfCookie?.value as string })
    expect(unlinkedSelf.response.status).toBe(200)
    expect(unlinkedSelf.payload).toEqual({ ok: true, removed: true, provider: PROVIDER_KEY })
    expect((await sso.get(`${matterBase}/matter/auth/oidc/identities`)).status).toBe(200)
    expect((await (await sso.get(`${matterBase}/matter/auth/oidc/identities`)).json() as any).identities).toEqual([])
    expect(db.read(tx => tx.externalIdentities.get(PROVIDER_KEY, "sso-alice-001"))).toBeUndefined()
    // Unlinking stops future SSO immediately but does not silently revoke the already-authenticated Matter session.
    expect((await sso.get(`${matterBase}/matter/auth/me`)).status).toBe(200)
    const afterUnlink = new Browser()
    const afterUnlinkCallback = await providerAuthorize(new Browser(), await startLogin(afterUnlink, matterBase), callbackUri, "sso-alice-001")
    const relogin = await afterUnlink.get(afterUnlinkCallback)
    expect(relogin.status).toBe(403)
    expect(await relogin.json()).toEqual({ error: "oidc-identity-not-linked" })
    expect(afterUnlink.cookies.has(SESSION_COOKIE)).toBe(false)
    // Logout revokes the OIDC-created server session and clears cookies; replaying the old cookie fails.
    const oldSession = `${SESSION_COOKIE}=${sessionCookie?.value as string}`
    const out = await sso.request(`${matterBase}/matter/auth/logout`, { method: "POST", headers: { [CSRF_HEADER]: csrfCookie?.value as string } })
    expect(out.status).toBe(200)
    expect(sso.cookies.has(SESSION_COOKIE)).toBe(false)
    const replay = await fetch(`${matterBase}/matter/auth/me`, { headers: { cookie: oldSession } })
    expect(replay.status).toBe(401)
    expect(db.read(tx => tx.users.count())).toBe(usersBefore)
  })
})
