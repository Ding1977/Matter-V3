/**
 * WorkBuddy live smoke: verify the App catalog, credential, and an optional
 * minimal chat without printing the key.
 *
 * Usage:
 *   pnpm run smoke:workbuddy
 *   pnpm run smoke:workbuddy -- --chat
 *   pnpm run smoke:workbuddy -- --require
 *
 * @module scripts/workbuddy-live-smoke
 */

import { createWorkBuddyUpstream } from "../packages/llm/llm-agent-workbuddy/src/index.ts"
import { chatOnce, printModels, printQuota } from "./live-smoke-lib.ts"

const requireCredential = process.argv.includes("--require")
const chat = process.argv.includes("--chat")

async function main(): Promise<void> {
  const upstream = createWorkBuddyUpstream({
    ...(process.env.WORKBUDDY_CACHE_DIR === undefined ? {} : { cacheDir: process.env.WORKBUDDY_CACHE_DIR }),
    ...(process.env.WORKBUDDY_CONFIG_CACHE === undefined ? {} : { cacheFile: process.env.WORKBUDDY_CONFIG_CACHE }),
  })
  const credential = await upstream.credentials.resolve()
  if (credential === undefined) {
    console.log("workbuddy-live: no CODEBUDDY_API_KEY / WORKBUDDY_API_KEY")
    if (requireCredential) process.exitCode = 1
  }
  const account = upstream.pool.accounts()[0]
  const models = await upstream.listModels(account)
  printModels("workbuddy-live", models)
  printQuota("workbuddy-live", await upstream.quota(account))
  if (!chat) return
  if (credential === undefined) {
    console.log("workbuddy-live: chat skipped without a key")
    process.exitCode = 1
    return
  }
  const model = models[0]
  if (model === undefined) {
    console.log("workbuddy-live: no model available for chat")
    process.exitCode = 1
    return
  }
  await chatOnce("workbuddy-live", upstream, account, model)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
