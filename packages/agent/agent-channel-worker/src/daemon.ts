/** Long-running worker daemon configuration and launchd plist rendering. */

import type { ChannelMember } from "@matter/agent-channel"
import { resolveWorkerToken, type KeychainReader, type WorkerTokenSource } from "./credentials.ts"
import { ChannelWorker, type ChannelWorkerRuntime, type WorkerOptions } from "./index.ts"
import { RemoteWorkerChannelClient } from "./remote-client.ts"
import { DshAcpRuntime } from "./dsh-acp.ts"
import { OpenCodeCliRuntime } from "./opencode-cli.ts"

export interface WorkerDaemonConfig {
  readonly member: ChannelMember
  readonly baseUrl: string
  readonly token: WorkerTokenSource
  readonly runtime:
    | { readonly kind: "dsh"; readonly command: string; readonly cwd: string; readonly profile?: string; readonly timeoutMs?: number; readonly permission?: "deny" | "allow-once" }
    | { readonly kind: "opencode"; readonly command: string; readonly cwd: string; readonly sessionId: string; readonly timeoutMs?: number; readonly model?: string; readonly agent?: string; readonly autoApprove?: boolean }
  readonly workerId?: string
  readonly heartbeatMs?: number
  readonly pollMs?: number
  readonly onError?: (error: unknown) => void
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== ""

/** Parse and validate a JSON daemon configuration file (secrets are references, not literals). */
export function parseWorkerDaemonConfig(raw: unknown): WorkerDaemonConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("worker config must be a JSON object")
  const r = raw as Record<string, unknown>
  const member = r["member"] as Record<string, unknown> | undefined
  if (member === undefined || !text(member["memberId"]) || !["owner", "admin", "member", "viewer"].includes(String(member["role"]))) throw new Error("worker config member needs memberId and role")
  if (!text(r["baseUrl"]) || !/^https?:\/\//.test(r["baseUrl"])) throw new Error("worker config baseUrl must be http(s) URL")
  const tokenRaw = r["token"] as Record<string, unknown> | undefined
  const token: WorkerTokenSource = {
    ...(text(tokenRaw?.["envVar"]) ? { envVar: tokenRaw?.["envVar"] as string } : {}),
    ...(tokenRaw?.["keychain"] !== undefined ? { keychain: tokenRaw?.["keychain"] as { service: string; account: string } } : {}),
  }
  if (token.envVar === undefined && token.keychain === undefined) throw new Error("worker config token needs envVar or keychain; literal PATs are not accepted")
  if ("pat" in r || "tokenSecret" in r) throw new Error("worker config must not contain a literal PAT")
  const rt = r["runtime"] as Record<string, unknown> | undefined
  if (rt === undefined || (rt["kind"] !== "dsh" && rt["kind"] !== "opencode") || !text(rt["command"]) || !text(rt["cwd"])) throw new Error("worker config runtime needs kind, command and cwd")
  if (rt["kind"] === "opencode" && !text(rt["sessionId"])) throw new Error("opencode runtime needs dedicated sessionId")
  if ((token.keychain as { service?: unknown; account?: unknown } | undefined) !== undefined) {
    const k = token.keychain as { service?: unknown; account?: unknown }
    if (!text(k.service) || !text(k.account)) throw new Error("token keychain needs service and account")
  }
  return {
    member: { memberId: member["memberId"] as string, role: member["role"] as ChannelMember["role"] },
    baseUrl: r["baseUrl"] as string,
    token,
    runtime: rt as unknown as WorkerDaemonConfig["runtime"],
    ...(text(r["workerId"]) ? { workerId: r["workerId"] as string } : {}),
    ...(typeof r["heartbeatMs"] === "number" ? { heartbeatMs: r["heartbeatMs"] } : {}),
    ...(typeof r["pollMs"] === "number" ? { pollMs: r["pollMs"] } : {}),
  }
}

/** Build a live daemon worker from config, resolving the PAT only at start. */
export function createDaemonWorker(config: WorkerDaemonConfig, env: NodeJS.ProcessEnv = process.env, exec?: KeychainReader): ChannelWorker {
  const token = resolveWorkerToken(config.token, env, exec)
  const client = new RemoteWorkerChannelClient({ baseUrl: config.baseUrl, token })
  const runtime: ChannelWorkerRuntime = config.runtime.kind === "dsh"
    ? new DshAcpRuntime(config.runtime)
    : new OpenCodeCliRuntime(config.runtime)
  const options: WorkerOptions = {
    member: config.member, client, runtime,
    ...(config.workerId === undefined ? {} : { workerId: config.workerId }),
    heartbeatMs: config.heartbeatMs ?? 60_000,
    pollMs: config.pollMs ?? 500,
    ...(config.onError === undefined ? {} : { onError: config.onError }),
  }
  return new ChannelWorker(options)
}

/** Run until launchd/user sends SIGTERM/SIGINT or the supplied signal aborts. */
export async function runWorkerDaemon(config: WorkerDaemonConfig, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env, exec?: KeychainReader): Promise<void> {
  const worker = createDaemonWorker(config, env, exec)
  await worker.run(signal)
}

const xml = (value: string): string => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("\"", "&quot;").replaceAll("'", "&apos;")

export interface LaunchdWorkerSpec {
  /** Unique launchd job label, e.g. local.matter.agent-channel.worker.opencode. */
  readonly label: string
  /** Absolute executable + args; usually bun/node + worker-daemon.mjs. */
  readonly programArguments: readonly string[]
  readonly workingDirectory?: string
  /** Non-secret environment only; never include PAT literals. */
  readonly environment?: Readonly<Record<string, string>>
  readonly runAtLoad?: boolean
  readonly keepAlive?: boolean
  readonly logPath?: string
}

/** Render a user LaunchAgent plist. Installation into ~/Library/LaunchAgents is deployment-owned. */
export function renderLaunchdPlist(spec: LaunchdWorkerSpec): string {
  if (!/^[A-Za-z0-9._-]+$/.test(spec.label) || spec.programArguments.length === 0) throw new Error("launchd label and programArguments are required")
  for (const [key, value] of Object.entries(spec.environment ?? {})) {
    if (/PAT|TOKEN|SECRET|PASSWORD/i.test(key) || /gho_|Bearer\s|channel\.work/.test(value)) throw new Error(`launchd environment ${key} must not contain secrets; use token.envVar/keychain reference`)
  }
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>', '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>', `  <key>Label</key><string>${xml(spec.label)}</string>`, '  <key>ProgramArguments</key><array>',
    ...spec.programArguments.map(arg => `    <string>${xml(arg)}</string>`), '  </array>',
    ...(spec.workingDirectory === undefined ? [] : ['  <key>WorkingDirectory</key>', `  <string>${xml(spec.workingDirectory)}</string>`]),
    ...(Object.keys(spec.environment ?? {}).length === 0 ? [] : ['  <key>EnvironmentVariables</key><dict>', ...Object.entries(spec.environment ?? {}).flatMap(([k, v]) => [`    <key>${xml(k)}</key>`, `    <string>${xml(v)}</string>`]), '  </dict>']),
    `  <key>RunAtLoad</key><${spec.runAtLoad === false ? "false" : "true"}/>`, `  <key>KeepAlive</key><${spec.keepAlive === false ? "false" : "true"}/>`,
    ...(spec.logPath === undefined ? [] : ['  <key>StandardOutPath</key>', `  <string>${xml(spec.logPath)}</string>`, '  <key>StandardErrorPath</key>', `  <string>${xml(spec.logPath)}</string>`]),
    '</dict></plist>', '',
  ]
  return lines.join("\n")
}
