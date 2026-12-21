import { expect, it } from "vitest"
import { readKeychainToken, resolveWorkerToken, WorkerCredentialError } from "../src/index.ts"

it("reads a worker PAT from macOS Keychain via stdin-free argv and never puts the token in arguments", () => {
  let seen: { file: string; args: readonly string[] } | undefined
  const token = readKeychainToken({ service: "matter-agent-channel", account: "dsh-mini" }, (file, args) => {
    seen = { file, args }
    return "  secret-worker-pat\n"
  })
  expect(token).toBe("secret-worker-pat")
  expect(seen).toEqual({ file: "/usr/bin/security", args: ["find-generic-password", "-s", "matter-agent-channel", "-a", "dsh-mini", "-w"] })
  expect(JSON.stringify(seen)).not.toContain(token)
})

it("prefers explicit environment PAT and falls back to Keychain without logging values", () => {
  let calls = 0
  const reader = () => { calls += 1; return "keychain-pat" }
  expect(resolveWorkerToken({ envVar: "MATTER_WORKER_PAT", keychain: { service: "svc", account: "acct" } }, { MATTER_WORKER_PAT: " env-pat " }, reader)).toBe("env-pat")
  expect(calls).toBe(0)
  expect(resolveWorkerToken({ envVar: "MATTER_WORKER_PAT", keychain: { service: "svc", account: "acct" } }, {}, reader)).toBe("keychain-pat")
  expect(calls).toBe(1)
})

it("fails with stable codes for missing/empty secrets without echoing token data", () => {
  expect(() => resolveWorkerToken({ envVar: "MATTER_WORKER_PAT" }, {})).toThrowError(WorkerCredentialError)
  try { resolveWorkerToken({ envVar: "MATTER_WORKER_PAT" }, {}) } catch (error) { expect((error as WorkerCredentialError).code).toBe("WORKER_TOKEN_MISSING") }
  try { readKeychainToken({ service: "svc", account: "acct" }, () => "") } catch (error) { expect((error as WorkerCredentialError).code).toBe("WORKER_KEYCHAIN_READ_FAILED") }
  try { readKeychainToken({ service: "svc", account: "acct" }, () => { throw new Error("security exit 44") }) } catch (error) {
    expect((error as WorkerCredentialError).code).toBe("WORKER_KEYCHAIN_READ_FAILED")
    expect((error as Error).message).toContain("service=svc account=acct")
  }
})
