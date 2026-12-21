import { expect, it } from "vitest"
import { createDaemonWorker, parseWorkerDaemonConfig, renderLaunchdPlist, runWorkerDaemon } from "../src/index.ts"

const config = {
  member: { memberId: "USR-2", role: "member" },
  baseUrl: "https://192.168.3.153:7443",
  token: { keychain: { service: "matter-agent-channel", account: "oc-air" } },
  runtime: { kind: "opencode", command: "/usr/local/bin/opencode", cwd: "/Users/worker/work", sessionId: "ses_worker" },
  heartbeatMs: 30000,
  pollMs: 100,
}

it("parses a daemon config with credential references and rejects literal PATs", () => {
  expect(parseWorkerDaemonConfig(config)).toMatchObject({ member: { memberId: "USR-2" }, baseUrl: "https://192.168.3.153:7443" })
  expect(() => parseWorkerDaemonConfig({ ...config, token: { envVar: "MATTER_WORKER_PAT" } })).not.toThrow()
  expect(() => parseWorkerDaemonConfig({ ...config, token: { envVar: "MATTER_WORKER_PAT" }, pat: "gho_secret" })).toThrow(/literal PAT/)
  expect(() => parseWorkerDaemonConfig({ ...config, runtime: { kind: "opencode", command: "opencode", cwd: "/tmp" } })).toThrow(/sessionId/)
})

it("constructs a remote worker using the injected Keychain reader and exits immediately when already aborted", async () => {
  let calls = 0
  const exec = (_file: string, _args: readonly string[]) => { calls += 1; return "channel-work-pat\n" }
  const parsed = parseWorkerDaemonConfig(config)
  expect(createDaemonWorker(parsed, {}, exec)).toBeDefined()
  expect(calls).toBe(1)
  const aborted = new AbortController(); aborted.abort()
  await runWorkerDaemon(parsed, aborted.signal, {}, exec)
  expect(calls).toBe(2)
})

it("renders user LaunchAgent plist with escaped non-secret env and blocks PAT leakage", () => {
  const plist = renderLaunchdPlist({ label: "local.matter.worker.opencode", programArguments: ["/opt/homebrew/bin/bun", "/Users/w/bin/worker.mjs", "a&b"], workingDirectory: "/Users/w/work", environment: { MATTER_WORKER_CONFIG: "/Users/w/config.json", HTTPS_PROXY: "http://127.0.0.1:7890" }, logPath: "/Users/w/log/worker.log" })
  expect(plist).toContain("<key>Label</key><string>local.matter.worker.opencode</string>")
  expect(plist).toContain("<string>a&amp;b</string>")
  expect(plist).toContain("<key>KeepAlive</key><true/>")
  expect(plist).toContain("<key>StandardErrorPath</key>")
  expect(plist).not.toMatch(/Bearer |gho_|channel\.work/)
  expect(() => renderLaunchdPlist({ label: "x", programArguments: ["bun"], environment: { MATTER_TOKEN: "gho_abc" } })).toThrow(/must not contain secrets/)
  expect(() => renderLaunchdPlist({ label: "bad label", programArguments: ["bun"] })).toThrow(/label/)
})

it("validates DSH human-approval runtime options and preserves only bounded non-secret permission settings", () => {
  const base = { ...config, token: { envVar: "MATTER_WORKER_PAT" }, runtime: { kind: "dsh", command: "/opt/dsh", cwd: "/Users/worker/work", profile: "acp", timeoutMs: 180000, startupTimeoutMs: 30000, permission: "ask", permissionTimeoutMs: 120000, permissionPollMs: 250 } }
  const parsed = parseWorkerDaemonConfig(base)
  expect(parsed.runtime).toEqual(base.runtime)
  expect(() => parseWorkerDaemonConfig({ ...base, runtime: { ...base.runtime, permission: "auto-allow" } })).toThrow(/permission must be/)
  for (const field of ["timeoutMs", "permissionTimeoutMs", "permissionPollMs"] as const) {
    for (const invalid of [0, -1, 1.5, "250", Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => parseWorkerDaemonConfig({ ...base, runtime: { ...base.runtime, [field]: invalid } })).toThrow(new RegExp(`${field} must be a positive integer`))
    }
  }
  expect(() => parseWorkerDaemonConfig({ ...base, runtime: { ...base.runtime, permissionTimeoutMs: 120001 } })).toThrow(/must not exceed the Host approval lifetime 120000ms/)
  expect(() => parseWorkerDaemonConfig({ ...base, runtime: { ...base.runtime, permissionPollMs: 120001 } })).toThrow(/must not exceed the Host approval lifetime/)
  expect(() => parseWorkerDaemonConfig({ ...base, runtime: { ...base.runtime, permission: undefined } })).not.toThrow()
  // Unknown runtime fields are not copied into DSH options; secrets stay credential references.
  const sanitized = parseWorkerDaemonConfig({ ...base, runtime: { ...base.runtime, env: { NODE_OPTIONS: "ignored" }, extra: "ignored" } })
  expect(sanitized.runtime).toEqual(base.runtime)
})

it("supports OpenCode ACP transport with bounded human-approval options while keeping the legacy CLI transport explicit", () => {
  const legacy = parseWorkerDaemonConfig(config)
  expect(legacy.runtime).toEqual({ kind: "opencode", command: "/usr/local/bin/opencode", cwd: "/Users/worker/work", sessionId: "ses_worker" })
  expect(parseWorkerDaemonConfig({ ...config, runtime: { ...config.runtime, autoApprove: false } }).runtime).toEqual({ ...config.runtime, autoApprove: false })
  const acpRuntime = { kind: "opencode", transport: "acp", command: "/Users/worker/.local/bin/opencode", cwd: "/Users/worker/work", timeoutMs: 300000, startupTimeoutMs: 30000, permission: "ask", permissionTimeoutMs: 120000, permissionPollMs: 250 }
  const acp = { ...config, runtime: acpRuntime }
  expect(parseWorkerDaemonConfig(acp).runtime).toEqual(acpRuntime)
  expect(parseWorkerDaemonConfig({ ...acp, runtime: { ...acpRuntime, env: { OPENCODE_CONFIG_CONTENT: "ignored" }, extra: true, timeoutMs: undefined } }).runtime).toEqual({ ...acpRuntime, timeoutMs: undefined })
  expect(() => parseWorkerDaemonConfig({ ...config, runtime: { ...config.runtime, transport: "stdio" } })).toThrow(/transport must be cli or acp/)
  expect(() => parseWorkerDaemonConfig({ ...config, runtime: { ...config.runtime, permission: "ask" } })).toThrow(/cli transport has no human permission bridge/)
  expect(() => parseWorkerDaemonConfig({ ...config, runtime: { ...config.runtime, permissionPollMs: 50 } })).toThrow(/cli transport has no human permission bridge/)
  expect(() => parseWorkerDaemonConfig({ ...acp, runtime: { ...acpRuntime, permission: "allow-once" } })).toThrow(/opencode ACP permission must be deny or ask/)
  expect(() => parseWorkerDaemonConfig({ ...acp, runtime: { ...acpRuntime, permission: undefined } })).not.toThrow()
  for (const forbidden of [{ autoApprove: true }, { autoApprove: false }, { sessionId: "ses" }, { model: "p/m" }, { agent: "build" }]) {
    expect(() => parseWorkerDaemonConfig({ ...acp, runtime: { ...acpRuntime, ...forbidden } })).toThrow(/does not (allow autoApprove|accept CLI)/)
  }
  for (const field of ["timeoutMs", "startupTimeoutMs", "permissionTimeoutMs", "permissionPollMs"] as const) {
    for (const invalid of [0, -1, 1.5, "250", Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => parseWorkerDaemonConfig({ ...acp, runtime: { ...acpRuntime, [field]: invalid } })).toThrow(new RegExp(`${field} must be a positive integer`))
    }
  }
  expect(() => parseWorkerDaemonConfig({ ...acp, runtime: { ...acpRuntime, permissionTimeoutMs: 120001 } })).toThrow(/must not exceed the Host approval lifetime 120000ms/)
  expect(() => parseWorkerDaemonConfig({ ...acp, runtime: { ...acpRuntime, permissionPollMs: 120001 } })).toThrow(/must not exceed the Host approval lifetime/)
})
