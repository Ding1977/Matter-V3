/**
 * Cordis host entry for the GitHub sync loop.
 *
 * The repository is configuration: it has no default, and a missing `repo` fails
 * at load with a message that names the key instead of silently syncing nowhere.
 * The GitHub client is the `gh` CLI client unless a host provides one, so the
 * plugin never reads or stores a token.
 *
 * @module @matter/sync-github/host
 */

import type { Context } from "@deepseek-ai/cordis"
import type { MatterDb } from "@matter/storage"
import { createGhCliClient, type GitHubClient } from "./client.ts"
import { createSyncLoop, type SyncLoop } from "./loop.ts"
import type { GitHubRepoSettings } from "./projection.ts"

/** Loader label. */
export const name = "matter-sync-github"

/** Services required before this plugin may mount. */
export const inject = ["matterDb"] as const

/** Deployment configuration for the sync loop. */
export interface Config {
  /** Target repository; required — there is no built-in default. */
  readonly repo?: GitHubRepoSettings
  /** Workspace whose issues mirror to the repository; defaults to `default`. */
  readonly workspaceId?: string
  /** Poll interval in milliseconds; defaults to five minutes. */
  readonly pollIntervalMs?: number
  /** Actor id recorded on conflict activity; defaults to `sync`. */
  readonly actorId?: string
  /** Client override for tests; production uses the host's `gh` CLI login. */
  readonly client?: GitHubClient
  /** Clock override; used by tests for deterministic timestamps. */
  readonly now?: () => number
}

/**
 * Read and validate the configured repository.
 * @param config - plugin configuration.
 * @returns the repository settings.
 * @throws Error when `repo.owner` or `repo.name` is missing.
 */
export function requireRepo(config: Config): GitHubRepoSettings {
  const repo = config.repo
  if (repo === undefined || typeof repo.owner !== "string" || typeof repo.name !== "string"
    || repo.owner.trim() === "" || repo.name.trim() === "") {
    throw new Error("matter-sync-github: config.repo.owner and config.repo.name are required")
  }
  return { owner: repo.owner.trim(), name: repo.name.trim() }
}

/**
 * Start the sync loop and stop it when the plugin unloads.
 * @param ctx - owning context carrying `matterDb`.
 * @param config - repository, workspace and interval.
 * @returns the running loop, for tests that drive it directly.
 */
export function apply(ctx: Context, config: Config = {}): SyncLoop {
  const repo = requireRepo(config)
  const db = ctx.get("matterDb") as MatterDb
  const loop = createSyncLoop({
    db,
    workspaceId: config.workspaceId ?? "default",
    repo,
    client: config.client ?? createGhCliClient(),
    ...(config.pollIntervalMs === undefined ? {} : { pollIntervalMs: config.pollIntervalMs }),
    ...(config.actorId === undefined ? {} : { actorId: config.actorId }),
    ...(config.now === undefined ? {} : { now: config.now }),
  })
  ctx.effect(() => {
    loop.start()
    return () => { loop.stop() }
  }, "matter-sync-github: poll loop")
  return loop
}
