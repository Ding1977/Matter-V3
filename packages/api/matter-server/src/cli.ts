/**
 * Command-line entry for the standalone Matter data service.
 *
 * Server mode: `matter-server [--host <ip>] [--port <n>] [--db <file>] [--workspace <id>] [--repo-root <abs path> --repo-id <id>]`.
 * Offline admin mode: `matter-server admin <bootstrap|member add|token issue|token revoke> ...`.
 *
 * @module @matter/matter-server/cli
 */

import { execFileSync } from "node:child_process"
import { homedir } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { addMember, bootstrap, issueToken, revokeToken } from "./admin.ts"
import { startMatterServer, type MatterServerOptions } from "./server.ts"
import type { OidcConfig } from "@matter/auth-host/routes"

/** Default database path when `--db` is omitted. */
export function defaultDbFile(): string {
  return join(homedir(), ".dsh-matter-v3", "data", "matter.sqlite")
}

/** Parse repeated `--flag value` pairs into a record. */
function flagsOf(args: readonly string[]): Record<string, string> {
  const values: Record<string, string> = {}
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index]
    if (flag === undefined || !flag.startsWith("--")) throw new Error(`unexpected argument: ${String(flag)}`)
    const value = args[index + 1]
    if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${flag}`)
    values[flag.slice(2)] = value
    index += 1
  }
  return values
}

/**
 * Parse server flags into options.
 * @param args - arguments after the executable.
 * @returns validated server options.
 */
export function parseServerOptions(args: readonly string[]): MatterServerOptions {
  const flags = flagsOf(args)
  for (const key of Object.keys(flags)) {
    if (!["host", "port", "db", "workspace", "repo-root", "repo-id"].includes(key)) throw new Error(`unknown option --${key}`)
  }
  const hasRepoRoot = flags["repo-root"] !== undefined
  const hasRepoId = flags["repo-id"] !== undefined
  if (hasRepoRoot !== hasRepoId) throw new Error("--repo-root and --repo-id must be provided together")
  let repos: readonly { readonly repoId: string; readonly root: string }[] | undefined
  if (hasRepoRoot && hasRepoId) {
    const root = flags["repo-root"] as string
    const repoId = flags["repo-id"] as string
    if (!isAbsolute(root)) throw new Error(`--repo-root must be an absolute path: ${root}`)
    if (repoId.trim() === "") throw new Error("--repo-id must not be blank")
    repos = [{ repoId, root: resolve(root) }]
  }
  const port = flags["port"] === undefined ? 3211 : Number(flags["port"])
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`invalid --port: ${String(flags["port"])}`)
  const allowedOrigins = allowedOriginsFromEnv()
  const oidc = oidcConfigFromEnv()
  return {
    ...(flags["host"] === undefined ? {} : { host: flags["host"] }),
    port,
    dbFile: flags["db"] === undefined ? defaultDbFile() : resolve(flags["db"]),
    ...(flags["workspace"] === undefined ? {} : { workspaceId: flags["workspace"] }),
    ...(allowedOrigins === undefined ? {} : { allowedOrigins }),
    ...(oidc === undefined ? {} : { oidc }),
    ...(repos === undefined ? {} : { repos }),
  }
}


/** Read a trimmed non-empty environment variable. */
function envText(name: string, env: NodeJS.ProcessEnv): string | undefined {
  const value = env[name]?.trim()
  return value === undefined || value === "" ? undefined : value
}

/** Read an OIDC secret from env or the login Keychain without writing it to disk/logs. */
function readOidcSecret(directName: string, keychainAccountName: string, env: NodeJS.ProcessEnv): string | undefined {
  const direct = envText(directName, env)
  if (direct !== undefined) return direct
  const account = envText(keychainAccountName, env)
  if (account === undefined) return undefined
  const service = envText("MATTER_OIDC_KEYCHAIN_SERVICE", env) ?? "matter-agent-channel"
  const keychain = join(homedir(), "Library/Keychains/login.keychain-db")
  const value = execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-a", account, "-w", keychain], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  }).trim()
  if (value === "") throw new Error(`OIDC Keychain account ${account} is empty`)
  return value
}

/**
 * Build the optional browser OIDC config from `MATTER_OIDC_*` environment variables.
 * Returns undefined when no issuer is configured; secrets never enter config.json or logs.
 * @param env - environment source, defaults to `process.env`.
 * @returns OIDC config, or undefined when disabled.
 */
export function oidcConfigFromEnv(env: NodeJS.ProcessEnv = process.env): OidcConfig | undefined {
  const issuer = envText("MATTER_OIDC_ISSUER", env)
  if (issuer === undefined) return undefined
  const clientId = envText("MATTER_OIDC_CLIENT_ID", env)
  const redirectUri = envText("MATTER_OIDC_REDIRECT_URI", env)
  const transactionSecret = readOidcSecret("MATTER_OIDC_TRANSACTION_SECRET", "MATTER_OIDC_TRANSACTION_KEYCHAIN_ACCOUNT", env)
  if (clientId === undefined || redirectUri === undefined || transactionSecret === undefined) {
    throw new Error("OIDC requires MATTER_OIDC_CLIENT_ID, MATTER_OIDC_REDIRECT_URI and a transaction secret")
  }
  const clientSecret = readOidcSecret("MATTER_OIDC_CLIENT_SECRET", "MATTER_OIDC_CLIENT_SECRET_KEYCHAIN_ACCOUNT", env)
  const scopes = envText("MATTER_OIDC_SCOPES", env)?.split(/\s+/).filter(Boolean)
  const allowedAlgorithms = envText("MATTER_OIDC_ALLOWED_ALGORITHMS", env)?.split(",").map(value => value.trim()).filter(Boolean)
  const number = (name: string): number | undefined => {
    const raw = envText(name, env)
    if (raw === undefined) return undefined
    const value = Number(raw)
    if (!Number.isFinite(value)) throw new Error(`${name} must be numeric`)
    return value
  }
  const method = envText("MATTER_OIDC_TOKEN_AUTH_METHOD", env)
  if (method !== undefined && method !== "client_secret_basic" && method !== "client_secret_post" && method !== "none") {
    throw new Error("MATTER_OIDC_TOKEN_AUTH_METHOD is invalid")
  }
  return {
    issuer,
    clientId,
    redirectUri,
    transactionSecret,
    ...(clientSecret === undefined ? {} : { clientSecret }),
    ...(method === undefined ? {} : { tokenAuthMethod: method }),
    ...(scopes === undefined || scopes.length === 0 ? {} : { scopes }),
    ...(envText("MATTER_OIDC_PROVIDER", env) === undefined ? {} : { provider: envText("MATTER_OIDC_PROVIDER", env) }),
    ...(envText("MATTER_OIDC_DISPLAY_NAME", env) === undefined ? {} : { displayName: envText("MATTER_OIDC_DISPLAY_NAME", env) }),
    ...(envText("MATTER_OIDC_POST_LOGIN_REDIRECT", env) === undefined ? {} : { postLoginRedirect: envText("MATTER_OIDC_POST_LOGIN_REDIRECT", env) }),
    ...(allowedAlgorithms === undefined ? {} : { allowedAlgorithms }),
    ...(number("MATTER_OIDC_CLOCK_SKEW_SECONDS") === undefined ? {} : { clockSkewSeconds: number("MATTER_OIDC_CLOCK_SKEW_SECONDS") }),
    ...(number("MATTER_OIDC_HTTP_TIMEOUT_MS") === undefined ? {} : { httpTimeoutMs: number("MATTER_OIDC_HTTP_TIMEOUT_MS") }),
    ...(envText("MATTER_OIDC_ALLOW_INSECURE_LOOPBACK", env) === "1" ? { allowInsecureLoopback: true } : {}),
  }
}

/** Read CORS allow-list origins from MATTER_ALLOWED_ORIGINS. */
function allowedOriginsFromEnv(env: NodeJS.ProcessEnv = process.env): readonly string[] | undefined {
  const list = envText("MATTER_ALLOWED_ORIGINS", env)?.split(",").map(value => value.trim()).filter(value => value !== "")
  return list === undefined || list.length === 0 ? undefined : list
}

/** Print token-bearing results as deterministic lines. */
function printResult(result: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(result)) {
    if (value !== undefined) process.stdout.write(`${key}: ${String(value)}\n`)
  }
}

/** Run one offline admin command. */
function runAdmin(args: readonly string[]): number {
  const [group, ...rest] = args
  if (group === "bootstrap") {
    const flags = flagsOf(rest)
    if (flags["db"] === undefined || flags["email"] === undefined || flags["name"] === undefined) {
      throw new Error("usage: admin bootstrap --db <file> --email <email> --name <name> [--workspace <id>] [--workspace-name <name>] [--slug <slug>]")
    }
    for (const key of Object.keys(flags)) {
      if (!["db", "email", "name", "workspace", "workspace-name", "slug"].includes(key)) throw new Error(`unknown option --${key}`)
    }
    printResult({ ...bootstrap({
      dbFile: resolve(flags["db"]),
      email: flags["email"],
      name: flags["name"],
      ...(flags["workspace"] === undefined ? {} : { workspaceId: flags["workspace"] }),
      ...(flags["workspace-name"] === undefined ? {} : { workspaceName: flags["workspace-name"] }),
      ...(flags["slug"] === undefined ? {} : { workspaceSlug: flags["slug"] }),
    }) })
    return 0
  }
  if (group === "member" && rest[0] === "add") {
    const flags = flagsOf(rest.slice(1))
    if (flags["db"] === undefined || flags["workspace"] === undefined || flags["email"] === undefined || flags["name"] === undefined || flags["role"] === undefined) {
      throw new Error("usage: admin member add --db <file> --workspace <id> --email <email> --name <name> --role viewer|member|admin|owner [--kind human|agent]")
    }
    for (const key of Object.keys(flags)) {
      if (!["db", "workspace", "email", "name", "role", "kind"].includes(key)) throw new Error(`unknown option --${key}`)
    }
    const role = flags["role"]
    if (role !== "owner" && role !== "admin" && role !== "member" && role !== "viewer") throw new Error(`invalid --role: ${role}`)
    const kind = flags["kind"]
    if (kind !== undefined && kind !== "human" && kind !== "agent") throw new Error(`invalid --kind: ${kind}`)
    printResult({ ...addMember({
      dbFile: resolve(flags["db"]),
      workspaceId: flags["workspace"],
      email: flags["email"],
      name: flags["name"],
      role,
      ...(kind === undefined ? {} : { kind }),
    }) })
    return 0
  }
  if (group === "token" && rest[0] === "issue") {
    const flags = flagsOf(rest.slice(1))
    if (flags["db"] === undefined || flags["workspace"] === undefined || flags["login"] === undefined) {
      throw new Error("usage: admin token issue --db <file> --workspace <id> --login <email> [--name <label>]")
    }
    for (const key of Object.keys(flags)) {
      if (!["db", "workspace", "login", "name"].includes(key)) throw new Error(`unknown option --${key}`)
    }
    printResult({ ...issueToken({
      dbFile: resolve(flags["db"]),
      workspaceId: flags["workspace"],
      login: flags["login"],
      ...(flags["name"] === undefined ? {} : { name: flags["name"] }),
    }) })
    return 0
  }
  if (group === "token" && rest[0] === "revoke") {
    const flags = flagsOf(rest.slice(1))
    if (flags["db"] === undefined || flags["workspace"] === undefined || flags["login"] === undefined || flags["token-id"] === undefined) {
      throw new Error("usage: admin token revoke --db <file> --workspace <id> --login <email> --token-id <id>")
    }
    for (const key of Object.keys(flags)) {
      if (!["db", "workspace", "login", "token-id"].includes(key)) throw new Error(`unknown option --${key}`)
    }
    const revoked = revokeToken({
      dbFile: resolve(flags["db"]),
      workspaceId: flags["workspace"],
      login: flags["login"],
      tokenId: flags["token-id"],
    })
    printResult({ revoked })
    return 0
  }
  throw new Error("unknown admin command; expected bootstrap, member add, token issue or token revoke")
}

/**
 * Run the CLI with the given arguments.
 * @param args - arguments after the executable.
 * @returns process exit code.
 */
export async function runCli(args: readonly string[]): Promise<number> {
  try {
    if (args[0] === "admin") return runAdmin(args.slice(1))
    if (args.includes("--help") || args.includes("-h")) {
      process.stdout.write([
        "usage: matter-server [--host <ip>] [--port <port>] [--db <file>] [--workspace <id>] [--repo-root <abs path> --repo-id <id>]",
        "       matter-server admin bootstrap --db <file> --email <email> --name <name> [--workspace <id>]",
        "       matter-server admin member add --db <file> --workspace <id> --email <email> --name <name> --role <role>",
        "       matter-server admin token issue --db <file> --workspace <id> --login <email> [--name <label>]",
        "       matter-server admin token revoke --db <file> --workspace <id> --login <email> --token-id <id>",
        "",
      ].join("\n"))
      return 0
    }
    const options = parseServerOptions(args)
    const running = await startMatterServer(options)
    process.stdout.write(`matter-server: listening on ${running.url} (workspace ${options.workspaceId ?? "default"}, db ${options.dbFile})\n`)
    await new Promise<void>((resolveStop) => {
      const stop = (): void => { void running.close().then(resolveStop) }
      process.once("SIGINT", stop)
      process.once("SIGTERM", stop)
    })
    return 0
  } catch (error) {
    process.stderr.write(`matter-server: ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void runCli(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
