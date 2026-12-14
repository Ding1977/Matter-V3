/**
 * Shared output and one-shot chat helpers for the agent live smoke scripts.
 *
 * @module scripts/live-smoke-lib
 */

import type { AgentAccount, AgentChatRequest, AgentModel, AgentQuotaWindow, AgentUpstream } from "../packages/llm/llm-agent/src/index.ts"

/** Print the first few models without provider internals. */
export function printModels(label: string, models: readonly AgentModel[]): void {
  console.log(`${label}: ${String(models.length)} models`)
  for (const model of models.slice(0, 5)) console.log(`  ${model.id}  ${model.name}`)
}

/** Print quota windows without provider internals. */
export function printQuota(label: string, windows: readonly AgentQuotaWindow[]): void {
  console.log(`${label}: ${String(windows.length)} quota windows`)
  for (const window of windows) {
    console.log(`  ${window.label}: ${String(window.used)} / ${String(window.limit ?? "?")} ${window.unit}`)
  }
}

/** Run one minimal chat and print its visible text and finish. */
export async function chatOnce(
  label: string,
  upstream: AgentUpstream,
  account: AgentAccount,
  model: AgentModel,
): Promise<void> {
  const request: AgentChatRequest = {
    model: model.id,
    messages: [{ role: "user", content: [{ type: "text", text: "Reply with OK." }] }],
  }
  let text = ""
  let finish = "unknown"
  for await (const delta of upstream.stream({ request, images: new Map() }, account)) {
    if (delta.kind === "text") text += delta.text
    if (delta.kind === "end") finish = delta.reason
  }
  console.log(`${label}: chat ${model.id} -> ${finish}`)
  console.log(`  ${text.slice(0, 200)}`)
}
