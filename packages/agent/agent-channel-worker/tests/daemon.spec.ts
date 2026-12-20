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
