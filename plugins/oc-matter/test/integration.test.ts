import assert from "node:assert/strict"
import { test } from "node:test"
import { spawn, spawnSync } from "node:child_process"
import { mkdirSync, rmSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { MatterGateway } from "../src/gateway.ts"
import { PLUGIN_ERROR_CODES } from "../src/errors.ts"
import type { EventPollResult } from "../src/events.ts"

function repoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, "../../..")
}

function bootstrapToken(dbFile: string): string {
  const cli = path.join(repoRoot(), "packages/api/matter-server/src/cli.ts")
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      cli,
      "admin",
      "bootstrap",
      "--db",
      dbFile,
      "--workspace",
      "default",
      "--email",
      "owner@example.com",
      "--name",
      "Owner",
    ],
    { cwd: repoRoot(), encoding: "utf8", env: { ...process.env, NODE_NO_WARNINGS: "1" } },
  )
  if (result.status !== 0) {
    throw new Error(`bootstrap failed: ${result.stderr || result.stdout}`)
  }
  const match = /^token:\s*(.+)$/m.exec(result.stdout)
  if (match?.[1] === undefined) throw new Error(`no token in bootstrap output: ${result.stdout}`)
  return match[1].trim()
}

async function startServer(dbFile: string): Promise<{ readonly url: string; readonly stop: () => Promise<void> }> {
  const cli = path.join(repoRoot(), "packages/api/matter-server/src/cli.ts")
  const child = spawn(
    process.execPath,
    ["--import", "tsx", cli, "--host", "127.0.0.1", "--port", "0", "--db", dbFile, "--workspace", "default"],
    { cwd: repoRoot(), env: { ...process.env, NODE_NO_WARNINGS: "1" }, stdio: ["ignore", "pipe", "pipe"] },
  )
  let stderr = ""
  child.stderr?.setEncoding("utf8")
  child.stderr?.on("data", chunk => { stderr += String(chunk) })
  const url = await new Promise<string>((resolve, reject) => {
    let stdout = ""
    const timer = setTimeout(() => {
      child.kill("SIGTERM")
      reject(new Error(`matter-server did not start: ${stderr}`))
    }, 15_000)
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", chunk => {
      stdout += String(chunk)
      const match = /listening on (http:\/\/\S+)/.exec(stdout)
      if (match?.[1] !== undefined) {
        clearTimeout(timer)
        resolve(match[1])
      }
    })
    child.once("exit", code => {
      clearTimeout(timer)
      reject(new Error(`matter-server exited early with ${String(code)}: ${stderr}`))
    })
  })
  async function stop(): Promise<void> {
    if (child.exitCode !== null) return
    await new Promise<void>(resolve => {
      child.once("exit", () => resolve())
      child.kill("SIGTERM")
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL")
      }, 3000).unref()
    })
  }
  return { url, stop }
}

test("gateway proxies a real matter-server REST flow and SSE cursor", { timeout: 40_000 }, async () => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.test-data")
  mkdirSync(dir, { recursive: true })
  const dbFile = path.join(dir, `integration-${String(Date.now())}.sqlite`)
  const token = bootstrapToken(dbFile)
  const server = await startServer(dbFile)
  const gateway = new MatterGateway({ options: { url: server.url }, env: { MATTER_TOKEN: token } })
  try {
    const tested = await gateway.call("matterSystem", "test", {})
    assert.equal(tested.ok, true)
    if (tested.ok) {
      assert.equal((tested.value as Record<string, unknown>)["authenticated"], true)
    }

    const empty = await gateway.call("matterIssues", "list", {})
    assert.equal(empty.ok, true)
    if (empty.ok) assert.deepEqual(empty.value, [])

    const created = await gateway.call("matterIssues", "create", {
      request: {
        requestId: "it-issue-1",
        title: "Integration issue",
        issueType: "task",
        priority: "p1",
        labels: ["auth"],
        md: "Initial body",
      },
    })
    assert.equal(created.ok, true)
    const issue = (created.ok ? created.value : undefined) as Record<string, unknown>
    const issueId = String(issue["id"])
    assert.equal(issueId, "ISS-1")
    assert.equal(issue["status"], "todo")

    const detail = await gateway.call("matterIssues", "get", { issueId })
    assert.equal(detail.ok, true)
    if (detail.ok) {
      const value = detail.value as { issue: Record<string, unknown>; links: unknown[] }
      assert.equal(value.issue["title"], "Integration issue")
      assert.deepEqual(value.links, [])
    }

    const updated = await gateway.call("matterIssues", "update", {
      request: { issueId, baseRev: 1, patch: { title: "Updated issue", priority: "p0" } },
    })
    assert.equal(updated.ok, true)
    if (updated.ok) {
      const value = updated.value as Record<string, unknown>
      assert.equal(value["title"], "Updated issue")
      assert.equal(value["priority"], "p0")
      assert.equal(value["rev"], 2)
    }

    const content = await gateway.call("matterIssues", "updateContent", {
      request: { issueId, baseContentRev: 1, md: "# Updated body\n\nWith details." },
    })
    assert.equal(content.ok, true)
    if (content.ok) assert.equal((content.value as Record<string, unknown>)["contentRev"], 2)

    const forEditor = await gateway.call("matterIssues", "getForEditor", { issueId })
    assert.equal(forEditor.ok, true)
    if (forEditor.ok) {
      const value = forEditor.value as Record<string, unknown>
      assert.equal(value["md"], "# Updated body\n\nWith details.")
      assert.equal(typeof value["blocksJson"], "string")
      assert.equal(Array.isArray(JSON.parse(String(value["blocksJson"]))), true)
    }

    const document = await gateway.call("matterDocuments", "create", {
      request: { requestId: "it-doc-1", kind: "doc", source: "matter", title: "Deliverable doc", md: "# Done" },
    })
    assert.equal(document.ok, true)
    const documentValue = (document.ok ? document.value : undefined) as Record<string, unknown>
    const docId = String(documentValue["id"])

    const linked = await gateway.call("matterIssues", "linkDocument", {
      request: { issueId, documentId: docId, role: "deliverable" },
    })
    assert.equal(linked.ok, true)

    const refs = await gateway.call("matterReferences", "issueReferences", { issueId })
    assert.equal(refs.ok, true)
    if (refs.ok) {
      const value = refs.value as { status: string; linkedDocuments?: Array<Record<string, unknown>> }
      assert.equal(["ok", "unavailable"].includes(value.status), true)
      if (value.status === "ok") {
        assert.equal(value.linkedDocuments?.some(item => item["documentId"] === docId && item["role"] === "deliverable"), true)
      }
    }

    const beforeDone = await gateway.call("matterIssues", "get", { issueId })
    assert.equal(beforeDone.ok, true)
    const currentRev = Number((beforeDone.ok ? (beforeDone.value as { issue: Record<string, unknown> }).issue["rev"] : 0))
    const done = await gateway.call("matterIssues", "setStatus", {
      request: { issueId, baseRev: currentRev, status: "done" },
    })
    assert.equal(done.ok, true)
    if (done.ok) assert.equal((done.value as Record<string, unknown>)["status"], "done")

    // A second issue cannot close without a deliverable or a recorded reason.
    const createdSecond = await gateway.call("matterIssues", "create", {
      request: { requestId: "it-issue-2", title: "Second issue", issueType: "bug" },
    })
    assert.equal(createdSecond.ok, true)
    const second = (createdSecond.ok ? createdSecond.value : undefined) as Record<string, unknown>
    const blocked = await gateway.call("matterIssues", "setStatus", {
      request: { issueId: String(second["id"]), baseRev: Number(second["rev"]), status: "done" },
    })
    assert.equal(blocked.ok, false)
    if (!blocked.ok) assert.equal(blocked.error.code, "issue/deliverable-required")
    const closedWithReason = await gateway.call("matterIssues", "setStatus", {
      request: { issueId: String(second["id"]), baseRev: Number(second["rev"]), status: "done", noDeliverableReason: "No archived output" },
    })
    assert.equal(closedWithReason.ok, true)

    // Event bridge reads the real SSE stream and returns retained outbox frames.
    let polled: EventPollResult | undefined
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) {
      const poll = await gateway.call("matterEvents", "poll", { since: 0, limit: 50 })
      if (poll.ok) {
        const value = poll.value as EventPollResult
        if (value.events.length > 0) {
          polled = value
          break
        }
      }
      await new Promise<void>(resolve => setTimeout(resolve, 50))
    }
    assert.ok(polled, "SSE frames were consumed through matterEvents/poll")
    assert.equal(polled?.reset, false)
    assert.ok((polled?.events.length ?? 0) > 0)
    assert.equal(polled?.events.some(frame => frame.entityKind === "issue" || frame.type.startsWith("issue/") || frame.type.startsWith("document/")), true)

    // Revoked/invalid tokens surface as matter/unauthorized with no token leakage.
    const badGateway = new MatterGateway({ options: { url: server.url }, env: { MATTER_TOKEN: "definitely-wrong" } })
    try {
      const unauthorized = await badGateway.call("matterIssues", "list", {})
      assert.equal(unauthorized.ok, false)
      if (!unauthorized.ok) assert.equal(unauthorized.error.code, PLUGIN_ERROR_CODES.unauthorized)
      const status = await badGateway.call("matterSystem", "status", {})
      assert.equal(status.ok, true)
      if (status.ok) assert.equal(JSON.stringify(status.value).includes("definitely-wrong"), false)
    } finally {
      await badGateway.stop()
    }
  } finally {
    await gateway.stop()
    await server.stop()
    rmSync(dbFile, { force: true })
    rmSync(`${dbFile}-wal`, { force: true })
    rmSync(`${dbFile}-shm`, { force: true })
    rmSync(path.join(dir, ".server-lock"), { force: true })
  }
})
