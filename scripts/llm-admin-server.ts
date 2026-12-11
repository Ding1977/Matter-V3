import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { CatalogOverlayPatch } from "../packages/llm/llm-catalog/src/index.ts"
import { LlmCatalogBus, MemoryCatalogStore } from "../packages/llm/llm-catalog/src/index.ts"
import { createPiAiSource } from "../packages/llm/llm-source-pi-ai/src/index.ts"
import { loadPiAiExecutionModule, type PiAiExecutionModel, type PiAiExecutionModule } from "../packages/llm/llm-pi-ai/src/index.ts"
import { LedgerRepository } from "../packages/llm/llm-ledger/src/index.ts"
import { LlmAccounting, MemoryAccountingStore, resolveOpenCodeKey } from "../packages/llm/llm-accounting/src/index.ts"
import { fetchBalance, opencodeGoBalance } from "../packages/llm/llm-balance/src/index.ts"
import { LlmController } from "../packages/api/llm-controller/src/index.ts"
import { LlmAccountingController } from "../packages/api/llm-accounting-controller/src/index.ts"

/** Real pi-ai providers module plus its catalog readers. */
interface RealPiAiModule extends PiAiExecutionModule {
  getBuiltinModels(provider: string): readonly PiAiExecutionModel[]
  getBuiltinModelDataGeneratedAt?(): number | undefined
}

/** Read one JSON request body. */
async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

/** Send JSON with CORS. */
function send(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET,POST,OPTIONS",
  })
  response.end(body)
}

async function main(): Promise<void> {
  const apiKey = resolveOpenCodeKey()
  const module = await loadPiAiExecutionModule() as RealPiAiModule
  const source = createPiAiSource({
    builtinProviders: () => module.builtinProviders(),
    getBuiltinModels: (provider) => module.getBuiltinModels(provider),
    generatedAt: () => {
      const millis = module.getBuiltinModelDataGeneratedAt?.()
      return millis === undefined ? undefined : new Date(millis).toISOString()
    },
  })
  const catalog = new LlmCatalogBus(new MemoryCatalogStore(), { now: () => new Date() })
  catalog.registerSource(source)
  catalog.manage("opencode-go")
  await catalog.sync("opencode-go")
  const ledger = new LedgerRepository()
  const accounting = new LlmAccounting(new MemoryAccountingStore(), ledger, { now: () => new Date() })
  accounting.upsertAccount({
    provider: "opencode-go",
    billingMode: "plan",
    currency: "CNY",
    unit: "percent",
    planId: "opencode-go",
    balanceSource: "opencode-go-balance",
    enabled: true,
  })
  if (apiKey !== undefined) {
    let applied = false
    for (let attempt = 0; attempt < 3 && !applied; attempt += 1) {
      const balance = await fetchBalance(opencodeGoBalance(), {
        fetch: globalThis.fetch,
        credential: { resolve: async () => apiKey },
        now: () => new Date(),
      })
      if (balance.ok) {
        accounting.applyBalance(balance)
        applied = true
      }
    }
  }
  const read = new LlmController(catalog, accounting, { now: () => new Date() })
  const write = new LlmAccountingController(catalog, accounting)

  const server = createServer((request, response) => {
    void (async () => {
      if (request.method === "OPTIONS") {
        send(response, 204, {})
        return
      }
      const url = new URL(request.url ?? "/", "http://127.0.0.1:4319")
      if (request.method === "GET" && url.pathname === "/snapshot") {
        send(response, 200, {
          providers: read.listProviders(),
          models: read.listModels(),
          dashboard: read.dashboard(),
        })
        return
      }
      if (request.method === "POST" && url.pathname === "/action") {
        const body = await bodyOf(request) as { kind?: string; [key: string]: unknown }
        if (body.kind === "set-provider-enabled" && typeof body.provider === "string" && typeof body.enabled === "boolean") {
          write.setProviderEnabled(body.provider, body.enabled)
        } else if (body.kind === "patch-overlay" && typeof body.provider === "string" && typeof body.model === "string") {
          write.patchOverlay(body.provider, body.model, (body.edit ?? {}) as CatalogOverlayPatch)
        } else if (body.kind === "apply-serving") {
          write.applyServing(typeof body.provider === "string" ? body.provider : undefined)
        } else if (body.kind === "refresh-balances" && apiKey !== undefined) {
          await accounting.refreshBalances([opencodeGoBalance()], {
            fetch: globalThis.fetch,
            credential: { resolve: async () => apiKey },
            now: () => new Date(),
          })
        }
        send(response, 200, { ok: true })
        return
      }
      send(response, 404, { error: "not found" })
    })().catch((error: unknown) => {
      send(response, 500, { error: error instanceof Error ? error.message : String(error) })
    })
  })
  server.listen(4319, "127.0.0.1", () => {
    console.log(`llm admin server: http://127.0.0.1:4319 (key=${apiKey === undefined ? "missing" : "present"})`)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
