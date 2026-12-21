/**
 * Deployment runner for one external ChannelWorker process.
 * MATTER_WORKER_CONFIG points to a non-secret JSON config; the PAT reference is
 * resolved at startup from its named environment variable or macOS Keychain.
 */
import { readFileSync } from "node:fs"
import { parseWorkerDaemonConfig, runWorkerDaemon } from "../../packages/agent/agent-channel-worker/src/index.ts"
const configPath = process.env["MATTER_WORKER_CONFIG"]
if (!configPath) { console.error("MATTER_WORKER_CONFIG is required"); process.exit(2) }
const config = parseWorkerDaemonConfig(JSON.parse(readFileSync(configPath, "utf8")))
const controller = new AbortController()
process.once("SIGTERM", () => controller.abort()); process.once("SIGINT", () => controller.abort())
runWorkerDaemon({ ...config, onError: error => console.error("worker error", error instanceof Error ? error.message : String(error)) }, controller.signal).then(() => process.exit(0), error => { console.error("worker fatal", error instanceof Error ? error.message : String(error)); process.exit(1) })
