/**
 * Pull-request projection from the DSH forge service.
 *
 * GitHub is the truth for pull-request state: lifecycle, checks, review decision,
 * mergeability and diff size. Matter keeps a read-only snapshot in
 * `external_link(kind='pr')`, keyed by the PR's canonical identity
 * (`owner/name#number`) so a PR is one row regardless of how many issues its body
 * closes. `closingIssues` stays in the snapshot so a work item can find the PRs
 * that reference it.
 *
 * The snapshot shape here is a structural subset of `ChangeRequestSnapshot` from
 * `@deepseek-ai/dsh-experimental-forge`. Keeping it structural means the module
 * builds without depending on the experimental package, and a forge provider's
 * snapshot is directly assignable to it.
 *
 * @module @matter/sync-github/pull-request
 */

import { createHash } from "node:crypto"
import type { ExternalLinkRecord, MatterDb } from "@matter/storage"

/** Canonical key of one pull request: `owner/name#number`. */
export function pullRequestKey(owner: string, name: string, number: number): string {
  return `${owner}/${name}#${String(number)}`
}

/** One issue a PR closes. */
export interface PullRequestClosingIssue {
  readonly number: number
  readonly url?: string
  readonly title?: string
}

/** Structural subset of forge's `ChangeRequestSnapshot` this projection stores. */
export interface PullRequestSnapshot {
  readonly ref: {
    readonly repository: {
      readonly forge: string
      readonly host: string
      readonly owner: string
      readonly name: string
    }
    readonly number: number
  }
  readonly url: string
  readonly title: string
  readonly state: "open" | "closed" | "merged"
  readonly draft: boolean
  readonly author: string | null
  readonly headSha: string
  readonly headBranch: string
  readonly baseBranch: string
  readonly additions: number
  readonly deletions: number
  readonly mergeability: "mergeable" | "conflicting" | "unknown"
  readonly mergeReady: boolean
  readonly reviewDecision: "approved" | "changes-requested" | "review-required" | "none"
  readonly checksRollup: "none" | "pending" | "success" | "failure"
  readonly checks: readonly {
    readonly name: string
    readonly state: string
    readonly url: string | null
  }[]
  readonly unresolvedThreads: number
  readonly closingIssues: readonly PullRequestClosingIssue[]
  readonly updatedAt: string
}

/** The stored summary of one PR, written into `external_link.state`. */
export interface PullRequestState {
  readonly number: number
  readonly key: string
  readonly title: string
  readonly url: string
  readonly state: "open" | "closed" | "merged"
  readonly draft: boolean
  readonly author: string | null
  readonly headSha: string
  readonly headBranch: string
  readonly baseBranch: string
  readonly additions: number
  readonly deletions: number
  readonly mergeability: "mergeable" | "conflicting" | "unknown"
  readonly mergeReady: boolean
  readonly reviewDecision: "approved" | "changes-requested" | "review-required" | "none"
  readonly checksRollup: "none" | "pending" | "success" | "failure"
  readonly checks: readonly { readonly name: string; readonly state: string; readonly url: string | null }[]
  readonly unresolvedThreads: number
  readonly closingIssues: readonly number[]
  readonly updatedAt: string
}

/** Options shared by the PR projection helpers. */
export interface PullRequestProjectionOptions {
  readonly db: MatterDb
  readonly workspaceId: string
  /** External system name; defaults to `github`. */
  readonly provider?: string
  /** Clock override. */
  readonly now?: () => number
}

/** Outcome of projecting one PR. */
export interface ProjectPullRequestResult {
  readonly status: "created" | "updated" | "unchanged"
  /** `external_link.id`. */
  readonly id: string
  /** Canonical key `owner/name#number`. */
  readonly key: string
}

/** Entity kind used for pull-request snapshot rows. */
export const PULL_REQUEST_ENTITY_KIND = "pull_request"

/** Remote kind used for pull-request snapshot rows. */
export const PULL_REQUEST_KIND = "pr"

/**
 * Build the stored state from one forge snapshot.
 * @param snapshot - forge change-request snapshot.
 * @returns the state written to `external_link.state`.
 */
export function pullRequestState(snapshot: PullRequestSnapshot): PullRequestState {
  const repo = snapshot.ref.repository
  return {
    number: snapshot.ref.number,
    key: pullRequestKey(repo.owner, repo.name, snapshot.ref.number),
    title: snapshot.title,
    url: snapshot.url,
    state: snapshot.state,
    draft: snapshot.draft,
    author: snapshot.author,
    headSha: snapshot.headSha,
    headBranch: snapshot.headBranch,
    baseBranch: snapshot.baseBranch,
    additions: snapshot.additions,
    deletions: snapshot.deletions,
    mergeability: snapshot.mergeability,
    mergeReady: snapshot.mergeReady,
    reviewDecision: snapshot.reviewDecision,
    checksRollup: snapshot.checksRollup,
    checks: snapshot.checks.map((check) => ({ name: check.name, state: check.state, url: check.url })),
    unresolvedThreads: snapshot.unresolvedThreads,
    closingIssues: snapshot.closingIssues.map((issue) => issue.number),
    updatedAt: snapshot.updatedAt,
  }
}

/**
 * Fingerprint of one stored state.
 * @param state - pull-request state.
 * @returns hex digest.
 */
export function pullRequestHash(state: PullRequestState): string {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex")
}

/**
 * Project one forge snapshot into `external_link(kind='pr')`.
 *
 * A repeated snapshot with the same state is a no-op; a changed snapshot updates
 * the row in place. This is a read-only projection: it never writes back to the
 * forge and never touches the issue mirror.
 * @param options - database, workspace and provider.
 * @param snapshot - forge change-request snapshot.
 * @returns whether the row was created, updated, or unchanged.
 */
export function projectPullRequest(
  options: PullRequestProjectionOptions,
  snapshot: PullRequestSnapshot,
): ProjectPullRequestResult {
  const provider = options.provider ?? "github"
  const now = options.now ?? Date.now
  const state = pullRequestState(snapshot)
  const hash = pullRequestHash(state)
  const key = state.key
  const repo = snapshot.ref.repository
  const updatedMs = Date.parse(snapshot.updatedAt)
  const externalUpdatedAt = Number.isFinite(updatedMs) ? updatedMs : now()

  return options.db.transaction((tx) => {
    const existing = tx.externalLinks.findByEntity(
      options.workspaceId, PULL_REQUEST_ENTITY_KIND, key, provider, PULL_REQUEST_KIND,
    )
    if (existing === undefined) {
      const id = `XL-PR-${key}`
      tx.externalLinks.insert({
        id,
        workspaceId: options.workspaceId,
        entityKind: PULL_REQUEST_ENTITY_KIND,
        entityId: key,
        provider,
        kind: PULL_REQUEST_KIND,
        externalId: key,
        url: snapshot.url,
        state: { ...state },
        syncHash: hash,
        externalUpdatedAt,
        syncedAt: now(),
        createdAt: now(),
      })
      return { status: "created", id, key }
    }
    if (existing.syncHash === hash) {
      return { status: "unchanged", id: existing.id, key }
    }
    tx.externalLinks.update(existing.id, {
      url: snapshot.url,
      state: { ...state },
      syncHash: hash,
      externalUpdatedAt,
      syncedAt: now(),
    })
    return { status: "updated", id: existing.id, key }
  })
}

/** Outcome of projecting a batch of PR snapshots. */
export interface SyncPullRequestsReport {
  readonly created: number
  readonly updated: number
  readonly unchanged: number
}

/**
 * Project a batch of forge snapshots.
 * @param options - database, workspace and provider.
 * @param snapshots - snapshots to store.
 * @returns counts by outcome.
 */
export function syncPullRequests(
  options: PullRequestProjectionOptions,
  snapshots: readonly PullRequestSnapshot[],
): SyncPullRequestsReport {
  let created = 0
  let updated = 0
  let unchanged = 0
  for (const snapshot of snapshots) {
    const result = projectPullRequest(options, snapshot)
    if (result.status === "created") created += 1
    else if (result.status === "updated") updated += 1
    else unchanged += 1
  }
  return { created, updated, unchanged }
}

/**
 * Read the stored state of one link row.
 *
 * The record is rebuilt field by field rather than cast: `external_link.state` is
 * an opaque JSON object, and a malformed row must yield `undefined` instead of an
 * object that lies about its shape.
 * @param link - external-link row.
 * @returns the state, or `undefined` when the row is not a PR snapshot.
 */
function stateOf(link: ExternalLinkRecord): PullRequestState | undefined {
  const raw = link.state
  if (raw === undefined) return undefined
  const number = raw["number"]
  const state = raw["state"]
  if (typeof number !== "number" || (state !== "open" && state !== "closed" && state !== "merged")) {
    return undefined
  }
  const text = (key: string): string => (typeof raw[key] === "string" ? String(raw[key]) : "")
  const flag = (key: string): boolean => raw[key] === true
  const count = (key: string): number => (typeof raw[key] === "number" ? Number(raw[key]) : 0)
  const list = (key: string): readonly unknown[] => (Array.isArray(raw[key]) ? (raw[key] as readonly unknown[]) : [])
  const checks = list("checks").flatMap((item) => {
    if (item === null || typeof item !== "object") return []
    const entry = item as Record<string, unknown>
    if (typeof entry["name"] !== "string" || typeof entry["state"] !== "string") return []
    return [{
      name: entry["name"],
      state: entry["state"],
      url: typeof entry["url"] === "string" ? entry["url"] : null,
    }]
  })
  const closingIssues = list("closingIssues").filter((item): item is number => typeof item === "number")
  const mergeability = text("mergeability")
  const reviewDecision = text("reviewDecision")
  const checksRollup = text("checksRollup")
  return {
    number,
    key: text("key"),
    title: text("title"),
    url: text("url"),
    state,
    draft: flag("draft"),
    author: typeof raw["author"] === "string" ? raw["author"] : null,
    headSha: text("headSha"),
    headBranch: text("headBranch"),
    baseBranch: text("baseBranch"),
    additions: count("additions"),
    deletions: count("deletions"),
    mergeability: mergeability === "mergeable" || mergeability === "conflicting" ? mergeability : "unknown",
    mergeReady: flag("mergeReady"),
    reviewDecision: reviewDecision === "approved" || reviewDecision === "changes-requested" || reviewDecision === "review-required"
      ? reviewDecision
      : "none",
    checksRollup: checksRollup === "pending" || checksRollup === "success" || checksRollup === "failure"
      ? checksRollup
      : "none",
    checks,
    unresolvedThreads: count("unresolvedThreads"),
    closingIssues,
    updatedAt: text("updatedAt"),
  }
}

/**
 * List every pull-request snapshot in a workspace, newest update first.
 * @param options - database, workspace and provider.
 * @returns stored PR states.
 */
export function listPullRequests(options: Pick<PullRequestProjectionOptions, "db" | "workspaceId" | "provider">): readonly {
  readonly link: ExternalLinkRecord
  readonly state: PullRequestState
}[] {
  const provider = options.provider ?? "github"
  return options.db.read((tx) => tx.externalLinks.list(options.workspaceId, provider, PULL_REQUEST_KIND))
    .flatMap((link) => {
      const state = stateOf(link)
      return state === undefined ? [] : [{ link, state }]
    })
    .sort((left, right) => right.state.updatedAt.localeCompare(left.state.updatedAt))
}

/**
 * Pull requests that close one Matter issue.
 *
 * Resolves the issue's own GitHub link to a number, then keeps PR snapshots whose
 * `closingIssues` names that number. The mirror's issue number is the GitHub
 * issue number, which is what `Fixes #N` in a PR body refers to.
 * @param options - database, workspace and provider.
 * @param issueId - Matter work-item id.
 * @returns matching PR states.
 */
export function pullRequestsForIssue(
  options: Pick<PullRequestProjectionOptions, "db" | "workspaceId" | "provider">,
  issueId: string,
): readonly PullRequestState[] {
  const provider = options.provider ?? "github"
  const issueLink = options.db.read((tx) => tx.externalLinks.findByEntity(
    options.workspaceId, "issue", issueId, provider, "issue",
  ))
  if (issueLink === undefined) return []
  const number = Number(issueLink.externalId)
  if (!Number.isFinite(number)) return []
  return listPullRequests(options)
    .map((entry) => entry.state)
    .filter((state) => state.closingIssues.includes(number))
}
