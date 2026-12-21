// @vitest-environment jsdom
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { RUNTIME_CONFIG_GLOBAL } from "../src/client/ChannelPanel.tsx"

const mocks = vi.hoisted(() => ({ run: vi.fn() }))
vi.mock("../src/client/channel-stream.ts", () => ({ runChannelEventStream: (...args: unknown[]) => mocks.run(...args) }))

import { ChannelPanel } from "../src/client/ChannelPanel.tsx"
import { CSRF_HEADER, CSRF_COOKIE } from "../src/client/channel-auth.ts"

; (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container)
  mocks.run.mockReset()
  mocks.run.mockImplementation((options: { signal: AbortSignal; onState?: (state: string, failures: number) => void }) => {
    options.onState?.("live", 0)
    return new Promise<void>(resolve => {
      if (options.signal.aborted) resolve()
      else options.signal.addEventListener("abort", () => resolve(), { once: true })
    })
  })
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  document.cookie = `${CSRF_COOKIE}=; Max-Age=0; path=/`
  delete (globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL]
  vi.restoreAllMocks()
})

interface Captured { readonly path: string; readonly method: string; readonly init?: RequestInit }
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const header = (init: RequestInit | undefined, name: string): string | null => new Headers(init?.headers).get(name)

async function until(assertion: () => void, timeoutMs = 1500): Promise<void> {
  const start = Date.now()
  for (;;) {
    try { assertion(); return } catch (error) {
      if (Date.now() - start > timeoutMs) throw error
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
    }
  }
}

function button(text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find(candidate => candidate.textContent?.trim() === text)
  if (!(match instanceof HTMLButtonElement)) throw new Error(`missing button ${text}; got ${[...container.querySelectorAll("button")].map(b => b.textContent).join(",")}`)
  return match
}

function input(label: string): HTMLInputElement {
  const match = container.querySelector(`[aria-label=${JSON.stringify(label)}]`)
  if (!(match instanceof HTMLInputElement)) throw new Error(`missing input ${label}`)
  return match
}

function typeInto(element: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value)
  element.dispatchEvent(new Event("input", { bubbles: true }))
}

describe("native channel panel Matter session UI", () => {
  it("logs in via auth-host cookies, calls reads/SSE/writes without PAT, rejects wrong CSRF, then logs out", async () => {
    let sessionValid = false
    let csrf = ""
    const calls: Captured[] = []
    const storageSet = vi.spyOn(Storage.prototype, "setItem")
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg), window.location.origin); const init = initArg ?? {}
      calls.push({ path: url.pathname, method: init.method ?? "GET", init })
      if (url.pathname === "/matter/auth/login") {
        const credentials = JSON.parse(String(init.body)) as { email: string; password: string }
        if (credentials.email !== "owner@example.com" || credentials.password !== "login-only-secret") return json({ error: "invalid-credentials" }, 401)
        sessionValid = true; csrf = "csrf-after-login"; document.cookie = `${CSRF_COOKIE}=${csrf}; path=/`
        return json({ ok: true })
      }
      if (url.pathname === "/matter/auth/me") return sessionValid ? json({ userId: "USR-1", workspaceId: "WS-1", role: "owner" }) : json({ error: "unauthorized" }, 401)
      if (url.pathname === "/matter/auth/oidc/status") return json({ error: "not_found" }, 404)
      if (url.pathname === "/matter/auth/logout") {
        if (header(init, CSRF_HEADER) !== csrf) return json({ error: "csrf" }, 403)
        sessionValid = false; document.cookie = `${CSRF_COOKIE}=; Max-Age=0; path=/`
        return json({ ok: true })
      }
      if (!sessionValid) return json({ ok: false, error: { code: "unauthorized", message: "cookie session required" } }, 401)
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [{ id: "CHN-1", name: "Secure Session" }] } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1") return json({ ok: true, result: {
        channel: { id: "CHN-1", name: "Secure Session" }, participants: [{ memberId: "USR-1", role: "owner" }], handoffs: [], usage: [], cursor: { lastReadSeq: 1, lastAckedSeq: 1 }, webhooks: [], webhookDeliveries: [],
      } })
      if (url.pathname === "/api/v1/agent-channels/CHN-1/messages") return json({ ok: true, result: { messages: [{ id: "MSG-1", seq: 1, kind: "message", senderId: "USR-1", bodyMd: "cookie session message" }] } })
      if (url.pathname === "/mcp") {
        if (header(init, CSRF_HEADER) !== csrf) return json({ ok: false, error: { code: "csrf/forbidden", message: "matching csrf required" } }, 403)
        return json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, action: "pause" }) }] } })
      }
      return json({ error: "unexpected route" }, 404)
    })
    vi.stubGlobal("fetch", fetchImpl)

    await act(async () => { root.render(createElement(ChannelPanel)) })
    await until(() => { expect(container.textContent).toContain("使用既有 Matter 账号登录") })
    expect(calls.map(call => call.path)).toEqual(["/matter/auth/me", "/matter/auth/oidc/status"])
    expect(calls[0]?.init).toMatchObject({ credentials: "include", cache: "no-store" })
    expect(container.querySelector("[data-matter-oidc-login]")).toBeNull()
    expect(header(calls[0]?.init, "authorization")).toBeNull()
    expect(input("Matter 密码").type).toBe("password")
    expect(input("Matter 密码").value).toBe("")

    await act(async () => {
      typeInto(input("Matter 邮箱"), "owner@example.com")
      typeInto(input("Matter 密码"), "login-only-secret")
      button("登录 Matter").dispatchEvent(new MouseEvent("click", { bubbles: true }))
    })
    await until(() => {
      expect(container.querySelector("[data-matter-session-user]")?.textContent).toBe("已登录 Matter：USR-1 · owner · WS-1")
      expect(container.textContent).toContain("CHN-1 · Secure Session")
      expect(container.textContent).toContain("已加载 1 个频道，实时更新已连接")
    })
    const loginCall = calls.find(call => call.path === "/matter/auth/login")!
    expect(loginCall.init).toMatchObject({ method: "POST", credentials: "include", cache: "no-store" })
    expect(header(loginCall.init, "authorization")).toBeNull()
    expect(JSON.parse(String(loginCall.init?.body))).toEqual({ email: "owner@example.com", password: "login-only-secret" })
    expect(calls.some(call => call.path === "/api/v1/agent-channels")).toBe(true)
    expect(calls.find(call => call.path === "/api/v1/agent-channels")?.init).toMatchObject({ credentials: "include", cache: "no-store" })
    const streamOptions = mocks.run.mock.calls[0]?.[0] as { auth: unknown; signal: AbortSignal }
    expect(streamOptions.auth).toEqual({ kind: "session" })
    expect(streamOptions.signal.aborted).toBe(false)
    expect(calls.every(call => header(call.init, "authorization") === null)).toBe(true)
    expect(container.querySelector('[aria-label="Matter 密码"]')).toBeNull()
    expect(calls.some(call => header(call.init, CSRF_HEADER) === csrf && call.path === "/api/v1/agent-channels")).toBe(false)

    await act(async () => { button("CHN-1 · Secure Session").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.textContent).toContain("CHN-1 · Secure Session")
      expect(container.textContent).toContain("1 · message · USR-1: cookie session message")
    })
    const readsBeforeWrite = calls.filter(call => call.path === "/api/v1/agent-channels").length
    await act(async () => { button("暂停新 Handoff").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(calls.some(call => call.path === "/mcp")).toBe(true)
      // A successful mutation bumps revision; the following read refresh must have completed too.
      expect(calls.filter(call => call.path === "/api/v1/agent-channels").length).toBeGreaterThan(readsBeforeWrite)
      expect(container.textContent).toContain("已打开 CHN-1")
    })
    const write = calls.find(call => call.path === "/mcp")!
    expect(write.init).toMatchObject({ method: "POST", credentials: "include", cache: "no-store" })
    expect(new Headers(write.init?.headers).get(CSRF_HEADER)).toBe(csrf)
    expect(new Headers(write.init?.headers).get("authorization")).toBeNull()
    expect(JSON.parse(String(write.init?.body))).toMatchObject({ params: { arguments: { action: "pause", channelId: "CHN-1" } } })

    // Removing the readable CSRF cookie while retaining the HttpOnly session makes the write refuse without PAT fallback.
    document.cookie = `${CSRF_COOKIE}=; Max-Age=0; path=/`
    const writesBefore = calls.filter(call => call.path === "/mcp").length
    await act(async () => { button("暂停新 Handoff").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(calls.filter(call => call.path === "/mcp")).toHaveLength(writesBefore + 1)
      expect(container.textContent).toContain("缺少有效 CSRF 令牌")
    })
    const refused = calls.filter(call => call.path === "/mcp").at(-1)!
    expect(refused.init?.credentials).toBe("include")
    expect(header(refused.init, "authorization")).toBeNull()
    expect(header(refused.init, CSRF_HEADER)).toBeNull()
    expect(container.querySelector("[data-matter-session-user]")?.textContent).toContain("USR-1")

    document.cookie = `${CSRF_COOKIE}=${csrf}; path=/`
    await act(async () => { button("退出 Matter").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.textContent).toContain("使用既有 Matter 账号登录")
      expect(container.textContent).toContain("已退出 Matter 会话")
    })
    const logout = calls.find(call => call.path === "/matter/auth/logout")!
    expect(logout.init).toMatchObject({ method: "POST", credentials: "include", cache: "no-store" })
    expect(new Headers(logout.init?.headers).get(CSRF_HEADER)).toBe(csrf)
    expect(header(logout.init, "authorization")).toBeNull()
    expect(sessionValid).toBe(false)
    expect(document.cookie).not.toContain(CSRF_COOKIE)
    expect(streamOptions.signal.aborted).toBe(true)
    expect(container.querySelector("[data-matter-session-user]")).toBeNull()
    expect(storageSet).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(document.cookie).not.toContain("matter_session")
  })

  it("clears the password after invalid credentials and never starts a channel/SSE session", async () => {
    const calls: Captured[] = []
    vi.stubGlobal("fetch", vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg), window.location.origin); const init = initArg ?? {}
      calls.push({ path: url.pathname, method: init.method ?? "GET", init })
      if (url.pathname === "/matter/auth/me") return json({ error: "unauthorized" }, 401)
      if (url.pathname === "/matter/auth/login") return json({ error: "invalid-credentials" }, 401)
      throw new Error(`unexpected ${url.pathname}`)
    }))
    await act(async () => { root.render(createElement(ChannelPanel)) })
    await until(() => { expect(container.textContent).toContain("使用既有 Matter 账号登录") })
    await act(async () => { typeInto(input("Matter 邮箱"), "owner@example.com"); typeInto(input("Matter 密码"), "wrong-password"); button("登录 Matter").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.textContent).toContain("Matter 邮箱或密码不正确")
      expect(input("Matter 密码").value).toBe("")
    })
    expect(calls.map(call => call.path)).toEqual(["/matter/auth/me", "/matter/auth/oidc/status", "/matter/auth/login"])
    expect(calls.some(call => call.path.startsWith("/api/v1/agent-channels"))).toBe(false)
    expect(mocks.run).not.toHaveBeenCalled()
    expect(container.querySelector("[data-matter-session-user]")).toBeNull()
  })

  it("offers same-host SSO navigation discovered from auth-host without receiving provider tokens or secrets in the panel", async () => {
    const calls: Captured[] = []
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg), window.location.origin); const init = initArg ?? {}
      calls.push({ path: url.pathname, method: init.method ?? "GET", init })
      if (url.pathname === "/matter/auth/me") return json({ error: "unauthorized" }, 401)
      if (url.pathname === "/matter/auth/oidc/status") return json({ enabled: true, provider: "corp-oidc", displayName: "Corp SSO" })
      throw new Error(`unexpected ${url.pathname}`)
    })
    vi.stubGlobal("fetch", fetchImpl)
    const storageSet = vi.spyOn(Storage.prototype, "setItem")
    await act(async () => { root.render(createElement(ChannelPanel)) })
    await until(() => {
      const anchor = container.querySelector("[data-matter-oidc-login]")
      expect(anchor?.textContent).toBe("使用 Corp SSO 登录")
      expect(container.querySelector("[data-matter-oidc-available]")?.getAttribute("data-matter-oidc-available")).toBe("corp-oidc")
    })
    const anchor = container.querySelector("[data-matter-oidc-login]") as HTMLAnchorElement
    expect(anchor.tagName).toBe("A")
    expect(anchor.href).toBe(`${window.location.origin}/matter/auth/oidc/login`)
    expect(anchor.getAttribute("href")).toBe(`${window.location.origin}/matter/auth/oidc/login`)
    expect(calls.map(call => call.path)).toEqual(["/matter/auth/me", "/matter/auth/oidc/status"])
    expect(calls[1]?.init).toMatchObject({ credentials: "include", cache: "no-store" })
    expect(new Headers(calls[1]?.init?.headers).get("authorization")).toBeNull()
    // No client id/secret, state, nonce, code verifier or IdP token is ever embedded in the panel link or status UI.
    expect(container.innerHTML).not.toContain("client_secret")
    expect(container.innerHTML).not.toContain("id_token")
    expect(container.innerHTML).not.toContain("code_verifier")
    expect(storageSet).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it("binds and double-confirms unbinding the member's own SSO identity with CSRF, surfaces last-sign-in refusal, and never stores provider URLs or secrets", async () => {
    document.cookie = `${CSRF_COOKIE}=csrf-oidc-link; path=/`
    let linked = [{ provider: "corp-oidc", externalId: "sub-alice", login: "alice", verifiedAt: 1234 }]
    let rejectUnlink = true
    const calls: Captured[] = []
    const navigated: string[] = []
    const storageSet = vi.spyOn(Storage.prototype, "setItem")
    const fetchImpl = vi.fn(async (inputArg: string | URL | Request, initArg?: RequestInit) => {
      const url = new URL(String(inputArg), window.location.origin); const init = initArg ?? {}; const method = init.method ?? "GET"
      calls.push({ path: url.pathname, method, init })
      if (url.pathname === "/matter/auth/me") return json({ userId: "USR-1", workspaceId: "WS-1", role: "owner" })
      if (url.pathname === "/matter/auth/oidc/status") return json({ enabled: true, provider: "corp-oidc", displayName: "Corp SSO" })
      if (url.pathname === "/matter/auth/oidc/identities") {
        if (method !== "GET") throw new Error("identities must be read-only GET")
        return json({ provider: "corp-oidc", displayName: "Corp SSO", identities: [...linked] })
      }
      if (url.pathname === "/matter/auth/oidc/link/start") {
        if (method !== "POST" || init.credentials !== "include" || new Headers(init.headers).get(CSRF_HEADER) !== "csrf-oidc-link" || new Headers(init.headers).get("authorization") !== null) throw new Error("link start missing session CSRF")
        if (JSON.stringify(JSON.parse(String(init.body))) !== JSON.stringify({ returnTo: "/" })) throw new Error("unexpected returnTo")
        return json({ authorizationUrl: "https://idp.example.test/authorize?state=public-link-state&code_challenge=public-challenge", expiresAt: 9999 })
      }
      if (url.pathname === "/matter/auth/oidc/identities/unlink") {
        if (method !== "POST" || init.credentials !== "include" || new Headers(init.headers).get(CSRF_HEADER) !== "csrf-oidc-link" || new Headers(init.headers).get("authorization") !== null) throw new Error("unlink missing session CSRF")
        if (JSON.stringify(JSON.parse(String(init.body))) !== JSON.stringify({ externalId: "sub-alice" })) throw new Error("unexpected unlink subject")
        if (rejectUnlink) return json({ error: "oidc-last-sign-in-method" }, 409)
        linked = []
        return json({ ok: true, removed: true, provider: "corp-oidc" })
      }
      if (url.pathname === "/api/v1/agent-channels") return json({ ok: true, result: { channels: [] } })
      throw new Error(`unexpected ${method} ${url.pathname}`)
    })
    vi.stubGlobal("fetch", fetchImpl)
    await act(async () => { root.render(createElement(ChannelPanel as any, { navigate: (url: string) => { navigated.push(url) } })) })
    await until(() => {
      expect(container.querySelector("[data-matter-oidc-links]")?.getAttribute("data-matter-oidc-links")).toBe("corp-oidc")
      expect(container.querySelector('[data-matter-oidc-identity="sub-alice"]')?.textContent).toContain("corp-oidc · alice · 已验证 @ 1234")
      expect(container.querySelector('[data-matter-oidc-unlink="sub-alice"]')?.textContent).toBe("解除绑定 alice")
      expect(container.querySelector('[data-matter-oidc-link="true"]')?.textContent).toBe("绑定其他 Corp SSO 账号")
    })
    expect(container.querySelector("[data-matter-session-user]")?.textContent).toBe("已登录 Matter：USR-1 · owner · WS-1")
    const identitiesRead = calls.find(call => call.path === "/matter/auth/oidc/identities")!
    expect(identitiesRead).toMatchObject({ method: "GET" })
    expect(identitiesRead.init).toMatchObject({ credentials: "include", cache: "no-store" })
    expect(new Headers(identitiesRead.init?.headers).get("authorization")).toBeNull()
    expect(new Headers(identitiesRead.init?.headers).get(CSRF_HEADER)).toBeNull()

    // Linking requires an explicit click, posts only returnTo/CSRF, then hands the validated authorization URL to browser navigation.
    await act(async () => { (container.querySelector('[data-matter-oidc-link="true"]') as HTMLButtonElement).dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => { expect(navigated).toEqual(["https://idp.example.test/authorize?state=public-link-state&code_challenge=public-challenge"]) })
    const startCall = calls.find(call => call.path === "/matter/auth/oidc/link/start")!
    expect(startCall.method).toBe("POST")
    expect(new Headers(startCall.init?.headers).get("authorization")).toBeNull()
    expect(navigated[0]).not.toContain("csrf-oidc-link")
    expect(container.innerHTML).not.toContain("public-link-state")
    expect(container.textContent).not.toContain("code_challenge")

    // Unlink is always double-confirmed locally; cancel sends no request.
    const unlinksBefore = calls.filter(call => call.path === "/matter/auth/oidc/identities/unlink").length
    await act(async () => { (container.querySelector('[data-matter-oidc-unlink="sub-alice"]') as HTMLButtonElement).dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(container.querySelector('[data-matter-oidc-identity="sub-alice"]')?.getAttribute("data-unlink-confirming")).toBe("true")
    expect(container.querySelector('[data-matter-oidc-identity="sub-alice"]')?.textContent).toContain("确认解除 corp-oidc · alice · 已验证 @ 1234")
    expect(container.querySelector('[data-matter-oidc-link]')).toBeNull()
    expect(calls.filter(call => call.path === "/matter/auth/oidc/identities/unlink").length).toBe(unlinksBefore)
    await act(async () => { button("取消解绑").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    expect(container.querySelector('[data-matter-oidc-identity="sub-alice"]')?.getAttribute("data-unlink-confirming")).toBe("false")
    expect(calls.filter(call => call.path === "/matter/auth/oidc/identities/unlink").length).toBe(unlinksBefore)

    // Backend refuses removing the sole sign-in method: binding remains visible, confirmation stays open, no optimistic removal.
    await act(async () => { button("解除绑定 alice").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await act(async () => { button("确认解绑 alice").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.textContent).toContain("无法解绑：这是该 Matter 账号唯一的登录方式")
      expect(calls.filter(call => call.path === "/matter/auth/oidc/identities/unlink").length).toBe(unlinksBefore + 1)
    })
    expect(container.querySelector('[data-matter-oidc-identity="sub-alice"]')?.getAttribute("data-unlink-confirming")).toBe("true")
    expect(container.querySelector('[data-matter-oidc-identity="sub-alice"]')?.textContent).toContain("corp-oidc · alice")
    expect(calls.at(-1)?.path).toBe("/matter/auth/oidc/identities/unlink")

    // After policy remediation backend accepts; client re-reads authoritative identities, removes confirmation and exposes remaining link action.
    rejectUnlink = false
    const identitiesBeforeSuccess = calls.filter(call => call.path === "/matter/auth/oidc/identities").length
    await act(async () => { button("确认解绑 alice").dispatchEvent(new MouseEvent("click", { bubbles: true })) })
    await until(() => {
      expect(container.querySelector('[data-matter-oidc-identity="sub-alice"]')).toBeNull()
      expect(container.textContent).toContain("尚未绑定外部账号")
      expect(container.querySelector('[data-matter-oidc-link="true"]')?.textContent).toBe("绑定 Corp SSO 账号")
      expect(container.textContent).toContain("已解除外部账号 sub-alice 的绑定；现有 Matter 会话保持有效")
    })
    expect(calls.filter(call => call.path === "/matter/auth/oidc/identities/unlink").length).toBe(unlinksBefore + 2)
    expect(calls.filter(call => call.path === "/matter/auth/oidc/identities").length).toBeGreaterThan(identitiesBeforeSuccess)
    const finalUnlink = calls.filter(call => call.path === "/matter/auth/oidc/identities/unlink").at(-1)!
    expect(finalUnlink.method).toBe("POST")
    expect(finalUnlink.init).toMatchObject({ credentials: "include", cache: "no-store" })
    expect(new Headers(finalUnlink.init?.headers).get(CSRF_HEADER)).toBe("csrf-oidc-link")
    expect(new Headers(finalUnlink.init?.headers).get("authorization")).toBeNull()
    expect(storageSet).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(document.cookie).toContain(`${CSRF_COOKIE}=csrf-oidc-link`)
    expect(document.cookie).not.toContain("matter_session")
  })

  it("keeps the PAT fallback for a cross-host packaged origin and disables cookie login there", async () => {
    ;(globalThis as Record<string, unknown>)[RUNTIME_CONFIG_GLOBAL] = { panelUrl: "http://127.0.0.1:17444/channels" }
    const fetchImpl = vi.fn()
    vi.stubGlobal("fetch", fetchImpl)
    await act(async () => { root.render(createElement(ChannelPanel)) })
    expect(button("Matter 账号登录").disabled).toBe(true)
    expect(button("PAT（暂存）").disabled).toBe(false)
    expect(container.textContent).toContain("会话登录仅支持面板与 Matter API 同主机")
    expect(input("Matter PAT").type).toBe("password")
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(mocks.run).not.toHaveBeenCalled()
  })
})
