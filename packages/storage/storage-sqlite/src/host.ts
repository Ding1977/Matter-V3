/**
 * Cordis host entry for the SQLite provider.
 *
 * Opens the Matter database once per application, publishes it as `matterDb`,
 * and closes it when the plugin unloads. Every controller injects `matterDb`
 * instead of opening its own handle, which keeps one write path per process.
 *
 * @module @matter/storage-sqlite/host
 */

import { homedir } from "node:os"
import { join } from "node:path"
import type { Context } from "@deepseek-ai/cordis"
import type { MatterDb } from "@matter/storage"
import { openMatterDb } from "./db.ts"

/** Loader label. */
export const name = "matter-storage-sqlite"

/** Deployment choices for the database file. */
export interface Config {
  /** Absolute database path; defaults to `<DSH_HOME>/data/matter.sqlite`. */
  readonly file?: string
  /** Workspace every write belongs to until multi-workspace lands. */
  readonly workspaceId?: string
  /** Lock wait before a statement fails, in milliseconds. */
  readonly busyTimeoutMs?: number
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Matter's server-side database handle. */
    matterDb: MatterDb
  }
}

/**
 * Resolve the harness home the same way DSH does.
 * @param ctx - owning context.
 * @returns the home directory path.
 */
function homeOf(ctx: Context): string {
  const value = ctx.get("dshHomePath") as string | (() => string) | undefined
  if (typeof value === "function") return value()
  return value ?? process.env.DSH_HOME ?? join(homedir(), ".dsh")
}

/**
 * Open the database and publish it on the context.
 * @param ctx - owning context.
 * @param config - file, workspace, and lock-wait overrides.
 */
export function apply(ctx: Context, config: Config = {}): void {
  const file = config.file ?? join(homeOf(ctx), "data", "matter.sqlite")
  const db = openMatterDb({
    file,
    workspaceId: config.workspaceId ?? "default",
    ...(config.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: config.busyTimeoutMs }),
  })
  ctx.provide("matterDb", db)
  ctx.effect(() => () => {
    db.close()
  })
}
