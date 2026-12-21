import { describe, expect, it } from "vitest"
import { WorkerPatKeychainError, deleteWorkerPatFromKeychain, readWorkerPatFromKeychain, tryReadWorkerPatFromKeychain, writeWorkerPatToKeychain, type SecurityExec } from "./worker-pat-keychain.ts"

const TOKEN = "ab".repeat(32)

function commandFailure(message: string, status?: number): Error & { status?: number } {
  return Object.assign(new Error(message), status === undefined ? {} : { status })
}

describe("Worker PAT Keychain adapter", () => {
  it("does not leak the PAT or raw argv when a keychain write fails", () => {
    let seenArgs: readonly string[] = []
    const exec: SecurityExec = args => {
      seenArgs = args
      throw commandFailure(`Command failed: /usr/bin/security ${args.join(" ")}`, 51)
    }
    let caught: unknown
    try {
      writeWorkerPatToKeychain("matter-agent-channel", "/tmp/login.keychain-db", "oc-air", TOKEN, exec)
    } catch (error: unknown) {
      caught = error
    }
    expect(seenArgs).toContain(TOKEN)
    expect(caught).toBeInstanceOf(WorkerPatKeychainError)
    const error = caught as WorkerPatKeychainError
    expect(error.name).toBe("WorkerPatKeychainError")
    expect(error.code).toBe("KEYCHAIN_WRITE_FAILED")
    expect(error.exitCode).toBe(51)
    expect(error.message).toBe("Keychain write failed for account oc-air (security exit 51)")
    expect(error.message).not.toContain(TOKEN)
    expect(error.message).not.toContain("Command failed")
    expect(error.message).not.toContain("add-generic-password")
    expect((error as Error & { cause?: unknown }).cause).toBeUndefined()
  })

  it("returns undefined only for a definitely absent account and rethrows other read failures", () => {
    const notFound: SecurityExec = () => { throw commandFailure("security: The specified item could not be found in the keychain.", 44) }
    expect(tryReadWorkerPatFromKeychain("svc", "/keychain", "oc-air", notFound)).toBeUndefined()
    try {
      readWorkerPatFromKeychain("svc", "/keychain", "oc-air", notFound)
      expect.unreachable("missing account must throw on required read")
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(WorkerPatKeychainError)
      expect((error as WorkerPatKeychainError).code).toBe("KEYCHAIN_NOT_FOUND")
      expect((error as WorkerPatKeychainError).exitCode).toBe(44)
    }

    const locked: SecurityExec = () => { throw commandFailure(`security: User interaction is not allowed for ${TOKEN}`, 51) }
    expect(() => tryReadWorkerPatFromKeychain("svc", "/keychain", "oc-air", locked)).toThrowError(WorkerPatKeychainError)
    try {
      readWorkerPatFromKeychain("svc", "/keychain", "oc-air", locked)
      expect.unreachable("read failure must not look like a missing account")
    } catch (error: unknown) {
      expect((error as WorkerPatKeychainError).code).toBe("KEYCHAIN_READ_FAILED")
      expect((error as WorkerPatKeychainError).exitCode).toBe(51)
      expect((error as Error).message).not.toContain(TOKEN)
    }
  })

  it("trims successful reads, rejects empty credentials and classifies delete failures", () => {
    const ok: SecurityExec = () => `${TOKEN}\n`
    expect(readWorkerPatFromKeychain("svc", "/keychain", "oc-air", ok)).toBe(TOKEN)

    const empty: SecurityExec = () => " \n"
    try {
      readWorkerPatFromKeychain("svc", "/keychain", "oc-air", empty)
      expect.unreachable("empty credential must throw")
    } catch (error: unknown) {
      expect((error as WorkerPatKeychainError).code).toBe("KEYCHAIN_EMPTY")
    }

    const deletingMissing: SecurityExec = () => { throw commandFailure("could not be found", 44) }
    try {
      deleteWorkerPatFromKeychain("svc", "/keychain", "oc-air", deletingMissing)
      expect.unreachable("missing delete must throw for the caller to classify cleanup")
    } catch (error: unknown) {
      expect((error as WorkerPatKeychainError).code).toBe("KEYCHAIN_NOT_FOUND")
    }
  })
})
