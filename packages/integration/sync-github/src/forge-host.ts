/**
 * Bridge between the DSH forge service and the PR snapshot store.
 *
 * `@deepseek-ai/dsh-experimental-forge` provides `ctx.forge` (with a GitHub
 * provider mounted) and is supplied by the DSH desktop bundles; this module only
 * describes the two methods it calls, so the package builds without depending on
 * the experimental packages and a test can inject a fake forge.
 *
 * ## Discovery
 *
 * `listForViewer` lists change requests for the signed-in viewer by filter
 * (`involved` by default) and repository. For each listed change request,
 * `fetchChecks` reads the full snapshot and `projectPullRequest` stores it. A
 * forge failure is counted, not thrown: one unreadable PR must not stop the rest
 * of the sweep.
 *
 * @module @matter/sync-github/forge-host
 */

import type { Context } from "@deepseek-ai/cordis"
import type { MatterDb } from "@matter/storage"
import type { GitHubRepoSettings } from "./projection.ts"
import {
  projectPullRequest,
  type PullRequestSnapshot,
  type SyncPullRequestsReport,
} from "./pull-request.ts"

/** Reference to one change request, structural subset of forge's `ChangeRequestRef`. */
export interface ForgeChangeRequestRef {
  readonly repository: {
    readonly forge: string
    readonly host: string
    readonly owner: string
    readonly name: string
  }
  readonly number: number
}

/** Query for `ctx.forge.listForViewer`. */
export interface ForgeViewerQueryLike {
  readonly host: string
  readonly filter: "review-requested" | "authored" | "involved"
  readonly repository: { readonly owner: string; readonly name: string } | null
  readonly limit: number
  readonly state: "open" | "closed" | "merged"
  readonly order: "updated" | "newest" | "oldest"
  readonly author: string | null
}

/** Success shape of `listForViewer`. */
export interface ForgeViewerListLike {
  readonly items: readonly { readonly ref: ForgeChangeRequestRef }[]
}

/** Structural subset of `ForgeService` that this bridge uses. */
export interface ForgeServiceLike {
  listForViewer(
    forge: string,
    query: ForgeViewerQueryLike,
    signal: AbortSignal,
  ): Promise<ForgeViewerListLike | { readonly code: string }>
  fetchChecks(
    ref: ForgeChangeRequestRef,
    signal: AbortSignal,
  ): Promise<PullRequestSnapshot | { readonly code: string }>
}

/** Options for one forge sweep. */
export interface ForgeSweepOptions {
  /** Open database. */
  readonly db: MatterDb
  /** Workspace whose PR snapshots are stored. */
  readonly workspaceId: string
  /** Repository to list change requests in. */
  readonly repo: GitHubRepoSettings
  /** Forge family; defaults to `github`. */
  readonly forge?: string
  /** Host name; defaults to `github.com`. */
  readonly host?: string
  /** Viewer filter; defaults to `involved`. */
  readonly filter?: "review-requested" | "authored" | "involved"
  /** Change-request state to list; defaults to `open`. */
  readonly state?: "open" | "closed" | "merged"
  /** Maximum list length; defaults to 30. */
  readonly limit?: number
  /** External system name stored on the link; defaults to `github`. */
  readonly provider?: string
  /** Clock override. */
  readonly now?: () => number
}

/** Outcome of one forge sweep. */
export interface ForgeSweepReport extends SyncPullRequestsReport {
  /** Change requests the list returned. */
  readonly listed: number
  /** Change requests whose snapshot could not be read. */
  readonly failures: number
}

/**
 * List change requests through the forge and project each snapshot.
 * @param forge - forge service (`ctx.forge`).
 * @param options - workspace, repository, viewer filter and clock.
 * @returns counts.
 */
export async function syncForgePullRequests(
  forge: ForgeServiceLike,
  options: ForgeSweepOptions,
): Promise<ForgeSweepReport> {
  const family = options.forge ?? "github"
  const host = options.host ?? "github.com"
  const signal = new AbortController().signal
  const listed = await forge.listForViewer(family, {
    host,
    filter: options.filter ?? "involved",
    repository: { owner: options.repo.owner, name: options.repo.name },
    limit: options.limit ?? 30,
    state: options.state ?? "open",
    order: "updated",
    author: null,
  }, signal)
  if (!("items" in listed)) {
    return { created: 0, updated: 0, unchanged: 0, listed: 0, failures: 1 }
  }

  let created = 0
  let updated = 0
  let unchanged = 0
  let failures = 0
  for (const item of listed.items) {
    let snapshot: PullRequestSnapshot | { readonly code: string }
    try {
      snapshot = await forge.fetchChecks(item.ref, signal)
    } catch {
      failures += 1
      continue
    }
    if ("code" in snapshot) {
      failures += 1
      continue
    }
    const result = projectPullRequest({
      db: options.db,
      workspaceId: options.workspaceId,
      ...(options.provider === undefined ? {} : { provider: options.provider }),
      ...(options.now === undefined ? {} : { now: options.now }),
    }, snapshot)
    if (result.status === "created") created += 1
    else if (result.status === "updated") updated += 1
    else unchanged += 1
  }
  return { created, updated, unchanged, listed: listed.items.length, failures }
}

/** Loader label for the Cordis plugin. */
export const name = "matter-forge-prs"

/** Services required before this plugin may mount. */
export const inject = ["matterDb", "forge"] as const

/** Host plugin configuration. */
export interface Config {
  /** Target repository; required — there is no built-in default. */
  readonly repo?: GitHubRepoSettings
  /** Workspace whose PR snapshots are stored; defaults to `default`. */
  readonly workspaceId?: string
  /** Forge family; defaults to `github`. */
  readonly forge?: string
  /** Host name; defaults to `github.com`. */
  readonly host?: string
  /** Viewer filter; defaults to `involved`. */
  readonly filter?: "review-requested" | "authored" | "involved"
  /** Change-request state to list; defaults to `open`. */
  readonly state?: "open" | "closed" | "merged"
  /** Maximum list length; defaults to 30. */
  readonly limit?: number
  /** Sweep interval in milliseconds; defaults to five minutes. */
  readonly pollIntervalMs?: number
  /** Clock override. */
  readonly now?: () => number
}

/**
 * Validate the configured repository.
 * @param config - plugin configuration.
 * @returns the repository.
 */
export function requireForgeRepo(config: Config): GitHubRepoSettings {
  const repo = config.repo
  if (repo === undefined || typeof repo.owner !== "string" || typeof repo.name !== "string"
    || repo.owner.trim() === "" || repo.name.trim() === "") {
    throw new Error("matter-forge-prs: config.repo.owner and config.repo.name are required")
  }
  return { owner: repo.owner.trim(), name: repo.name.trim() }
}

/**
 * Mount the PR projection sweep as a Cordis effect.
 * @param ctx - owning context with `matterDb` and `forge`.
 * @param config - repository, workspace and interval.
 * @param forgeOverride - service override for tests.
 * @returns a function that runs one sweep (handy for tests).
 */
export function apply(
  ctx: Context,
  config: Config = {},
  forgeOverride?: ForgeServiceLike,
): { sweep(): Promise<ForgeSweepReport>; stop(): void } {
  const repo = requireForgeRepo(config)
  const db = ctx.get("matterDb") as MatterDb
  const forge = forgeOverride ?? (ctx.get("forge") as ForgeServiceLike | undefined)
  if (forge === undefined) throw new Error("matter-forge-prs: the forge service is not available")
  const options: ForgeSweepOptions = {
    db,
    workspaceId: config.workspaceId ?? "default",
    repo,
    ...(config.forge === undefined ? {} : { forge: config.forge }),
    ...(config.host === undefined ? {} : { host: config.host }),
    ...(config.filter === undefined ? {} : { filter: config.filter }),
    ...(config.state === undefined ? {} : { state: config.state }),
    ...(config.limit === undefined ? {} : { limit: config.limit }),
    ...(config.now === undefined ? {} : { now: config.now }),
  }
  let timer: ReturnType<typeof setInterval> | undefined
  const sweep = (): Promise<ForgeSweepReport> => syncForgePullRequests(forge, options)
  ctx.effect(() => {
    void sweep().catch(() => undefined)
    timer = setInterval(() => { void sweep().catch(() => undefined) }, config.pollIntervalMs ?? 5 * 60 * 1000)
    if (typeof timer === "object" && timer !== null && "unref" in timer) timer.unref()
    return () => {
      if (timer !== undefined) clearInterval(timer)
      timer = undefined
    }
  }, "matter-forge-prs: sweep loop")
  return { sweep, stop: () => { if (timer !== undefined) clearInterval(timer) } }
}
