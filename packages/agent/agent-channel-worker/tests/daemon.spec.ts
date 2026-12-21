import { expect, it } from "vitest"
import { createDaemonWorker, parseWorkerDaemonConfig, RemoteWorkerChannelClient, RemoteWorkerRpcError, renderLaunchdPlist, runWorkerDaemon, type WorkerTaskContext } from "../src/index.ts"
import { askHumanPermission } from "../src/daemon.ts"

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

it("rejects 64-character hex secret values even under non-sensitive environment keys", () => {
  const lowerHex = "a".repeat(64)
  const upperHex = "0123456789ABCDEF".repeat(4)
  const longerHex = "a".repeat(65)
  const embeddedHex = `prefix-${"0123abcd".repeat(8)}-suffix`
  expect(() => renderLaunchdPlist({ label: "x", programArguments: ["bun"], environment: { HARMLESS: lowerHex } })).toThrow(/must not contain secrets/)
  expect(() => renderLaunchdPlist({ label: "x", programArguments: ["bun"], environment: { HARMLESS: upperHex } })).toThrow(/must not contain secrets/)
  expect(() => renderLaunchdPlist({ label: "x", programArguments: ["bun"], environment: { HARMLESS: embeddedHex } })).toThrow(/must not contain secrets/)
  expect(() => renderLaunchdPlist({ label: "x", programArguments: ["bun"], environment: { HARMLESS: longerHex } })).not.toThrow()
  expect(renderLaunchdPlist({ label: "x", programArguments: ["bun"], environment: { HARMLESS: "/Users/w/config.json" } })).toContain("<key>HARMLESS</key>")
})

const approvalTask = { handoff: { id: "DSP-1" }, leaseVersion: 1 } as unknown as WorkerTaskContext
const approvalPrompt = { requestId: "77", options: [] as const }

it("treats a malformed HTTP-200 approval record as invalid and keeps polling until the local deadline", async () => {
  let requestCalls = 0
  let decisionCalls = 0
  let cancelCalls = 0
  const errors: unknown[] = []
  const client = {
    requestPermission: async () => {
      requestCalls += 1
      return { status: "approved" }
    },
    permissionDecision: async () => {
      decisionCalls += 1
      return { status: "approved" }
    },
    cancelPermission: async () => {
      cancelCalls += 1
      return {}
    },
  } as unknown as RemoteWorkerChannelClient
  const started = Date.now()
  const outcome = await askHumanPermission(client, approvalTask, approvalPrompt, new AbortController().signal, 120, 10, error => { errors.push(error) })
  expect(outcome).toBe("expired")
  expect(outcome).not.toBe("approved")
  expect(requestCalls).toBeGreaterThan(1)
  expect(decisionCalls).toBe(0)
  expect(cancelCalls).toBe(0)
  expect(errors.length).toBeGreaterThan(0)
  expect(errors[0]).toMatchObject({ code: "WORKER_BAD_APPROVAL_RESPONSE" })
  expect(Date.now() - started).toBeLessThan(1_000)
})

it("rejects approval records whose handoff, lease or previously observed approval id does not match", async () => {
  const base = { id: "APR-1", status: "pending", expiresAt: Date.now() + 60_000, handoffId: "DSP-1", leaseVersion: 1 }
  let decisionCalls = 0
  const client = {
    requestPermission: async () => base,
    permissionDecision: async () => {
      decisionCalls += 1
      if (decisionCalls === 1) return { ...base, id: "APR-2", status: "approved" }
      if (decisionCalls === 2) return { ...base, handoffId: "DSP-2", status: "approved" }
      if (decisionCalls === 3) return { ...base, leaseVersion: 2, status: "approved" }
      return { ...base, status: "approved", expiresAt: Number.POSITIVE_INFINITY }
    },
    cancelPermission: async () => base,
  } as unknown as RemoteWorkerChannelClient
  const outcome = await askHumanPermission(client, approvalTask, approvalPrompt, new AbortController().signal, 120, 10)
  expect(outcome).toBe("expired")
  expect(decisionCalls).toBeGreaterThan(3)
})

it("accepts a fully validated approval DTO and returns its resolved decision", async () => {
  const record = { id: "APR-1", status: "approved", expiresAt: Date.now() + 60_000, handoffId: "DSP-1", leaseVersion: 1 }
  const client = {
    requestPermission: async () => record,
    permissionDecision: async () => record,
    cancelPermission: async () => record,
  } as unknown as RemoteWorkerChannelClient
  expect(await askHumanPermission(client, approvalTask, approvalPrompt, new AbortController().signal, 500, 10)).toBe("approved")
})

it("bounds an in-flight permission RPC by permissionTimeoutMs and cancels it on task abort", async () => {
  const hangingFetch = (async () => ({
    ok: true,
    status: 200,
    json: () => new Promise<never>(() => {}),
  }) as unknown as Response) as typeof globalThis.fetch
  const client = new RemoteWorkerChannelClient({ baseUrl: "http://127.0.0.1:1", token: "test-token", fetch: hangingFetch, timeoutMs: 30_000 })
  const started = Date.now()
  expect(await askHumanPermission(client, approvalTask, approvalPrompt, new AbortController().signal, 80, 10)).toBe("expired")
  expect(Date.now() - started).toBeLessThan(1_000)

  const controller = new AbortController()
  const abortedAt = Date.now()
  const pending = askHumanPermission(client, approvalTask, approvalPrompt, controller.signal, 10_000, 10)
  setTimeout(() => controller.abort(), 20)
  expect(await pending).toBe("canceled")
  expect(Date.now() - abortedAt).toBeLessThan(1_000)
})

it("reconciles an approval created before an abort and withdraws it even though its response was lost", async () => {
  const pendingRecord = { id: "APR-9", status: "pending", expiresAt: Date.now() + 60_000, handoffId: "DSP-1", leaseVersion: 1 }
  const controller = new AbortController()
  const requestCalls: { readonly requestId: string; readonly timeoutMs?: number }[] = []
  const cancels: { readonly approvalId: string; readonly reason: string }[] = []
  let first = true
  const client = {
    requestPermission: async (input: { requestId: string }, options?: { timeoutMs?: number }) => {
      requestCalls.push({ requestId: input.requestId, ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) })
      if (first) {
        first = false
        controller.abort()
        throw new RemoteWorkerRpcError("WORKER_RPC_ABORTED", "response was lost after Host commit")
      }
      return pendingRecord
    },
    permissionDecision: async () => { throw new Error("must not poll after abort") },
    cancelPermission: async (input: { approvalId: string; reason: string }) => {
      cancels.push({ approvalId: input.approvalId, reason: input.reason })
      return pendingRecord
    },
  } as unknown as RemoteWorkerChannelClient
  const outcome = await askHumanPermission(client, approvalTask, approvalPrompt, controller.signal, 5_000, 10)
  expect(outcome).toBe("canceled")
  expect(requestCalls).toHaveLength(2)
  expect(requestCalls[0]?.requestId).toBe("77")
  expect(requestCalls[1]?.requestId).toBe("77")
  expect(requestCalls[1]?.timeoutMs).toBeGreaterThan(0)
  expect(requestCalls[1]?.timeoutMs).toBeLessThanOrEqual(500)
  expect(cancels).toEqual([{ approvalId: "APR-9", reason: "aborted" }])
})

it("bounds a first permission request whose client promise ignores abort, then reconciles and withdraws", async () => {
  const pendingRecord = { id: "APR-7", status: "pending", expiresAt: Date.now() + 60_000, handoffId: "DSP-1", leaseVersion: 1 }
  const controller = new AbortController()
  const cancels: { readonly approvalId: string; readonly reason: string }[] = []
  let calls = 0
  const client = {
    requestPermission: async () => {
      calls += 1
      if (calls === 1) return await new Promise<never>(() => {})
      return pendingRecord
    },
    permissionDecision: async () => pendingRecord,
    cancelPermission: async (input: { approvalId: string; reason: string }) => {
      cancels.push({ approvalId: input.approvalId, reason: input.reason })
      return pendingRecord
    },
  } as unknown as RemoteWorkerChannelClient
  const started = Date.now()
  const pending = askHumanPermission(client, approvalTask, approvalPrompt, controller.signal, 5_000, 10)
  setTimeout(() => controller.abort(), 20)
  expect(await pending).toBe("canceled")
  expect(calls).toBe(2)
  expect(cancels).toEqual([{ approvalId: "APR-7", reason: "aborted" }])
  expect(Date.now() - started).toBeLessThan(1_000)
})

it("reconciles an approval created before the permission timeout and withdraws it as timed_out without approving", async () => {
  const requestCalls: { readonly requestId: string; readonly timeoutMs?: number }[] = []
  const cancels: { readonly approvalId: string; readonly reason: string }[] = []
  let first = true
  const client = {
    requestPermission: async (input: { requestId: string }, options?: { timeoutMs?: number }) => {
      requestCalls.push({ requestId: input.requestId, ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) })
      if (first) {
        first = false
        const timeoutMs = options?.timeoutMs ?? 10
        return await new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new RemoteWorkerRpcError("WORKER_RPC_TIMEOUT", "response timed out after Host commit")), timeoutMs)
        })
      }
      // Recovery sees a record that is now approved, but must still only withdraw it.
      return { id: "APR-8", status: "approved", expiresAt: Date.now() + 60_000, handoffId: "DSP-1", leaseVersion: 1 }
    },
    permissionDecision: async () => { throw new Error("must not poll without an approval id") },
    cancelPermission: async (input: { approvalId: string; reason: string }) => {
      cancels.push({ approvalId: input.approvalId, reason: input.reason })
      return {}
    },
  } as unknown as RemoteWorkerChannelClient
  const started = Date.now()
  const outcome = await askHumanPermission(client, approvalTask, approvalPrompt, new AbortController().signal, 60, 10)
  expect(outcome).toBe("expired")
  expect(outcome).not.toBe("approved")
  expect(requestCalls).toHaveLength(2)
  expect(requestCalls[0]?.requestId).toBe("77")
  expect(requestCalls[1]?.requestId).toBe("77")
  expect(requestCalls[1]?.timeoutMs).toBeGreaterThan(0)
  expect(requestCalls[1]?.timeoutMs).toBeLessThanOrEqual(500)
  expect(cancels).toEqual([{ approvalId: "APR-8", reason: "timed_out" }])
  expect(Date.now() - started).toBeLessThan(1_000)
})
