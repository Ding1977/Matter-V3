/**
 * Batch Worker PAT rotation coordinator. Runs on the operator workstation;
 * every credential mutation executes inside the target Worker account's GUI
 * launchd context so macOS Keychain remains the only secret store. The
 * non-secret manifest lists targets, binaries and MATTER_ROTATE_* configuration.
 * Each enqueued/probed one-shot LaunchAgent's stdout is parsed and deleted.
 */
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { executeWorkerPatBatch, isWorkerPatBatchSuccessful, summarizeWorkerPatBatch, type BatchPhase, type WorkerHealthController, type WorkerRestartObservation, type WorkerRotationAction, type WorkerRotationAgent, type WorkerRotationAgentResult, type WorkerRotationTarget, type WorkerTaskObservation } from "./worker-pat-batch.ts"
import { redactWorkerPatText } from "./worker-pat-redact.ts"

const envValue = (name: string): string | undefined => {
  const value = process.env[name]?.trim()
  return value === undefined || value === "" ? undefined : value
}
const requiredEnv = (name: string): string => {
  const value = envValue(name)
  if (value === undefined) throw new Error(`missing required env ${name}`)
  return value
}
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

interface ManifestTarget extends WorkerRotationTarget {
  readonly uid: number
  readonly binary: string
  readonly script: string
  readonly env: Readonly<Record<string, string>>
  readonly workerLabel: string
  readonly execution: { readonly mode: "local" } | { readonly mode: "ssh"; readonly host: string }
}
interface Manifest {
  readonly version: 1
  readonly batchId: string
  readonly targets: readonly ManifestTarget[]
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function loadManifest(path: string): Manifest {
  const raw = JSON.parse(readFileSync(path, "utf8"))
  if (!plainRecord(raw) || raw.version !== 1) throw new Error("rotation batch manifest version must be 1")
  if (typeof raw.batchId !== "string" || !/^[A-Za-z0-9._-]{1,56}$/.test(raw.batchId)) throw new Error("rotation batch manifest requires a safe batchId")
  if (!Array.isArray(raw.targets) || raw.targets.length === 0 || raw.targets.length > 32) throw new Error("rotation batch manifest requires 1..32 targets")
  for (const key of Object.keys(raw)) if (!["version", "batchId", "targets"].includes(key)) throw new Error(`unknown manifest field ${key}`)
  const targets: ManifestTarget[] = []
  const ids = new Set<string>()
  for (const candidate of raw.targets) {
    if (!plainRecord(candidate)) throw new Error("rotation target must be an object")
    const { id, userId, workerId, runtimeKind, uid, binary, script, env, workerLabel, execution } = candidate
    if (typeof id !== "string" || !/^[A-Za-z0-9._-]{1,40}$/.test(id) || ids.has(id)) throw new Error("rotation target requires unique safe id")
    ids.add(id)
    if (typeof userId !== "string" || !/^USR-[A-Za-z0-9-]+$/.test(userId)) throw new Error(`target ${id} requires USER id`)
    if (workerId !== undefined && (typeof workerId !== "string" || !/^[A-Za-z0-9._-]+$/.test(workerId))) throw new Error(`target ${id} workerId is invalid`)
    if (runtimeKind !== undefined && runtimeKind !== "dsh" && runtimeKind !== "opencode") throw new Error(`target ${id} runtimeKind must be dsh or opencode`)
    if (!Number.isSafeInteger(uid) || (uid as number) < 1) throw new Error(`target ${id} requires numeric uid`)
    if (typeof binary !== "string" || !binary.startsWith("/") || /\0|\n/.test(binary)) throw new Error(`target ${id} binary must be an absolute path`)
    if (typeof script !== "string" || !script.startsWith("/") || /\0|\n/.test(script)) throw new Error(`target ${id} script must be an absolute path`)
    if (typeof workerLabel !== "string" || !/^[A-Za-z0-9._-]+$/.test(workerLabel)) throw new Error(`target ${id} workerLabel is invalid`)
    if (!plainRecord(execution)) throw new Error(`target ${id} execution is missing`)
    let normalizedExecution: ManifestTarget["execution"]
    if (execution.mode === "local") normalizedExecution = { mode: "local" }
    else if (execution.mode === "ssh" && typeof execution.host === "string" && /^[A-Za-z0-9._@-]+$/.test(execution.host)) normalizedExecution = { mode: "ssh", host: execution.host }
    else throw new Error(`target ${id} execution must be local or ssh with a safe host`)
    if (!plainRecord(env)) throw new Error(`target ${id} requires env object`)
    const normalizedEnv: Record<string, string> = {}
    for (const [key, value] of Object.entries(env)) {
      const rotateKey = /^MATTER_ROTATE_[A-Z0-9_]+$/.test(key)
      if ((!rotateKey && key !== "HOME" && key !== "PATH") || (rotateKey && (/TOKEN|SECRET|PASSWORD|PASSWD/.test(key) || key === "MATTER_ROTATE_COMMAND" || key === "MATTER_ROTATE_PHASE"))) throw new Error(`target ${id} env key ${key} is not allowed in non-secret manifest`)
      if (typeof value !== "string" || value.length > 2_000 || /\0|\n/.test(value)) throw new Error(`target ${id} env ${key} must be a bounded string`)
      if (/\bBearer\s|whsec_|^PAT-\d+$/.test(value)) throw new Error(`target ${id} env ${key} appears to contain credential material`)
      normalizedEnv[key] = value
    }
    if (normalizedEnv["MATTER_ROTATE_USER_ID"] !== userId) throw new Error(`target ${id} env MATTER_ROTATE_USER_ID must equal userId`)
    if (normalizedEnv["MATTER_ROTATE_OLD_ACCOUNT"] === undefined || normalizedEnv["MATTER_ROTATE_NEW_ACCOUNT"] === undefined || normalizedEnv["MATTER_ROTATE_WORKER_CONFIG"] === undefined) throw new Error(`target ${id} env requires old/new account and worker config`)
    targets.push({ id, userId, ...(typeof workerId === "string" ? { workerId } : {}), ...(typeof runtimeKind === "string" ? { runtimeKind } : {}), uid: uid as number, binary, script, env: normalizedEnv, workerLabel, execution: normalizedExecution })
  }
  return { version: 1, batchId: raw.batchId, targets }
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`
const xmlEscape = (value: string): string => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;")

class GuiLaunchdRotator implements WorkerRotationAgent {
  private readonly timeoutMs: number
  constructor(timeoutMs: number) { this.timeoutMs = timeoutMs }

  private exec(target: ManifestTarget, command: string): string {
    const options = { encoding: "utf8" as const, stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"], timeout: 20_000, maxBuffer: 1024 * 1024 }
    if (target.execution.mode === "local") return execFileSync("/bin/sh", ["-c", command], options)
    return execFileSync("/usr/bin/ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", target.execution.host, command], options)
  }

  private tryExec(target: ManifestTarget, command: string): string | undefined {
    try { return this.exec(target, command) } catch { return undefined }
  }

  private plist(label: string, target: ManifestTarget, environment: Readonly<Record<string, string>>, out: string, err: string): string {
    const keys = Object.keys(environment).sort()
    return [
      "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
      "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">",
      "<plist version=\"1.0\"><dict>",
      "  <key>Label</key>", `  <string>${xmlEscape(label)}</string>`,
      "  <key>ProgramArguments</key>", "  <array>", `    <string>${xmlEscape(target.binary)}</string>`, `    <string>${xmlEscape(target.script)}</string>`, "  </array>",
      "  <key>EnvironmentVariables</key>", "  <dict>",
      ...keys.flatMap(key => [`    <key>${xmlEscape(key)}</key>`, `    <string>${xmlEscape(environment[key]!)}</string>`]),
      "  </dict>",
      "  <key>RunAtLoad</key><true/>", "  <key>KeepAlive</key><false/>",
      "  <key>StandardOutPath</key>", `  <string>${xmlEscape(out)}</string>`,
      "  <key>StandardErrorPath</key>", `  <string>${xmlEscape(err)}</string>`,
      "</dict></plist>", "",
    ].join("\n")
  }

  async run(target: WorkerRotationTarget, action: WorkerRotationAction): Promise<WorkerRotationAgentResult> {
    const item = target as ManifestTarget
    const token = randomBytes(9).toString("hex")
    const label = `local.matter.ac.rotate.${token}`
    const localPlist = join(tmpdir(), `matter-rotate-${token}.plist`)
    const remotePlist = `/tmp/matter-rotate-${token}.plist`
    const remoteOut = `/tmp/matter-rotate-${token}.out`
    const remoteErr = `/tmp/matter-rotate-${token}.err`
    const plistPath = item.execution.mode === "local" ? localPlist : remotePlist
    const outPath = remoteOut
    const errPath = remoteErr
    const environment: Record<string, string> = { ...item.env, MATTER_ROTATE_PHASE: action }
    const uid = item.uid
    let bootstrapped = false
    try {
      const contents = this.plist(label, item, environment, outPath, errPath)
      rmSync(remoteOut, { force: true }); rmSync(remoteErr, { force: true }); rmSync(localPlist, { force: true })
      writeFileSync(localPlist, contents, { mode: 0o600 }); chmodSync(localPlist, 0o600)
      if (item.execution.mode === "ssh") {
        execFileSync("/usr/bin/scp", ["-q", localPlist, `${item.execution.host}:${remotePlist}`], { stdio: ["ignore", "pipe", "pipe"], timeout: 20_000 })
      }
      this.exec(item, `/bin/launchctl bootstrap ${shellQuote(`gui/${String(uid)}`)} ${shellQuote(plistPath)}`)
      bootstrapped = true
      const deadline = Date.now() + this.timeoutMs
      let exitCode: number | undefined
      let last: string | undefined
      while (Date.now() < deadline) {
        await sleep(100)
        const printed = this.tryExec(item, `/bin/launchctl print ${shellQuote(`gui/${String(uid)}/${label}`)} 2>/dev/null`)
        if (printed === undefined) continue
        last = printed
        const state = /^\s*state = (.+)$/m.exec(printed)?.[1]?.trim()
        const exit = /^\s*last exit code = (\d+)/m.exec(printed)?.[1]
        if (state !== undefined && state !== "running" && exit !== undefined) { exitCode = Number(exit); break }
      }
      if (exitCode === undefined) return { ok: false, error: `worker action ${action} timed out after ${String(this.timeoutMs)}ms${last === undefined ? "" : "; launchd job did not report exit"}` }
      this.tryExec(item, `/bin/launchctl bootout ${shellQuote(`gui/${String(uid)}/${label}`)} 2>/dev/null`)
      bootstrapped = false
      const stdout = this.tryExec(item, `/bin/cat ${shellQuote(outPath)}`) ?? ""
      const stderr = this.tryExec(item, `/bin/cat ${shellQuote(errPath)}`) ?? ""
      const lines = stdout.split("\n").map(line => line.trim()).filter(Boolean)
      let parsed: Record<string, unknown> | undefined
      for (let index = lines.length - 1; index >= 0 && parsed === undefined; index -= 1) {
        try {
          const value = JSON.parse(lines[index]!)
          if (plainRecord(value)) parsed = value
        } catch (_error) { /* non-JSON console lines are ignored */ }
      }
      if (exitCode !== 0 || parsed === undefined) {
        const detail = redactWorkerPatText(stderr.trim())
        return { ok: false, exitCode, error: `worker action ${action} exited ${String(exitCode)}${detail === "" ? "" : `: ${detail.slice(-400)}`}` }
      }
      return { ok: true, exitCode, data: parsed }
    } catch (error: unknown) {
      return { ok: false, error: redactWorkerPatText(`worker action ${action} launcher failed: ${error instanceof Error ? error.message : String(error)}`) }
    } finally {
      if (bootstrapped) this.tryExec(item, `/bin/launchctl bootout ${shellQuote(`gui/${String(uid)}/${label}`)} 2>/dev/null`)
      if (item.execution.mode === "ssh") this.tryExec(item, `/bin/rm -f -- ${shellQuote(remotePlist)} ${shellQuote(remoteOut)} ${shellQuote(remoteErr)}`)
      else { rmSync(remoteOut, { force: true }); rmSync(remoteErr, { force: true }) }
      rmSync(localPlist, { force: true })
    }
  }
}

/** Reads the owner PAT into process memory only; never logs or serializes it. */
function readOwnerPat(): string {
  const service = envValue("MATTER_BATCH_OWNER_SERVICE") ?? "matter-agent-channel"
  const account = envValue("MATTER_BATCH_OWNER_ACCOUNT") ?? "owner-dsh"
  const keychain = envValue("MATTER_BATCH_OWNER_KEYCHAIN") ?? join(homedir(), "Library/Keychains/login.keychain-db")
  const token = execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w", keychain], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  if (token === "") throw new Error("owner Keychain credential is empty")
  return token
}

class NativeWorkerHealth implements WorkerHealthController {
  private readonly baseUrl: string
  private readonly channelId: string
  private readonly ownerToken: string
  private readonly timeoutMs: number
  constructor(ownerToken: string) {
    this.ownerToken = ownerToken
    this.baseUrl = (envValue("MATTER_BATCH_BASE_URL") ?? "https://dylanmac-mini.tailcfb8d6.ts.net").replace(/\/+$/, "")
    this.channelId = envValue("MATTER_BATCH_CHANNEL_ID") ?? "CHN-1"
    this.timeoutMs = Number(envValue("MATTER_BATCH_TASK_TIMEOUT_MS") ?? "120000")
  }

  private host(target: ManifestTarget, command: string): string {
    const options = { encoding: "utf8" as const, stdio: ["ignore", "pipe", "pipe"] as ["ignore", "pipe", "pipe"], timeout: 15_000 }
    if (target.execution.mode === "local") return execFileSync("/bin/sh", ["-c", command], options)
    return execFileSync("/usr/bin/ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", target.execution.host, command], options)
  }

  private workerPid(target: ManifestTarget): { readonly pid?: string; readonly runs?: number } {
    const printed = this.host(target, `/bin/launchctl print ${shellQuote(`gui/${String(target.uid)}/${target.workerLabel}`)}`)
    const pid = /^\s*pid = (\d+)/m.exec(printed)?.[1]
    const runs = /^\s*runs = (\d+)/m.exec(printed)?.[1]
    return { ...(pid === undefined ? {} : { pid }), ...(runs === undefined ? {} : { runs: Number(runs) }) }
  }

  async restartWorker(target: WorkerRotationTarget): Promise<WorkerRestartObservation> {
    const item = target as ManifestTarget
    try {
      const before = this.workerPid(item)
      this.host(item, `/bin/launchctl kickstart -k ${shellQuote(`gui/${String(item.uid)}/${item.workerLabel}`)}`)
      const deadline = Date.now() + 8_000
      while (Date.now() < deadline) {
        await sleep(150)
        try {
          const after = this.workerPid(item)
          if (after.pid !== undefined && after.pid !== before.pid && (after.runs === undefined || before.runs === undefined || after.runs > before.runs)) {
            return { ok: true, ...(before.pid === undefined ? {} : { pidBefore: before.pid }), pidAfter: after.pid }
          }
        } catch (_error) { /* launchd briefly unloads/restarts the Worker; retry until its new pid is visible */ }
      }
      return { ok: false, ...(before.pid === undefined ? {} : { pidBefore: before.pid }), error: "Worker pid did not change after kickstart" }
    } catch (error: unknown) {
      return { ok: false, error: redactWorkerPatText(`Worker restart failed: ${error instanceof Error ? error.message : String(error)}`) }
    }
  }

  private async ownerTool(action: string, args: Record<string, unknown>): Promise<any> {
    const response = await fetch(`${this.baseUrl}/mcp`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.ownerToken}` }, signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "matter_channel", arguments: { action, ...args } } }),
    })
    const payload = await response.json() as any
    const text = payload?.result?.content?.[0]?.text
    if (!response.ok || payload?.error !== undefined || payload?.result?.isError === true || typeof text !== "string") throw new Error(`owner ${action} failed HTTP ${String(response.status)}`)
    return JSON.parse(text)
  }

  private async readState(): Promise<any> {
    const response = await fetch(`${this.baseUrl}/api/v1/agent-channels/${encodeURIComponent(this.channelId)}`, { headers: { authorization: `Bearer ${this.ownerToken}` }, signal: AbortSignal.timeout(10_000) })
    const payload = await response.json() as any
    if (!response.ok || payload.ok !== true) throw new Error(`channel read failed HTTP ${String(response.status)}`)
    return payload.result
  }

  private async resultBody(messageId: string): Promise<string | undefined> {
    let since = 0
    for (let page = 0; page < 30; page += 1) {
      const response = await fetch(`${this.baseUrl}/api/v1/agent-channels/${encodeURIComponent(this.channelId)}/messages?since=${String(since)}&limit=100`, { headers: { authorization: `Bearer ${this.ownerToken}` }, signal: AbortSignal.timeout(10_000) })
      const payload = await response.json() as any
      if (!response.ok || payload.ok !== true) throw new Error(`message read failed HTTP ${String(response.status)}`)
      const messages = payload.result.messages as { readonly id: string; readonly seq: number; readonly kind: string; readonly bodyMd: string }[]
      const match = messages.find(item => item.id === messageId)
      if (match !== undefined) return match.kind === "result" ? match.bodyMd : undefined
      const next = Number(payload.result.nextSeq)
      if (messages.length === 0 || !Number.isFinite(next) || next <= since) return undefined
      since = next
    }
    return undefined
  }

  async verifyRealTask(target: WorkerRotationTarget, input: { readonly marker: string; readonly stage: "prepared" | "canonical"; readonly batchId: string }): Promise<WorkerTaskObservation> {
    const requestId = `worker-pat-batch-${input.batchId}-${input.marker}`
    const bodyMd = `Reply with exactly this verification marker and nothing else: ${input.marker}\nDo not call tools and do not modify any files.`
    try {
      // The existing request action accepts target member id directly; no worker credential is handled here.
      const created = await this.ownerTool("request", { requestId, channelId: this.channelId, assigneeId: target.userId, bodyMd }) as { readonly handoff: { readonly id: string } }
      const handoffId = created.handoff.id
      const deadline = Date.now() + this.timeoutMs
      let lastError: string | undefined
      while (Date.now() < deadline) {
        await sleep(250)
        try {
          const detail = await this.readState()
          const handoff = (detail.handoffs as readonly { readonly id: string; readonly status: string; readonly attemptCount: number; readonly resultMessageId?: string; readonly errorCode?: string; readonly assigneeId?: string }[]).find(item => item.id === handoffId)
          if (handoff === undefined) continue
          if (handoff.status === "completed" && handoff.resultMessageId !== undefined && handoff.attemptCount >= 1) {
            const body = await this.resultBody(handoff.resultMessageId)
            if (body !== undefined && body.includes(input.marker)) {
              return { ok: true, handoffId, resultMessageId: handoff.resultMessageId, attemptCount: handoff.attemptCount }
            }
            return { ok: false, handoffId, resultMessageId: handoff.resultMessageId, attemptCount: handoff.attemptCount, error: "completed result did not contain the verification marker" }
          }
          if (handoff.status === "failed" || handoff.status === "dead" || handoff.status === "canceled") {
            return { ok: false, handoffId, attemptCount: handoff.attemptCount, error: `Worker task ended ${handoff.status}${handoff.errorCode === undefined ? "" : ` (${handoff.errorCode})`}` }
          }
        } catch (error: unknown) { lastError = redactWorkerPatText(error instanceof Error ? error.message : String(error)) }
      }
      return { ok: false, handoffId, error: `Worker real-task verification timed out${lastError === undefined ? "" : `: ${lastError}`}` }
    } catch (error: unknown) {
      return { ok: false, error: `Worker task request failed: ${redactWorkerPatText(error instanceof Error ? error.message : String(error))}` }
    }
  }
}

async function main(): Promise<void> {
  const phaseRaw = process.argv[2] ?? envValue("MATTER_BATCH_PHASE")
  if (phaseRaw !== "prepare" && phaseRaw !== "commit" && phaseRaw !== "rollback" && phaseRaw !== "status") throw new Error("usage: rotate-worker-pat-batch <prepare|commit|rollback|status> <manifest>")
  const phase: BatchPhase = phaseRaw
  const manifestPath = process.argv[3] ?? requiredEnv("MATTER_BATCH_MANIFEST")
  const manifest = loadManifest(manifestPath)
  const actionTimeout = Number(envValue("MATTER_BATCH_ACTION_TIMEOUT_MS") ?? "45000")
  if (!Number.isSafeInteger(actionTimeout) || actionTimeout < 1_000) throw new Error("MATTER_BATCH_ACTION_TIMEOUT_MS must be a positive integer >= 1000")
  const needsHealth = phase !== "status"
  const ownerToken = needsHealth ? readOwnerPat() : ""
  const report = await executeWorkerPatBatch(phase, {
    batchId: manifest.batchId, targets: manifest.targets,
    agent: new GuiLaunchdRotator(actionTimeout), health: new NativeWorkerHealth(ownerToken),
  })
  const reportPath = envValue("MATTER_BATCH_REPORT_FILE") ?? join(homedir(), "Library/Application Support/matter-agent-channel/logs", `worker-pat-rotation-batch-${manifest.batchId}-${phase}.json`)
  mkdirSync(dirname(reportPath), { recursive: true })
  writeFileSync(`${reportPath}.tmp`, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 }); chmodSync(`${reportPath}.tmp`, 0o600); renameSync(`${reportPath}.tmp`, reportPath)
  if (!existsSync(reportPath)) throw new Error("rotation batch report was not written")
  const summary = summarizeWorkerPatBatch(report)
  console.log(JSON.stringify({ ...summary, reportPath }))
  const successful = isWorkerPatBatchSuccessful(phase, report.outcome)
  if (!successful) process.exitCode = 1
}

main().catch((error: unknown) => {
  console.error(JSON.stringify({ ok: false, error: redactWorkerPatText(error instanceof Error ? error.message : String(error)) }))
  process.exitCode = 1
})
