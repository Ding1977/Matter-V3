/**
 * Command-line entry for the standalone Matter data service.
 *
 * Server mode: `matter-server [--host <ip>] [--port <n>] [--db <file>] [--workspace <id>]`.
 * Offline admin mode: `matter-server admin <bootstrap|member add|token issue|token revoke> ...`.
 *
 * @module @matter/matter-server/cli
 */

import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { addMember, bootstrap, issueToken, revokeToken } from "./admin.ts"
import { startMatterServer, type MatterServerOptions } from "./server.ts"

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
    if (!["host", "port", "db", "workspace"].includes(key)) throw new Error(`unknown option --${key}`)
  }
  const port = flags["port"] === undefined ? 3211 : Number(flags["port"])
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`invalid --port: ${String(flags["port"])}`)
  return {
    ...(flags["host"] === undefined ? {} : { host: flags["host"] }),
    port,
    dbFile: flags["db"] === undefined ? defaultDbFile() : resolve(flags["db"]),
    ...(flags["workspace"] === undefined ? {} : { workspaceId: flags["workspace"] }),
  }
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
        "usage: matter-server [--host <ip>] [--port <port>] [--db <file>] [--workspace <id>]",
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
