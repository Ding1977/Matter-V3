/**
 * Two-phase zero-downtime PAT rotation for one remote Worker credential.
 *
 * The runner supports both DSH and OpenCode Worker configs and is safe on each
 * Worker machine. On the Host, `prepare`/`revoke` use the local SQLite authority
 * directly. On another machine, `MATTER_ROTATE_AUTHORITY_SSH` invokes the same
 * bundle over SSH in authority-only mode: issue/inspect/revoke results travel
 * on encrypted stdio, never SSH argv, plaintext files, or logs. macOS Keychain
 * writes use the established `/usr/bin/security add-generic-password ... -w
 * <token>` adapter, so the secret is transiently present in that local child
 * process argument; canonical/temporary values are never persisted elsewhere
 * in plaintext.
 *
 * Batch coordination adds non-mutating `status` and compensating `abort`:
 * `abort` is only allowed while the original canonical credential remains
 * live; it revokes the temporary replacement, restores the canonical config
 * and removes the temporary Keychain account. Once old revocation committed,
 * `abort` is a canonical no-op and never revokes the surviving new credential.
 *
 * Run on the Worker machine in its logged-in `gui/<uid>` domain so Keychain is
 * available. Phase `prepare` verifies the canonical Keychain PAT is live, issues
 * a replacement for the same member, stores it only in a temporary Keychain
 * account, proves both authenticate via Worker RPC, and atomically switches the
 * non-secret Worker config reference. Restart/prove the Worker with a real task.
 * A failed prepare self-cleans the newly issued unused token, temporary
 * Keychain item and any config switch. Phase `revoke` is recoverable if the old
 * token was already revoked or the canonical item was already promoted. It
 * reads both Keychain accounts, revokes only the old live token when present,
 * checks old rejection/new acceptance, promotes the new secret to the canonical
 * Keychain account, deletes the temporary account, restores the canonical config
 * reference, and writes ID/status-only evidence.
 *
 * Env for prepare/revoke/abort/status: MATTER_ROTATE_PHASE; MATTER_ROTATE_SERVICE (default
 * matter-agent-channel); MATTER_ROTATE_OLD_ACCOUNT; MATTER_ROTATE_NEW_ACCOUNT;
 * MATTER_ROTATE_USER_ID; MATTER_ROTATE_WORKER_CONFIG; optional
 * MATTER_ROTATE_WORKSPACE_ID (WS-1), MATTER_ROTATE_BASE_URL,
 * MATTER_ROTATE_DATA_DIR, MATTER_ROTATE_EXPECTED_RUNTIME (dsh|opencode),
 * MATTER_ROTATE_AUTHORITY_SSH, MATTER_ROTATE_AUTHORITY_NODE,
 * MATTER_ROTATE_AUTHORITY_SCRIPT. Output contains IDs/statuses only, never PAT
 * plaintext or hashes. The authority-only internal commands read JSON on stdin.
 */
import { execFileSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createIdentityService, hashToken } from "../../packages/identity/identity/src/index.ts"
import { openMatterDb } from "../../packages/storage/storage-sqlite/src/index.ts"
import { deleteWorkerPatFromKeychain, readWorkerPatFromKeychain, tryReadWorkerPatFromKeychain, writeWorkerPatToKeychain } from "./worker-pat-keychain.ts"
import { acquireWorkerPatLock, type WorkerPatLock } from "./worker-pat-lock.ts"
import { redactWorkerPatText } from "./worker-pat-redact.ts"

const env = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value === undefined || value === "" ? undefined : value
}
const required = (name: string): string => {
  const value = env(name)
  if (value === undefined) throw new Error(`missing required env ${name}`)
  return value
}

const service = env("MATTER_ROTATE_SERVICE") ?? "matter-agent-channel"
const workspaceId = env("MATTER_ROTATE_WORKSPACE_ID") ?? "WS-1"
const base = env("MATTER_ROTATE_DATA_DIR") ?? join(homedir(), "Library/Application Support/matter-agent-channel")
const dbPath = join(base, "data/matter.sqlite")
const keychainPath = join(homedir(), "Library/Keychains/login.keychain-db")

interface TokenInfo {
  readonly id: string
  readonly userId: string
  readonly scopes: readonly string[]
  readonly revokedAt?: number
}
interface Authority {
  issue(input: { readonly userId: string; readonly requestId: string; readonly name: string }): Promise<{ readonly tokenId: string; readonly token: string }>
  inspect(userId: string, tokens: readonly string[]): Promise<readonly (TokenInfo | undefined)[]>
  revoke(userId: string, tokenId: string): Promise<boolean>
}

function localAuthority(): { readonly authority: Authority; close(): void } {
  const db = openMatterDb({ file: dbPath, workspaceId })
  const identity = createIdentityService(db)
  return {
    authority: {
      async issue(input) { return identity.createPersonalToken({ ...input, scopes: ["channel.work"] }) },
      async inspect(userId, tokens) {
        const records = db.read(tx => tx.sessions.listTokens(userId))
        return tokens.map(token => {
          const record = records.find(candidate => candidate.tokenHash === hashToken(token))
          if (record === undefined) return undefined
          return { id: record.id, userId: record.userId, scopes: record.scopes, ...(record.revokedAt === undefined ? {} : { revokedAt: record.revokedAt }) }
        })
      },
      async revoke(userId, tokenId) { return identity.revokePersonalToken({ userId, tokenId }) },
    },
    close() { db.close() },
  }
}

function remoteAuthority(): Authority {
  const host = required("MATTER_ROTATE_AUTHORITY_SSH")
  const runtime = env("MATTER_ROTATE_AUTHORITY_NODE") ?? "/usr/local/bin/node"
  const script = env("MATTER_ROTATE_AUTHORITY_SCRIPT") ?? "/Users/dylan/.local/share/matter-agent-channel/bin/rotate-worker-pat.mjs"
  const call = (command: string, input: unknown): unknown => {
    const stdout = execFileSync("/usr/bin/ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15", host, runtime, script, command], {
      encoding: "utf8", input: JSON.stringify(input), stdio: ["pipe", "pipe", "pipe"], maxBuffer: 1024 * 1024,
    })
    return JSON.parse(stdout)
  }
  return {
    async issue(input) { return call("authority-issue", input) as { readonly tokenId: string; readonly token: string } },
    async inspect(userId, tokens) { return (call("authority-inspect", { userId, tokens }) as readonly (TokenInfo | null)[]).map(record => record ?? undefined) },
    async revoke(userId, tokenId) { return call("authority-revoke", { userId, tokenId }) === true },
  }
}

async function main(): Promise<void> {
const positionalCommand = process.argv[2]
const command = env("MATTER_ROTATE_COMMAND") ?? (positionalCommand === "authority-issue" || positionalCommand === "authority-inspect" || positionalCommand === "authority-revoke" ? positionalCommand : undefined)
if (command !== undefined) {
  if (command !== "authority-issue" && command !== "authority-inspect" && command !== "authority-revoke") throw new Error("unknown MATTER_ROTATE_COMMAND")
  const input = JSON.parse(readFileSync(0, "utf8")) as Record<string, unknown>
  const local = localAuthority()
  try {
    if (command === "authority-issue") {
      const userId = input["userId"], requestId = input["requestId"], name = input["name"]
      if (typeof userId !== "string" || typeof requestId !== "string" || typeof name !== "string") throw new Error("authority-issue requires userId, requestId and name")
      console.log(JSON.stringify(await local.authority.issue({ userId, requestId, name })))
    } else if (command === "authority-inspect") {
      const userId = input["userId"], tokens = input["tokens"]
      if (typeof userId !== "string" || !Array.isArray(tokens) || !tokens.every(token => typeof token === "string")) throw new Error("authority-inspect requires userId and string tokens")
      console.log(JSON.stringify(await local.authority.inspect(userId, tokens)))
    } else {
      const userId = input["userId"], tokenId = input["tokenId"]
      if (typeof userId !== "string" || typeof tokenId !== "string") throw new Error("authority-revoke requires userId and tokenId")
      console.log(JSON.stringify(await local.authority.revoke(userId, tokenId)))
    }
  } finally { local.close() }
  process.exit(0)
}

const phase = required("MATTER_ROTATE_PHASE")
if (phase !== "prepare" && phase !== "revoke" && phase !== "abort" && phase !== "status") throw new Error("MATTER_ROTATE_PHASE must be prepare, revoke, abort or status")
const oldAccount = required("MATTER_ROTATE_OLD_ACCOUNT")
const newAccount = required("MATTER_ROTATE_NEW_ACCOUNT")
if (oldAccount === newAccount) throw new Error("old and temporary rotation accounts must differ")
const userId = required("MATTER_ROTATE_USER_ID")
const expectedRuntime = env("MATTER_ROTATE_EXPECTED_RUNTIME")
if (expectedRuntime !== undefined && expectedRuntime !== "dsh" && expectedRuntime !== "opencode") throw new Error("MATTER_ROTATE_EXPECTED_RUNTIME must be dsh or opencode")
const apiBase = (env("MATTER_ROTATE_BASE_URL") ?? "https://127.0.0.1:7443").replace(/\/+$/, "")
const workerConfigPath = env("MATTER_ROTATE_WORKER_CONFIG") ?? join(base, "worker-dsh-mini.json")
const evidencePath = join(base, "logs/worker-pat-rotation.json")

function keychainRead(account: string): string {
  return readWorkerPatFromKeychain(service, keychainPath, account)
}

function keychainTryRead(account: string): string | undefined {
  return tryReadWorkerPatFromKeychain(service, keychainPath, account)
}

function keychainWrite(account: string, token: string): void {
  writeWorkerPatToKeychain(service, keychainPath, account, token)
}

function keychainDelete(account: string): void {
  deleteWorkerPatFromKeychain(service, keychainPath, account)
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

interface WorkerConfigView {
  readonly raw: Record<string, any>
  readonly runtimeKind: "dsh" | "opencode"
  readonly workerId: string | undefined
}

function parseWorkerConfig(): WorkerConfigView {
  const parsed = JSON.parse(readFileSync(workerConfigPath, "utf8")) as Record<string, any>
  if (parsed.member?.memberId !== userId) throw new Error(`worker config member ${String(parsed.member?.memberId)} does not match ${userId}`)
  const runtimeKind = parsed.runtime?.kind
  if (runtimeKind !== "dsh" && runtimeKind !== "opencode") throw new Error("rotation runner expects a DSH or OpenCode Worker config")
  if (expectedRuntime !== undefined && runtimeKind !== expectedRuntime) throw new Error(`worker config runtime ${runtimeKind} does not match expected ${expectedRuntime}`)
  return { raw: parsed, runtimeKind, workerId: typeof parsed.workerId === "string" ? parsed.workerId : undefined }
}

function readWorkerConfig(expectedAccount: string): WorkerConfigView {
  const view = parseWorkerConfig()
  if (view.raw.token?.envVar !== undefined || view.raw.token?.keychain?.service !== service || view.raw.token?.keychain?.account !== expectedAccount) {
    throw new Error(`worker config must reference Keychain service=${service} account=${expectedAccount} for this rotation phase`)
  }
  return view
}

function setWorkerAccount(account: string): void {
  const config = parseWorkerConfig().raw
  config.token = { keychain: { service, account } }
  const temp = `${workerConfigPath}.rotation-tmp`
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 })
  chmodSync(temp, 0o600)
  renameSync(temp, workerConfigPath)
  const reread = JSON.parse(readFileSync(workerConfigPath, "utf8")) as Record<string, any>
  if (reread.token?.keychain?.service !== service || reread.token?.keychain?.account !== account) throw new Error("worker config token reference was not updated")
}

function appendEvidence(row: Record<string, unknown>): void {
  mkdirSync(join(base, "logs"), { recursive: true })
  const previous = existsSync(evidencePath) ? JSON.parse(readFileSync(evidencePath, "utf8")) as unknown[] : []
  const next = [...previous, { at: new Date().toISOString(), phase, ...row }]
  writeFileSync(evidencePath, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
  console.log(JSON.stringify(next.at(-1)))
}

const authorityMode = env("MATTER_ROTATE_AUTHORITY_SSH") === undefined ? "local-db" : "remote-ssh-stdio"
const local = authorityMode === "local-db" ? localAuthority() : undefined
const authority = local?.authority ?? remoteAuthority()
const isActive = (record: TokenInfo | undefined): record is TokenInfo => record !== undefined && record !== null && record.revokedAt === undefined
let rotationLock: WorkerPatLock | undefined
try {
  if (phase !== "status") rotationLock = await acquireWorkerPatLock(base)
  const configView = parseWorkerConfig()
  const configAccount = configView.raw.token?.keychain?.service === service && typeof configView.raw.token?.keychain?.account === "string" ? configView.raw.token.keychain.account as string : undefined
  const target = { userId, workerId: configView.workerId ?? null, runtimeKind: configView.runtimeKind, authorityMode }

  if (phase === "prepare") {
    readWorkerConfig(oldAccount)
    if (keychainTryRead(newAccount) !== undefined) throw new Error(`temporary Keychain account ${newAccount} already exists; finish or clean the prior rotation first`)
    const oldToken = keychainRead(oldAccount)
    const oldRecord = (await authority.inspect(userId, [oldToken]))[0]
    if (!isActive(oldRecord)) throw new Error(`no live PAT for ${userId} matches Keychain account ${oldAccount}`)
    if (!oldRecord.scopes.includes("channel.work")) throw new Error("existing PAT does not have channel.work scope")
    const oldStatus = await rpcStatus(oldToken)
    if (oldStatus !== 200) throw new Error(`canonical credential preflight failed with Worker RPC ${String(oldStatus)}`)
    let issued: { readonly tokenId: string; readonly token: string } | undefined
    let tempWritten = false
    let configSwitched = false
    try {
      issued = await authority.issue({ userId, requestId: `worker-pat-rotation-${userId}-${configView.workerId ?? "worker"}-${String(Date.now())}`, name: `worker-rotation-${new Date().toISOString()}` })
      keychainWrite(newAccount, issued.token)
      tempWritten = true
      const stored = keychainRead(newAccount)
      if (stored !== issued.token) throw new Error("temporary Keychain account did not return the newly issued token")
      const newStatus = await rpcStatus(stored)
      if (newStatus !== 200) throw new Error(`replacement credential authentication failed with Worker RPC ${String(newStatus)}`)
      setWorkerAccount(newAccount)
      configSwitched = true
      appendEvidence({
        ...target, oldTokenId: oldRecord.id, newTokenId: issued.tokenId, tempAccount: newAccount,
        preRevoke: { oldRpcStatus: oldStatus, newRpcStatus: newStatus },
        newStoredInKeychain: true, workerConfigAccount: newAccount,
      })
    } catch (error: unknown) {
      let cleaned = true
      if (issued !== undefined) {
        try { if (!await authority.revoke(userId, issued.tokenId)) cleaned = false } catch { cleaned = false }
      }
      let temporaryAccountPresent = tempWritten
      if (!temporaryAccountPresent) {
        try { temporaryAccountPresent = keychainTryRead(newAccount) !== undefined } catch { cleaned = false }
      }
      if (temporaryAccountPresent) {
        try { keychainDelete(newAccount) } catch { cleaned = false }
      }
      if (configSwitched) {
        try { setWorkerAccount(oldAccount) } catch { cleaned = false }
      }
      const detail = redactWorkerPatText(error instanceof Error ? error.message : String(error))
      throw new Error(`prepare failed: ${detail}; automatic cleanup ${cleaned ? "succeeded" : "failed"}`)
    }
  } else if (phase === "revoke") {
    readWorkerConfig(newAccount)
    const oldToken = keychainRead(oldAccount)
    const newToken = keychainRead(newAccount)
    const [oldBefore, newBefore] = await authority.inspect(userId, [oldToken, newToken])
    if (!isActive(newBefore)) throw new Error("temporary replacement credential is not live; refusing revoke")
    if (!newBefore.scopes.includes("channel.work")) throw new Error("replacement PAT does not have channel.work scope")
    if (oldBefore !== undefined && oldBefore.id !== newBefore.id && !oldBefore.scopes.includes("channel.work")) throw new Error("old rotating PAT does not have channel.work scope")
    const beforeOld = await rpcStatus(oldToken)
    const beforeNew = await rpcStatus(newToken)
    if (beforeNew !== 200) throw new Error(`expected replacement credential active before revoke, got Worker RPC ${String(beforeNew)}`)
    const canonicalAlreadyPromoted = oldBefore !== undefined && oldBefore.id === newBefore.id
    let oldRevokedHere = false
    if (oldBefore !== undefined && oldBefore.id !== newBefore.id) {
      if (!isActive(oldBefore)) {
        // Retry/recovery after a prior revoke stopped before canonical promotion.
        if (beforeOld !== 401) throw new Error(`old PAT is marked revoked but its stored credential returned Worker RPC ${String(beforeOld)}`)
      } else {
        if (beforeOld !== 200) throw new Error(`expected old credential active before revoke, got Worker RPC ${String(beforeOld)}`)
        if (!await authority.revoke(userId, oldBefore.id)) throw new Error("revoke returned false")
        oldRevokedHere = true
      }
    } else if (!canonicalAlreadyPromoted) {
      throw new Error("rotation could not identify the old credential against canonical Keychain storage")
    }
    const [oldAfter, newAfter] = await authority.inspect(userId, [oldToken, newToken])
    const oldAcceptedAfter = isActive(oldAfter)
    const newAcceptedAfter = isActive(newAfter) && newAfter.id === newBefore.id
    const oldRpcAfter = await rpcStatus(oldToken)
    const newRpcAfter = await rpcStatus(newToken)
    // Promote the verified surviving credential to canonical storage before reporting any post-revoke verification failure.
    keychainWrite(oldAccount, newToken)
    if (keychainRead(oldAccount) !== newToken) throw new Error(`canonical Keychain account ${oldAccount} did not match the new credential`)
    keychainDelete(newAccount)
    setWorkerAccount(oldAccount)
    if (oldRevokedHere || canonicalAlreadyPromoted) {
      if (!canonicalAlreadyPromoted && (oldAcceptedAfter || oldRpcAfter !== 401)) {
        throw new Error(`rotation verification failed after canonical promotion: oldAccepted=${String(oldAcceptedAfter)} oldRpc=${String(oldRpcAfter)} newAccepted=${String(newAcceptedAfter)} newRpc=${String(newRpcAfter)}`)
      }
      if (canonicalAlreadyPromoted && (oldRpcAfter !== 200 || !newAcceptedAfter || newRpcAfter !== 200)) {
        throw new Error(`canonical promotion recovery verification failed: accepted=${String(oldAcceptedAfter)} rpc=${String(oldRpcAfter)} newAccepted=${String(newAcceptedAfter)} newRpc=${String(newRpcAfter)}`)
      }
      if (!canonicalAlreadyPromoted && (!newAcceptedAfter || newRpcAfter !== 200)) {
        throw new Error(`rotation verification failed after canonical promotion: oldAccepted=${String(oldAcceptedAfter)} oldRpc=${String(oldRpcAfter)} newAccepted=${String(newAcceptedAfter)} newRpc=${String(newRpcAfter)}`)
      }
    } else {
      // Old was already inactive when this retry began; require the surviving replacement to remain live.
      if (oldAcceptedAfter || oldRpcAfter !== 401 || !newAcceptedAfter || newRpcAfter !== 200) {
        throw new Error(`rotation recovery verification failed after canonical promotion: oldAccepted=${String(oldAcceptedAfter)} oldRpc=${String(oldRpcAfter)} newAccepted=${String(newAcceptedAfter)} newRpc=${String(newRpcAfter)}`)
      }
    }
    appendEvidence({
      ...target, oldTokenId: oldBefore?.id ?? null, newTokenId: newAfter?.id ?? newBefore.id,
      before: { oldRpcStatus: beforeOld, newRpcStatus: beforeNew },
      afterRevoke: { oldAccepted: oldAcceptedAfter, oldRpcStatus: oldRpcAfter, newAccepted: newAcceptedAfter, newRpcStatus: newRpcAfter },
      canonicalAccount: oldAccount, temporaryAccountDeleted: true, workerConfigAccount: oldAccount,
      recoveredFromAlreadyRevoked: !oldRevokedHere && !canonicalAlreadyPromoted,
      recoveredCanonicalAlreadyPromoted: canonicalAlreadyPromoted,
    })
  } else if (phase === "abort") {
    if (configAccount !== oldAccount && configAccount !== newAccount) throw new Error(`worker config must reference canonical or temporary rotation account, found ${String(configAccount)}`)
    const oldToken = keychainTryRead(oldAccount)
    if (oldToken === undefined) throw new Error("canonical Keychain credential is unavailable; cannot rollback safely")
    const oldRecord = (await authority.inspect(userId, [oldToken]))[0]
    if (!isActive(oldRecord) || !oldRecord.scopes.includes("channel.work")) {
      throw new Error("canonical credential is no longer live; rotation already committed or requires forward recovery, refusing abort")
    }
    const oldRpcBefore = await rpcStatus(oldToken)
    if (oldRpcBefore !== 200) throw new Error(`canonical credential must be usable before abort, got Worker RPC ${String(oldRpcBefore)}`)
    const newToken = keychainTryRead(newAccount)
    let revokedNew = false
    let newRecordId: string | null = null
    if (newToken !== undefined) {
      const newRecord = (await authority.inspect(userId, [newToken]))[0]
      if (newRecord !== undefined) {
        newRecordId = newRecord.id
        if (newRecord.id === oldRecord.id) throw new Error("canonical and temporary Keychain accounts unexpectedly contain the same live credential")
        if (isActive(newRecord)) {
          if (!newRecord.scopes.includes("channel.work")) throw new Error("temporary replacement PAT does not have channel.work scope")
          if (!await authority.revoke(userId, newRecord.id)) throw new Error("temporary credential revoke returned false")
          revokedNew = true
        }
      }
    }
    const newAfter = newToken === undefined ? undefined : (await authority.inspect(userId, [newToken]))[0]
    if (newAfter !== undefined && newAfter.id !== oldRecord.id) {
      if (isActive(newAfter)) throw new Error("temporary credential remained live after abort; refusing to remove Keychain or restore config")
      const newRpcAfter = await rpcStatus(newToken as string)
      if (newRpcAfter !== 401) throw new Error(`temporary credential was revoked but returned Worker RPC ${String(newRpcAfter)}`)
    }
    setWorkerAccount(oldAccount)
    if (keychainTryRead(newAccount) !== undefined) keychainDelete(newAccount)
    if (keychainTryRead(newAccount) !== undefined) throw new Error("temporary Keychain account still exists after abort cleanup")
    const oldRpcAfter = await rpcStatus(oldToken)
    if (oldRpcAfter !== 200) throw new Error(`canonical credential failed after abort, got Worker RPC ${String(oldRpcAfter)}`)
    appendEvidence({
      ...target, oldTokenId: oldRecord.id, newTokenId: newRecordId, revokedNew,
      canonicalAccount: oldAccount, temporaryAccountDeleted: true, workerConfigAccount: oldAccount,
      afterAbort: { oldRpcStatus: oldRpcAfter, canonicalAccepted: true },
      alreadyClean: newToken === undefined,
    })
  } else {
    const canonicalToken = keychainTryRead(oldAccount)
    const temporaryToken = keychainTryRead(newAccount)
    const [canonicalRecord, temporaryRecord] = await authority.inspect(userId, [canonicalToken ?? "", temporaryToken ?? ""])
    const safeRpc = async (token: string | undefined): Promise<number | undefined> => {
      if (token === undefined) return undefined
      try { return await rpcStatus(token) } catch { return undefined }
    }
    const canonicalRpcStatus = await safeRpc(canonicalToken)
    const temporaryRpcStatus = await safeRpc(temporaryToken)
    const describe = (token: string | undefined, record: TokenInfo | undefined, rpc: number | undefined) => ({
      present: token !== undefined,
      ...(record === undefined ? {} : { tokenId: record.id, live: isActive(record), scopeOk: record.scopes.includes("channel.work"), ...(record.revokedAt === undefined ? {} : { revokedAt: record.revokedAt }) }),
      ...(rpc === undefined ? {} : { rpcStatus: rpc }),
    })
    console.log(JSON.stringify({
      ...target, phase: "status", canonicalAccount: oldAccount, temporaryAccount: newAccount, configAccount,
      configMatchesCanonical: configAccount === oldAccount, configMatchesTemporary: configAccount === newAccount,
      canonical: describe(canonicalToken, canonicalRecord, canonicalRpcStatus),
      temporary: describe(temporaryToken, temporaryRecord, temporaryRpcStatus),
    }))
  }
} finally {
  local?.close()
  rotationLock?.release()
}
}

void main().catch((error: unknown) => {
  console.error(redactWorkerPatText(error instanceof Error ? error.message : String(error)))
  process.exitCode = 1
})
