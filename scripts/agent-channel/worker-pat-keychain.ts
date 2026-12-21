/**
 * `/usr/bin/security` adapter for Worker PAT Keychain accounts.
 *
 * The write command must pass `-w <token>` in its argv. If that child fails,
 * Node's error message and stderr echo the complete argv, including the PAT.
 * These helpers keep only the non-secret account name and child exit code in
 * thrown errors; the original error is deliberately not attached as `cause`.
 * Reads distinguish "item not found" (security exit 44) from every other
 * failure so callers never mistake a failed read for an absent account.
 */
import { execFileSync } from "node:child_process"

/** Stable failure codes for the Worker PAT Keychain adapter. */
export type WorkerPatKeychainErrorCode =
  | "KEYCHAIN_NOT_FOUND"
  | "KEYCHAIN_EMPTY"
  | "KEYCHAIN_READ_FAILED"
  | "KEYCHAIN_WRITE_FAILED"
  | "KEYCHAIN_DELETE_FAILED"

/** Keychain adapter failure that carries only the non-secret account and child exit code. */
export class WorkerPatKeychainError extends Error {
  readonly code: WorkerPatKeychainErrorCode
  readonly exitCode?: number

  constructor(code: WorkerPatKeychainErrorCode, message: string, exitCode?: number) {
    super(message)
    this.name = "WorkerPatKeychainError"
    this.code = code
    if (exitCode !== undefined) this.exitCode = exitCode
  }
}

/** Allowed stdio modes for the `/usr/bin/security` child process. */
export type SecurityStdio = readonly ("ignore" | "pipe")[]
/** Runs `/usr/bin/security` with the given arguments and returns stdout. */
export type SecurityExec = (args: readonly string[], stdio: SecurityStdio) => string

const defaultSecurityExec: SecurityExec = (args, stdio) =>
  execFileSync("/usr/bin/security", [...args], { encoding: "utf8", stdio: [...stdio] }) as string

function securityExitCode(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined
  const status = (error as { readonly status?: unknown }).status
  return typeof status === "number" && Number.isInteger(status) ? status : undefined
}

function exitSuffix(exitCode: number | undefined): string {
  return exitCode === undefined ? "" : ` (security exit ${String(exitCode)})`
}

/** Read one Worker PAT; a missing account raises KEYCHAIN_NOT_FOUND rather than returning an empty token. */
export function readWorkerPatFromKeychain(
  service: string,
  keychainPath: string,
  account: string,
  exec: SecurityExec = defaultSecurityExec,
): string {
  let raw: string
  try {
    raw = exec(["find-generic-password", "-s", service, "-a", account, "-w", keychainPath], ["ignore", "pipe", "pipe"])
  } catch (error: unknown) {
    const exitCode = securityExitCode(error)
    if (exitCode === 44) {
      throw new WorkerPatKeychainError("KEYCHAIN_NOT_FOUND", `Keychain account ${account} was not found`, exitCode)
    }
    throw new WorkerPatKeychainError("KEYCHAIN_READ_FAILED", `Keychain read failed for account ${account}${exitSuffix(exitCode)}`, exitCode)
  }
  const token = raw.trim()
  if (token === "") throw new WorkerPatKeychainError("KEYCHAIN_EMPTY", `Keychain account ${account} returned an empty credential`)
  return token
}

/** Return undefined only for a definitely absent account; rethrow every other read failure. */
export function tryReadWorkerPatFromKeychain(
  service: string,
  keychainPath: string,
  account: string,
  exec: SecurityExec = defaultSecurityExec,
): string | undefined {
  try {
    return readWorkerPatFromKeychain(service, keychainPath, account, exec)
  } catch (error: unknown) {
    if (error instanceof WorkerPatKeychainError && error.code === "KEYCHAIN_NOT_FOUND") return undefined
    throw error
  }
}

/**
 * Write one Worker PAT into the temporary rotation account.
 * A failing child never contributes its message or argv to the thrown error.
 */
export function writeWorkerPatToKeychain(
  service: string,
  keychainPath: string,
  account: string,
  token: string,
  exec: SecurityExec = defaultSecurityExec,
): void {
  try {
    exec(["add-generic-password", "-U", "-a", account, "-s", service, "-w", token, keychainPath], ["ignore", "ignore", "pipe"])
  } catch (error: unknown) {
    // Do not read error.message/stderr or keep the original error: both can contain the PAT from argv.
    const exitCode = securityExitCode(error)
    throw new WorkerPatKeychainError("KEYCHAIN_WRITE_FAILED", `Keychain write failed for account ${account}${exitSuffix(exitCode)}`, exitCode)
  }
}

/** Delete one Worker PAT account; a missing account raises KEYCHAIN_NOT_FOUND. */
export function deleteWorkerPatFromKeychain(
  service: string,
  keychainPath: string,
  account: string,
  exec: SecurityExec = defaultSecurityExec,
): void {
  try {
    exec(["delete-generic-password", "-a", account, "-s", service, keychainPath], ["ignore", "ignore", "ignore"])
  } catch (error: unknown) {
    const exitCode = securityExitCode(error)
    if (exitCode === 44) {
      throw new WorkerPatKeychainError("KEYCHAIN_NOT_FOUND", `Keychain account ${account} was not found`, exitCode)
    }
    throw new WorkerPatKeychainError("KEYCHAIN_DELETE_FAILED", `Keychain delete failed for account ${account}${exitSuffix(exitCode)}`, exitCode)
  }
}
