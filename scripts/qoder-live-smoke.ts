/**
 * Qoder live smoke: verify the local credential, catalog, quota, and an
 * optional minimal chat without printing secrets.
 *
 * Usage:
 *   pnpm run smoke:qoder
 *   pnpm run smoke:qoder -- --chat
 *   pnpm run smoke:qoder -- --require
 *
 * @module scripts/qoder-live-smoke
 */

import { createQoderUpstream } from "../packages/llm/llm-agent-qoder/src/index.ts"
import type { AgentChatRequest, AgentDelta } from "../packages/llm/llm-agent/src/index.ts"

const requireCredential = process.argv.includes("--require")
const chat = process.argv.includes("--chat")

async function main(): Promise<void> {
  const upstream = createQoderUpstream()
  const credential = await upstream.credentials.resolve()
  if (credential === undefined) {
    console.log("qoder-live: no local Qoder login; run `qoderclicn login` first")
    if (requireCredential) process.exitCode = 1
    return
  }
  const account = upstream.pool.accounts()[0]
  const models = await upstream.listModels(account)
  console.log(`qoder-live: ${String(models.length)} models`)
  for (const model of models.slice(0, 5)) {
    console.log(`  ${model.id}  ${model.name}`)
  }
  const quota = await upstream.quota(account)
  console.log(`qoder-live: ${String(quota.length)} quota windows`)
  for (const window of quota) {
    console.log(`  ${window.label}: ${String(window.used)} / ${String(window.limit ?? "?")} ${window.unit}`)
  }
  if (!chat) return
  const model = models[0]
  if (model === undefined) {
    console.log("qoder-live: no model available for chat")
    process.exitCode = 1
    return
  }
  const request: AgentChatRequest = {
    model: model.id,
    messages: [{ role: "user", content: [{ type: "text", text: "Reply with OK." }] }],
  }
  let text = ""
  let finish = "unknown"
  for await (const delta of upstream.stream(request, account)) {
    text += deltaText(delta)
    if (delta.kind === "end") finish = delta.reason
  }
  console.log(`qoder-live: chat ${model.id} -> ${finish}`)
  console.log(`  ${text.slice(0, 200)}`)
}

function deltaText(delta: AgentDelta): string {
  return delta.kind === "text" ? delta.text : ""
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
