/**
 * Two-phase zero-downtime PAT rotation for one Worker Keychain credential.
 *
 * Run this runner as a one-shot LaunchAgent in the logged-in user's `gui/<uid>`
 * domain: that process can use login Keychain while an SSH shell cannot.
 *
 * Phase `prepare`: verify the old Keychain credential is live, issue a new
 * `channel.work` PAT for the same member, store it under a temporary Keychain
 * account, prove both tokens authenticate, and switch the Worker config to the
 * new account without writing plaintext to disk. Restart the Worker and prove
 * the new credential with a real task before calling phase `revoke`.
 *
 * Phase `revoke`: identify the old live token and new token by Keychain value,
 * revoke only the old token, verify old rejection and new acceptance through
 * authenticated RPC, overwrite the canonical Keychain account with the new
 * secret, delete the temporary account, and restore the Worker config account.
 *
 * Env: MATTER_ROTATE_PHASE=prepare|revoke; optional MATTER_ROTATE_SERVICE
 * (matter-agent-channel), MATTER_ROTATE_OLD_ACCOUNT (dsh-mini),
 * MATTER_ROTATE_NEW_ACCOUNT (dsh-mini-v2), MATTER_ROTATE_USER_ID (USR-3),
 * MATTER_ROTATE_WORKSPACE_ID (WS-1), MATTER_ROTATE_BASE_URL
 * (https://127.0.0.1:7443), MATTER_ROTATE_DATA_DIR, MATTER_ROTATE_WORKER_CONFIG.
 * The runner reads the SQLite database directly because it is a Host operator
 * command, never a Worker dependency. Output/evidence contains IDs/statuses
 * only, never PAT plaintext or hashes.
 */
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createIdentityService, hashToken } from "../../packages/identity/identity/src/index.ts"
import { openMatterDb } from "../../packages/storage/storage-sqlite/src/index.ts"

const env = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value === undefined || value === "" ? undefined : value
}
const required = (name: string): string => {
  const value = env(name)
  if (value === undefined) throw new Error(`missing required env ${name}`)
  return value
}
const phase = required("MATTER_ROTATE_PHASE")
if (phase !== "prepare" && phase !== "revoke") throw new Error("MATTER_ROTATE_PHASE must be prepare or revoke")
const base = env("MATTER_ROTATE_DATA_DIR") ?? join(homedir(), "Library/Application Support/matter-agent-channel")
const service = env("MATTER_ROTATE_SERVICE") ?? "matter-agent-channel"
const oldAccount = env("MATTER_ROTATE_OLD_ACCOUNT") ?? "dsh-mini"
const newAccount = env("MATTER_ROTATE_NEW_ACCOUNT") ?? "dsh-mini-v2"
if (oldAccount === newAccount) throw new Error("old and temporary rotation accounts must differ")
const userId = env("MATTER_ROTATE_USER_ID") ?? "USR-3"
const workspaceId = env("MATTER_ROTATE_WORKSPACE_ID") ?? "WS-1"
const apiBase = (env("MATTER_ROTATE_BASE_URL") ?? "https://127.0.0.1:7443").replace(/\/+$/, "")
const workerConfigPath = env("MATTER_ROTATE_WORKER_CONFIG") ?? join(base, "worker-dsh-mini.json")
const dbPath = join(base, "data/matter.sqlite")
const keychainPath = join(homedir(), "Library/Keychains/login.keychain-db")
const evidencePath = join(base, "logs/worker-pat-rotation.json")

function keychainRead(account: string): string {
  const token = execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w", keychainPath], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim()
  if (token === "") throw new Error(`Keychain account ${account} returned an empty credential`)
  return token
}

function keychainTryRead(account: string): string | undefined {
  try { return keychainRead(account) } catch { return undefined }
}

function keychainWrite(account: string, token: string): void {
  execFileSync("/usr/bin/security", ["add-generic-password", "-U", "-a", account, "-s", service, "-w", token, keychainPath], {
    stdio: ["ignore", "ignore", "pipe"],
  })
}

function keychainDelete(account: string): void {
  execFileSync("/usr/bin/security", ["delete-generic-password", "-a", account, "-s", service, keychainPath], {
    stdio: ["ignore", "ignore", "ignore"],
  })
}

async function rpcStatus(token: string): Promise<number> {
  const response = await fetch(`${apiBase}/api/v1/agent-worker`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ operation: "inbox" }),
  })
  await response.arrayBuffer()
  return response.status
}

function readWorkerConfig(): Record<string, any> {
  const parsed = JSON.parse(readFileSync(workerConfigPath, "utf8")) as Record<string, any>
  if (parsed.member?.memberId !== userId) throw new Error(`worker config member ${String(parsed.member?.memberId)} does not match ${userId}`)
  if (parsed.runtime?.kind !== "dsh") throw new Error("rotation runner expects the DSH Worker config")
  return parsed
}

function setWorkerAccount(account: string): void {
  const config = readWorkerConfig()
  config.token = { keychain: { service, account } }
  const temp = `${workerConfigPath}.rotation-tmp`
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, workerConfigPath)
  const reread = readWorkerConfig()
  if (reread.token?.keychain?.service !== service || reread.token?.keychain?.account !== account) throw new Error("worker config token reference was not updated")
}

function appendEvidence(row: Record<string, unknown>): void {
  mkdirSync(join(base, "logs"), { recursive: true })
  const previous = existsSync(evidencePath) ? JSON.parse(readFileSync(evidencePath, "utf8")) as unknown[] : []
  const next = [...previous, { at: new Date().toISOString(), phase, ...row }]
  writeFileSync(evidencePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  console.log(JSON.stringify(next.at(-1)))
}

const db = openMatterDb({ file: dbPath, workspaceId })
try {
  const identity = createIdentityService(db)
  const tokens = db.read(tx => tx.sessions.listTokens(userId))
  if (phase === "prepare") {
    if (keychainTryRead(newAccount) !== undefined) throw new Error(`temporary Keychain account ${newAccount} already exists; finish or clean the prior rotation first`)
    const oldToken = keychainRead(oldAccount)
    const oldRecord = tokens.find(token => token.tokenHash === hashToken(oldToken) && token.revokedAt === undefined)
    if (oldRecord === undefined) throw new Error(`no live PAT for ${userId} matches Keychain account ${oldAccount}`)
    if (!oldRecord.scopes.includes("channel.work")) throw new Error("existing PAT does not have channel.work scope")
    const issued = identity.createPersonalToken({
      requestId: `worker-pat-rotation-${userId}-${String(Date.now())}`,
      userId, name: `worker-rotation-${new Date().toISOString()}`, scopes: ["channel.work"],
    })
    keychainWrite(newAccount, issued.token)
    const stored = keychainRead(newAccount)
    if (stored !== issued.token) throw new Error("temporary Keychain account did not return the newly issued token")
    const oldStatus = await rpcStatus(oldToken)
    const newStatus = await rpcStatus(stored)
    if (oldStatus !== 200 || newStatus !== 200) throw new Error(`pre-revoke authentication failed: old=${String(oldStatus)} new=${String(newStatus)}`)
    setWorkerAccount(newAccount)
    appendEvidence({
      userId, oldTokenId: oldRecord.id, newTokenId: issued.tokenId, tempAccount: newAccount,
      preRevoke: { oldRpcStatus: oldStatus, newRpcStatus: newStatus },
      newStoredInKeychain: true, workerConfigAccount: newAccount,
    })
  } else {
    const oldToken = keychainRead(oldAccount)
    const newToken = keychainRead(newAccount)
    const oldRecord = tokens.find(token => token.tokenHash === hashToken(oldToken) && token.revokedAt === undefined)
    const newRecord = tokens.find(token => token.tokenHash === hashToken(newToken) && token.revokedAt === undefined)
    if (oldRecord === undefined || newRecord === undefined || oldRecord.id === newRecord.id) throw new Error("rotation expected distinct live old and new PATs matching both Keychain accounts")
    if (!oldRecord.scopes.includes("channel.work") || !newRecord.scopes.includes("channel.work")) throw new Error("both rotating PATs must have channel.work scope")
    const beforeOld = await rpcStatus(oldToken)
    const beforeNew = await rpcStatus(newToken)
    if (beforeOld !== 200 || beforeNew !== 200) throw new Error(`expected both credentials active before revoke, got old=${String(beforeOld)} new=${String(beforeNew)}`)
    if (!identity.revokePersonalToken({ userId, tokenId: oldRecord.id })) throw new Error("revokePersonalToken returned false")
    const oldAcceptedAfter = identity.verifyPersonalToken({ token: oldToken }) !== undefined
    const newAcceptedAfter = identity.verifyPersonalToken({ token: newToken }) !== undefined
    const oldRpcAfter = await rpcStatus(oldToken)
    const newRpcAfter = await rpcStatus(newToken)
    if (oldAcceptedAfter || oldRpcAfter !== 401 || !newAcceptedAfter || newRpcAfter !== 200) {
      throw new Error(`rotation verification failed: oldAccepted=${String(oldAcceptedAfter)} oldRpc=${String(oldRpcAfter)} newAccepted=${String(newAcceptedAfter)} newRpc=${String(newRpcAfter)}`)
    }
    keychainWrite(oldAccount, newToken)
    if (keychainRead(oldAccount) !== newToken) throw new Error(`canonical Keychain account ${oldAccount} did not match the new credential`)
    keychainDelete(newAccount)
    setWorkerAccount(oldAccount)
    appendEvidence({
      userId, oldTokenId: oldRecord.id, newTokenId: newRecord.id,
      before: { oldRpcStatus: beforeOld, newRpcStatus: beforeNew },
      afterRevoke: { oldAccepted: oldAcceptedAfter, oldRpcStatus: oldRpcAfter, newAccepted: newAcceptedAfter, newRpcStatus: newRpcAfter },
      canonicalAccount: oldAccount, temporaryAccountDeleted: true, workerConfigAccount: oldAccount,
    })
  }
} finally {
  db.close()
}
