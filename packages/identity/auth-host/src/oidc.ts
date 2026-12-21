/**
 * Standards-based OpenID Connect Relying Party primitives for Matter browser SSO.
 *
 * Security properties are enforced here rather than in routes:
 * issuer discovery pinned to the configured issuer, authorization-code + PKCE S256 only,
 * encrypted HttpOnly transaction state (state/nonce/verifier), RS/PS/EC/EdDSA JWKS
 * signature verification with bounded cache refresh, and strict iss/aud/azp/nonce/
 * exp/nbf/iat checks. Symmetric and `none` JWS algorithms are never accepted.
 * The client returns verified claims only; tokens and client secrets never enter
 * cookies, reports, logs or route responses.
 */
import {
  createCipheriv, createDecipheriv, createHash, createPublicKey, constants, randomBytes, timingSafeEqual, verify as cryptoVerify,
  type JsonWebKey,
} from "node:crypto"

export const OIDC_TRANSACTION_COOKIE = "matter_oidc_tx"
export const OIDC_TRANSACTION_TTL_SECONDS = 600

const SUPPORTED_ALGORITHMS = new Set(["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"])
const MAX_JSON_BYTES = 256 * 1024
const MAX_TOKEN_BYTES = 64 * 1024

export interface OidcConfig {
  /** Exact issuer identifier; must be https (or loopback http only with allowInsecureLoopback for tests). */
  readonly issuer: string
  readonly clientId: string
  /** Confidential client secret held only in process memory. Omit for public PKCE client. */
  readonly clientSecret?: string
  /** Registered callback URL, normally https://<host>/matter/auth/oidc/callback. */
  readonly redirectUri: string
  /** Defaults to openid profile email. Must include openid. */
  readonly scopes?: readonly string[]
  /** Stable non-secret provider key stored in external_identity; defaults to oidc. */
  readonly provider?: string
  /** Operator-facing button label, never used as an identity key. */
  readonly displayName?: string
  /** Same-origin relative path after callback; defaults to /. */
  readonly postLoginRedirect?: string
  /** Defaults to client_secret_basic when clientSecret exists, otherwise none. */
  readonly tokenAuthMethod?: "client_secret_basic" | "client_secret_post" | "none"
  /** Asymmetric algorithms accepted in id_token headers; defaults to RS256, PS256, ES256. */
  readonly allowedAlgorithms?: readonly string[]
  /** REQUIRED random server secret (>=32 chars) encrypting the short-lived OIDC transaction cookie. */
  readonly transactionSecret: string
  /** Allowed clock skew in seconds; defaults to 60. */
  readonly clockSkewSeconds?: number
  /** Network timeout for discovery/token/JWKS requests; defaults to 5000ms. */
  readonly httpTimeoutMs?: number
  readonly discoveryTtlMs?: number
  readonly jwksTtlMs?: number
  /** Minimum gap between forced JWKS refreshes caused by unknown kid/signature; defaults to 5000ms. */
  readonly jwksMinRefreshMs?: number
  /** Permit http only on literal loopback for issuer/endpoints/callback (local integration tests). */
  readonly allowInsecureLoopback?: boolean
}

export interface OidcDiscovery {
  readonly issuer: string
  readonly authorizationEndpoint: string
  readonly tokenEndpoint: string
  readonly jwksUri: string
}

export interface VerifiedOidcIdentity {
  readonly issuer: string
  readonly subject: string
  readonly audience: string | readonly string[]
  readonly login?: string
  readonly email?: string
  readonly name?: string
  readonly expiresAt: number
}

export interface OidcTransaction {
  readonly v: 1
  readonly issuer: string
  readonly clientId: string
  readonly redirectUri: string
  readonly state: string
  readonly nonce: string
  readonly codeVerifier: string
  readonly intent: "login" | "link"
  readonly returnTo: string
  readonly userId?: string
  readonly sessionId?: string
  readonly expiresAt: number
}

export class OidcError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = "OidcError"
    this.code = code
  }
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function loopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1"
}

function checkedUrl(value: unknown, label: string, allowLoopback: boolean, allowQuery: boolean): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2_048 || /[\u0000-\u001f\s]/.test(value)) throw new Error(`OIDC ${label} must be a bounded URL`)
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`OIDC ${label} is not a valid URL`) }
  if (url.username !== "" || url.password !== "" || url.hash !== "") throw new Error(`OIDC ${label} must not contain credentials or a fragment`)
  if (!allowQuery && url.search !== "") throw new Error(`OIDC ${label} must not contain a query`)
  const insecureLoopback = url.protocol === "http:" && allowLoopback && loopbackHost(url.hostname)
  if (url.protocol !== "https:" && !insecureLoopback) throw new Error(`OIDC ${label} must use https${allowLoopback ? " (http only permitted on literal loopback)" : ""}`)
  return url.toString()
}

function checkedRedirect(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f]/.test(value) || value.length > 1_024) throw new Error("OIDC postLoginRedirect/returnTo must be a same-origin absolute path")
  return value
}

function parseJsonObject(bytes: Buffer, code: string): Record<string, unknown> {
  let parsed: unknown
  try { parsed = JSON.parse(bytes.toString("utf8")) } catch { throw new OidcError(code, "malformed JSON") }
  if (!plainRecord(parsed)) throw new OidcError(code, "JSON must be an object")
  return parsed
}

function decodeJwtPart(part: string, code: string): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(part) || part.length > MAX_TOKEN_BYTES) throw new OidcError(code, "malformed JWT part")
  const bytes = Buffer.from(part, "base64url")
  if (bytes.length === 0 || bytes.toString("base64url") !== part) throw new OidcError(code, "non-canonical JWT encoding")
  return bytes
}

function constantTimeString(left: string, right: string): boolean {
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function normalizedConfig(config: OidcConfig): OidcConfig & { readonly scopes: readonly string[]; readonly provider: string; readonly displayName: string; readonly postLoginRedirect: string; readonly tokenAuthMethod: "client_secret_basic" | "client_secret_post" | "none"; readonly allowedAlgorithms: readonly string[]; readonly clockSkewSeconds: number; readonly httpTimeoutMs: number; readonly discoveryTtlMs: number; readonly jwksTtlMs: number; readonly jwksMinRefreshMs: number } {
  const allowLoopback = config.allowInsecureLoopback === true
  const issuer = checkedUrl(config.issuer, "issuer", allowLoopback, false).replace(/\/+$/, "")
  const redirectUri = checkedUrl(config.redirectUri, "redirectUri", allowLoopback, true)
  if (config.clientId.trim() === "" || config.clientId.length > 512 || /[\u0000-\u001f\s]/.test(config.clientId)) throw new Error("OIDC clientId must be non-empty without whitespace")
  const scopes = [...new Set((config.scopes ?? ["openid", "profile", "email"]).map(scope => scope.trim()).filter(Boolean))]
  if (!scopes.includes("openid")) throw new Error("OIDC scopes must include openid")
  if (scopes.some(scope => scope.length > 128 || /\s/.test(scope))) throw new Error("OIDC scopes must be space-free tokens")
  const provider = config.provider ?? "oidc"
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(provider)) throw new Error("OIDC provider key must be 1..64 safe identifier characters")
  const displayName = config.displayName ?? "SSO"
  if (displayName.trim() === "" || displayName.length > 80 || /[\u0000-\u001f<>]/.test(displayName)) throw new Error("OIDC displayName is invalid")
  const postLoginRedirect = checkedRedirect(config.postLoginRedirect ?? "/")
  const authMethod = config.tokenAuthMethod ?? (config.clientSecret === undefined ? "none" : "client_secret_basic")
  if (authMethod !== "none" && (config.clientSecret === undefined || config.clientSecret.length === 0)) throw new Error("OIDC confidential token endpoint auth requires clientSecret in process memory")
  if (authMethod === "none" && config.clientSecret !== undefined) throw new Error("OIDC tokenAuthMethod none must not be combined with clientSecret")
  const allowedAlgorithms = [...new Set(config.allowedAlgorithms ?? ["RS256", "PS256", "ES256"])]
  if (allowedAlgorithms.length === 0 || allowedAlgorithms.some(algorithm => !SUPPORTED_ALGORITHMS.has(algorithm))) throw new Error("OIDC allowedAlgorithms must contain only asymmetric supported JWS algorithms")
  if (config.transactionSecret.length < 32) throw new Error("OIDC transactionSecret must contain at least 32 characters")
  const integer = (name: string, value: number | undefined, fallback: number, minimum: number, maximum: number): number => {
    const actual = value ?? fallback
    if (!Number.isSafeInteger(actual) || actual < minimum || actual > maximum) throw new Error(`OIDC ${name} must be an integer in [${String(minimum)}, ${String(maximum)}]`)
    return actual
  }
  return {
    ...config, issuer, redirectUri, scopes, provider, displayName, postLoginRedirect, tokenAuthMethod: authMethod, allowedAlgorithms,
    clockSkewSeconds: integer("clockSkewSeconds", config.clockSkewSeconds, 60, 0, 300),
    httpTimeoutMs: integer("httpTimeoutMs", config.httpTimeoutMs, 5_000, 100, 60_000),
    discoveryTtlMs: integer("discoveryTtlMs", config.discoveryTtlMs, 300_000, 1_000, 24 * 60 * 60 * 1000),
    jwksTtlMs: integer("jwksTtlMs", config.jwksTtlMs, 300_000, 1_000, 24 * 60 * 60 * 1000),
    jwksMinRefreshMs: integer("jwksMinRefreshMs", config.jwksMinRefreshMs, 5_000, 0, 300_000),
  }
}

/** AES-256-GCM transaction cookie codec bound to the configured provider/client/callback. */
export class OidcTransactionCodec {
  private readonly key: Buffer
  private readonly aad: Buffer
  constructor(private readonly config: Pick<OidcConfig, "issuer" | "clientId" | "redirectUri" | "transactionSecret">) {
    this.key = createHash("sha256").update(`matter-oidc-transaction-v1\0${config.transactionSecret}`).digest()
    this.aad = Buffer.from(`${config.issuer.replace(/\/+$/, "")}\0${config.clientId}\0${config.redirectUri}`)
  }

  encode(transaction: OidcTransaction): string {
    if (transaction.expiresAt <= 0) throw new Error("OIDC transaction requires positive expiry")
    const iv = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", this.key, iv)
    cipher.setAAD(this.aad)
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(transaction), "utf8"), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([Buffer.from([1]), iv, tag, ciphertext]).toString("base64url")
  }

  decode(value: string | undefined): OidcTransaction | undefined {
    if (value === undefined || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 16_384) return undefined
    try {
      const raw = Buffer.from(value, "base64url")
      if (raw.length < 30 || raw[0] !== 1) return undefined
      const iv = raw.subarray(1, 13)
      const tag = raw.subarray(13, 29)
      const ciphertext = raw.subarray(29)
      const decipher = createDecipheriv("aes-256-gcm", this.key, iv)
      decipher.setAAD(this.aad)
      decipher.setAuthTag(tag)
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
      const parsed = JSON.parse(plaintext) as unknown
      if (!plainRecord(parsed) || parsed.v !== 1 || parsed.issuer !== this.config.issuer.replace(/\/+$/, "") || parsed.clientId !== this.config.clientId || parsed.redirectUri !== this.config.redirectUri) return undefined
      if (typeof parsed.state !== "string" || parsed.state.length < 32 || typeof parsed.nonce !== "string" || parsed.nonce.length < 32 || typeof parsed.codeVerifier !== "string" || parsed.codeVerifier.length < 43 || parsed.codeVerifier.length > 128) return undefined
      if (parsed.intent !== "login" && parsed.intent !== "link") return undefined
      if (typeof parsed.expiresAt !== "number" || !Number.isSafeInteger(parsed.expiresAt)) return undefined
      if (typeof parsed.returnTo !== "string") return undefined
      checkedRedirect(parsed.returnTo)
      if (parsed.intent === "link" && (typeof parsed.userId !== "string" || typeof parsed.sessionId !== "string")) return undefined
      return parsed as unknown as OidcTransaction
    } catch { return undefined }
  }
}

interface JwkRecord extends Record<string, unknown> {
  readonly kty?: unknown
  readonly kid?: unknown
  readonly use?: unknown
  readonly alg?: unknown
  readonly key_ops?: unknown
  readonly d?: unknown
}

function expectedKeyKind(algorithm: string): "RSA" | "EC" | "OKP" | undefined {
  if (algorithm.startsWith("RS") || algorithm.startsWith("PS")) return "RSA"
  if (algorithm.startsWith("ES")) return "EC"
  if (algorithm === "EdDSA") return "OKP"
  return undefined
}

function digestFor(algorithm: string): "SHA256" | "SHA384" | "SHA512" {
  if (algorithm.endsWith("256")) return "SHA256"
  if (algorithm.endsWith("384")) return "SHA384"
  return "SHA512"
}

function verifyWithKey(algorithm: string, jwk: JwkRecord, input: Buffer, signature: Buffer): boolean {
  if (jwk.d !== undefined) return false
  const expectedKind = expectedKeyKind(algorithm)
  if (jwk.kty !== expectedKind) return false
  try {
    const key = createPublicKey({ key: jwk as unknown as JsonWebKey, format: "jwk" })
    const sha = digestFor(algorithm)
    if (algorithm.startsWith("RS")) return cryptoVerify(`RSA-${sha}`, input, { key, padding: constants.RSA_PKCS1_PADDING }, signature)
    if (algorithm.startsWith("PS")) return cryptoVerify(`RSA-${sha}`, input, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: constants.RSA_PSS_SALTLEN_DIGEST }, signature)
    if (algorithm.startsWith("ES")) {
      const curve = algorithm === "ES256" ? "P-256" : algorithm === "ES384" ? "P-384" : "P-521"
      if (jwk.crv !== curve) return false
      return cryptoVerify(sha, input, { key, dsaEncoding: "ieee-p1363" }, signature)
    }
    if (algorithm === "EdDSA") {
      if (jwk.crv !== "Ed25519" && jwk.crv !== "Ed448") return false
      return cryptoVerify(null, input, key, signature)
    }
  } catch { return false }
  return false
}

/** Lazy-discovery OIDC client. One instance per configured provider/handler shares caches safely. */
export class OidcClient {
  readonly config: ReturnType<typeof normalizedConfig>
  readonly codec: OidcTransactionCodec
  private readonly fetchImpl: typeof globalThis.fetch
  private readonly now: () => number
  private metadata: OidcDiscovery | undefined
  private metadataFetchedAt = 0
  private keys: readonly JwkRecord[] | undefined
  private keysFetchedAt = 0

  constructor(config: OidcConfig, options: { readonly fetch?: typeof globalThis.fetch; readonly now?: () => number } = {}) {
    this.config = normalizedConfig(config)
    this.codec = new OidcTransactionCodec(this.config)
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.now = options.now ?? Date.now
  }

  get providerKey(): string { return this.config.provider }

  private async fetchBounded(url: string, init: RequestInit, code: string): Promise<{ readonly status: number; readonly ok: boolean; readonly text: string }> {
    let response: Response
    try {
      response = await this.fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(this.config.httpTimeoutMs), headers: { accept: "application/json", ...(init.headers as Record<string, string> | undefined) } })
    } catch { throw new OidcError(code, "provider request failed") }
    const declaredLength = response.headers.get("content-length")
    if (declaredLength !== null) {
      const length = Number(declaredLength)
      if (Number.isFinite(length) && length > MAX_JSON_BYTES) {
        try { await response.body?.cancel() } catch { /* body already closed */ }
        throw new OidcError(code, "provider response exceeded size limit")
      }
    }
    let text: string
    if (response.body === null) {
      text = ""
    } else {
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let size = 0
      try {
        for (;;) {
          const chunk = await reader.read()
          if (chunk.done) break
          size += chunk.value.byteLength
          if (size > MAX_JSON_BYTES) {
            await reader.cancel().catch(() => undefined)
            throw new OidcError(code, "provider response exceeded size limit")
          }
          chunks.push(chunk.value)
        }
      } catch (error) {
        if (error instanceof OidcError) throw error
        throw new OidcError(code, "provider response was unreadable")
      } finally {
        try { reader.releaseLock() } catch { /* already released */ }
      }
      text = Buffer.concat(chunks).toString("utf8")
    }
    return { status: response.status, ok: response.ok, text }
  }

  /** Fetch and validate OpenID Provider Metadata; issuer is pinned and code+S256 required. */
  async discovery(force = false): Promise<OidcDiscovery> {
    const now = this.now()
    if (!force && this.metadata !== undefined && now - this.metadataFetchedAt < this.config.discoveryTtlMs) return this.metadata
    const response = await this.fetchBounded(`${this.config.issuer}/.well-known/openid-configuration`, { method: "GET" }, "oidc-discovery-failed")
    if (!response.ok) throw new OidcError("oidc-discovery-failed", `discovery returned HTTP ${String(response.status)}`)
    const raw = parseJsonObject(Buffer.from(response.text, "utf8"), "oidc-discovery-failed")
    if (raw.issuer !== this.config.issuer) throw new OidcError("oidc-discovery-issuer-mismatch", "discovered issuer does not equal configured issuer")
    if (!Array.isArray(raw.response_types_supported) || !raw.response_types_supported.includes("code")) throw new OidcError("oidc-discovery-unsupported", "provider does not advertise authorization code flow")
    if (!Array.isArray(raw.code_challenge_methods_supported) || !raw.code_challenge_methods_supported.includes("S256")) throw new OidcError("oidc-discovery-pkce-unsupported", "provider does not advertise PKCE S256")
    if (raw.token_endpoint_auth_methods_supported !== undefined && (!Array.isArray(raw.token_endpoint_auth_methods_supported) || !raw.token_endpoint_auth_methods_supported.includes(this.config.tokenAuthMethod))) throw new OidcError("oidc-discovery-auth-method-unsupported", "provider does not advertise configured token endpoint client authentication")
    const advertisedAlgorithms = raw.id_token_signing_alg_values_supported
    if (advertisedAlgorithms !== undefined) {
      if (!Array.isArray(advertisedAlgorithms) || !this.config.allowedAlgorithms.some(algorithm => advertisedAlgorithms.includes(algorithm))) throw new OidcError("oidc-discovery-alg-unsupported", "provider does not advertise an allowed ID token signature algorithm")
    }
    const allow = this.config.allowInsecureLoopback === true
    const authorizationEndpoint = checkedUrl(raw.authorization_endpoint, "authorization_endpoint", allow, true)
    const tokenEndpoint = checkedUrl(raw.token_endpoint, "token_endpoint", allow, true)
    const jwksUri = checkedUrl(raw.jwks_uri, "jwks_uri", allow, true)
    this.metadata = { issuer: this.config.issuer, authorizationEndpoint, tokenEndpoint, jwksUri }
    this.metadataFetchedAt = now
    return this.metadata
  }

  private async fetchKeys(force: boolean): Promise<readonly JwkRecord[]> {
    const now = this.now()
    if (this.keys !== undefined) {
      const stale = now - this.keysFetchedAt >= this.config.jwksTtlMs
      if (!force && !stale) return this.keys
      if (force && now - this.keysFetchedAt < this.config.jwksMinRefreshMs) return this.keys
    }
    const metadata = await this.discovery()
    const response = await this.fetchBounded(metadata.jwksUri, { method: "GET" }, "oidc-jwks-failed")
    if (!response.ok) throw new OidcError("oidc-jwks-failed", `JWKS returned HTTP ${String(response.status)}`)
    const raw = parseJsonObject(Buffer.from(response.text, "utf8"), "oidc-jwks-failed")
    if (!Array.isArray(raw.keys) || raw.keys.length === 0 || raw.keys.length > 50) throw new OidcError("oidc-jwks-invalid", "JWKS keys array is missing or too large")
    const keys = raw.keys.filter((key): key is JwkRecord => plainRecord(key))
    if (keys.length !== raw.keys.length) throw new OidcError("oidc-jwks-invalid", "JWKS contains a malformed key")
    this.keys = keys
    this.keysFetchedAt = now
    return keys
  }

  private async verifyJwtSignature(input: Buffer, signature: Buffer, algorithm: string, kid: string | undefined): Promise<boolean> {
    const candidates = (keys: readonly JwkRecord[]): readonly JwkRecord[] => keys.filter(key => {
      if (key.kty !== expectedKeyKind(algorithm) || key.d !== undefined) return false
      if (key.use !== undefined && key.use !== "sig") return false
      if (key.alg !== undefined && key.alg !== algorithm) return false
      if (key.key_ops !== undefined && (!Array.isArray(key.key_ops) || !key.key_ops.includes("verify"))) return false
      if (kid !== undefined && key.kid !== kid) return false
      return true
    })
    let cached = await this.fetchKeys(false)
    let matching = candidates(cached)
    if (matching.length === 0) {
      cached = await this.fetchKeys(true)
      matching = candidates(cached)
    }
    if (matching.length === 0) return false
    if (matching.some(key => verifyWithKey(algorithm, key, input, signature))) return true
    // A key may have rotated under the same kid. One cooldown-bounded refresh is allowed before failing closed.
    const refreshed = await this.fetchKeys(true)
    if (refreshed === cached) return false
    return candidates(refreshed).some(key => verifyWithKey(algorithm, key, input, signature))
  }

  /** Create a one-time authorization-code+PKCE transaction and its provider authorization URL. */
  async begin(input: { readonly intent: "login" | "link"; readonly returnTo?: string; readonly userId?: string; readonly sessionId?: string }): Promise<{ readonly authorizationUrl: string; readonly cookieValue: string; readonly expiresAt: number; readonly state: string }> {
    if (input.intent === "link" && (input.userId === undefined || input.sessionId === undefined)) throw new Error("OIDC link transaction requires the initiating Matter session")
    const metadata = await this.discovery()
    const now = this.now()
    const expiresAt = now + OIDC_TRANSACTION_TTL_SECONDS * 1_000
    const state = randomBytes(32).toString("base64url")
    const nonce = randomBytes(32).toString("base64url")
    const codeVerifier = randomBytes(48).toString("base64url")
    const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url")
    const returnTo = checkedRedirect(input.returnTo ?? this.config.postLoginRedirect)
    const transaction: OidcTransaction = {
      v: 1, issuer: this.config.issuer, clientId: this.config.clientId, redirectUri: this.config.redirectUri,
      state, nonce, codeVerifier, intent: input.intent, returnTo, expiresAt,
      ...(input.intent === "link" ? { userId: input.userId as string, sessionId: input.sessionId as string } : {}),
    }
    const url = new URL(metadata.authorizationEndpoint)
    url.searchParams.set("response_type", "code")
    url.searchParams.set("client_id", this.config.clientId)
    url.searchParams.set("redirect_uri", this.config.redirectUri)
    url.searchParams.set("scope", this.config.scopes.join(" "))
    url.searchParams.set("state", state)
    url.searchParams.set("nonce", nonce)
    url.searchParams.set("code_challenge", codeChallenge)
    url.searchParams.set("code_challenge_method", "S256")
    return { authorizationUrl: url.toString(), cookieValue: this.codec.encode(transaction), expiresAt, state }
  }

  /** Validate callback transaction binding/expiry. Never mutates; routes clear the cookie regardless. */
  validateTransaction(cookieValue: string | undefined, returnedState: string, intent: "login" | "link", now = this.now()): OidcTransaction | undefined {
    const transaction = this.codec.decode(cookieValue)
    if (transaction === undefined || transaction.intent !== intent) return undefined
    if (transaction.expiresAt <= now || transaction.expiresAt > now + OIDC_TRANSACTION_TTL_SECONDS * 1_000 + 5_000) return undefined
    if (!constantTimeString(transaction.state, returnedState)) return undefined
    return transaction
  }

  /** Exchange a provider authorization code using the verified PKCE transaction and validate its ID token. */
  async completeAuthorizationCode(input: { readonly transaction: OidcTransaction; readonly code: string }): Promise<VerifiedOidcIdentity> {
    if (input.code === "" || input.code.length > 8_192 || /[\u0000-\u001f\s]/.test(input.code)) throw new OidcError("oidc-invalid-code", "authorization code is malformed")
    if (this.now() >= input.transaction.expiresAt) throw new OidcError("oidc-transaction-expired", "authorization transaction expired")
    const metadata = await this.discovery()
    const verifier = input.transaction.codeVerifier
    if (verifier.length < 43 || verifier.length > 128 || !/^[A-Za-z0-9._~-]+$/.test(verifier)) throw new OidcError("oidc-invalid-verifier", "PKCE verifier is malformed")
    const form = new URLSearchParams()
    form.set("grant_type", "authorization_code")
    form.set("code", input.code)
    form.set("redirect_uri", this.config.redirectUri)
    form.set("code_verifier", verifier)
    form.set("client_id", this.config.clientId)
    const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }
    if (this.config.tokenAuthMethod === "client_secret_basic") {
      const encode = (value: string): string => encodeURIComponent(value).replace(/%20/g, "+")
      headers.authorization = `Basic ${Buffer.from(`${encode(this.config.clientId)}:${encode(this.config.clientSecret as string)}`, "utf8").toString("base64")}`
    } else if (this.config.tokenAuthMethod === "client_secret_post") {
      form.set("client_secret", this.config.clientSecret as string)
    }
    const response = await this.fetchBounded(metadata.tokenEndpoint, { method: "POST", headers, body: form.toString() }, "oidc-token-exchange-failed")
    if (!response.ok) throw new OidcError("oidc-token-exchange-failed", `token endpoint returned HTTP ${String(response.status)}`)
    const tokenResponse = parseJsonObject(Buffer.from(response.text, "utf8"), "oidc-token-response-invalid")
    if (typeof tokenResponse.id_token !== "string" || tokenResponse.id_token === "") throw new OidcError("oidc-id-token-missing", "token response has no id_token")
    if (tokenResponse.token_type !== undefined && (typeof tokenResponse.token_type !== "string" || tokenResponse.token_type.toLowerCase() !== "bearer")) throw new OidcError("oidc-token-type-invalid", "token response type is not Bearer")
    const accessToken = typeof tokenResponse.access_token === "string" ? tokenResponse.access_token : undefined
    return this.verifyIdToken(tokenResponse.id_token, input.transaction.nonce, accessToken)
  }

  /** Verify an OIDC ID token against configured issuer/client, transaction nonce and the provider JWKS. */
  async verifyIdToken(idToken: string, expectedNonce: string, accessToken?: string): Promise<VerifiedOidcIdentity> {
    if (idToken.length === 0 || idToken.length > MAX_TOKEN_BYTES) throw new OidcError("oidc-id-token-invalid", "ID token size is invalid")
    const parts = idToken.split(".")
    if (parts.length !== 3) throw new OidcError("oidc-id-token-invalid", "ID token is not a compact JWS")
    const headerBytes = decodeJwtPart(parts[0] as string, "oidc-jwt-invalid")
    const payloadBytes = decodeJwtPart(parts[1] as string, "oidc-jwt-invalid")
    const signature = decodeJwtPart(parts[2] as string, "oidc-jwt-invalid")
    const header = parseJsonObject(headerBytes, "oidc-jwt-invalid")
    const alg = header.alg
    if (typeof alg !== "string" || !SUPPORTED_ALGORITHMS.has(alg) || !this.config.allowedAlgorithms.includes(alg)) throw new OidcError("oidc-jwt-alg-rejected", "ID token signature algorithm is not allowed")
    if (header.typ !== undefined && header.typ !== "JWT" && header.typ !== "at+jwt") throw new OidcError("oidc-jwt-typ-invalid", "unexpected ID token typ header")
    if (header.crit !== undefined) throw new OidcError("oidc-jwt-crit-unsupported", "critical JWS header extensions are not supported")
    if (header.kid !== undefined && (typeof header.kid !== "string" || header.kid.length === 0 || header.kid.length > 255)) throw new OidcError("oidc-jwt-kid-invalid", "invalid ID token kid")
    const kid = header.kid as string | undefined
    const signatureValid = await this.verifyJwtSignature(Buffer.from(`${parts[0]}.${parts[1]}`, "ascii"), signature, alg, kid)
    if (!signatureValid) throw new OidcError("oidc-jwt-signature-invalid", "ID token signature verification failed")
    const claims = parseJsonObject(payloadBytes, "oidc-claims-invalid")
    if (claims.iss !== this.config.issuer) throw new OidcError("oidc-issuer-mismatch", "ID token issuer mismatch")
    const audience = claims.aud
    const audiences: readonly string[] = typeof audience === "string" ? [audience] : Array.isArray(audience) && audience.every(item => typeof item === "string") ? audience as readonly string[] : []
    if (!audiences.includes(this.config.clientId)) throw new OidcError("oidc-audience-mismatch", "ID token audience does not include this client")
    if (claims.azp !== undefined && claims.azp !== this.config.clientId) throw new OidcError("oidc-azp-mismatch", "ID token authorized party is not this client")
    if (new Set(audiences).size > 1 && claims.azp !== this.config.clientId) throw new OidcError("oidc-azp-required", "multi-audience ID token must name this client as azp")
    const nowSeconds = this.now() / 1_000
    const skew = this.config.clockSkewSeconds
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp) || nowSeconds >= claims.exp + skew) throw new OidcError("oidc-id-token-expired", "ID token is expired")
    if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat) || claims.iat > nowSeconds + skew) throw new OidcError("oidc-id-token-iat-invalid", "ID token issued-at is missing or in the future")
    if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + skew)) throw new OidcError("oidc-id-token-not-before", "ID token is not yet valid")
    if (typeof claims.nonce !== "string" || !constantTimeString(claims.nonce, expectedNonce)) throw new OidcError("oidc-nonce-mismatch", "ID token nonce mismatch")
    if (typeof claims.sub !== "string" || claims.sub.trim() === "" || claims.sub !== claims.sub.trim() || claims.sub.length > 255 || /[\u0000-\u001f]/.test(claims.sub)) throw new OidcError("oidc-subject-invalid", "ID token subject is invalid")
    if (claims.at_hash !== undefined) {
      if (alg === "EdDSA" || accessToken === undefined || typeof claims.at_hash !== "string") throw new OidcError("oidc-at-hash-unsupported", "ID token access-token hash cannot be validated")
      const digest = createHash(digestFor(alg).toLowerCase()).update(accessToken, "ascii").digest()
      const expected = digest.subarray(0, digest.length / 2).toString("base64url")
      if (!constantTimeString(claims.at_hash, expected)) throw new OidcError("oidc-at-hash-mismatch", "ID token access-token hash mismatch")
    }
    const email = typeof claims.email === "string" && claims.email.length <= 320 ? claims.email : undefined
    const preferred = typeof claims.preferred_username === "string" && claims.preferred_username.length <= 255 ? claims.preferred_username : undefined
    const name = typeof claims.name === "string" && claims.name.length <= 255 ? claims.name : undefined
    const login = preferred ?? (email !== undefined && claims.email_verified === true ? email : undefined)
    return { issuer: this.config.issuer, subject: claims.sub, audience: typeof audience === "string" ? audience : audiences, ...(login === undefined ? {} : { login }), ...(email === undefined ? {} : { email }), ...(name === undefined ? {} : { name }), expiresAt: claims.exp * 1_000 }
  }
}
