/** macOS Keychain token loading for worker daemons; tokens stay out of argv, config and logs. */

import { execFileSync } from "node:child_process"

export class WorkerCredentialError extends Error {
  constructor(readonly code: "WORKER_TOKEN_MISSING" | "WORKER_KEYCHAIN_READ_FAILED", message: string) {
    super(message)
    this.name = "WorkerCredentialError"
  }
}

export interface KeychainTokenRef {
  /** Keychain generic-password service name, e.g. matter-agent-channel. */
  readonly service: string
  /** Keychain account label identifying this worker instance. */
  readonly account: string
}

export interface WorkerTokenSource {
  /** Name of the environment variable holding the PAT; preferred when set. */
  readonly envVar?: string
  readonly keychain?: KeychainTokenRef
}

export type KeychainReader = (file: string, args: readonly string[], options: { readonly encoding: "utf8"; readonly stdio: readonly ["ignore", "pipe", "ignore"] }) => string

/**
 * Read one generic-password secret using `/usr/bin/security`.
 * The PAT is returned on stdout by `-w`; it is never placed on the child argv.
 */
export function readKeychainToken(ref: KeychainTokenRef, exec: KeychainReader = execFileSync as unknown as KeychainReader): string {
  if (ref.service.trim() === "" || ref.account.trim() === "") throw new WorkerCredentialError("WORKER_TOKEN_MISSING", "keychain service and account are required")
  let output: string
  try {
    output = exec("/usr/bin/security", ["find-generic-password", "-s", ref.service, "-a", ref.account, "-w"], {
      encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    })
  } catch {
    throw new WorkerCredentialError("WORKER_KEYCHAIN_READ_FAILED", `unable to read Keychain item service=${ref.service} account=${ref.account}`)
  }
  const token = output.trim()
  if (token === "") throw new WorkerCredentialError("WORKER_KEYCHAIN_READ_FAILED", "Keychain returned an empty worker token")
  return token
}

/**
 * Resolve a dedicated `channel.work` PAT from the configured environment variable
 * or macOS Keychain. Explicit environment override is useful for launchd plists
 * that already inject secrets, while Keychain avoids secrets in plist files.
 */
export function resolveWorkerToken(source: WorkerTokenSource, env: NodeJS.ProcessEnv = process.env, exec?: KeychainReader): string {
  if (source.envVar !== undefined) {
    const fromEnv = env[source.envVar]?.trim()
    if (fromEnv !== undefined && fromEnv !== "") return fromEnv
  }
  if (source.keychain !== undefined) return readKeychainToken(source.keychain, exec)
  throw new WorkerCredentialError("WORKER_TOKEN_MISSING", `no worker PAT via env ${source.envVar ?? "(none)"} or Keychain`)
}
