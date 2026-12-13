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
import { chatOnce, printModels, printQuota } from "./live-smoke-lib.ts"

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
  printModels("qoder-live", models)
  printQuota("qoder-live", await upstream.quota(account))
  if (!chat) return
  const model = models[0]
  if (model === undefined) {
    console.log("qoder-live: no model available for chat")
    process.exitCode = 1
    return
  }
  await chatOnce("qoder-live", upstream, account, model)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
