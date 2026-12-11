import { withFactsHash, type LlmModelDirectory } from "../packages/llm/llm-catalog-kit/src/index.ts"
import { fetchBalance, opencodeGoBalance } from "../packages/llm/llm-balance/src/index.ts"
import { createPiAiRouteAdapter, loadPiAiExecutionModule } from "../packages/llm/llm-pi-ai/src/index.ts"
import { resolveOpenCodeKey } from "../packages/llm/llm-accounting/src/index.ts"

async function main(): Promise<void> {
  const apiKey = resolveOpenCodeKey()
  if (apiKey === undefined) {
    console.error("no OpenCode Go key; set OPENCODE_GO_API_KEY or sign in with OpenCode")
    process.exitCode = 2
    return
  }
  const balance = await fetchBalance(opencodeGoBalance(), {
    fetch: globalThis.fetch,
    credential: { resolve: async () => apiKey },
    now: () => new Date(),
  })

  const module = await loadPiAiExecutionModule()
  const provider = module.builtinProviders().find((item) => item.id === "opencode-go")
  if (provider === undefined) throw new Error("pi-ai has no opencode-go provider")
  const base = provider.getModels().find((item) => item.id === "deepseek-v4.1-flash")
  if (base === undefined) throw new Error("pi-ai has no deepseek-v4.1-flash model")
  const facts = withFactsHash({
    provider: "opencode-go",
    id: base.id,
    name: base.name,
    displayName: base.name,
    type: "chat",
    api: base.api,
    ...(base.contextWindow === undefined ? {} : { contextWindow: base.contextWindow }),
    ...(base.maxTokens === undefined ? {} : { maxTokens: base.maxTokens }),
    ...(base.input === undefined ? {} : { inputModalities: base.input }),
    source: "pi-ai",
  })
  const directory: LlmModelDirectory = {
    providerFacts: () => ({ provider: "opencode-go", displayName: "OpenCode Go" }),
    catalog: () => [facts],
    served: () => "all",
    blocked: () => [],
    overrides: () => ({}),
    selectable: () => [facts.id],
  }
  const adapter = createPiAiRouteAdapter({ provider: "opencode-go" }, directory, module)
  let text = ""
  let usage: unknown
  for await (const event of adapter.stream(base.id, {
    messages: [{ role: "user", content: "Reply with the single word: ok", timestamp: Date.now() }],
  }, { apiKey, maxTokens: 16, sessionId: "ses_dsh_live_smoke" })) {
    const item = event as {
      type?: string
      delta?: string
      message?: { usage?: unknown }
      error?: { errorMessage?: string }
    }
    if (item.type === "error") throw new Error(item.error?.errorMessage ?? "pi-ai stream failed")
    if (item.type === "text_delta" && typeof item.delta === "string") text += item.delta
    if (item.type === "done") usage = item.message?.usage
  }
  console.log(JSON.stringify({
    balance,
    stream: { provider: adapter.provider.id, model: base.id, text, usage },
  }, (_key, value) => _key === "raw" ? undefined : value, 2))
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
