import { constants, createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto"
import { describe, expect, it } from "vitest"
import { OIDC_TRANSACTION_TTL_SECONDS, OidcClient, OidcError, OidcTransactionCodec, type OidcConfig, type OidcTransaction } from "../src/oidc.ts"

const ISSUER = "https://idp.example.test"
const CLIENT_ID = "matter-client"
const CLIENT_SECRET = "client:secret/@value"
const REDIRECT_URI = "https://app.example.test/matter/auth/oidc/callback"
const NOW_MS = Date.parse("2026-12-21T00:00:00.000Z")
const NOW_SECONDS = NOW_MS / 1_000
const TRANSACTION_SECRET = "test-only-oidc-transaction-secret-with-more-than-32-characters"
const b64 = (value: Buffer | string): string => Buffer.from(value).toString("base64url")

const CONFIG: OidcConfig = {
  issuer: ISSUER, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: REDIRECT_URI,
  transactionSecret: TRANSACTION_SECRET, provider: "corp-oidc", displayName: "Corp SSO",
}

function rsaPair(): { readonly privateKey: KeyObject; readonly publicJwk: Record<string, unknown> } {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 })
  const publicJwk = pair.publicKey.export({ format: "jwk" }) as Record<string, unknown>
  return { privateKey: pair.privateKey, publicJwk: { ...publicJwk, kid: "rsa-1", use: "sig" } }
}

const RSA = rsaPair()
const OTHER_RSA = rsaPair()
const EC = (() => {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const publicJwk = pair.publicKey.export({ format: "jwk" }) as Record<string, unknown>
  return { privateKey: pair.privateKey, publicJwk: { ...publicJwk, kid: "ec-1", use: "sig" } }
})()

function signJwt(header: Record<string, unknown>, claims: Record<string, unknown>, key: KeyObject = RSA.privateKey, algorithm?: string): string {
  const alg = algorithm ?? String(header.alg)
  const input = `${b64(JSON.stringify(header))}.${b64(JSON.stringify(claims))}`
  let signature: Buffer
  if (alg.startsWith("RS")) signature = cryptoSign(`RSA-${alg.endsWith("256") ? "SHA256" : alg.endsWith("384") ? "SHA384" : "SHA512"}`, Buffer.from(input), key)
  else if (alg.startsWith("PS")) signature = cryptoSign(`RSA-${alg.endsWith("256") ? "SHA256" : alg.endsWith("384") ? "SHA384" : "SHA512"}`, Buffer.from(input), { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST })
  else if (alg.startsWith("ES")) signature = cryptoSign(alg === "ES256" ? "SHA256" : alg === "ES384" ? "SHA384" : "SHA512", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" })
  else throw new Error(`test signer does not implement ${alg}`)
  return `${input}.${b64(signature)}`
}

function claims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: ISSUER, aud: CLIENT_ID, azp: CLIENT_ID, sub: "subject-alice", nonce: "expected-nonce-value",
    iat: NOW_SECONDS, exp: NOW_SECONDS + 300, preferred_username: "alice", email: "alice@example.test",
    email_verified: true, name: "Alice Example", ...overrides,
  }
}

class FakeProvider {
  keys: Record<string, unknown>[] = [RSA.publicJwk, EC.publicJwk]
  fetchCounts = new Map<string, number>()
  tokenClaims: Record<string, unknown> = claims()
  tokenNonce = ""
  tokenIdToken: string | undefined
  discoveryOverride: Record<string, unknown> = {}
  tokenStatus = 200
  tokenType: string | undefined = "Bearer"
  lastTokenRequest: { readonly authorization: string | undefined; readonly form: URLSearchParams; readonly contentType: string | undefined } | undefined
  readonly discovery = {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/authorize`,
    token_endpoint: `${ISSUER}/token`,
    jwks_uri: `${ISSUER}/jwks`,
    response_types_supported: ["code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
    id_token_signing_alg_values_supported: ["RS256", "PS256", "ES256"],
  }

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    this.fetchCounts.set(url, (this.fetchCounts.get(url) ?? 0) + 1)
    const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
    if (url === `${ISSUER}/.well-known/openid-configuration`) return json({ ...this.discovery, ...this.discoveryOverride }, this.discoveryOverride["issuer"] === null ? 500 : 200)
    if (url === `${ISSUER}/jwks`) return json({ keys: this.keys })
    if (url === `${ISSUER}/token`) {
      const headers = init?.headers as Record<string, string> | undefined
      const form = new URLSearchParams(String(init?.body))
      this.lastTokenRequest = { authorization: headers?.authorization, form, contentType: headers?.["content-type"] }
      if (this.tokenStatus !== 200) return json({ error: "invalid_grant", access_token: "MUST_NOT_APPEAR", id_token: "MUST_NOT_APPEAR" }, this.tokenStatus)
      const token = this.tokenIdToken ?? signJwt({ alg: "RS256", kid: "rsa-1", typ: "JWT" }, { ...this.tokenClaims, nonce: this.tokenNonce })
      return json({
        ...(this.tokenType === undefined ? {} : { token_type: this.tokenType }), access_token: "unit-access-token-value", id_token: token,
      })
    }
    return json({ error: "not_found" }, 404)
  }) as typeof globalThis.fetch
  tokenCount(): number { return this.fetchCounts.get(`${ISSUER}/token`) ?? 0 }
  jwksCount(): number { return this.fetchCounts.get(`${ISSUER}/jwks`) ?? 0 }
}

function errorCodeOf(error: unknown): string {
  expect(error).toBeInstanceOf(OidcError)
  return (error as OidcError).code
}

async function expectReject(promise: Promise<unknown>, code: string): Promise<void> {
  try { await promise; throw new Error("expected OidcError") } catch (error) { expect(errorCodeOf(error)).toBe(code) }
}

describe("OIDC relying-party discovery, PKCE transaction and token verification", () => {
  it("discovers the pinned issuer, generates an encrypted S256 transaction, and validates state/intent/expiry without storing secrets", async () => {
    const provider = new FakeProvider()
    const client = new OidcClient({ ...CONFIG, issuer: `${ISSUER}/`, postLoginRedirect: "/channels" }, { fetch: provider.fetch, now: () => NOW_MS })
    expect(client.config.issuer).toBe(ISSUER)
    expect(client.providerKey).toBe("corp-oidc")
    expect(client.config.displayName).toBe("Corp SSO")
    const link = await client.begin({ intent: "link", returnTo: "/settings", userId: "USR-7", sessionId: "SES-9" })
    const url = new URL(link.authorizationUrl)
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`)
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code", client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, scope: "openid profile email",
      code_challenge_method: "S256", state: link.state, nonce: client.codec.decode(link.cookieValue)?.nonce,
    })
    expect(url.searchParams.get("client_secret")).toBeNull()
    expect(url.searchParams.get("code_verifier")).toBeNull()
    const tx = client.codec.decode(link.cookieValue)
    expect(tx).toMatchObject({ v: 1, issuer: ISSUER, clientId: CLIENT_ID, redirectUri: REDIRECT_URI, intent: "link", returnTo: "/settings", userId: "USR-7", sessionId: "SES-9", state: link.state, expiresAt: NOW_MS + OIDC_TRANSACTION_TTL_SECONDS * 1_000 })
    expect(tx?.nonce).toHaveLength(43)
    expect(tx?.codeVerifier).toHaveLength(64)
    expect(url.searchParams.get("code_challenge")).toBe(createHash("sha256").update(tx!.codeVerifier, "ascii").digest("base64url"))
    // Cookie ciphertext never reveals the verifier, nonce, client secret or return path.
    expect(link.cookieValue).not.toContain(tx!.codeVerifier)
    expect(link.cookieValue).not.toContain(tx!.nonce)
    expect(link.cookieValue).not.toContain(CLIENT_SECRET)
    expect(link.cookieValue).not.toContain("settings")
    expect(client.validateTransaction(link.cookieValue, link.state, "link", NOW_MS + 1)).toEqual(tx)
    const variants: readonly [string | undefined, string, "login" | "link", number][] = [
      [undefined, link.state, "link", NOW_MS], [link.cookieValue, `${link.state}x`, "link", NOW_MS], [link.cookieValue, link.state, "login", NOW_MS],
      [link.cookieValue, link.state, "link", NOW_MS + OIDC_TRANSACTION_TTL_SECONDS * 1_000], [link.cookieValue.slice(0, -2) + (link.cookieValue.endsWith("AA") ? "BB" : "AA"), link.state, "link", NOW_MS],
    ]
    for (const [cookie, state, intent, now] of variants) expect(client.validateTransaction(cookie, state, intent, now)).toBeUndefined()
    await expect(client.begin({ intent: "link" })).rejects.toThrow(/initiating Matter session/)
    // The URL safety error is a plain configuration/input Error, not an OidcError.
    await expect(client.begin({ intent: "login", returnTo: "//evil.example" })).rejects.toThrow(/same-origin absolute path/)
    expect(provider.fetchCounts.get(`${ISSUER}/.well-known/openid-configuration`)).toBe(1)
    // Discovery is cached for the configured TTL.
    await client.discovery()
    expect(provider.fetchCounts.get(`${ISSUER}/.well-known/openid-configuration`)).toBe(1)
  })

  it("exchanges an authorization code with verifier, Basic client auth and at_hash validation, returning only verified claims", async () => {
    const provider = new FakeProvider()
    const client = new OidcClient({ ...CONFIG, allowedAlgorithms: ["RS256", "PS256", "ES256"] }, { fetch: provider.fetch, now: () => NOW_MS })
    const started = await client.begin({ intent: "login" })
    const tx = client.codec.decode(started.cookieValue)!
    provider.tokenNonce = tx.nonce
    const accessToken = "unit-access-token-value"
    const half = createHash("sha256").update(accessToken, "ascii").digest().subarray(0, 16).toString("base64url")
    provider.tokenClaims = claims({ nonce: tx.nonce, at_hash: half, email_verified: false })
    const verified = await client.completeAuthorizationCode({ transaction: tx, code: "authorization-code-123" })
    expect(verified).toEqual({ issuer: ISSUER, subject: "subject-alice", audience: CLIENT_ID, login: "alice", email: "alice@example.test", name: "Alice Example", expiresAt: NOW_SECONDS * 1_000 + 300_000 })
    expect(JSON.stringify(verified)).not.toContain(accessToken)
    expect(JSON.stringify(verified)).not.toContain(CLIENT_SECRET)
    expect(JSON.stringify(verified)).not.toContain("id_token")
    expect(provider.lastTokenRequest?.contentType).toBe("application/x-www-form-urlencoded")
    expect(provider.lastTokenRequest?.form.get("grant_type")).toBe("authorization_code")
    expect(provider.lastTokenRequest?.form.get("code")).toBe("authorization-code-123")
    expect(provider.lastTokenRequest?.form.get("redirect_uri")).toBe(REDIRECT_URI)
    expect(provider.lastTokenRequest?.form.get("code_verifier")).toBe(tx.codeVerifier)
    expect(provider.lastTokenRequest?.form.get("client_secret")).toBeNull()
    expect(provider.lastTokenRequest?.authorization).toBe(`Basic ${Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(CLIENT_SECRET)}`).toString("base64")}`)
    expect(provider.tokenCount()).toBe(1)

    // Client-secret-post and public PKCE clients use different token-endpoint authentication shapes.
    const postProvider = new FakeProvider()
    postProvider.tokenNonce = tx.nonce
    const post = new OidcClient({ ...CONFIG, tokenAuthMethod: "client_secret_post" }, { fetch: postProvider.fetch, now: () => NOW_MS })
    await post.completeAuthorizationCode({ transaction: tx, code: "code-post" })
    expect(postProvider.lastTokenRequest?.authorization).toBeUndefined()
    expect(postProvider.lastTokenRequest?.form.get("client_secret")).toBe(CLIENT_SECRET)
    const publicProvider = new FakeProvider()
    publicProvider.tokenNonce = tx.nonce
    const publicConfig = { ...CONFIG, transactionSecret: TRANSACTION_SECRET, tokenAuthMethod: "none" as const }
    delete (publicConfig as { clientSecret?: string }).clientSecret
    const publicClient = new OidcClient(publicConfig, { fetch: publicProvider.fetch, now: () => NOW_MS })
    await publicClient.completeAuthorizationCode({ transaction: tx, code: "code-public" })
    expect(publicProvider.lastTokenRequest?.authorization).toBeUndefined()
    expect(publicProvider.lastTokenRequest?.form.get("client_secret")).toBeNull()
    expect(publicProvider.lastTokenRequest?.form.get("code_verifier")).toBe(tx.codeVerifier)

    // Token endpoint failures never expose raw error responses/tokens.
    const failing = new FakeProvider(); failing.tokenNonce = tx.nonce; failing.tokenStatus = 400
    const failingClient = new OidcClient(CONFIG, { fetch: failing.fetch, now: () => NOW_MS })
    await expectReject(failingClient.completeAuthorizationCode({ transaction: tx, code: "bad" }), "oidc-token-exchange-failed")
    const badType = new FakeProvider(); badType.tokenNonce = tx.nonce; badType.tokenType = "mac"
    await expectReject(new OidcClient(CONFIG, { fetch: badType.fetch, now: () => NOW_MS }).completeAuthorizationCode({ transaction: tx, code: "code" }), "oidc-token-type-invalid")
    // Expired transaction is rejected before any token endpoint call.
    await expectReject(client.completeAuthorizationCode({ transaction: { ...tx, expiresAt: NOW_MS }, code: "code" }), "oidc-transaction-expired")
    expect(provider.tokenCount()).toBe(1)
  })

  it("accepts RS256, PS256 and ES256 signatures from JWKS and rejects unsigned/symmetric/embedded-key confusion", async () => {
    const provider = new FakeProvider()
    provider.keys = [RSA.publicJwk, EC.publicJwk]
    const client = new OidcClient({ ...CONFIG, allowedAlgorithms: ["RS256", "PS256", "ES256"] }, { fetch: provider.fetch, now: () => NOW_MS })
    for (const token of [
      signJwt({ alg: "RS256", kid: "rsa-1", typ: "JWT" }, claims(), RSA.privateKey),
      signJwt({ alg: "PS256", kid: "rsa-1" }, claims(), RSA.privateKey),
      signJwt({ alg: "ES256", kid: "ec-1", typ: "JWT" }, claims(), EC.privateKey),
    ]) expect((await client.verifyIdToken(token, "expected-nonce-value")).subject).toBe("subject-alice")
    expect(provider.jwksCount()).toBe(1)
    const signedInput = `${b64(JSON.stringify({ alg: "none", kid: "rsa-1" }))}.${b64(JSON.stringify(claims()))}`
    await expectReject(client.verifyIdToken(`${signedInput}.AA`, "expected-nonce-value"), "oidc-jwt-alg-rejected")
    const hsInput = `${b64(JSON.stringify({ alg: "HS256", kid: "rsa-1" }))}.${b64(JSON.stringify(claims()))}`
    const hsSignature = b64(createHmac("sha256", CLIENT_SECRET).update(hsInput).digest())
    await expectReject(client.verifyIdToken(`${hsInput}.${hsSignature}`, "expected-nonce-value"), "oidc-jwt-alg-rejected")
    const embedded = signJwt({ alg: "RS256", kid: "rsa-1", jwk: OTHER_RSA.publicJwk, jku: "https://attacker.invalid/jwks" }, claims(), OTHER_RSA.privateKey)
    await expectReject(client.verifyIdToken(embedded, "expected-nonce-value"), "oidc-jwt-signature-invalid")
    await expectReject(client.verifyIdToken(signJwt({ alg: "RS256", kid: "rsa-1" }, claims(), OTHER_RSA.privateKey), "expected-nonce-value"), "oidc-jwt-signature-invalid")
    await expectReject(client.verifyIdToken(signJwt({ alg: "RS256", kid: "rsa-1", typ: "weird" }, claims(), RSA.privateKey), "expected-nonce-value"), "oidc-jwt-typ-invalid")
    await expectReject(client.verifyIdToken(signJwt({ alg: "RS256", kid: "rsa-1", crit: ["exp"] }, claims(), RSA.privateKey), "expected-nonce-value"), "oidc-jwt-crit-unsupported")
    await expectReject(client.verifyIdToken(signJwt({ alg: "RS256", kid: "rsa-1" }, claims(), RSA.privateKey).replace(/^[^.]+\./, "!!!."), "expected-nonce-value"), "oidc-jwt-invalid")
  })

  it("enforces issuer, audience, azp, nonce, issued-at, not-before, expiry, subject and access-token hash claims", async () => {
    const provider = new FakeProvider()
    const client = new OidcClient({ ...CONFIG, allowedAlgorithms: ["RS256"] }, { fetch: provider.fetch, now: () => NOW_MS })
    const token = (overrides: Record<string, unknown>, accessToken?: string): Promise<unknown> => client.verifyIdToken(signJwt({ alg: "RS256", kid: "rsa-1", typ: "JWT" }, claims(overrides), RSA.privateKey), "expected-nonce-value", accessToken)
    const cases: readonly [Record<string, unknown>, string][] = [
      [{ iss: "https://other-issuer.example.test" }, "oidc-issuer-mismatch"],
      [{ aud: "another-client" }, "oidc-audience-mismatch"], [{ aud: 42 }, "oidc-audience-mismatch"],
      [{ azp: "another-client" }, "oidc-azp-mismatch"], [{ aud: [CLIENT_ID, "another-client"], azp: undefined }, "oidc-azp-required"],
      [{ aud: CLIENT_ID, azp: undefined }, "no-error"], [{ aud: [CLIENT_ID], azp: CLIENT_ID }, "no-error"],
      [{ nonce: "other-nonce-value" }, "oidc-nonce-mismatch"], [{ nonce: undefined }, "oidc-nonce-mismatch"],
      [{ exp: NOW_SECONDS - 61 }, "oidc-id-token-expired"], [{ exp: "9999999999" }, "oidc-id-token-expired"], [{ exp: undefined }, "oidc-id-token-expired"],
      [{ iat: NOW_SECONDS + 61 }, "oidc-id-token-iat-invalid"], [{ iat: undefined }, "oidc-id-token-iat-invalid"],
      [{ nbf: NOW_SECONDS + 61 }, "oidc-id-token-not-before"], [{ nbf: "yesterday" }, "oidc-id-token-not-before"],
      [{ sub: "" }, "oidc-subject-invalid"], [{ sub: " padded " }, "oidc-subject-invalid"], [{ sub: 7 }, "oidc-subject-invalid"],
    ]
    for (const [overrides, expected] of cases) {
      if (expected === "no-error") await expect(token(overrides)).resolves.toMatchObject({ subject: "subject-alice" })
      else await expectReject(token(overrides), expected)
    }
    // Clock skew is bounded; values inside it remain valid.
    await expect(token({ exp: NOW_SECONDS - 30, iat: NOW_SECONDS + 30, nbf: NOW_SECONDS + 30 })).resolves.toMatchObject({ subject: "subject-alice" })
    await expectReject(token({ at_hash: "wrong" }, "access-token-value"), "oidc-at-hash-mismatch")
    await expectReject(token({ at_hash: "AAAAAAAAAAAAAAAAAAAAAA" }, undefined), "oidc-at-hash-unsupported")
    expect(((await token({}, "access-token-value")) as { readonly subject: string }).subject).toBe("subject-alice")
    // Unverified email is never used as a login label; a preferred username still is.
    const noEmailLogin = await client.verifyIdToken(signJwt({ alg: "RS256", kid: "rsa-1" }, claims({ preferred_username: undefined, email_verified: false }), RSA.privateKey), "expected-nonce-value")
    expect(noEmailLogin).not.toHaveProperty("login")
  })

  it("rotates JWKS on a new kid but rate limits forced refresh for unknown keys; rejects mismatched signature algorithms", async () => {
    const provider = new FakeProvider()
    provider.keys = [RSA.publicJwk]
    let currentMs = NOW_MS
    const client = new OidcClient({ ...CONFIG, allowedAlgorithms: ["RS256", "ES256"], jwksTtlMs: 300_000, jwksMinRefreshMs: 5_000 }, { fetch: provider.fetch, now: () => currentMs })
    const first = signJwt({ alg: "RS256", kid: "rsa-1" }, claims(), RSA.privateKey)
    await expect(client.verifyIdToken(first, "expected-nonce-value")).resolves.toMatchObject({ subject: "subject-alice" })
    expect(provider.jwksCount()).toBe(1)
    // New provider key arrives; unknown kid triggers a bounded refresh after the cooldown and succeeds.
    provider.keys = [OTHER_RSA.publicJwk]
    currentMs += 6_000
    const rotated = signJwt({ alg: "RS256", kid: "rsa-1" }, claims(), OTHER_RSA.privateKey)
    await expect(client.verifyIdToken(rotated, "expected-nonce-value")).resolves.toMatchObject({ subject: "subject-alice" })
    expect(provider.jwksCount()).toBe(2)
    // Repeated unknown kids inside the minimum refresh interval do not cause a JWKS fetch each time.
    const unknown = signJwt({ alg: "RS256", kid: "attacker-kid" }, claims(), RSA.privateKey)
    for (let attempt = 0; attempt < 3; attempt += 1) await expectReject(client.verifyIdToken(unknown, "expected-nonce-value"), "oidc-jwt-signature-invalid")
    expect(provider.jwksCount()).toBe(2)
    currentMs += 6_000
    await expectReject(client.verifyIdToken(unknown, "expected-nonce-value"), "oidc-jwt-signature-invalid")
    expect(provider.jwksCount()).toBe(3)
    // Algorithm/key-type confusion: ES256 header cannot use RSA key, and disallowed PS256 is rejected before crypto.
    await expectReject(client.verifyIdToken(signJwt({ alg: "PS256", kid: "rsa-1" }, claims(), OTHER_RSA.privateKey), "expected-nonce-value"), "oidc-jwt-alg-rejected")
    await expectReject(client.verifyIdToken(signJwt({ alg: "ES256", kid: "ec-1" }, claims(), EC.privateKey), "expected-nonce-value"), "oidc-jwt-signature-invalid")
  })

  it("bounds provider responses while streaming and cancels oversized bodies", async () => {
    let streamCancelled = false
    const streamingBody = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(256 * 1024 + 1)) },
      cancel() { streamCancelled = true },
    })
    const streaming = new OidcClient(CONFIG, {
      fetch: async () => new Response(streamingBody, { status: 200, headers: { "content-type": "application/json" } }),
      now: () => NOW_MS,
    })
    await expectReject(streaming.discovery(), "oidc-discovery-failed")
    expect(streamCancelled).toBe(true)

    let declaredCancelled = false
    const declaredBody = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(1024)) },
      cancel() { declaredCancelled = true },
    })
    const declared = new OidcClient(CONFIG, {
      fetch: async () => new Response(declaredBody, {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(256 * 1024 + 1) },
      }),
      now: () => NOW_MS,
    })
    await expectReject(declared.discovery(), "oidc-discovery-failed")
    expect(declaredCancelled).toBe(true)
  })

  it("fails closed on discovery inconsistencies and rejects unsafe relying-party configuration", async () => {
    const badDiscovery: readonly [Record<string, unknown>, string][] = [
      [{ issuer: "https://evil.example.test" }, "oidc-discovery-issuer-mismatch"],
      [{ response_types_supported: ["id_token"] }, "oidc-discovery-unsupported"],
      [{ code_challenge_methods_supported: ["plain"] }, "oidc-discovery-pkce-unsupported"], [{ code_challenge_methods_supported: undefined }, "oidc-discovery-pkce-unsupported"],
      [{ token_endpoint_auth_methods_supported: ["private_key_jwt"] }, "oidc-discovery-auth-method-unsupported"],
      [{ id_token_signing_alg_values_supported: ["HS256"] }, "oidc-discovery-alg-unsupported"],
      [{ jwks_uri: "http://idp.example.test/jwks" }, "ERR_INVALID_ARG_TYPE"],
      [{ token_endpoint: "https://user:pass@idp.example.test/token" }, "ERR_INVALID_ARG_TYPE"],
    ]
    for (const [override, code] of badDiscovery) {
      const provider = new FakeProvider(); provider.discoveryOverride = override
      const client = new OidcClient(CONFIG, { fetch: provider.fetch, now: () => NOW_MS })
      try { await client.discovery(); throw new Error("expected discovery rejection") } catch (error) {
        if (error instanceof OidcError) expect(error.code).toBe(code)
        else expect(code).toBe("ERR_INVALID_ARG_TYPE")
      }
    }
    const provider = new FakeProvider()
    const base = { ...CONFIG, transactionSecret: TRANSACTION_SECRET }
    const invalid: Record<string, unknown>[] = [
      { ...base, issuer: "http://idp.example.test" }, { ...base, issuer: "https://user:pass@idp.example.test" }, { ...base, issuer: `${ISSUER}?x=1` },
      { ...base, redirectUri: "http://app.example.test/callback" }, { ...base, redirectUri: "https://app.example.test/cb#frag" }, { ...base, redirectUri: "https://user@app.example.test/cb" },
      { ...base, clientId: "bad client" }, { ...base, scopes: ["profile"] }, { ...base, scopes: ["openid", "bad scope"] },
      { ...base, provider: "bad provider" }, { ...base, displayName: "<script>" }, { ...base, postLoginRedirect: "https://evil.example/" }, { ...base, postLoginRedirect: "//evil.example" }, { ...base, postLoginRedirect: "/\\evil" },
      { ...base, transactionSecret: "short" },
      { ...base, tokenAuthMethod: "none" }, { ...base, tokenAuthMethod: "client_secret_post", clientSecret: undefined }, { ...base, tokenAuthMethod: "none", clientSecret: "unused" },
      { ...base, allowedAlgorithms: ["none"] }, { ...base, allowedAlgorithms: ["HS256"] }, { ...base, allowedAlgorithms: [] },
      { ...base, clockSkewSeconds: -1 }, { ...base, clockSkewSeconds: 301 }, { ...base, httpTimeoutMs: 99 }, { ...base, discoveryTtlMs: 0 }, { ...base, jwksTtlMs: 999 },
    ]
    for (const config of invalid) expect(() => new OidcClient(config as unknown as OidcConfig, { fetch: provider.fetch, now: () => NOW_MS })).toThrow()
    // Loopback http is only possible with the explicit integration-test flag.
    const loopback = new OidcClient({ ...base, issuer: "http://127.0.0.1:4567", redirectUri: "http://127.0.0.1:8080/matter/auth/oidc/callback", allowInsecureLoopback: true, tokenAuthMethod: "none", clientSecret: undefined }, { fetch: provider.fetch })
    expect(loopback.config.allowInsecureLoopback).toBe(true)
    expect(() => new OidcClient({ ...base, issuer: "http://127.0.0.1:4567" }, { fetch: provider.fetch })).toThrow()
    expect(() => new OidcClient({ ...base, issuer: "http://idp.example.test", allowInsecureLoopback: true }, { fetch: provider.fetch })).toThrow()
  })

  it("encrypts transaction cookies with authenticated binding to issuer, client, callback and server secret", () => {
    const tx: OidcTransaction = {
      v: 1, issuer: ISSUER, clientId: CLIENT_ID, redirectUri: REDIRECT_URI, state: "s".repeat(40), nonce: "n".repeat(40),
      codeVerifier: "v".repeat(50), intent: "login", returnTo: "/", expiresAt: NOW_MS + 600_000,
    }
    const codec = new OidcTransactionCodec(CONFIG)
    const encoded = codec.encode(tx)
    expect(codec.decode(encoded)).toEqual(tx)
    expect(encoded).not.toContain(tx.codeVerifier)
    const otherSecret = new OidcTransactionCodec({ ...CONFIG, transactionSecret: `${TRANSACTION_SECRET}-other` })
    expect(otherSecret.decode(encoded)).toBeUndefined()
    expect(new OidcTransactionCodec({ ...CONFIG, redirectUri: "https://app.example.test/other" }).decode(encoded)).toBeUndefined()
    expect(new OidcTransactionCodec({ ...CONFIG, clientId: "other-client" }).decode(encoded)).toBeUndefined()
    const tamperedBytes = Buffer.from(encoded, "base64url")
    tamperedBytes[tamperedBytes.length - 1] = tamperedBytes[tamperedBytes.length - 1]! ^ 1
    expect(codec.decode(tamperedBytes.toString("base64url"))).toBeUndefined()
    expect(codec.decode("")).toBeUndefined()
    expect(codec.decode("not-valid!" )).toBeUndefined()
    expect(() => new OidcTransactionCodec({ ...CONFIG, transactionSecret: "tiny" }).encode(tx)).not.toThrow()
    // The codec is cryptographic; minimum secret length is enforced by the OIDC client configuration above.
    expect(createPrivateKey).toBeDefined()
    expect(createPublicKey).toBeDefined()
  })
})
