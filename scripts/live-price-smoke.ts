import { createModelsDevPriceSource } from "../packages/llm/llm-price-modelsdev/src/index.ts"

async function main(): Promise<void> {
  const source = createModelsDevPriceSource(undefined, { fetch: globalThis.fetch, now: () => new Date() })
  const result = await source.fetch("deepseek")
  if (!result.ok) {
    console.error(`live price smoke failed: ${result.error}`)
    process.exitCode = 1
    return
  }
  console.log(JSON.stringify({
    ok: result.ok,
    provider: "deepseek",
    version: result.version,
    observedAt: result.observedAt,
    books: result.books.slice(0, 5).map((book) => ({
      model: book.model,
      currency: book.currency,
      input: book.base.input,
      output: book.base.output,
      cacheRead: book.base.cacheRead,
    })),
  }, null, 2))
}

main().catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
