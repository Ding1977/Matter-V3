/**
 * Deployment runner for one Matter Agent Channel host.
 *
 * First boot on an empty database initializes one owner, two remote worker
 * members, three scoped PATs and a channel; tokens are written only to
 * bootstrap.json (0600) for one-time distribution, then that file is removed.
 * Later boots need only config.json (port) and the persistent SQLite database.
 * The runner owns TLS termination and periodic lease/retry maintenance in a
 * single process; secrets never enter config.json, environment or logs.
 * Optional MATTER_HOST_BIND=127.0.0.1 restricts the backend to loopback for
 * a tailnet-only TLS ingress such as `tailscale serve`; default remains 0.0.0.0.
 */
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createAgentChannelService, createChannelScheduler, createChannelWebhookDispatcher } from "../../packages/agent/agent-channel/src/index.ts"
import { createIdentityService } from "../../packages/identity/identity/src/index.ts"
import { createMatterHttpsServer } from "../../packages/agent/mcp/src/http.ts"
import { openMatterDb } from "../../packages/storage/storage-sqlite/src/index.ts"

const base = join(homedir(), "Library/Application Support/matter-agent-channel")
const dbFile = join(base, "data/matter.sqlite"); mkdirSync(join(base, "data"), { recursive: true }); mkdirSync(join(base, "logs"), { recursive: true })
const fresh = !existsSync(dbFile)
const db = openMatterDb({ file: dbFile, workspaceId: "WS-1" })
const identity = createIdentityService(db)
if (fresh) {
  const bootFile = join(base, "bootstrap.json")
  const port = Number(process.env["MATTER_HOST_PORT"] ?? "7443")
  identity.createOwner({ requestId: "prod-owner", email: "owner@matter-mini.local", name: "Matter Mini Owner", workspaceSlug: "matter-mini", workspaceName: "Matter Mini", password: randomBytes(32).toString("base64url") })
  const oc = identity.addMember({ requestId: "prod-oc-air", workspaceId: "WS-1", email: "oc-air@matter-mini.local", name: "OpenCode Air", role: "member", kind: "agent" })
  const dsh = identity.addMember({ requestId: "prod-dsh-mini", workspaceId: "WS-1", email: "dsh-mini@matter-mini.local", name: "DSH Mini", role: "member", kind: "agent" })
  const ownerPat = identity.createPersonalToken({ requestId: "prod-owner-pat", userId: "USR-1", name: "owner-host", scopes: ["channel.read", "channel.post", "channel.manage"] })
  const ocPat = identity.createPersonalToken({ requestId: "prod-oc-pat", userId: oc.userId, name: "oc-air-worker-host", scopes: ["channel.work"] })
  const dshPat = identity.createPersonalToken({ requestId: "prod-dsh-pat", userId: dsh.userId, name: "dsh-mini-worker-host", scopes: ["channel.work"] })
  const channels = createAgentChannelService(db, { workspaceId: "WS-1" })
  const owner = { memberId: "USR-1", role: "owner" as const }
  const ch = channels.createChannel(owner, { requestId: "prod-channel", name: "Air ↔ Mini Production" })
  channels.addParticipant(owner, ch.id, oc.userId, "worker"); channels.addParticipant(owner, ch.id, dsh.userId, "worker")
  const boot = { port, channelId: ch.id, owner: { memberId: "USR-1", token: ownerPat.token }, ocAir: { memberId: oc.userId, token: ocPat.token }, dshMini: { memberId: dsh.userId, token: dshPat.token } }
  writeFileSync(bootFile, JSON.stringify(boot, null, 2), { mode: 0o600 })
  writeFileSync(join(base, "config.json"), JSON.stringify({ port }), { mode: 0o600 })
  console.log(`initialized Agent Channel database at ${dbFile}; moved issued credentials to bootstrap.json`)
}
const config = JSON.parse(readFileSync(join(base, "config.json"), "utf8")) as { port: number }
const key = readFileSync(join(base, "tls/server.key")); const cert = readFileSync(join(base, "tls/server.crt"))
const allowedOrigins = process.env["MATTER_ALLOWED_ORIGINS"]?.split(",").map(value => value.trim()).filter(value => value !== "")
const server = createMatterHttpsServer({ db, workspaceId: "WS-1", key, cert, ...(allowedOrigins === undefined || allowedOrigins.length === 0 ? {} : { allowedOrigins }) })
const maintenance = new AbortController()
const channels = createAgentChannelService(db, { workspaceId: "WS-1" })
const schedulerRun = createChannelScheduler({ client: channels, intervalMs: 1000, onError: error => console.error("maintenance error", error instanceof Error ? error.message : String(error)) }).run(maintenance.signal)
const webhookRun = createChannelWebhookDispatcher(db, { intervalMs: 1000, maxAttempts: 5, retryBaseMs: 30_000, retryMaxMs: 3_600_000, timeoutMs: 10_000, onError: error => console.error("webhook dispatcher error", error instanceof Error ? error.message : String(error)) }).run(maintenance.signal)
const bind = process.env["MATTER_HOST_BIND"] ?? "0.0.0.0"
if (bind !== "0.0.0.0" && bind !== "127.0.0.1") throw new Error("MATTER_HOST_BIND must be 0.0.0.0 or 127.0.0.1")
server.listen(config.port, bind, () => console.log(`matter-agent-channel host ready https://${bind}:${String(config.port)}`))
let closing = false
const shutdown = (): void => {
  if (closing) return; closing = true
  maintenance.abort()
  void Promise.allSettled([schedulerRun, webhookRun]).finally(() => server.close(() => { db.close(); process.exit(0) }))
}
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, shutdown)
