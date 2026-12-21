// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ChannelHttpError, channelActionRequest, channelRequestJson, CSRF_COOKIE, CSRF_HEADER,
  fetchMatterOidcStatus, fetchMatterSessionUser, loginMatterSession, logoutMatterSession, oidcLoginUrl, readCookie, supportsMatterSession,
} from "../src/client/channel-auth.ts"

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
afterEach(() => { document.cookie = `${CSRF_COOKIE}=; Max-Age=0; path=/` })

describe("Matter browser session transport", () => {
  it("permits Matter sessions only when the HTTP API shares the page hostname", () => {
    expect(supportsMatterSession("http://127.0.0.1:17443/channels", "127.0.0.1")).toBe(true)
    expect(supportsMatterSession("https://matter.example.test/channels", "matter.example.test")).toBe(true)
    expect(supportsMatterSession("http://127.0.0.1:17444/channels", "localhost")).toBe(false)
    expect(supportsMatterSession("http://127.0.0.1:17444/channels", "app")).toBe(false)
    expect(supportsMatterSession("not a url", undefined)).toBe(false)
  })

  it("reads only the named cookie from a document cookie string, never an HttpOnly session value", () => {
    expect(readCookie("matter_csrf", "other=1; matter_csrf=csrf%20value; matter_session=not-readable")).toBe("csrf value")
    expect(readCookie("matter_session", "other=1; matter_csrf=csrf")).toBeUndefined()
    expect(readCookie("matter_csrf", "matter_csrf=%invalid")).toBeUndefined()
  })

  it("keeps PAT requests in Authorization and never sends cookies for staging PAT calls", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), ...(init === undefined ? {} : { init }) }); return json({ ok: true, result: { channels: [] } }) }) as typeof fetch
    document.cookie = `${CSRF_COOKIE}=csrf-should-not-leak; path=/`
    await expect(channelRequestJson("http://127.0.0.1:17444", { kind: "pat", token: "memory-pat" }, "", fetchImpl)).resolves.toEqual({ channels: [] })
    expect(calls[0]?.url).toBe("http://127.0.0.1:17444/api/v1/agent-channels")
    expect(new Headers(calls[0]?.init?.headers).get("authorization")).toBe("Bearer memory-pat")
    expect(new Headers(calls[0]?.init?.headers).get(CSRF_HEADER)).toBeNull()
    expect(calls[0]?.init?.credentials).toBe("omit")
  })

  it("uses the HttpOnly browser session with credentials and echoes CSRF only on session writes", async () => {
    document.cookie = `${CSRF_COOKIE}=csrf-token-1; path=/`
    const calls: RequestInit[] = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => { calls.push(init ?? {}); return json(init?.method === "POST" ? { jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "pause" }) }] } } : { ok: true, result: { channels: [] } }) }) as typeof fetch
    await channelRequestJson("http://localhost:17444", { kind: "session" }, "", fetchImpl)
    await channelActionRequest("http://localhost:17444", { kind: "session" }, "pause", { channelId: "CHN-1" }, fetchImpl)
    expect(calls).toHaveLength(2)
    expect(calls[0]?.credentials).toBe("include")
    expect(new Headers(calls[0]?.headers).get("authorization")).toBeNull()
    expect(new Headers(calls[0]?.headers).get(CSRF_HEADER)).toBeNull()
    expect(calls[1]?.credentials).toBe("include")
    expect(new Headers(calls[1]?.headers).get("authorization")).toBeNull()
    expect(new Headers(calls[1]?.headers).get(CSRF_HEADER)).toBe("csrf-token-1")
    expect(JSON.parse(String(calls[1]?.body))).toMatchObject({ method: "tools/call", params: { name: "matter_channel", arguments: { action: "pause", channelId: "CHN-1" } } })
  })

  it("never falls back to PAT or sends a CSRF header when the readable token is absent, surfacing the server refusal", async () => {
    const calls: RequestInit[] = []
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => { calls.push(init ?? {}); return json({ ok: false, error: { code: "csrf/forbidden", message: "matching csrf required" } }, 403) }) as typeof fetch
    const error = await channelActionRequest("http://localhost:17444", { kind: "session" }, "pause", { channelId: "CHN-1" }, fetchImpl).catch(value => value)
    expect(error).toBeInstanceOf(ChannelHttpError)
    expect(error).toMatchObject({ status: 403, code: "csrf/forbidden" })
    expect(calls[0]?.credentials).toBe("include")
    expect(new Headers(calls[0]?.headers).get("authorization")).toBeNull()
    expect(new Headers(calls[0]?.headers).get(CSRF_HEADER)).toBeNull()
  })

  it("logs in through auth-host, reads /me without exposing tokens, and logs out with CSRF", async () => {
    const calls: { url: string; init: RequestInit }[] = []
    const fetchImpl = (async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init })
      if (String(url).endsWith("/matter/auth/login")) return json({ ok: true })
      if (String(url).endsWith("/matter/auth/me")) return json({ userId: "USR-1", workspaceId: "WS-1", role: "owner" })
      if (String(url).endsWith("/matter/auth/logout")) return json({ ok: true })
      return json({ error: "unexpected" }, 500)
    }) as typeof fetch
    await loginMatterSession("http://localhost:17444", "owner@example.com", "correct horse battery staple", fetchImpl)
    document.cookie = `${CSRF_COOKIE}=csrf-after-login; path=/`
    await expect(fetchMatterSessionUser("http://localhost:17444", fetchImpl)).resolves.toEqual({ userId: "USR-1", workspaceId: "WS-1", role: "owner" })
    await logoutMatterSession("http://localhost:17444", fetchImpl)
    expect(calls.map(call => new URL(call.url).pathname)).toEqual(["/matter/auth/login", "/matter/auth/me", "/matter/auth/logout"])
    expect(calls[0]?.init).toMatchObject({ method: "POST", credentials: "include", cache: "no-store" })
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ email: "owner@example.com", password: "correct horse battery staple" })
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBeNull()
    expect(calls[1]?.init).toMatchObject({ credentials: "include", cache: "no-store" })
    expect(new Headers(calls[1]?.init.headers).get("authorization")).toBeNull()
    expect(calls[2]?.init).toMatchObject({ method: "POST", credentials: "include", cache: "no-store" })
    expect(new Headers(calls[2]?.init.headers).get(CSRF_HEADER)).toBe("csrf-after-login")
    expect(new Headers(calls[2]?.init.headers).get("authorization")).toBeNull()
    expect(calls.every(call => !call.url.includes("correct horse") && !call.url.includes("csrf-after-login"))).toBe(true)
  })

  it("discovers optional SSO status without PAT/cookies in storage and hides unsupported or malformed responses", async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const responses: Response[] = [
      json({ enabled: true, provider: "corp-oidc", displayName: "Corp SSO" }),
      json({ error: "not_found" }, 404),
      json({ enabled: false }),
      json({ enabled: true, provider: 42, displayName: "bad" }),
    ]
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), ...(init === undefined ? {} : { init }) }); return responses.shift() as Response }) as typeof fetch
    document.cookie = `${CSRF_COOKIE}=csrf-must-not-be-sent; path=/`
    await expect(fetchMatterOidcStatus("https://matter.example.test", fetchImpl)).resolves.toEqual({ enabled: true, provider: "corp-oidc", displayName: "Corp SSO" })
    await expect(fetchMatterOidcStatus("https://matter.example.test", fetchImpl)).resolves.toBeUndefined()
    await expect(fetchMatterOidcStatus("https://matter.example.test", fetchImpl)).resolves.toBeUndefined()
    await expect(fetchMatterOidcStatus("https://matter.example.test", fetchImpl)).resolves.toBeUndefined()
    expect(calls).toHaveLength(4)
    expect(calls.every(call => call.url === "https://matter.example.test/matter/auth/oidc/status")).toBe(true)
    for (const call of calls) {
      expect(call.init).toMatchObject({ credentials: "include", cache: "no-store" })
      expect(new Headers(call.init?.headers).get("authorization")).toBeNull()
      expect(new Headers(call.init?.headers).get(CSRF_HEADER)).toBeNull()
      expect(call.init?.method).toBeUndefined()
    }
    expect(oidcLoginUrl("https://matter.example.test")).toBe("https://matter.example.test/matter/auth/oidc/login")
    expect(oidcLoginUrl("https://matter.example.test")).not.toContain("token")
  })

  it("maps invalid credentials and unauthorized session reads to typed errors", async () => {
    const denied = (async () => json({ error: "invalid-credentials" }, 401)) as typeof fetch
    await expect(loginMatterSession("http://localhost:17444", "owner@example.com", "wrong", denied)).rejects.toMatchObject({ name: "ChannelHttpError", status: 401, code: "invalid-credentials" })
    await expect(fetchMatterSessionUser("http://localhost:17444", denied)).rejects.toMatchObject({ status: 401 })
  })
})
