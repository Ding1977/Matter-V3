import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentModel } from "@matter/llm-agent"
import { FakeAgentUpstream, type FakeAgentScript } from "@matter/llm-agent/testing"
import { GATEWAY_PROVIDER_IDS, parseGatewayConfig, type GatewayConfig, type GatewayProviderId, type ProviderConfig } from "../src/config.ts"
import { silentLogger } from "../src/logs.ts"
import { createGateway, type Gateway, type GatewayAddress, type GatewayOptions } from "../src/server.ts"

/** Default test environment: real-looking secrets that must never appear in logs or JSONL. */
export const TEST_ENV: Readonly<Record<string, string>> = {
  TEST_DEEPSEEK_KEY: "sk-test-deepseek-secret",
  TEST_ZAI_KEY: "sk-test-zai-secret",
  TEST_MINIMAX_KEY: "sk-test-minimax-secret",
  TEST_OPENCODE_KEY: "sk-test-opencode-secret",
  TEST_COMMANDCODE_KEY: "sk-test-commandcode-secret",
  TEST_VOLC_KEY: "sk-test-volc-secret",
  TEST_WORKBUDDY_KEY: "sk-test-workbuddy-secret",
}

export interface TestConfigOptions {
  readonly enabled?: readonly GatewayProviderId[]
  readonly providers?: Partial<Record<GatewayProviderId, Partial<ProviderConfig> & { readonly enabled?: boolean }>> | Record<string, Record<string, unknown>>
  readonly adminKey?: string
  readonly refreshMs?: number
  readonly pricing?: unknown
  readonly upstreamTimeoutMs?: number
}

/** Build a validated config; providers not listed in `enabled` are disabled. */
export function testConfig(options: TestConfigOptions = {}): GatewayConfig {
  const providers: Record<string, unknown> = {}
  for (const id of GATEWAY_PROVIDER_IDS) {
    const enabled = options.enabled === undefined ? false : options.enabled.includes(id)
    providers[id] = { enabled, ...((options.providers as Record<string, Record<string, unknown>> | undefined)?.[id] ?? {}) }
  }
  return parseGatewayConfig({
    version: 1,
    host: "127.0.0.1",
    port: 0,
    auth: "required",
    adminKeyEnv: "TEST_GATEWAY_ADMIN_KEY",
    catalogRefreshIntervalMs: options.refreshMs ?? 0,
    upstreamTimeoutMs: options.upstreamTimeoutMs ?? 2_000,
    ...(options.pricing === undefined ? {} : { pricing: options.pricing }),
    ...(options.adminKey === undefined ? {} : { adminKey: options.adminKey }),
    providers,
  })
}

/** Alias kept for the provider-override style used by some tests. */
export function buildTestConfig(overrides: Record<string, Record<string, unknown> | false> = {}): GatewayConfig {
  const providers: Record<string, Record<string, unknown>> = {}
  for (const id of GATEWAY_PROVIDER_IDS) providers[id] = { enabled: false }
  for (const [id, value] of Object.entries(overrides)) {
    if (value === false) providers[id] = { enabled: false }
    else providers[id] = { enabled: true, ...value }
  }
  return parseGatewayConfig({
    version: 1,
    host: "127.0.0.1",
    port: 0,
    auth: "required",
    adminKeyEnv: "TEST_GATEWAY_ADMIN_KEY",
    catalogRefreshIntervalMs: 0,
    upstreamTimeoutMs: 2_000,
    providers,
  })
}

export interface TestGateway {
  readonly gateway: Gateway
  readonly address: GatewayAddress
  readonly dir: string
  readonly env: Record<string, string | undefined>
  close(): Promise<void>
}

/** Start a gateway on an ephemeral loopback port with a temporary data directory. */
export async function startGateway(options: GatewayOptions & { readonly dir?: string } = {}): Promise<TestGateway> {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), "llm-gateway-test-"))
  const env = options.env ?? {}
  const gateway = createGateway({
    dataDir: dir,
    port: 0,
    host: "127.0.0.1",
    env: {},
    useLocalCliCredentials: false,
    readKeychain: () => undefined,
    logger: silentLogger,
    config: testConfig(),
    ...options,
  })
  const address = await gateway.listen()
  return {
    gateway,
    address,
    dir,
    env,
    close: async () => {
      await gateway.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

export function fakeModels(overrides: Partial<AgentModel> = {}): readonly AgentModel[] {
  return [{
    id: "fake-large",
    name: "Fake Large",
    contextWindow: 200_000,
    maxTokens: 8_192,
    inputModalities: ["text"],
    toolCall: true,
    parallelToolCalls: true,
    reasoning: {
      efforts: [
        { id: "low", name: "Low", wire: "low" },
        { id: "high", name: "High", wire: "high" },
      ],
      defaultEffort: "low",
    },
    ...overrides,
  }]
}

export function fakeAgent(script: FakeAgentScript = {}): FakeAgentUpstream {
  return new FakeAgentUpstream({ models: fakeModels(), ...script })
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
}

export function sseResponse(chunks: readonly string[], status = 200): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, { status, headers: { "content-type": "text/event-stream" } })
}

export function authHeaders(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}`, "content-type": "application/json" }
}

export async function issueKey(
  address: GatewayAddress,
  body: Record<string, unknown>,
  adminKey?: string,
): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
  const response = await fetch(`${address.url}/admin/keys`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(adminKey === undefined ? {} : { authorization: `Bearer ${adminKey}` }) },
    body: JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() as Record<string, unknown> }
}

export async function issueDefaultKey(address: GatewayAddress, allow: unknown = ["*"], adminKey?: string): Promise<string> {
  const issued = await issueKey(address, { agent: "test-agent", label: "tests", allow }, adminKey)
  if (issued.status !== 200 || typeof issued.body.key !== "string") throw new Error(`key issue failed: ${JSON.stringify(issued)}`)
  return issued.body.key
}

export async function chat(address: GatewayAddress, key: string, body: unknown, init: RequestInit = {}): Promise<Response> {
  return fetch(`${address.url}/v1/chat/completions`, {
    method: "POST",
    headers: authHeaders(key),
    body: JSON.stringify(body),
    ...init,
  })
}

export async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 2_000): Promise<void> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("waitFor timed out")
}

export function parseSse(text: string): (Record<string, unknown> | "[DONE]")[] {
  const frames: (Record<string, unknown> | "[DONE]")[] = []
  for (const block of text.split("\n\n")) {
    const line = block.split("\n").find((entry) => entry.startsWith("data:"))
    if (line === undefined) continue
    const payload = line.slice(5).trim()
    if (payload === "") continue
    if (payload === "[DONE]") frames.push("[DONE]")
    else frames.push(JSON.parse(payload) as Record<string, unknown>)
  }
  return frames
}

export function adminHeaders(env: Record<string, string | undefined>): Record<string, string> {
  const key = env.TEST_GATEWAY_ADMIN_KEY ?? env.TEST_ADMIN_KEY ?? "test-admin-secret"
  return { authorization: `Bearer ${key}`, "content-type": "application/json" }
}
