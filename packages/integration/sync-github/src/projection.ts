/**
 * Projection from a Matter work item to the GitHub issue shape it mirrors.
 *
 * The mapping is a pure function of the issue, its assignees and the member →
 * GitHub-login bindings: no client, no clock, no database. That is what lets the
 * outbound writer and the inbound poller share one definition of "what we would
 * have written" — an echo is recognized because both sides hash the same function,
 * not because a timestamp matched.
 *
 * ## Two channels for assignees
 *
 * GitHub's native `assignees` can only hold logins that exist on the remote, so
 * members without a binding are the norm (agents, non-developers, humans who
 * have not linked an account). Dropping them from the mirror would lose who owns
 * the work. The projection therefore writes the bound subset natively and lists
 * every Matter member in a fenced anchor block at the bottom of the body:
 *
 * ```text
 * <!-- matter:sync:start -->
 * Matter assignees: USR-1, USR-2
 * <!-- matter:sync:end -->
 * ```
 *
 * ## Echo suppression is a hash, not a timestamp
 *
 * GitHub's `updated_at` changes on every web edit, every label change and every
 * comment, including our own writes. The projection hash covers exactly the
 * fields we own; comparing it to what was last pushed tells an echo from a real
 * external edit without trusting clocks.
 *
 * @module @matter/sync-github/projection
 */

import { createHash } from "node:crypto"
import { githubIssueLabelsOf } from "@matter/vocab"
import type { IssueRecord } from "@matter/storage"

/** Configurable repository identity; nothing in the package hard-codes one. */
export interface GitHubRepoSettings {
  /** Account or organization owning the repository. */
  readonly owner: string
  /** Repository name. */
  readonly name: string
}

/** Start marker of the Matter-owned block in an issue body. */
export const ANCHOR_START = "<!-- matter:sync:start -->"

/** End marker of the Matter-owned block in an issue body. */
export const ANCHOR_END = "<!-- matter:sync:end -->"

/** The fields of a GitHub issue that Matter owns and writes. */
export interface RemoteIssueInput {
  readonly title: string
  readonly body: string
  readonly labels: readonly string[]
  readonly assignees: readonly string[]
  readonly state: "open" | "closed"
  readonly stateReason?: "completed" | "not_planned" | "duplicate"
}

/** A GitHub issue as the sync sees it. */
export interface RemoteIssue {
  readonly number: number
  readonly url: string
  readonly title: string
  readonly body: string
  readonly labels: readonly string[]
  readonly assignees: readonly string[]
  readonly state: "open" | "closed"
  readonly stateReason?: string
  readonly updatedAt: string
}

/**
 * Map a Matter status onto the GitHub state pair (note D3).
 * @param status - Matter status.
 * @returns GitHub state and state reason.
 */
export function stateOf(status: string): { readonly state: "open" | "closed"; readonly stateReason?: "completed" | "not_planned" | "duplicate" } {
  switch (status) {
    case "done": return { state: "closed", stateReason: "completed" }
    case "canceled": return { state: "closed", stateReason: "not_planned" }
    case "duplicate": return { state: "closed", stateReason: "duplicate" }
    default: return { state: "open" }
  }
}

/**
 * Reverse the state pair for comparison.
 * @param state - GitHub state.
 * @param stateReason - GitHub state reason.
 * @returns whether the pair means "closed".
 */
export function isClosed(state: string, stateReason: string | undefined): boolean {
  return state === "closed" || stateReason !== undefined
}

/**
 * Labels the projection owns, using the repository's existing GitHub labels:
 * issue type (`enhancement` / `bug` / `task`), `area/*`,
 * `priority/p0`–`priority/p3`, and free labels. `kind` stays Matter-only while
 * the repository has no `kind/*` label.
 * @param issue - Matter work item.
 * @returns sorted, deduplicated label list.
 */
export function labelsOf(issue: IssueRecord): readonly string[] {
  return [...new Set(githubIssueLabelsOf({
    issueType: issue.issueType,
    areas: issue.areas,
    priority: issue.priority,
    labels: issue.labels,
  }))].sort()
}

/**
 * Body with the Matter anchor block appended (replacing any previous one).
 * @param md - issue body Markdown.
 * @param memberIds - every Matter assignee, bound or not.
 * @returns the full body.
 */
export function bodyWithAnchor(md: string, memberIds: readonly string[]): string {
  const base = stripAnchor(md).replace(/\s+$/u, "")
  const block = [
    ANCHOR_START,
    `Matter assignees: ${memberIds.length === 0 ? "(none)" : memberIds.join(", ")}`,
    ANCHOR_END,
  ].join("\n")
  return base === "" ? block : `${base}\n\n${block}`
}

/**
 * Remove the Matter anchor block from a body.
 * @param md - issue body.
 * @returns the body without the block.
 */
export function stripAnchor(md: string): string {
  const start = md.indexOf(ANCHOR_START)
  if (start < 0) return md
  const end = md.indexOf(ANCHOR_END, start)
  if (end < 0) return md.slice(0, start)
  // Also swallow the blank lines that `bodyWithAnchor` inserted before the block.
  return `${md.slice(0, start)}${md.slice(end + ANCHOR_END.length)}`.replace(/\s+$/u, "")
}

/**
 * Native GitHub assignee logins for one binding table.
 *
 * Only members with a GitHub binding are passed natively; the rest are still
 * listed in the anchor block, so the mirror never loses an owner.
 * @param memberIds - Matter assignee ids.
 * @param loginOf - member → GitHub login, `undefined` when unbound.
 * @returns bound logins in the original order.
 */
export function nativeAssignees(
  memberIds: readonly string[],
  loginOf: (memberId: string) => string | undefined,
): readonly string[] {
  const out: string[] = []
  for (const memberId of memberIds) {
    const login = loginOf(memberId)
    if (login !== undefined && login !== "") out.push(login)
  }
  return out
}

/**
 * Fingerprint of the projection we would write.
 *
 * Covers the title, the body without any anchor block (so a re-render that only
 * moves whitespace is not an echo miss), the sorted label set, the native
 * assignees, and the state pair. A remote whose owned fields hash to this value is
 * our own write coming back.
 * @param input - the projection.
 * @returns hex digest.
 */
export function projectionHash(input: {
  readonly title: string
  readonly body: string
  readonly labels: readonly string[]
  readonly assignees: readonly string[]
  readonly state: string
  readonly stateReason?: string
}): string {
  const stable = JSON.stringify({
    title: input.title,
    body: stripAnchor(input.body).replace(/\s+$/u, ""),
    labels: [...new Set(input.labels)].sort(),
    assignees: [...new Set(input.assignees)].sort(),
    state: input.state,
    stateReason: input.stateReason ?? null,
  })
  return createHash("sha256").update(stable).digest("hex")
}

/**
 * Build the projection for one Matter issue.
 * @param issue - Matter work item.
 * @param memberIds - every assignee id.
 * @param loginOf - member → GitHub login, `undefined` when unbound.
 * @returns the fields to write and their fingerprint.
 */
export function project(issue: IssueRecord, memberIds: readonly string[], loginOf: (memberId: string) => string | undefined): {
  readonly input: RemoteIssueInput
  readonly hash: string
} {
  const state = stateOf(issue.status)
  const input: RemoteIssueInput = {
    title: issue.title,
    body: bodyWithAnchor(issue.md ?? "", memberIds),
    labels: labelsOf(issue),
    assignees: [...nativeAssignees(memberIds, loginOf)],
    state: state.state,
    ...(state.stateReason === undefined ? {} : { stateReason: state.stateReason }),
  }
  return { input, hash: projectionHash(input) }
}

/**
 * Projection hash of a remote snapshot, for echo comparison.
 * @param remote - GitHub issue as read back.
 * @returns the fingerprint of the fields we own.
 */
export function remoteHashOf(remote: RemoteIssue): string {
  return projectionHash({
    title: remote.title,
    body: remote.body,
    labels: remote.labels,
    assignees: remote.assignees,
    state: remote.state,
    ...(remote.stateReason === undefined ? {} : { stateReason: remote.stateReason as "completed" | "not_planned" | "duplicate" }),
  })
}
