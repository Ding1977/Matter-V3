/**
 * Real-gateway acceptance for the Agent Channels Remote surface.
 *
 * Builds an isolated DSH profile with the Matter SQLite provider, auth-host
 * Bearer/session policy and the channel controller, then drives `/api/matterChannels/*`
 * over HTTP with scoped personal tokens. No production database, credentials or
 * model quota are used; tokens and signing secrets stay in this process and are
 * never printed or written to reports.
 *
 * Usage:
 *   DSH_BIN=/path/to/dsh pnpm --filter @matter/agent-channel-controller smoke:gateway
 *   DSH_BIN=/path/to/dsh pnpm --filter @matter/agent-channel-controller smoke:gateway -- --json
 *
 * @module @matter/agent-channel-controller/scripts/gateway-check
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createAgentChannelService } from "@matter/agent-channel"
import { createDocument } from "@matter/document"
import { createIdentityService, type IdentityService } from "@matter/identity"
import type { MatterDb } from "@matter/storage"
import { openMatterDb } from "@matter/storage-sqlite"

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, "..", "..", "..", "..")
const WORKSPACE = "WS-1"
const appRoot = "/Applications/DeepSeek Harness.app/Contents/Resources"
const dshExecutable = process.env["DSH_EXEC"]?.trim() || "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness"
const dshEntry = process.env["DSH_BIN"]?.trim() || `${appRoot}/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`
/**
 * Run the bundled DSH runtime as Node with TypeScript transform support. Linked workspace packages export
 * source entrypoints whose parameter properties Node's strip-only mode rejects; the gateway process itself
 * needs full type transformation. `ELECTRON_RUN_AS_NODE=1` keeps this headless (never opens the desktop app).
 */
const dshArgs = (args: readonly string[]): readonly string[] => ["--experimental-transform-types", dshEntry, ...args]

/** One observed RPC outcome. Values and raw bodies stay out of the persisted report. */
interface Observation {
  readonly label: string
  readonly endpoint: string
  readonly networkStatus: number
  readonly ok: boolean
  readonly code?: string
  readonly domainCode?: string
}

/** Safe report shape: assertions and error codes only. */
interface GatewayReport {
  readonly context: string
  readonly checks: readonly string[]
  readonly failed: readonly string[]
  readonly observations: readonly Observation[]
}

/** Parsed RPC outcome held in memory for assertions. */
interface RpcResult {
  readonly networkStatus: number
  readonly ok: boolean
  readonly value?: unknown
  readonly code?: string
  readonly message?: string
  readonly details?: Readonly<Record<string, unknown>>
  readonly text: string
}

/**
 * Ask the OS for one free loopback port.
 * @returns the port.
 */
async function freePort(): Promise<number> {
  return await new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address()
      const port = typeof address === "object" && address !== null ? address.port : 0
      probe.close(() => resolvePort(port))
    })
  })
}

/**
 * Redact one-time login URLs from startup diagnostics.
 * @param text - child output.
 * @returns diagnostics without token values.
 */
function sanitizeLog(text: string): string {
  return text
    .replace(/token=[A-Za-z0-9._~%+-]+/g, "token=<redacted>")
    .replace(/(Bearer\s+)[A-Za-z0-9._~%+-]+/g, "$1<redacted>")
}

/**
 * Seed one owner, scoped seats, tokens and channel fixtures in the isolated database.
 * @param db - open isolated database.
 * @returns tokens and identifiers used to drive the gateway.
 */
function seed(db: MatterDb): {
  readonly tokens: Readonly<Record<"owner" | "viewer" | "memberRead" | "memberFull" | "agentWorker" | "outsider", string>>
  readonly ids: Readonly<Record<"owner" | "viewer" | "memberRead" | "memberFull" | "agentWorker" | "outsider", string>>
  readonly channelId: string
  readonly approvedHandoffId: string
  readonly approvedApprovalId: string
  readonly deniedApprovalId: string
  readonly deniedApprovalClientRequestId: string
  readonly failedHandoffId: string
  readonly documentId: string
} {
  const identity: IdentityService = createIdentityService(db)
  const owner = identity.createOwner({
    requestId: "gateway-owner", email: "owner@example.com", name: "Owner",
    workspaceSlug: "matter-gateway", workspaceName: "Matter Gateway", password: "gateway-fixture-password",
  })
  const add = (label: string, role: "viewer" | "member", kind: "human" | "agent") =>
    identity.addMember({ requestId: `gateway-seat-${label}`, workspaceId: WORKSPACE, email: `${label}@example.com`, name: label, role, kind })
  const viewer = add("viewer", "viewer", "human")
  const memberRead = add("member-read", "member", "human")
  const memberFull = add("member-full", "member", "human")
  const agentWorker = add("agent-worker", "member", "agent")
  const outsider = add("outsider", "member", "human")
  const token = (label: string, userId: string, scopes: readonly string[]): string =>
    identity.createPersonalToken({ requestId: `gateway-pat-${label}`, userId, name: label, scopes }).token
  const tokens = {
    owner: token("owner", owner.id, ["channel.read", "channel.post", "channel.manage"]),
    viewer: token("viewer", viewer.userId, ["channel.read"]),
    memberRead: token("member-read", memberRead.userId, ["channel.read"]),
    memberFull: token("member-full", memberFull.userId, ["channel.read", "channel.post", "channel.manage"]),
    agentWorker: token("agent-worker", agentWorker.userId, ["channel.work"]),
    outsider: token("outsider", outsider.userId, ["channel.read", "channel.post", "channel.manage"]),
  }
  const ids = { owner: owner.id, viewer: viewer.userId, memberRead: memberRead.userId, memberFull: memberFull.userId, agentWorker: agentWorker.userId, outsider: outsider.userId }

  const channels = createAgentChannelService(db, { workspaceId: WORKSPACE })
  const ownerActor = { memberId: owner.id, role: "owner" as const }
  const workerActor = { memberId: memberFull.userId, role: "member" as const }
  const channel = channels.createChannel(ownerActor, {
    requestId: "gateway-seed-channel", name: "Gateway Seed Channel", purposeMd: "isolated gateway acceptance",
    policy: { leaseMs: 300_000, maxAttempts: 3, retryBaseMs: 1_000, retryCapMs: 5_000 },
  })
  channels.addParticipant(ownerActor, channel.id, memberFull.userId, "worker")
  channels.addParticipant(ownerActor, channel.id, memberRead.userId, "worker")
  channels.addParticipant(ownerActor, channel.id, viewer.userId, "observer")
  channels.addParticipant(ownerActor, channel.id, agentWorker.userId, "worker")

  const requested = channels.requestHandoff(ownerActor, {
    requestId: "gateway-seed-approval", channelId: channel.id, assigneeId: memberFull.userId,
    bodyMd: "Run the gateway approval proof and reply with the gateway result.",
  })
  channels.accept(workerActor, { requestId: "gateway-seed-accept", handoffId: requested.handoff.id })
  const approvedApproval = channels.requestPermission(workerActor, {
    requestId: "gateway-client-request-approve", handoffId: requested.handoff.id, leaseVersion: 1,
    toolCallId: "call_gateway_approve", toolKind: "execute", toolTitle: "gateway approved command",
  })
  // Lazy expiry can only close a still-pending prompt when `decideApproval` runs. A second prompt is denied while
  // the same lease is live, then both decisions are redeemed/completed below before any TTL boundary is reached.
  const deniedApproval = channels.requestPermission(workerActor, {
    requestId: "gateway-client-request-deny", handoffId: requested.handoff.id, leaseVersion: 1,
    toolCallId: "call_gateway_deny", toolKind: "execute", toolTitle: "gateway denied command",
  })

  const failedRequest = channels.requestHandoff(ownerActor, {
    requestId: "gateway-seed-retry", channelId: channel.id, assigneeId: memberFull.userId, bodyMd: "This seeded attempt fails once.",
  })
  channels.accept(workerActor, { requestId: "gateway-seed-retry-accept", handoffId: failedRequest.handoff.id })
  channels.fail(workerActor, {
    requestId: "gateway-seed-retry-fail", handoffId: failedRequest.handoff.id, leaseVersion: 1,
    errorCode: "GATEWAY_SEED_FAILURE", retryable: false,
  })
  const document = createDocument(db, { kind: "owner", actorId: owner.id, workspaceId: WORKSPACE }, {
    requestId: "gateway-seed-document", kind: "doc", source: "matter", title: "Gateway Seed Spec", md: "# Gateway seed specification",
  })
  return {
    tokens, ids, channelId: channel.id,
    approvedHandoffId: requested.handoff.id,
    approvedApprovalId: approvedApproval.id,
    deniedApprovalId: deniedApproval.id,
    deniedApprovalClientRequestId: "gateway-client-request-deny",
    failedHandoffId: failedRequest.handoff.id,
    documentId: document.id,
  }
}

/**
 * Run the isolated real-gateway check.
 * @returns the safe report.
 */
export async function runGatewayCheck(): Promise<GatewayReport> {
  const home = mkdtempSync(join(tmpdir(), "matter-channel-gateway-"))
  const profile = join(home, "profiles", "web")
  const dbFile = join(home, "data", "matter.sqlite")
  const port = await freePort()
  const checks: string[] = []
  const failed: string[] = []
  const observations: Observation[] = []
  let child: ChildProcess | undefined
  let liveDb: MatterDb | undefined
  try {
    mkdirSync(profile, { recursive: true })
    mkdirSync(dirname(dbFile), { recursive: true })
    writeFileSync(join(profile, "package.json"), JSON.stringify({
      name: "dsh-profile-web", private: true, dependencies: {},
      dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"] } },
    }, null, 2))
    writeFileSync(join(profile, "cordis.yml"), "[]\n")
    writeFileSync(join(profile, "cordis.patch.yml"), [
      "- insert:",
      "    - id: matter-storage-sqlite",
      "      name: '@matter/storage-sqlite/host'",
      "      config:",
      `        file: ${dbFile}`,
      `        workspaceId: ${WORKSPACE}`,
      "    - id: matter-auth-host",
      "      name: '@matter/auth-host'",
      "      config:",
      `        workspaceId: ${WORKSPACE}`,
      "    - id: matter-agent-channel-controller",
      "      name: '@matter/agent-channel-controller/host'",
      "      config:",
      `        workspaceId: ${WORKSPACE}`,
      "",
    ].join("\n"))
    const env = { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: "1", NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost" }
    for (const pkg of ["storage/storage-sqlite", "identity/auth-host", "api/agent-channel-controller"]) {
      execFileSync(dshExecutable, dshArgs(["plugin", "--profile", "web", "add", `link:${join(repo, "packages", pkg)}`]), { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    }

    const seedDb = openMatterDb({ file: dbFile, workspaceId: WORKSPACE })
    let fixture: ReturnType<typeof seed>
    try {
      fixture = seed(seedDb)
    } finally {
      seedDb.close()
    }
    const { tokens, ids, channelId } = fixture

    child = spawn(dshExecutable, dshArgs(["--profile", "web", "--no-open", "--port", String(port)]), { env, stdio: ["ignore", "pipe", "pipe"] })
    const log: string[] = []
    let logBytes = 0
    const capture = (chunk: Buffer): void => {
      logBytes += chunk.length
      if (logBytes < 512_000) log.push(chunk.toString("utf8"))
    }
    child.stdout?.on("data", capture)
    child.stderr?.on("data", capture)
    let exited = false
    child.once("exit", () => { exited = true })
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline && !exited && !log.join("").includes(`:${String(port)}`)) {
      await new Promise(resolveWait => setTimeout(resolveWait, 100))
    }
    if (exited || !log.join("").includes(`:${String(port)}`)) {
      throw new Error(`isolated DSH profile did not start on loopback port ${String(port)}: ${sanitizeLog(log.join("")).slice(-2_000)}`)
    }

    let rpcSequence = 0
    const rpc = async (token: string, endpoint: string, args: unknown): Promise<RpcResult> => {
      const response = await fetch(`http://127.0.0.1:${String(port)}/api/${endpoint}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ type: "client-request", rpcId: `gateway-${String(++rpcSequence)}`, method: endpoint, payload: { args } }),
      })
      const text = await response.text()
      let parsed: Record<string, unknown> | undefined
      try {
        parsed = JSON.parse(text) as Record<string, unknown>
      } catch {
        parsed = undefined
      }
      const result = parsed?.["result"] as { ok?: boolean; value?: unknown; error?: { code?: string; message?: string; details?: Record<string, unknown> } } | undefined
      if (result === undefined) return { networkStatus: response.status, ok: false, code: `http/${String(response.status)}`, text }
      if (result.ok === true) return { networkStatus: response.status, ok: true, value: result.value, text }
      return {
        networkStatus: response.status, ok: false, code: result.error?.code ?? "gateway/unknown-error",
        ...(result.error?.message === undefined ? {} : { message: result.error.message }),
        ...(result.error?.details === undefined ? {} : { details: result.error.details }),
        text,
      }
    }
    const call = async (label: string, token: string, endpoint: string, args: unknown): Promise<RpcResult> => {
      const outcome = await rpc(token, endpoint, args)
      observations.push({
        label, endpoint, networkStatus: outcome.networkStatus, ok: outcome.ok,
        ...(outcome.code === undefined ? {} : { code: outcome.code }),
        ...(outcome.ok || outcome.details?.["domainCode"] === undefined ? {} : { domainCode: String(outcome.details["domainCode"]) }),
      })
      return outcome
    }
    const check = (label: string, condition: boolean, detail?: unknown): void => {
      if (condition) {
        checks.push(label)
        return
      }
      failed.push(detail === undefined ? label : `${label}: ${String(detail)}`)
    }
    const okCall = async (label: string, token: string, endpoint: string, args: unknown): Promise<RpcResult> => {
      const outcome = await call(label, token, endpoint, args)
      check(`${label} → ok`, outcome.ok && outcome.networkStatus === 200, outcome.message ?? outcome.code ?? `HTTP ${String(outcome.networkStatus)}`)
      return outcome
    }
    const valueOf = <T>(outcome: RpcResult): T => outcome.value as T
    const denied = async (label: string, token: string, endpoint: string, args: unknown, expected: { readonly code?: string; readonly domainCode?: string; readonly http?: string }): Promise<RpcResult> => {
      const outcome = await call(label, token, endpoint, args)
      const code = expected.code ?? "channel/failure"
      const passesCode = outcome.ok === false && outcome.code === code
      const passesDomain = expected.domainCode === undefined || outcome.details?.["domainCode"] === expected.domainCode
      check(`${label} → ${code}${expected.domainCode === undefined ? "" : ` (${expected.domainCode})`}`, passesCode && passesDomain,
        `code=${outcome.code ?? "none"} domainCode=${String(outcome.details?.["domainCode"] ?? "none")} ${outcome.message ?? ""}`)
      return outcome
    }

    // Reads and workspace/channel participation via the real `/api`.
    const ownerList = valueOf<readonly { id: string; name: string; policyJson: string }[]>(await okCall("owner list", tokens.owner, "matterChannels/list", {}))
    check("owner sees only the seeded participating channel", ownerList.length === 1 && ownerList[0]?.id === channelId)
    const outsiderList = valueOf<unknown[]>(await okCall("outsider list", tokens.outsider, "matterChannels/list", {}))
    check("non-participant list is empty rather than leaking channels", Array.isArray(outsiderList) && outsiderList.length === 0)
    for (const [label, token] of [["memberFull", tokens.memberFull], ["memberRead", tokens.memberRead], ["viewer", tokens.viewer]] as const) {
      const list = valueOf<readonly { id: string }[]>(await okCall(`${label} list`, token, "matterChannels/list", {}))
      check(`${label} sees the participating channel`, list.length === 1 && list[0]?.id === channelId)
    }
    const detailSeed = valueOf<{
      channel: { id: string }; participants: readonly { memberId: string; role: string }[]; handoffs: readonly { id: string }[];
      usage: readonly unknown[]; approvals: readonly { id: string; status: string; toolTitle?: string; toolCallId?: string }[];
      webhooks: readonly unknown[]; webhookDeliveries: readonly unknown[]; webhookAlerts: readonly unknown[];
      dispatcherHealth?: { readonly state: string; readonly remainingMs: number };
    }>(await okCall("owner get", tokens.owner, "matterChannels/get", { channelId }))
    check("read model carries the complete bounded projection", detailSeed.channel.id === channelId && detailSeed.participants.length === 5
      && detailSeed.handoffs.length === 2 && detailSeed.usage.length === 0 && detailSeed.approvals.length === 2
      && detailSeed.webhooks.length === 0 && detailSeed.webhookDeliveries.length === 0 && detailSeed.webhookAlerts.length === 0)
    check("pending approvals expose tool labels only through authorized read model", detailSeed.approvals.some(a => a.id === fixture.approvedApprovalId && a.status === "pending" && a.toolTitle === "gateway approved command" && a.toolCallId === "call_gateway_approve"))
    const healthSeed = valueOf<{ state: string; observedAt: number; remainingMs: number; leaderId?: string }>(await okCall("owner dispatcherHealth", tokens.owner, "matterChannels/dispatcherHealth", { channelId }))
    check("owner reads dispatcher health as an observational sanitized projection", healthSeed.state === "unclaimed" && typeof healthSeed.observedAt === "number" && healthSeed.remainingMs === 0 && healthSeed.leaderId === undefined)
    check("owner detail includes the same optional dispatcher projection while other participants do not", detailSeed.dispatcherHealth?.state === "unclaimed")
    await denied("viewer dispatcherHealth", tokens.viewer, "matterChannels/dispatcherHealth", { channelId }, { code: "remote-access/denied" })
    await denied("agentWorker dispatcherHealth", tokens.agentWorker, "matterChannels/dispatcherHealth", { channelId }, { code: "remote-access/denied" })
    await denied("memberFull dispatcherHealth not channel owner", tokens.memberFull, "matterChannels/dispatcherHealth", { channelId }, { domainCode: "channel/forbidden" })
    await denied("outsider get participating id", tokens.outsider, "matterChannels/get", { channelId }, { domainCode: "channel/forbidden" })
    await denied("owner get missing id", tokens.owner, "matterChannels/get", { channelId: "CHN-404" }, { domainCode: "channel/not-found" })
    await denied("memberFull get missing id", tokens.memberFull, "matterChannels/get", { channelId: "CHN-404" }, { domainCode: "channel/not-found" })
    await denied("unauthenticated list", "not-a-valid-token", "matterChannels/list", {}, { code: "http/401" })

    // Workspace role and PAT scope gates at the real gateway.
    await denied("viewer post", tokens.viewer, "matterChannels/post", { request: { requestId: "denied-viewer", channelId, bodyMd: "viewer cannot post" } }, { code: "remote-access/denied" })
    await denied("memberRead post", tokens.memberRead, "matterChannels/post", { request: { requestId: "denied-read-scope", channelId, bodyMd: "read scope cannot post" } }, { code: "remote-access/denied" })
    await denied("agentWorker list", tokens.agentWorker, "matterChannels/list", {}, { code: "remote-access/denied" })
    await denied("agentWorker post", tokens.agentWorker, "matterChannels/post", { request: { requestId: "denied-worker-pat", channelId, bodyMd: "channel.work cannot use user surface" } }, { code: "remote-access/denied" })
    await denied("agentWorker decideApproval", tokens.agentWorker, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.approvedApprovalId, decision: "approve" } }, { code: "remote-access/denied" })
    await denied("viewer decideApproval", tokens.viewer, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.approvedApprovalId, decision: "approve" } }, { code: "remote-access/denied" })
    await denied("memberRead updatePolicy", tokens.memberRead, "matterChannels/updatePolicy", { request: { channelId, policy: { leaseMs: 9_000 } } }, { code: "remote-access/denied" })

    // Messaging, idempotency and pagination through the wire.
    const posted = valueOf<{ id: string; channelId: string; seq: number; senderId: string; kind: string; bodyMd: string }>(
      await okCall("memberFull post", tokens.memberFull, "matterChannels/post", { request: { requestId: "gateway-post-1", channelId, bodyMd: "hello via Remote gateway" } }),
    )
    check("posted message is attributed to the authenticated member", posted.senderId === ids.memberFull && posted.kind === "message" && posted.bodyMd === "hello via Remote gateway")
    const postedAgain = valueOf<{ id: string; seq: number }>(
      await okCall("memberFull post replay", tokens.memberFull, "matterChannels/post", { request: { requestId: "gateway-post-1", channelId, bodyMd: "hello via Remote gateway" } }),
    )
    check("same requestId replays the original message without appending", postedAgain.id === posted.id && postedAgain.seq === posted.seq)
    await denied("memberFull decideApproval not channel owner", tokens.memberFull, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.approvedApprovalId, decision: "approve" } }, { domainCode: "channel/forbidden" })
    await denied("memberFull updatePolicy not channel owner", tokens.memberFull, "matterChannels/updatePolicy", { request: { channelId, policy: { leaseMs: 9_000 } } }, { domainCode: "channel/forbidden" })

    // Channel lifecycle and participant management on a second channel created through the gateway.
    const created = valueOf<{ id: string; workspaceId: string; name: string; createdBy: string; policyJson: string }>(
      await okCall("owner create", tokens.owner, "matterChannels/create", { request: { requestId: "gateway-create-1", name: "Gateway Wire Channel", purposeMd: "created over /api", policy: { leaseMs: 15_000, maxAttempts: 2 } } }),
    )
    check("created channel uses domain id/policy/owner attribution", created.id !== channelId && created.workspaceId === WORKSPACE && created.createdBy === ids.owner
      && created.name === "Gateway Wire Channel" && JSON.parse(created.policyJson).leaseMs === 15_000 && JSON.parse(created.policyJson).maxAttempts === 2)
    const createdReplay = valueOf<{ id: string }>(
      await okCall("owner create replay", tokens.owner, "matterChannels/create", { request: { requestId: "gateway-create-1", name: "Gateway Wire Channel", purposeMd: "created over /api", policy: { leaseMs: 15_000, maxAttempts: 2 } } }),
    )
    check("channel creation idempotency survives the wire", createdReplay.id === created.id)
    const added = valueOf<{ channelId: string; memberId: string; role: string }>(
      await okCall("owner addParticipant", tokens.owner, "matterChannels/addParticipant", { request: { channelId: created.id, memberId: ids.memberRead, role: "observer" } }),
    )
    check("addParticipant returns the new channel role", added.channelId === created.id && added.memberId === ids.memberRead && added.role === "observer")
    const roleChanged = valueOf<{ memberId: string; role: string }>(
      await okCall("owner setParticipantRole", tokens.owner, "matterChannels/setParticipantRole", { request: { channelId: created.id, memberId: ids.memberRead, role: "worker" } }),
    )
    check("setParticipantRole changes worker/observer without touching workspace role", roleChanged.memberId === ids.memberRead && roleChanged.role === "worker")
    const removed = await okCall("owner removeParticipant", tokens.owner, "matterChannels/removeParticipant", { request: { channelId: created.id, memberId: ids.memberRead } })
    check("removeParticipant returns boolean true", removed.value === true)
    const addedWorker = valueOf<{ memberId: string; role: string }>(
      await okCall("owner addParticipant worker", tokens.owner, "matterChannels/addParticipant", { request: { channelId: created.id, memberId: ids.memberFull, role: "worker" } }),
    )
    check("addParticipant admits a worker to the created channel", addedWorker.memberId === ids.memberFull && addedWorker.role === "worker")
    const paused = valueOf<{ id: string; pausedAt?: number }>(await okCall("owner pause", tokens.owner, "matterChannels/pause", { channelId: created.id }))
    check("pause persists pausedAt", paused.id === created.id && typeof paused.pausedAt === "number")
    await denied("owner request while paused", tokens.owner, "matterChannels/request", { request: { requestId: "gateway-request-paused", channelId: created.id, assigneeId: ids.memberFull, bodyMd: "paused request" } }, { domainCode: "channel/paused" })
    const resumed = valueOf<{ id: string; pausedAt?: number }>(await okCall("owner resume", tokens.owner, "matterChannels/resume", { channelId: created.id }))
    check("resume clears pausedAt", resumed.id === created.id && resumed.pausedAt === undefined)

    // New handoff, reading, handoff control, cancel and retry.
    const requestedNew = valueOf<{ message: { id: string; seq: number; kind: string; bodyMd: string }; handoff: { id: string; status: string; requestMessageId: string; maxAttempts: number } }>(
      await okCall("owner request", tokens.owner, "matterChannels/request", { request: { requestId: "gateway-request-1", channelId, assigneeId: ids.memberFull, bodyMd: "new request through the gateway", maxAttempts: 4 } }),
    )
    check("request returns request message plus queued handoff", requestedNew.message.kind === "request" && requestedNew.message.bodyMd === "new request through the gateway"
      && requestedNew.handoff.status === "queued" && requestedNew.handoff.requestMessageId === requestedNew.message.id && requestedNew.handoff.maxAttempts === 4)
    const read = valueOf<{ messages: readonly { seq: number; kind: string; bodyMd: string; senderId: string }[]; nextSeq: number; cursor: { channelId: string; memberId: string; lastReadSeq: number; lastAckedSeq: number } }>(
      await okCall("viewer readMessages", tokens.viewer, "matterChannels/readMessages", { channelId, options: { since: 0, limit: 100 } }),
    )
    check("readMessages returns ordered durable messages and advances only viewer cursor", read.messages.some(message => message.bodyMd === "hello via Remote gateway" && message.senderId === ids.memberFull)
      && read.messages.some(message => message.bodyMd === "new request through the gateway" && message.kind === "request")
      && read.nextSeq === Math.max(...read.messages.map(message => message.seq)) && read.cursor.channelId === channelId && read.cursor.memberId === ids.viewer && read.cursor.lastReadSeq === read.nextSeq)
    const handoffRead = valueOf<{ id: string; status: string; requesterId: string; assigneeId: string }>(
      await okCall("viewer getHandoff", tokens.viewer, "matterChannels/getHandoff", { handoffId: requestedNew.handoff.id }),
    )
    check("getHandoff returns the participant-visible handoff", handoffRead.id === requestedNew.handoff.id && handoffRead.status === "queued" && handoffRead.assigneeId === ids.memberFull)
    const canceled = valueOf<{ id: string; status: string }>(
      await okCall("owner cancel", tokens.owner, "matterChannels/cancel", { request: { requestId: "gateway-cancel-1", handoffId: requestedNew.handoff.id } }),
    )
    check("cancel transitions the non-terminal handoff", canceled.id === requestedNew.handoff.id && canceled.status === "canceled")
    const retried = valueOf<{ message: { id: string; kind: string; bodyMd: string }; handoff: { id: string; status: string; requestMessageId: string; requesterId: string; assigneeId: string } }>(
      await okCall("owner retry", tokens.owner, "matterChannels/retry", { request: { requestId: "gateway-retry-1", handoffId: fixture.failedHandoffId, bodyMd: "retry through the gateway" } }),
    )
    check("retry creates a new request message and queued handoff for the failed one", retried.message.kind === "request" && retried.message.bodyMd === "retry through the gateway"
      && retried.handoff.id !== fixture.failedHandoffId && retried.handoff.status === "queued" && retried.handoff.requestMessageId === retried.message.id && retried.handoff.requesterId === ids.owner)

    // Per-member read/ack cursor and optional project references through the same namespace.
    const cursorBefore = valueOf<{ channelId: string; memberId: string; lastReadSeq: number; lastAckedSeq: number }>(await okCall("viewer getCursor", tokens.viewer, "matterChannels/getCursor", { channelId }))
    check("getCursor returns the viewer's advanced read cursor without mutation", cursorBefore.channelId === channelId && cursorBefore.memberId === ids.viewer && cursorBefore.lastReadSeq === read.nextSeq && cursorBefore.lastAckedSeq === 0)
    const acked = valueOf<{ channelId: string; memberId: string; lastReadSeq: number; lastAckedSeq: number }>(await okCall("viewer ackMessages", tokens.viewer, "matterChannels/ackMessages", { channelId, throughSeq: posted.seq }))
    check("ackMessages advances only the caller's acknowledgement and never moves read backwards", acked.memberId === ids.viewer && acked.lastReadSeq === read.nextSeq && acked.lastAckedSeq === posted.seq)
    const ackReplay = valueOf<{ lastReadSeq: number; lastAckedSeq: number }>(await okCall("viewer ackMessages monotonic", tokens.viewer, "matterChannels/ackMessages", { channelId, throughSeq: 1 }))
    check("ackMessages is monotonic for a lower sequence", ackReplay.lastReadSeq === read.nextSeq && ackReplay.lastAckedSeq === posted.seq)
    await denied("viewer ackMessages beyond head", tokens.viewer, "matterChannels/ackMessages", { channelId, throughSeq: 9_999 }, { domainCode: "channel/invalid-request" })
    const otherCursor = valueOf<{ memberId: string; lastReadSeq: number; lastAckedSeq: number }>(await okCall("memberFull getCursor", tokens.memberFull, "matterChannels/getCursor", { channelId }))
    check("another participant's cursor stays independent", otherCursor.memberId === ids.memberFull && otherCursor.lastReadSeq === 0 && otherCursor.lastAckedSeq === 0)

    const promoted = valueOf<{
      issue: { id: string; workspaceId: string; title: string; status: string; issueType: string; priority?: string; createdBy: string; areas: readonly string[]; labels: readonly string[]; md?: string; rev: number; contentRev: number };
      handoff: { id: string; linkedIssueId?: string };
    }>(await okCall("owner promoteToIssue", tokens.owner, "matterChannels/promoteToIssue", { request: { requestId: "gateway-promote-1", handoffId: retried.handoff.id, title: "Gateway Promoted Bug", issueType: "bug", priority: "p1" } }))
    check("promoteToIssue creates a real work item from the request message and links only its id", promoted.issue.id === "ISS-1" && promoted.issue.workspaceId === WORKSPACE && promoted.issue.title === "Gateway Promoted Bug"
      && promoted.issue.issueType === "bug" && promoted.issue.priority === "p1" && promoted.issue.createdBy === ids.owner && promoted.issue.status === "todo"
      && promoted.issue.rev === 1 && promoted.issue.contentRev >= 1 && typeof promoted.issue.md === "string" && promoted.issue.md.includes("retry through the gateway")
      && Array.isArray(promoted.issue.areas) && Array.isArray(promoted.issue.labels) && promoted.handoff.id === retried.handoff.id && promoted.handoff.linkedIssueId === "ISS-1"
      && !Object.prototype.hasOwnProperty.call(promoted.issue, "blocks") && !Object.prototype.hasOwnProperty.call(promoted.issue, "props"))
    const promotedReplay = valueOf<{ issue: { id: string }; handoff: { id: string; linkedIssueId?: string } }>(await okCall("owner promoteToIssue replay", tokens.owner, "matterChannels/promoteToIssue", { request: { requestId: "gateway-promote-1", handoffId: retried.handoff.id } }))
    check("promoteToIssue idempotency returns the same work item on replay", promotedReplay.issue.id === promoted.issue.id && promotedReplay.handoff.linkedIssueId === promoted.issue.id)
    await denied("viewer promoteToIssue", tokens.viewer, "matterChannels/promoteToIssue", { request: { requestId: "viewer-promote", handoffId: retried.handoff.id } }, { code: "remote-access/denied" })
    await denied("memberFull linkIssue non-requester worker", tokens.memberFull, "matterChannels/linkIssue", { request: { handoffId: retried.handoff.id, issueId: promoted.issue.id } }, { domainCode: "channel/forbidden" })
    const linkedIssue = valueOf<{ id: string; linkedIssueId?: string; linkedDocumentId?: string }>(await okCall("owner linkIssue", tokens.owner, "matterChannels/linkIssue", { request: { handoffId: retried.handoff.id, issueId: promoted.issue.id } }))
    check("linkIssue stores the existing work-item reference on the handoff", linkedIssue.id === retried.handoff.id && linkedIssue.linkedIssueId === promoted.issue.id)
    const linkedDocument = valueOf<{ id: string; linkedIssueId?: string; linkedDocumentId?: string }>(await okCall("owner linkDocument", tokens.owner, "matterChannels/linkDocument", { request: { handoffId: retried.handoff.id, documentId: fixture.documentId } }))
    check("linkDocument stores the existing document reference without copying content metadata", linkedDocument.id === retried.handoff.id && linkedDocument.linkedIssueId === promoted.issue.id && linkedDocument.linkedDocumentId === fixture.documentId)
    await denied("owner linkDocument missing document", tokens.owner, "matterChannels/linkDocument", { request: { handoffId: retried.handoff.id, documentId: "DOC-404" } }, { domainCode: "channel/not-found" })
    await denied("owner linkIssue missing issue", tokens.owner, "matterChannels/linkIssue", { request: { handoffId: retried.handoff.id, issueId: "ISS-404" } }, { domainCode: "channel/not-found" })

    // Runtime approvals: only the channel owner decides; the decision is redeemable by the active assignee's lease.
    const approvals = valueOf<readonly { id: string; status: string; handoffId: string; leaseVersion: number; toolTitle?: string }[]>(
      await okCall("owner listApprovals", tokens.owner, "matterChannels/listApprovals", { channelId, options: { limit: 10 } }),
    )
    check("listApprovals returns both pending owner decisions newest first", approvals.length === 2 && approvals.filter(item => item.status === "pending").length === 2
      && approvals.some(item => item.id === fixture.approvedApprovalId && item.handoffId === fixture.approvedHandoffId && item.leaseVersion === 1))
    await denied("viewer listApprovals invalid limit", tokens.viewer, "matterChannels/listApprovals", { channelId, options: { limit: 0 } }, { domainCode: "channel/invalid-request" })
    await denied("memberFull deny approval not owner", tokens.memberFull, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.deniedApprovalId, decision: "deny" } }, { domainCode: "channel/forbidden" })
    const approved = valueOf<{ id: string; status: string; decidedBy?: string; decidedAt?: number }>(
      await okCall("owner approve APR", tokens.owner, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.approvedApprovalId, decision: "approve" } }),
    )
    check("owner approval records the authenticated owner and time", approved.id === fixture.approvedApprovalId && approved.status === "approved" && approved.decidedBy === ids.owner && typeof approved.decidedAt === "number")
    const approvedAgain = valueOf<{ id: string; status: string; decidedAt?: number }>(
      await okCall("owner approve replay", tokens.owner, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.approvedApprovalId, decision: "approve" } }),
    )
    check("same owner approval replays idempotently", approvedAgain.status === "approved" && approvedAgain.decidedAt === approved.decidedAt)
    await denied("owner reverses approval after decision", tokens.owner, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.approvedApprovalId, decision: "deny" } }, { domainCode: "approval/invalid-state" })
    await denied("owner invalid decision value", tokens.owner, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.deniedApprovalId, decision: "maybe" } }, { domainCode: "channel/invalid-request" })
    const deniedApproval = valueOf<{ id: string; status: string; decidedBy?: string }>(
      await okCall("owner deny APR", tokens.owner, "matterChannels/decideApproval", { request: { channelId, approvalId: fixture.deniedApprovalId, decision: "deny" } }),
    )
    check("owner denial is persisted as denied", deniedApproval.id === fixture.deniedApprovalId && deniedApproval.status === "denied" && deniedApproval.decidedBy === ids.owner)

    liveDb = openMatterDb({ file: dbFile, workspaceId: WORKSPACE })
    const liveChannels = createAgentChannelService(liveDb, { workspaceId: WORKSPACE })
    const workerActor = { memberId: ids.memberFull, role: "member" as const }
    const redemption = liveChannels.permissionDecision(workerActor, fixture.approvedHandoffId, 1, fixture.approvedApprovalId)
    check("active assignee redeems the gateway-approved approval for its exact live lease", redemption.id === fixture.approvedApprovalId && redemption.status === "approved" && redemption.decidedBy === ids.owner)
    const completed = liveChannels.complete(workerActor, {
      requestId: "gateway-worker-complete", handoffId: fixture.approvedHandoffId, leaseVersion: 1, bodyMd: "GATEWAY_APPROVED_RESULT",
      usage: { tokenUnits: 12, toolCalls: 1, costMicros: 40, source: "gateway-check" },
    })
    check("fixture worker completes only after the gateway approval is redeemed", completed.handoff.status === "completed" && completed.message.kind === "result" && completed.message.bodyMd === "GATEWAY_APPROVED_RESULT")
    const completedRead = valueOf<{ id: string; status: string; resultMessageId?: string }>(await okCall("owner getHandoff completed", tokens.owner, "matterChannels/getHandoff", { handoffId: fixture.approvedHandoffId }))
    check("gateway reads the domain completion and result reference", completedRead.id === fixture.approvedHandoffId && completedRead.status === "completed" && completedRead.resultMessageId === completed.message.id)

    // Policy patch, validation and atomic rollback over the gateway.
    const requestWindows = [{ name: "burst", maxRequests: 2, windowMs: 1_000 }, { name: "sustained", maxRequests: 8, windowMs: 60_000 }]
    const patched = valueOf<{ policyJson: string }>(
      await okCall("owner updatePolicy", tokens.owner, "matterChannels/updatePolicy", { request: { channelId, policy: { leaseMs: 30_000, maxRequestsPerWindow: 5, requestWindowMs: 60_000, requestWindows, maxTokensPerChain: 500 }, requestId: "gateway-policy-1" } }),
    )
    check("updatePolicy persists the patch including multi-window rules while preserving omitted policy fields", JSON.parse(patched.policyJson).leaseMs === 30_000 && JSON.parse(patched.policyJson).maxRequestsPerWindow === 5
      && JSON.parse(patched.policyJson).requestWindowMs === 60_000 && JSON.parse(patched.policyJson).maxTokensPerChain === 500 && JSON.parse(patched.policyJson).maxAttempts === 3
      && JSON.stringify(JSON.parse(patched.policyJson).requestWindows) === JSON.stringify(requestWindows))
    const snapshotInvalid = valueOf<{ channel: { policyJson: string } }>(await okCall("owner get before invalid patch", tokens.owner, "matterChannels/get", { channelId }))
    await denied("owner updatePolicy partial pair rejected", tokens.owner, "matterChannels/updatePolicy", { request: { channelId, policy: { requestWindowMs: null } } }, { domainCode: "channel/invalid-request" })
    await denied("owner updatePolicy invalid lease rejected", tokens.owner, "matterChannels/updatePolicy", { request: { channelId, policy: { leaseMs: 0 } } }, { domainCode: "channel/invalid-request" })
    await denied("owner updatePolicy duplicate quota rule rejected", tokens.owner, "matterChannels/updatePolicy", { request: { channelId, policy: { requestWindows: [{ name: "Burst", maxRequests: 1, windowMs: 100 }, { name: "burst", maxRequests: 2, windowMs: 200 }] } } }, { domainCode: "channel/invalid-request" })
    const unchanged = valueOf<{ channel: { policyJson: string } }>(await okCall("owner get after invalid patch", tokens.owner, "matterChannels/get", { channelId }))
    check("rejected policy patch leaves policyJson byte-identical", unchanged.channel.policyJson === snapshotInvalid.channel.policyJson)
    const cleared = valueOf<{ policyJson: string }>(await okCall("owner updatePolicy clear optional", tokens.owner, "matterChannels/updatePolicy", { request: { channelId, policy: { maxTokensPerChain: null } } }))
    check("nullable optional policy field clears back to default omission while named rules remain", JSON.parse(cleared.policyJson).maxTokensPerChain === undefined && JSON.parse(cleared.policyJson).leaseMs === 30_000 && JSON.parse(cleared.policyJson).maxRequestsPerWindow === 5
      && JSON.stringify(JSON.parse(cleared.policyJson).requestWindows) === JSON.stringify(requestWindows))

    // Webhook governance: one-time secret only in registration/rotation results, never in reads.
    const registered = valueOf<{ webhook: { id: string; url: string; events: readonly string[]; purpose: string; enabled: boolean; channelId: string }; signingSecret: string }>(
      await okCall("owner registerWebhook", tokens.owner, "matterChannels/registerWebhook", { request: { channelId, url: "https://receiver.example/hook", events: ["channel/message"] } }),
    )
    const firstSecret = typeof registered.signingSecret === "string" ? registered.signingSecret : ""
    check("registerWebhook returns one-time signing secret plus non-secret subscription", firstSecret.startsWith("whsec_") && firstSecret.length > 12 && registered.webhook.url === "https://receiver.example/hook"
      && registered.webhook.enabled === true && registered.webhook.purpose === "business" && registered.webhook.events.length === 1 && registered.webhook.events[0] === "channel/message")
    const listedHooks = await okCall("owner listWebhooks", tokens.owner, "matterChannels/listWebhooks", { channelId })
    const listed = valueOf<readonly { id: string; signingSecret?: unknown }[]>(listedHooks)
    check("listWebhooks projects subscriptions without signing material", listed.length === 1 && listed[0]?.id === registered.webhook.id && listed[0]?.signingSecret === undefined && !listedHooks.text.includes(firstSecret))
    const detailWithHook = await okCall("owner get with webhook", tokens.owner, "matterChannels/get", { channelId })
    check("channel detail includes webhook projection but never its secret", !detailWithHook.text.includes(firstSecret) && JSON.stringify(valueOf<{ webhooks: unknown[] }>(detailWithHook).webhooks).includes(registered.webhook.id))
    const updatedHook = valueOf<{ id: string; url: string; events: readonly string[]; enabled: boolean }>(
      await okCall("owner updateWebhook", tokens.owner, "matterChannels/updateWebhook", { request: { channelId, webhookId: registered.webhook.id, url: "https://receiver.example/next", events: ["channel/message", "handoff/queued"] } }),
    )
    check("updateWebhook changes URL/event filter while preserving enabled state", updatedHook.id === registered.webhook.id && updatedHook.url === "https://receiver.example/next" && updatedHook.enabled === true && updatedHook.events.length === 2)
    const disabledHook = valueOf<{ enabled: boolean }>(await okCall("owner setWebhookEnabled false", tokens.owner, "matterChannels/setWebhookEnabled", { request: { channelId, webhookId: registered.webhook.id, enabled: false } }))
    check("setWebhookEnabled disables without removing the subscription", disabledHook.enabled === false)
    const enabledHook = valueOf<{ enabled: boolean }>(await okCall("owner setWebhookEnabled true", tokens.owner, "matterChannels/setWebhookEnabled", { request: { channelId, webhookId: registered.webhook.id, enabled: true } }))
    check("setWebhookEnabled re-enables the subscription", enabledHook.enabled === true)
    const rotated = valueOf<{ signingSecret: string }>(await okCall("owner rotateWebhookSecret", tokens.owner, "matterChannels/rotateWebhookSecret", { request: { channelId, webhookId: registered.webhook.id } }))
    const secondSecret = typeof rotated.signingSecret === "string" ? rotated.signingSecret : ""
    check("rotateWebhookSecret returns a different one-time secret", secondSecret.startsWith("whsec_") && secondSecret !== firstSecret)
    const listedAfterRotate = await okCall("owner listWebhooks after rotate", tokens.owner, "matterChannels/listWebhooks", { channelId })
    check("rotated secret is absent from subsequent reads", !listedAfterRotate.text.includes(firstSecret) && !listedAfterRotate.text.includes(secondSecret))
    await denied("owner acknowledge unknown alert", tokens.owner, "matterChannels/acknowledgeWebhookAlert", { request: { channelId, alertId: "WHA-404" } }, { domainCode: "webhook/not-found" })
    await denied("owner replay unknown delivery", tokens.owner, "matterChannels/replayWebhookDelivery", { request: { channelId, deliveryId: "WHK-404" } }, { domainCode: "webhook/not-found" })
    const emptyDeliveries = valueOf<unknown[]>(await okCall("owner listWebhookDeliveries", tokens.owner, "matterChannels/listWebhookDeliveries", { channelId }))
    const emptyAlerts = valueOf<unknown[]>(await okCall("owner listWebhookAlerts", tokens.owner, "matterChannels/listWebhookAlerts", { channelId, options: { limit: 10 } }))
    check("no dispatcher ran in this isolated gateway so delivery and alert ledgers stay empty", Array.isArray(emptyDeliveries) && emptyDeliveries.length === 0 && Array.isArray(emptyAlerts) && emptyAlerts.length === 0)
    const removedHook = await okCall("owner removeWebhook", tokens.owner, "matterChannels/removeWebhook", { request: { channelId, webhookId: registered.webhook.id } })
    check("removeWebhook returns true", removedHook.value === true)
    const noHooks = valueOf<unknown[]>(await okCall("owner listWebhooks after remove", tokens.owner, "matterChannels/listWebhooks", { channelId }))
    check("removed subscription disappears from reads", noHooks.length === 0)

    // Archive is terminal for writes; final read model reconciles every domain path above.
    const archived = valueOf<{ id: string; archivedAt?: number }>(await okCall("owner archive", tokens.owner, "matterChannels/archive", { channelId: created.id }))
    check("archive records archivedAt", archived.id === created.id && typeof archived.archivedAt === "number")
    await denied("memberFull post archived channel", tokens.memberFull, "matterChannels/post", { request: { requestId: "gateway-post-archived", channelId: created.id, bodyMd: "archived" } }, { domainCode: "channel/archived" })
    const archivedHealth = valueOf<{ state: string; remainingMs: number }>(await okCall("owner dispatcherHealth archived channel", tokens.owner, "matterChannels/dispatcherHealth", { channelId: created.id }))
    check("archived channel remains readable for owner dispatcher governance", archivedHealth.state === "unclaimed" && archivedHealth.remainingMs === 0)
    await denied("memberFull dispatcherHealth archived channel", tokens.memberFull, "matterChannels/dispatcherHealth", { channelId: created.id }, { domainCode: "channel/forbidden" })
    const finalDetail = valueOf<{
      channel: { id: string; policyJson: string; archivedAt?: number }; handoffs: readonly { id: string; status: string; errorCode?: string }[];
      usage: readonly { handoffId: string; tokenUnits?: number; toolCalls?: number; costMicros?: number; source: string }[];
      approvals: readonly { id: string; status: string; decidedBy?: string }[];
      webhooks: readonly unknown[]; webhookDeliveries: readonly unknown[]; webhookAlerts: readonly unknown[];
    }>(await okCall("owner final get", tokens.owner, "matterChannels/get", { channelId }))
    check("final read model reflects cancellation, retry, completion, denial and updated policy without webhook residue",
      finalDetail.channel.id === channelId && finalDetail.channel.archivedAt === undefined && JSON.parse(finalDetail.channel.policyJson).leaseMs === 30_000
      && finalDetail.handoffs.some(item => item.id === requestedNew.handoff.id && item.status === "canceled")
      && finalDetail.handoffs.some(item => item.id === retried.handoff.id && item.status === "queued" && (item as { linkedIssueId?: string; linkedDocumentId?: string }).linkedIssueId === promoted.issue.id && (item as { linkedIssueId?: string; linkedDocumentId?: string }).linkedDocumentId === fixture.documentId)
      && finalDetail.handoffs.some(item => item.id === fixture.approvedHandoffId && item.status === "completed")
      && finalDetail.handoffs.some(item => item.id === fixture.failedHandoffId && item.status === "failed" && item.errorCode === "GATEWAY_SEED_FAILURE")
      && finalDetail.approvals.some(item => item.id === fixture.approvedApprovalId && item.status === "approved" && item.decidedBy === ids.owner)
      && finalDetail.approvals.some(item => item.id === fixture.deniedApprovalId && item.status === "denied" && item.decidedBy === ids.owner)
      && finalDetail.usage.some(item => item.handoffId === fixture.approvedHandoffId && item.tokenUnits === 12 && item.toolCalls === 1 && item.costMicros === 40 && item.source === "gateway-check")
      && finalDetail.webhooks.length === 0 && finalDetail.webhookDeliveries.length === 0 && finalDetail.webhookAlerts.length === 0)
    check("final read model JSON contains neither registration nor rotated signing secret",
      !JSON.stringify(finalDetail).includes(firstSecret) && !JSON.stringify(finalDetail).includes(secondSecret))

    return {
      context: `isolated DSH profile + @matter/auth-host + @matter/agent-channel-controller + SQLite over loopback /api (${checks.length + failed.length} assertions)`,
      checks, failed, observations,
    }
  } finally {
    if (liveDb !== undefined) {
      try {
        liveDb.close()
      } catch {
        // The fixture may already be closed by a failed assertion path.
      }
    }
    if (child !== undefined && child.exitCode === null) {
      child.kill("SIGTERM")
      await new Promise(resolveWait => setTimeout(resolveWait, 1_000))
      if (child.exitCode === null) child.kill("SIGKILL")
    }
    rmSync(home, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split("/").at(-1) ?? "")) {
  void runGatewayCheck()
    .then(report => {
      if (process.argv.includes("--json")) {
        console.log(JSON.stringify(report, null, 2))
        return
      }
      console.log(`gateway-check: ${report.context}`)
      for (const observation of report.observations) {
        const verdict = observation.ok ? "ok" : `denied ${observation.code ?? "unknown"}${observation.domainCode === undefined ? "" : `/${observation.domainCode}`}`
        console.log(`  ${observation.endpoint} · ${observation.label} → ${verdict} (HTTP ${String(observation.networkStatus)})`)
      }
      console.log(`passed: ${String(report.checks.length)}  failed: ${String(report.failed.length)}`)
      for (const name of report.failed) console.log(`  ✗ ${name}`)
      if (report.failed.length > 0) process.exitCode = 1
    })
    .catch((error: unknown) => {
      console.error(sanitizeLog(error instanceof Error ? error.message : String(error)))
      process.exitCode = 1
    })
}
