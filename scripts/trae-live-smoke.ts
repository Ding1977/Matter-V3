/**
 * Trae live smoke: verify the bridge token, local catalog, quota, and an
 * optional minimal chat without printing secrets.
 *
 * Usage:
 *   pnpm run smoke:trae
 *   pnpm run smoke:trae -- --chat
 *   pnpm run smoke:trae -- --require
 *
 * @module scripts/trae-live-smoke
 */

import { createTraeUpstream } from "../packages/llm/llm-agent-trae/src/index.ts"
import { chatOnce, printModels, printQuota } from "./live-smoke-lib.ts"

const requireCredential = process.argv.includes("--require")
const chat = process.argv.includes("--chat")

async function main(): Promise<void> {
  const upstream = createTraeUpstream({
    ...(process.env.TRAE_HOME === undefined ? {} : { home: process.env.TRAE_HOME }),
    ...(process.env.TRAE_STATE_DB === undefined ? {} : { stateDbPath: process.env.TRAE_STATE_DB }),
  })
  const credential = await upstream.credentials.resolve()
  if (credential === undefined) {
    console.log("trae-live: no live Trae bridge token; refresh the Trae IDE token")
    if (requireCredential) process.exitCode = 1
    return
  }
  const account = upstream.pool.accounts()[0]
  const models = await upstream.listModels(account)
  printModels("trae-live", models)
  printQuota("trae-live", await upstream.quota(account))
  if (!chat) return
  const model = models[0]
  if (model === undefined) {
    console.log("trae-live: no model available for chat")
    process.exitCode = 1
    return
  }
  await chatOnce("trae-live", upstream, account, model)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
