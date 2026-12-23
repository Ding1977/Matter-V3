#!/usr/bin/env node
/**
 * Command-line entry for the unified model gateway.
 * Flags: --port, --host, --config, --data-dir, --help, --version.
 *
 * @module @matter/llm-gateway/cli
 */

import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { GATEWAY_VERSION, defaultDataDir } from "./config.ts"
import { createLogger, safeMessage } from "./logs.ts"
import { createGateway } from "./server.ts"

interface CliArgs {
  readonly port?: number
  readonly host?: string
  readonly config?: string
  readonly dataDir?: string
  readonly help?: boolean
  readonly version?: boolean
}

const USAGE = `Usage: llm-gateway [options]

Options:
  --port <n>        Listen port (default 4320; 0 picks an ephemeral port)
  --host <addr>     Loopback bind address: 127.0.0.1, ::1, or localhost
  --config <path>   Path to gateway.json (default <data-dir>/gateway.json)
  --data-dir <dir>  Gateway data directory (default $MATTER_GATEWAY_HOME or ~/.matter-llm-gateway)
  --version         Print the gateway version
  --help            Show this help
`

export function usage(): string {
  return USAGE
}

/** Parse CLI arguments; throws Error with a readable message on invalid input. */
export function parseCliArgs(argv: readonly string[]): CliArgs {
  const out: { port?: number; host?: string; config?: string; dataDir?: string; help?: boolean; version?: boolean } = {}
  for (let index = 0; index < argv.length; index += 1) {
    const raw = argv[index] ?? ""
    const [flag, inline] = raw.includes("=") ? [raw.slice(0, raw.indexOf("=")), raw.slice(raw.indexOf("=") + 1)] : [raw, undefined]
    const next = (): string => {
      if (inline !== undefined) return inline
      const value = argv[index + 1]
      if (value === undefined) throw new Error(`missing value for ${flag}`)
      index += 1
      return value
    }
    switch (flag) {
      case "--help":
      case "-h":
        out.help = true
        break
      case "--version":
      case "-v":
        out.version = true
        break
      case "--port": {
        const value = next()
        const port = Number(value)
        if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`invalid port ${JSON.stringify(value)}`)
        out.port = port
        break
      }
      case "--host":
        out.host = next()
        break
      case "--config":
        out.config = next()
        break
      case "--data-dir":
        out.dataDir = next()
        break
      default:
        throw new Error(`unknown option ${JSON.stringify(raw)}`)
    }
  }
  return out
}

/** Run the CLI; resolves with the process exit code after shutdown. */
export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  let args: CliArgs
  try {
    args = parseCliArgs(argv)
  } catch (error) {
    process.stderr.write(`llm-gateway: ${safeMessage(error, 300)}\n${USAGE}`)
    return 1
  }
  if (args.help === true) {
    process.stdout.write(USAGE)
    return 0
  }
  if (args.version === true) {
    process.stdout.write(`${GATEWAY_VERSION}\n`)
    return 0
  }
  const logger = createLogger()
  const dataDir = args.dataDir ?? defaultDataDir(process.env)
  let gateway
  try {
    gateway = createGateway({
      dataDir,
      ...(args.config === undefined ? {} : { configPath: args.config }),
      ...(args.host === undefined ? {} : { host: args.host }),
      ...(args.port === undefined ? {} : { port: args.port }),
      logger,
    })
    await gateway.start()
  } catch (error) {
    process.stderr.write(`llm-gateway: ${safeMessage(error, 300)}\n`)
    return 1
  }
  await new Promise<void>((resolveShutdown) => {
    let stopping = false
    const shutdown = (signal: string): void => {
      if (stopping) return
      stopping = true
      logger.info(`received ${signal}, shutting down`)
      void gateway.close().finally(() => resolveShutdown())
    }
    process.once("SIGINT", () => shutdown("SIGINT"))
    process.once("SIGTERM", () => shutdown("SIGTERM"))
  })
  return 0
}

const invokedDirectly = process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (invokedDirectly) {
  void main().then((code) => {
    if (code !== 0) process.exitCode = code
  })
}
