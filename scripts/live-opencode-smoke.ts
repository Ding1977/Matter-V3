import { fetchBalance, opencodeGoBalance } from "../packages/llm/llm-balance/src/index.ts"
import { resolveOpenCodeKey } from "../packages/llm/llm-gateway/src/opencode-key.ts"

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

  const module = await import("@earendil-works/pi-ai/providers/all")
  const provider = module.builtinProviders().find((item) => item.id === "opencode-go")
  if (provider === undefined) throw new Error("pi-ai has no opencode-go provider")
  const base = provider.getModels().find((item) => item.id === "deepseek-v4.1-flash")
  if (base === undefined) throw new Error("pi-ai has no deepseek-v4.1-flash model")
  let text = ""
  let usage: unknown
  // The smoke uses pi-ai's low-level provider; its context and option brands are internal to the SDK.
  for await (const event of provider.stream(base, {
    messages: [{ role: "user", content: "Reply with the single word: ok", timestamp: Date.now() }],
  } as never, { apiKey, maxTokens: 16, sessionId: "ses_dsh_live_smoke" } as never)) {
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
    stream: { provider: provider.id, model: base.id, text, usage },
  }, (_key, value) => _key === "raw" ? undefined : value, 2))
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
