/**
 * End-to-end permission matrix check on a real DSH profile.
 *
 * Builds an isolated `DSH_HOME`, mounts the Matter storage provider, the three
 * controllers and the Bearer provider into its `web` profile, seeds one owner plus
 * three members (a human viewer, a human member, an agent member), then drives the
 * Remote surface with each personal token.
 *
 * This is the only place the four P4 exit criteria can actually be observed:
 * two non-owner principals walking the matrix, human and agent agreeing at the same
 * role, revocation taking effect on the next call, and over-reach being refused.
 * It needs the desktop app's bundled `dsh`, so it does not run in CI; CI covers the
 * Context-level assembly instead.
 *
 * Usage:
 *   node --import tsx packages/identity/auth-host/scripts/profile-check.ts
 *   node --import tsx packages/identity/auth-host/scripts/profile-check.ts -- --json
 *
 * @module @matter/auth-host/scripts/profile-check
 */

import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createIdentityService, type IdentityService } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, "..", "..", "..", "..")

/** Where the desktop app keeps its bundled runtime. */
const APP = "/Users/dylan/AItools/apps/DeepSeek Harness.app"
const ELECTRON = join(APP, "Contents", "MacOS", "DeepSeek Harness")
const ASAR = join(APP, "Contents", "Resources", "app.asar")
const DSH_BIN = join(ASAR, "dsh", "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js")

/** One seeded principal and its token. */
interface Seat {
  readonly label: string
  readonly userId: string
  readonly token: string
  readonly role: "viewer" | "member"
}

/** One observed call. */
interface Observation {
  readonly label: string
  readonly endpoint: string
  readonly ok: boolean
  readonly code?: string
  readonly reason?: string
  readonly value?: unknown
}

/** Everything the check observed. */
interface Report {
  readonly context: string
  readonly seats: readonly { readonly label: string; readonly role: string; readonly kind: string }[]
  readonly observations: readonly Observation[]
  readonly passed: readonly string[]
  readonly failed: readonly string[]
}

/**
 * Run a command and return its stdout.
 * @param command - executable.
 * @param args - arguments.
 * @param env - environment overrides.
 * @returns stdout.
 */
function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv): string {
  return execFileSync(command, [...args], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
}

/**
 * Seed the owner and three seats in one database.
 * @param db - open database.
 * @returns the identity service and the seats.
 */
function seed(db: MatterDb): { readonly identity: IdentityService; readonly seats: readonly Seat[] } {
  const identity = createIdentityService(db)
  identity.createOwner({
    requestId: "owner",
    email: "owner@example.com",
    name: "Owner",
    workspaceSlug: "matter",
    workspaceName: "Matter",
  })
  const wanted: readonly { readonly label: string; readonly role: "viewer" | "member"; readonly kind: "human" | "agent" }[] = [
    { label: "viewer (human)", role: "viewer", kind: "human" },
    { label: "member (human)", role: "member", kind: "human" },
    { label: "member (agent)", role: "member", kind: "agent" },
  ]
  const seats: Seat[] = wanted.map((seedSeat, index) => {
    const added = identity.addMember({
      requestId: `seat-${String(index)}`,
      workspaceId: "WS-1",
      email: `seat${String(index)}@example.com`,
      name: seedSeat.label,
      role: seedSeat.role,
      kind: seedSeat.kind,
    })
    const token = identity.createPersonalToken({
      requestId: `pat-${String(index)}`,
      userId: added.userId,
      name: seedSeat.label,
      scopes: [],
    })
    return { label: seedSeat.label, role: seedSeat.role, userId: added.userId, token: token.token }
  })
  return { identity, seats }
}

/**
 * Exchange one RPC over the local API with a Bearer token.
 * @param port - server port.
 * @param token - personal access token.
 * @param endpoint - `<namespace>/<method>`.
 * @param args - wire arguments.
 * @returns the parsed response body.
 */
async function call(port: number, token: string, endpoint: string, args: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${String(port)}/api/${endpoint}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      type: "client-request",
      rpcId: `r-${endpoint}`,
      method: endpoint,
      payload: { args },
    }),
  })
  const text = await response.text()
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>
    return response.ok ? parsed : { status: response.status, text, ...parsed }
  } catch {
    return { status: response.status, text: text.slice(0, 200) }
  }
}

/**
 * Read the outcome of one call.
 * @param body - response body.
 * @returns ok / code / reason.
 */
function outcomeOf(body: Record<string, unknown>): { ok: boolean; code?: string; reason?: string } {
  const result = body["result"] as { ok?: boolean; error?: { code?: string; details?: { reason?: string } } } | undefined
  if (result === undefined) {
    const status = typeof body["status"] === "number" ? body["status"] : 0
    return { ok: false, code: `http/${String(status)}` }
  }
  if (result.ok === true) return { ok: true }
  return {
    ok: false,
    ...(result.error?.code === undefined ? {} : { code: result.error.code }),
    ...(result.error?.details?.reason === undefined ? {} : { reason: result.error.details.reason }),
  }
}

/**
 * Run the whole check.
 * @returns the report.
 */
export async function runProfileCheck(): Promise<Report> {
  const home = mkdtempSync(join(tmpdir(), "matter-p4d2-"))
  const profile = join(home, "profiles", "web")
  mkdirSync(profile, { recursive: true })
  const dbFile = join(home, "data", "matter.sqlite")
  mkdirSync(dirname(dbFile), { recursive: true })
  const port = 3877

  writeFileSync(join(profile, "package.json"), JSON.stringify({
    name: "dsh-profile-web",
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"] } },
  }, null, 2))
  writeFileSync(join(profile, "cordis.yml"), "[]\n")
  writeFileSync(join(profile, "cordis.patch.yml"), [
    "- insert:",
    "    - id: matter-storage-sqlite",
    "      name: '@matter/storage-sqlite/host'",
    "      config:",
    `        file: ${dbFile}`,
    "        workspaceId: WS-1",
    "    - id: matter-auth-host",
    "      name: '@matter/auth-host'",
    "      config:",
    "        workspaceId: WS-1",
    "    - id: matter-project-controller",
    "      name: '@matter/project-controller/host'",
    "      config:",
    "        workspaceId: WS-1",
    "    - id: matter-issue-controller",
    "      name: '@matter/issue-controller/host'",
    "      config:",
    "        workspaceId: WS-1",
    "    - id: matter-document-controller",
    "      name: '@matter/document-controller/host'",
    "      config:",
    "        workspaceId: WS-1",
    "    - id: matter-references-controller",
    "      name: '@matter/references-controller/host'",
    "      config:",
    "        workspaceId: WS-1",
    "",
  ].join("\n"))

  const env = { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: "1" }
  for (const pkg of [
    "storage/storage-sqlite",
    "identity/auth-host",
    "api/project-controller",
    "api/issue-controller",
    "api/document-controller",
    "api/references-controller",
  ]) {
    run(ELECTRON, [DSH_BIN, "plugin", "--profile", "web", "add", `link:${join(repo, "packages", pkg)}`], env)
  }

  // Seed after the packages resolve, before the server starts: the same file the
  // provider will open.
  const db = openMatterDb({ file: dbFile, workspaceId: "WS-1" })
  const { identity, seats } = seed(db)
  db.close()

  const child: ChildProcess = spawn(ELECTRON, [DSH_BIN, "--profile", "web", "--no-open", "--port", String(port)], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  })
  const log: string[] = []
  child.stdout?.on("data", (chunk: Buffer) => log.push(chunk.toString()))
  child.stderr?.on("data", (chunk: Buffer) => log.push(chunk.toString()))

  try {
    // Wait for the listening line rather than sleeping a fixed amount.
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline && !log.join("").includes(`:${String(port)}`)) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 500))
    }
    if (!log.join("").includes(`:${String(port)}`)) {
      throw new Error(`profile did not start:\n${log.join("")}`)
    }

    const observations: Observation[] = []
    const record = async (label: string, token: string, endpoint: string, args: unknown): Promise<void> => {
      const body = await call(port, token, endpoint, args)
      const outcome = outcomeOf(body)
      observations.push({
        label,
        endpoint,
        ok: outcome.ok,
        ...(outcome.code === undefined ? {} : { code: outcome.code }),
        ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
        value: body["result"],
      })
    }

    const viewer = seats[0]
    const member = seats[1]
    const agent = seats[2]
    if (viewer === undefined || member === undefined || agent === undefined) throw new Error("seats missing")

    // Reads are open to every role.
    await record("viewer 读列表", viewer.token, "matterIssues/list", {})
    // Creating is a member action; a viewer must be refused by the policy.
    await record("viewer 建单（应拒）", viewer.token, "matterIssues/create", {
      request: { requestId: "v1", title: "viewer 越权", issueType: "task" },
    })
    await record("member 建单", member.token, "matterIssues/create", {
      request: { requestId: "m1", title: "member 建的", issueType: "task" },
    })
    // Trash maps to the wide delete action, which a member does not hold.
    await record("member 移入回收站（应拒）", member.token, "matterIssues/trash", { issueId: "ISS-1" })
    // Same role, other species: the agent must get exactly the member's answers.
    await record("agent 建单", agent.token, "matterIssues/create", {
      request: { requestId: "a1", title: "agent 建的", issueType: "task" },
    })
    await record("agent 移入回收站（应拒）", agent.token, "matterIssues/trash", { issueId: "ISS-1" })
    // Revocation: drop the membership, the next call with the same token is refused.
    const dbAgain = openMatterDb({ file: dbFile, workspaceId: "WS-1" })
    try {
      const identityAgain = createIdentityService(dbAgain)
      identityAgain.removeMember({ workspaceId: "WS-1", userId: member.userId })
    } finally {
      dbAgain.close()
    }
    await record("撤权后 member 读列表（应拒）", member.token, "matterIssues/list", {})

    const byLabel = (label: string): Observation | undefined => observations.find((item) => item.label === label)
    const passed: string[] = []
    const failed: string[] = []
    const expect = (name: string, condition: boolean): void => {
      if (condition) passed.push(name)
      else failed.push(name)
    }

    expect("viewer 可读列表", byLabel("viewer 读列表")?.ok === true)
    expect("viewer 越权建单被拒", byLabel("viewer 建单（应拒）")?.ok === false
      && byLabel("viewer 建单（应拒）")?.code === "remote-access/denied")
    expect("member 可建单", byLabel("member 建单")?.ok === true)
    expect("member 不能移入回收站", byLabel("member 移入回收站（应拒）")?.ok === false)
    expect("agent 与 member 同权（可建单）", byLabel("agent 建单")?.ok === true)
    expect("agent 与 member 同权（不能删除）", byLabel("agent 移入回收站（应拒）")?.ok === false)
    expect("撤权后同一 PAT 立即被拒", byLabel("撤权后 member 读列表（应拒）")?.code === "http/401")

    return {
      context: `dsh profile + @matter/auth-host + SQLite @ ${dbFile}`,
      seats: seats.map((seat) => ({ label: seat.label, role: seat.role, kind: seat.label.includes("agent") ? "agent" : "human" })),
      observations,
      passed,
      failed,
    }
  } finally {
    child.kill("SIGTERM")
    await new Promise((resolveWait) => setTimeout(resolveWait, 1500))
    if (!child.killed) child.kill("SIGKILL")
    rmSync(home, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].split("/").at(-1) ?? "")) {
  // The bundled dsh lives inside `app.asar`, a virtual path Node's `existsSync`
  // cannot see; the spawn itself is the check.
  void runProfileCheck()
      .then((report) => {
        if (process.argv.includes("--json")) {
          console.log(JSON.stringify(report, null, 2))
          return
        }
        console.log(`profile-check: ${report.context}`)
        console.log(`seats: ${report.seats.map((seat) => `${seat.label}(${seat.role}/${seat.kind})`).join(", ")}`)
        for (const observation of report.observations) {
          const verdict = observation.ok ? "ok" : `denied${observation.code === undefined ? "" : ` ${observation.code}`}`
          const reason = observation.reason === undefined ? "" : ` · ${observation.reason}`
          console.log(`  ${observation.label} → ${verdict}${reason}`)
        }
        console.log(`passed: ${String(report.passed.length)}  failed: ${String(report.failed.length)}`)
        for (const name of report.failed) console.log(`  ✗ ${name}`)
        if (report.failed.length > 0) process.exitCode = 1
      })
      .catch((error: unknown) => {
        console.error(error instanceof Error ? error.message : String(error))
        process.exitCode = 1
      })
}
