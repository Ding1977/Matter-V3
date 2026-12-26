import { spawn, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { GATEWAY_PROVIDER_IDS } from "../src/config.ts"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

function runCli(args: readonly string[], home?: string): { status: number | null; stdout: string; stderr: string } {
  const env = home === undefined ? process.env : { ...process.env, HOME: home, MATTER_GATEWAY_HOME: join(home, ".matter-llm-gateway") }
  const result = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 15_000, env })
  return { status: result.status, stdout: result.stdout, stderr: result.stderr }
}

function isolatedConfig(port = 0): Record<string, unknown> {
  const providers: Record<string, unknown> = {}
  for (const id of GATEWAY_PROVIDER_IDS) {
    providers[id] = id === "zai" ? { enabled: true } : { enabled: false }
  }
  return {
    version: 1,
    host: "127.0.0.1",
    port,
    auth: "required",
    adminKeyEnv: "CLI_TEST_ADMIN_KEY",
    catalogRefreshIntervalMs: 0,
    providers,
  }
}

describe("CLI entry", () => {
  it("prints usage and version", () => {
    const help = runCli(["--help"])
    expect(help.status).toBe(0)
    expect(help.stdout).toContain("Usage: llm-gateway")
    expect(help.stdout).toContain("--port")
    const version = runCli(["--version"])
    expect(version.status).toBe(0)
    expect(version.stdout.trim()).toBe("0.1.0")
  })

  it("fails fast on invalid arguments and wildcard hosts", () => {
    const dir = mkdtempSync(join(tmpdir(), "llm-gateway-cli-"))
    try {
      expect(runCli(["--port", "nope"], dir).status).toBe(1)
      expect(runCli(["--port", "99999"], dir).status).toBe(1)
      expect(runCli(["--unknown"], dir).status).toBe(1)
      const configPath = join(dir, "gateway.json")
      writeFileSync(configPath, JSON.stringify(isolatedConfig()))
      const wildcard = runCli(["--config", configPath, "--host", "0.0.0.0"], dir)
      expect(wildcard.status).toBe(1)
      expect(wildcard.stderr).toMatch(/wildcard|loopback/)
      const missing = runCli(["--config", join(dir, "missing.json")], dir)
      expect(missing.status).toBe(1)
      expect(missing.stderr).toMatch(/not found/)
      writeFileSync(configPath, JSON.stringify({ ...isolatedConfig(), providers: { deepseek: { apiKey: "sk-leak" } } }))
      const bad = runCli(["--config", configPath], dir)
      expect(bad.status).toBe(1)
      expect(bad.stderr).toMatch(/plaintext apiKey/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("starts, serves /healthz, and shuts down cleanly on SIGTERM", async () => {
    const dir = mkdtempSync(join(tmpdir(), "llm-gateway-cli-"))
    try {
      const configPath = join(dir, "gateway.json")
      writeFileSync(configPath, JSON.stringify(isolatedConfig(0)))
      const dataDir = join(dir, "data")
      const child = spawn(process.execPath, [CLI, "--config", configPath, "--port", "0", "--data-dir", dataDir], {
        env: { ...process.env, HOME: dir, MATTER_GATEWAY_HOME: dataDir },
        stdio: ["ignore", "pipe", "pipe"],
      })
      let output = ""
      const port = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`CLI did not start in time: ${output}`)), 15_000)
        const onData = (chunk: Buffer): void => {
          output += chunk.toString("utf8")
          const match = /listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(output)
          if (match?.[1] !== undefined) {
            clearTimeout(timer)
            resolve(Number(match[1]))
          }
        }
        child.stdout.on("data", onData)
        child.stderr.on("data", onData)
        child.once("exit", (code) => {
          clearTimeout(timer)
          reject(new Error(`CLI exited early with ${String(code)}: ${output}`))
        })
      })
      const health = await (await fetch(`http://127.0.0.1:${port}/healthz`)).json() as { ok: boolean; providers: { provider: string; models: number }[] }
      expect(health.ok).toBe(true)
      expect(health.providers.find((provider) => provider.provider === "zai")?.models).toBe(3)
      expect(output).not.toContain("sk-")
      const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)))
      child.kill("SIGTERM")
      expect(await exited).toBe(0)
      // The port is released after shutdown.
      await expect(fetch(`http://127.0.0.1:${port}/healthz`)).rejects.toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 25_000)
})
