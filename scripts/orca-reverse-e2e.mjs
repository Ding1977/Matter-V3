#!/usr/bin/env node
// L2-3 reverse creation/tracking smoke on a temporary loopback matter-server.
// Uses the real linmo stdio MCP bridge (matter-mcp-bridge) and Worker RPC.
// Writes only a temporary SQLite file and tokens under os.tmpdir(); cleans up.

import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { spawn, spawnSync } from "node:child_process"
import { createInterface } from "node:readline"
import { fileURLToPath } from "node:url"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const port = Number(process.env.MATTER_REVERSE_PORT ?? "34872")
const reservedPorts = new Set([3211, 63564, 34871])
if (!Number.isInteger(port) || port <= 0 || reservedPorts.has(port)) {
  process.stderr.write(`refusing port ${String(process.env.MATTER_REVERSE_PORT)}; use a free loopback port other than 3211, 63564 or 34871\n`)
  process.exit(1)
}
const bridgePath = process.env.MATTER_MCP_BRIDGE ?? join(repoRoot, "scripts/matter-mcp-bridge.mjs")
const serverCli = join(repoRoot, "packages/api/matter-server/src/cli.ts")
const tmp = mkdtempSync(join(tmpdir(), "matter-orca-reverse-"))
const dbFile = join(tmp, "matter.sqlite")
const serverLog = join(tmp, "server.log")
const base = `http://127.0.0.1:${String(port)}`

const checks = []
const check = (label, condition, detail = "") => checks.push({ label, ok: Boolean(condition), detail })

function admin(...args) {
  const result = spawnSync(process.execPath, ["--import", "tsx", serverCli, "admin", ...args], { cwd: repoRoot, encoding: "utf8" })
  if (result.status !== 0) throw new Error(`admin failed: ${result.stderr || result.stdout}`)
  return result.stdout
}
function field(text, name) {
  const match = new RegExp(`^${name}: (.*)$`, "m").exec(text)
  if (match === null) throw new Error(`missing ${name} in admin output`)
  return match[1].trim()
}
async function waitForHealth(server, logChunks) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.exitCode !== null) throw new Error(`matter-server exited: ${logChunks.join("")}`)
    try {
      const response = await fetch(`${base}/healthz`)
      if (response.ok) return
    } catch { /* not ready */ }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error(`matter-server did not become ready: ${logChunks.join("")}`)
}
async function api(path, token, body) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  const payload = await response.json()
  if (payload.ok !== true) throw new Error(`${path}: ${JSON.stringify(payload)}`)
  return payload.value
}

let server
let bridge
const serverLogs = []
try {
  const ownerJson = admin("bootstrap", "--db", dbFile, "--workspace", "WS-1", "--email", "owner@example.com", "--name", "Owner")
  const ownerToken = field(ownerJson, "token")
  const bridgeUserId = field(admin("member", "add", "--db", dbFile, "--workspace", "WS-1", "--email", "linmo@example.com", "--name", "linmo", "--role", "member", "--kind", "agent"), "userId")
  const workerUserId = field(admin("member", "add", "--db", dbFile, "--workspace", "WS-1", "--email", "worker@example.com", "--name", "MatterWorker", "--role", "member", "--kind", "agent"), "userId")

  server = spawn(process.execPath, ["--import", "tsx", serverCli, "--host", "127.0.0.1", "--port", String(port), "--db", dbFile, "--workspace", "WS-1"], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] })
  writeFileSync(serverLog, "")
  const recordServerOutput = (chunk) => {
    const text = String(chunk)
    serverLogs.push(text)
    appendFileSync(serverLog, text)
  }
  server.stdout.on("data", recordServerOutput)
  server.stderr.on("data", recordServerOutput)
  await waitForHealth(server, serverLogs)

  const bridgeToken = (await api("/api/matterIdentity/createUserToken", ownerToken, {
    args: { request: { requestId: "e2e-bridge-pat", userId: bridgeUserId, name: "linmo-bridge-e2e", scopes: ["resource.view", "issue.write", "document.write", "comment.write", "channel.read", "channel.post", "channel.manage"] } },
  })).token
  const workerToken = (await api("/api/matterIdentity/createUserToken", ownerToken, {
    args: { request: { requestId: "e2e-worker-pat", userId: workerUserId, name: "worker-e2e", scopes: ["channel.work"] } },
  })).token
  const tokenFile = join(tmp, "bridge.token")
  writeFileSync(tokenFile, bridgeToken, { mode: 0o600 })

  bridge = spawn(process.execPath, [bridgePath], {
    env: { ...process.env, MATTER_URL: base, MATTER_BOT_TOKEN_FILE: tokenFile },
    stdio: ["pipe", "pipe", "pipe"],
  })
  const pending = new Map()
  let nextId = 0
  createInterface({ input: bridge.stdout }).on("line", (line) => {
    const message = JSON.parse(line)
    const waiter = pending.get(message.id)
    if (waiter !== undefined) {
      pending.delete(message.id)
      waiter.resolve(message)
    }
  })
  bridge.stderr.on("data", chunk => process.stderr.write(String(chunk)))
  const rpc = (method, params) => new Promise((resolvePromise, rejectPromise) => {
    const id = ++nextId
    const timer = setTimeout(() => { pending.delete(id); rejectPromise(new Error(`bridge timeout: ${method}`)) }, 10_000)
    pending.set(id, { resolve: (value) => { clearTimeout(timer); resolvePromise(value) } })
    bridge.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n")
  })
  const tool = async (name, args) => {
    const response = await rpc("tools/call", { name, arguments: args })
    if (response.error !== undefined) throw new Error(`${name}: ${response.error.message}`)
    const text = response.result?.content?.[0]?.text ?? ""
    if (response.result?.isError === true) throw new Error(`${name} tool error: ${text}`)
    return JSON.parse(text)
  }
  const workerRpc = async (body) => {
    const response = await fetch(`${base}/api/v1/agent-worker`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${workerToken}` },
      body: JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }

  const init = await rpc("initialize", {})
  check("bridge initialize 正常", init.result?.serverInfo?.name === "matter-mcp", `server=${init.result?.serverInfo?.name}`)
  const listed = await rpc("tools/list", {})
  const toolNames = (listed.result?.tools ?? []).map(entry => entry.name)
  check("bridge tools/list 暴露 7 个 Matter MCP 工具", toolNames.length === 7 && toolNames.includes("matter_issue") && toolNames.includes("matter_channel") && toolNames.includes("matter_watch"), toolNames.join(","))

  const itemRef = "Orca Item (host=studio, uid=uid-e2e)"
  const issueRequestId = "orca:item:uid-e2e:issue"

  const channel = await tool("matter_channel", { action: "create", requestId: "e2e:channel", name: "bridge-e2e" })
  check("bridge 创建频道 CHN-1", channel.id === "CHN-1", `id=${channel.id}`)
  await tool("matter_channel", { action: "addParticipant", channelId: "CHN-1", memberId: workerUserId, role: "worker" })

  // 1. One-line issue creation + idempotent retry.
  const issue = await tool("matter_issue", {
    action: "create", requestId: issueRequestId, title: "反向创建：登录超时", issueType: "bug", priority: "p1",
    assignees: [workerUserId], md: `来源：${itemRef}\n由 Orca Home Chat 一句话创建。`,
  })
  check("一句话建工单并指派 ISS-1", issue.id === "ISS-1", `id=${issue.id}`)
  const retriedIssue = await tool("matter_issue", {
    action: "create", requestId: issueRequestId, title: "反向创建：登录超时", issueType: "bug", priority: "p1",
    assignees: [workerUserId], md: `来源：${itemRef}\n由 Orca Home Chat 一句话创建。`,
  })
  check("同一 requestId 重试返回同一工单", retriedIssue.id === "ISS-1", `id=${retriedIssue.id}`)
  const listedIssues = await tool("matter_issue", { action: "list" })
  check("重试后工单列表只有 1 条", listedIssues.length === 1, `count=${listedIssues.length}`)
  const issueView = await tool("matter_issue", { action: "get", issueId: "ISS-1" })
  check("工单读回指派人与 Orca 来源引用", issueView.assignees.includes(workerUserId) && issueView.issue.md.includes(itemRef), `assignees=${JSON.stringify(issueView.assignees)}`)
  const timelineArgs = {
    action: "append", issueId: "ISS-1", requestId: "orca:item:uid-e2e:timeline-step",
    sourceKind: "dsh-todo", sourceId: "orca:item:uid-e2e:step", event: "bots/step",
    payload: {
      sourceKind: "dsh-todo", sourceId: "orca:item:uid-e2e:step", content: "同步 Matter 工单",
      status: "done", sessionId: "orca:item:uid-e2e", seq: 1, index: 0, at: Date.now(),
    },
  }
  const step = await tool("matter_timeline", timelineArgs)
  check("matter_timeline/append 写入 bot step", step.event === "bots/step" && step.duplicate === false && step.actorId === bridgeUserId, `actor=${step.actorId}`)
  const retriedStep = await tool("matter_timeline", timelineArgs)
  check("同一 requestId 重试返回同一条 bot step", retriedStep.duplicate === true && retriedStep.seq === step.seq, `seq=${retriedStep.seq}`)

  // 2. Source comment carries the Orca item literal.
  const commentArgs = { action: "create", entityKind: "issue", entityId: "ISS-1", text: `来源追踪：${itemRef} · requestId=${issueRequestId}`, requestId: "orca:item:uid-e2e:source-comment" }
  const comment = await tool("matter_comment", commentArgs)
  check("Matter 评论可见 Orca 来源键", comment.comment.id === "CMT-1" && comment.comment.md.includes(itemRef), `id=${comment.comment.id}`)
  const retriedComment = await tool("matter_comment", commentArgs)
  check("同一 requestId 重试评论返回原评论", retriedComment.comment.id === "CMT-1", `id=${retriedComment.comment.id}`)
  const comments = await tool("matter_comment", { action: "list", entityKind: "issue", entityId: "ISS-1" })
  check("重试后评论列表只有 1 条", comments.length === 1, `count=${comments.length}`)

  // 3. Channel request + issue link.
  const requestArgs = { action: "request", requestId: "orca:item:uid-e2e:channel-request", channelId: "CHN-1", assigneeId: workerUserId, bodyMd: `处理 ISS-1 · ${itemRef}` }
  const requested = await tool("matter_channel", requestArgs)
  check("一句话发频道 request 并派给 Matter worker", requested.handoff.id === "DSP-1" && requested.handoff.status === "queued", `handoff=${requested.handoff.id}`)
  const retriedRequest = await tool("matter_channel", requestArgs)
  check("同一 requestId 重试返回同一 Handoff", retriedRequest.handoff.id === "DSP-1", `handoff=${retriedRequest.handoff.id}`)
  const channelRead = await tool("matter_channel", { action: "read", channelId: "CHN-1", since: 0 })
  const requestMessages = channelRead.messages.filter(message => message.kind === "request")
  check("重试后频道 request 消息只有 1 条且含 ISS-1", requestMessages.length === 1 && requestMessages[0].bodyMd.includes("ISS-1"), `count=${requestMessages.length}`)
  const linked = await tool("matter_channel", { action: "linkIssue", handoffId: "DSP-1", issueId: "ISS-1" })
  check("Handoff linkIssue 写入 linkedIssueId", linked.linkedIssueId === "ISS-1", `linkedIssueId=${linked.linkedIssueId}`)
  const handoff = await tool("matter_channel", { action: "getHandoff", handoffId: "DSP-1" })
  check("getHandoff 读回双向结构引用", handoff.linkedIssueId === "ISS-1", `linkedIssueId=${handoff.linkedIssueId}`)

  // 4. matter_watch pull + replay safety.
  const firstBatch = await tool("matter_watch", { action: "poll", since: 0, limit: 1000 })
  const firstTypes = firstBatch.events.map(event => event.type)
  check("matter_watch 拉回创建/关联事件", ["channel/created", "issue/created", "handoff/queued", "handoff/reference-linked"].every(type => firstTypes.includes(type)), firstTypes.join(","))
  check("matter_watch 游标推进且不报 reset", firstBatch.next > 0 && firstBatch.reset === false, `next=${firstBatch.next}`)
  const replay = await tool("matter_watch", { action: "poll", since: 0, limit: 1000 })
  check("同一 since 重试拉取结果一致", JSON.stringify(replay) === JSON.stringify(firstBatch), `events=${replay.events.length}`)

  // 5. Status change pulled after cursor.
  const moved = await tool("matter_issue", { action: "status", issueId: "ISS-1", baseRev: issueView.issue.rev, status: "in_progress" })
  check("工单状态推进到 in_progress", moved.status === "in_progress", `status=${moved.status}`)
  const statusBatch = await tool("matter_watch", { action: "poll", since: firstBatch.next })
  const statusTypes = statusBatch.events.map(event => event.type)
  check("matter_watch 回拉状态变更 issue/status", statusTypes.includes("issue/status"), statusTypes.join(","))

  // 6. Worker failure pulled after cursor.
  const registered = await workerRpc({ operation: "registerWorker", runtime: "orca-e2e" })
  const inbox = await workerRpc({ operation: "inbox" })
  check("Worker RPC inbox 看到 DSP-1", registered.status === 200 && inbox.status === 200 && inbox.body.result.some(item => item.id === "DSP-1"), `inbox=${JSON.stringify(inbox.body.result?.map(item => item.id))}`)
  const accepted = await workerRpc({ operation: "accept", requestId: "e2e-accept", handoffId: "DSP-1" })
  check("Worker RPC accept 获得租约", accepted.status === 200 && accepted.body.result.status === "leased", `leaseVersion=${accepted.body.result?.leaseVersion}`)
  const failed = await workerRpc({ operation: "fail", requestId: "e2e-fail", handoffId: "DSP-1", leaseVersion: accepted.body.result.leaseVersion, errorCode: "E2E_FAILURE", errorMessage: "模拟失败以便回拉", retryable: false })
  check("Worker RPC fail 进入 failed", failed.status === 200 && failed.body.result.status === "failed" && failed.body.result.errorCode === "E2E_FAILURE", `status=${failed.body.result?.status}`)
  const failureBatch = await tool("matter_watch", { action: "poll", since: statusBatch.next })
  const failureTypes = failureBatch.events.map(event => event.type)
  check("matter_watch 回拉失败事件 handoff/leased + handoff/failed", failureTypes.includes("handoff/leased") && failureTypes.includes("handoff/failed"), failureTypes.join(","))
  const failedEvent = failureBatch.events.find(event => event.type === "handoff/failed")
  check("handoff/failed 事件实体为 DSP-1", failedEvent?.entity?.kind === "handoff" && failedEvent?.entity?.id === "DSP-1", JSON.stringify(failedEvent?.entity))
  const failureReplay = await tool("matter_watch", { action: "poll", since: statusBatch.next })
  check("失败事件同一游标重试结果一致", JSON.stringify(failureReplay) === JSON.stringify(failureBatch), `events=${failureReplay.events.length}`)
  const finalHandoff = await tool("matter_channel", { action: "getHandoff", handoffId: "DSP-1" })
  check("失败终态保留 linkedIssueId 与错误码", finalHandoff.status === "failed" && finalHandoff.linkedIssueId === "ISS-1" && finalHandoff.errorCode === "E2E_FAILURE", `status=${finalHandoff.status} linked=${finalHandoff.linkedIssueId}`)

  // 7. Secrets do not leak into server logs or the database file.
  const logText = readFileSync(serverLog, "utf8")
  const dbText = readFileSync(dbFile).toString("latin1")
  check("令牌明文不进入 server 日志与 SQLite 文件", !logText.includes(ownerToken) && !logText.includes(bridgeToken) && !logText.includes(workerToken) && !dbText.includes(ownerToken) && !dbText.includes(bridgeToken) && !dbText.includes(workerToken), "leaks=0")
} catch (error) {
  check("执行未抛异常", false, error instanceof Error ? error.message : String(error))
} finally {
  if (bridge !== undefined) {
    bridge.stdin.end()
    bridge.kill()
  }
  if (server !== undefined) {
    server.kill("SIGTERM")
    await new Promise(resolve => setTimeout(resolve, 200))
    if (server.exitCode === null) server.kill("SIGKILL")
  }
  rmSync(tmp, { recursive: true, force: true })
}

let failed = 0
for (const item of checks) {
  console.log(`${item.ok ? "PASS" : "FAIL"} ${item.label}${item.detail === "" ? "" : ` · ${item.detail}`}`)
  if (!item.ok) failed += 1
}
console.log(`\n${checks.length - failed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
