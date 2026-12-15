/**
 * Outbound and inbound sync for GitHub issues.
 *
 * ## Outbound: the outbox is the source of truth
 *
 * `syncOutbound` reads the outbox cursor the caller holds, collects the issue ids
 * that moved, and projects each one. A member of the outbox with a link is
 * updated; one without is created. The projection is hashed before the call and
 * the hash stored on the link: skipping an unchanged projection means a retry
 * after a crash cannot double-write.
 *
 * ## Inbound: an echo is not an edit
 *
 * `pollInbound` reads remote issues and hashes their owned fields with the same
 * projection function. A remote whose hash equals the stored `sync_hash` is our own
 * write coming back — it produces no activity and no second write. A remote whose
 * hash differs has been edited outside Matter; per the note, Matter is the source
 * of truth, so the poller records one conflict activity and does **not** overwrite
 * local fields. The push back to GitHub happens on the next outbound sync of that
 * issue (the local state is authoritative).
 *
 * Remote issues with no link are not created locally: importing issues opened on
 * GitHub is a separate slice.
 *
 * @module @matter/sync-github/sync
 */

import { createIssue } from "@matter/issue"
import { StorageError, type ActorContext, type MatterDb, type MatterTransaction } from "@matter/storage"
import type { IssuePriority, IssueStatus } from "@matter/vocab"
import { project, remoteHashOf, stripAnchor, type GitHubRepoSettings, type RemoteIssue } from "./projection.ts"
import type { GitHubClient } from "./client.ts"

/** Provider label used by default; tests can switch it. */
export const DEFAULT_PROVIDER = "github"

/** Entity kind stored on every issue link. */
export const ISSUE_ENTITY_KIND = "issue"

/** Remote kind stored on every issue link. */
export const ISSUE_KIND = "issue"

/** Options shared by both directions. */
export interface GitHubSyncOptions {
  /** Open database. */
  readonly db: MatterDb
  /** Workspace whose issues are mirrored. */
  readonly workspaceId: string
  /** Target repository; configured by the caller, never hard-coded. */
  readonly repo: GitHubRepoSettings
  /** Remote client; a fake in tests, the `gh` CLI in production. */
  readonly client: GitHubClient
  /** External system name; defaults to `github`. */
  readonly provider?: string
  /** Clock override. */
  readonly now?: () => number
  /** Actor id recorded on conflict activity and created links. */
  readonly actorId?: string
}

/** Outcome of one outbound run. */
export interface OutboundReport {
  /** Issues created on GitHub. */
  readonly created: number
  /** Issues updated on GitHub. */
  readonly updated: number
  /** Issues whose projection was unchanged since the last push. */
  readonly skipped: number
  /** Outbox cursor to pass to the next run. */
  readonly next: number
}

/** Outcome of one inbound poll. */
export interface InboundReport {
  /** Remote issues inspected. */
  readonly scanned: number
  /** Remote snapshots that matched the stored projection hash (our own writes). */
  readonly echoes: number
  /** Remote edits outside Matter, each recorded once as an activity conflict. */
  readonly conflicts: number
  /** Remote issues with no link that were imported into Matter as new issues. */
  readonly imported: number
  /** Newest remote `updatedAt` seen in this poll, for the next `since`. */
  readonly watermark: string | undefined
}

/** How many outbox rows one read pulls. */
const OUTBOX_PAGE = 200

/**
 * Resolve the GitHub login bound to one member, if any.
 * @param tx - transaction handle.
 * @param memberId - Matter member id.
 * @returns the login, or `undefined` when unbound.
 */
function loginOf(tx: MatterTransaction, memberId: string): string | undefined {
  return tx.externalIdentities.listForMember(memberId).find((row) => row.provider === DEFAULT_PROVIDER)?.login
}

/**
 * Push every issue event since a cursor to GitHub.
 * @param options - database, workspace, repo and client.
 * @param input - starting outbox cursor.
 * @returns counts and the next cursor.
 */
export async function syncOutbound(
  options: GitHubSyncOptions,
  input: { readonly since?: number } = {},
): Promise<OutboundReport> {
  const { db, workspaceId, repo, client } = options
  const provider = options.provider ?? DEFAULT_PROVIDER
  const now = options.now ?? Date.now
  const actorId = options.actorId ?? "sync"

  let cursor = input.since ?? 0
  const head = db.read((tx) => tx.outbox.head())
  const issueIds = new Set<string>()
  while (cursor < head) {
    const rows = db.read((tx) => tx.outbox.since(cursor, OUTBOX_PAGE))
    if (rows.length === 0) break
    for (const row of rows) if (row.entityKind === ISSUE_ENTITY_KIND) issueIds.add(row.entityId)
    const last = rows.at(-1)
    if (last === undefined) break
    cursor = last.seq
  }

  let created = 0
  let updated = 0
  let skipped = 0

  for (const issueId of [...issueIds].sort()) {
    const snapshot = db.read((tx) => {
      const issue = tx.issues.get(issueId)
      if (issue === undefined || issue.workspaceId !== workspaceId || issue.deletedAt !== undefined) return undefined
      const memberIds = tx.issues.assignees(issueId)
      const link = tx.externalLinks.findByEntity(workspaceId, ISSUE_ENTITY_KIND, issueId, provider, ISSUE_KIND)
      const logins = new Map<string, string>()
      for (const memberId of memberIds) {
        const login = loginOf(tx, memberId)
        if (login !== undefined) logins.set(memberId, login)
      }
      return { issue, memberIds, link, logins }
    })
    if (snapshot === undefined) continue
    const { issue, memberIds, link, logins } = snapshot
    const projection = project(issue, memberIds, (memberId) => logins.get(memberId))

    if (link === undefined) {
      const remote = await client.createIssue(repo, projection.input)
      const remoteAt = Date.parse(remote.updatedAt)
      db.transaction((tx) => {
        tx.externalLinks.insert({
          id: `XL-${issueId}-${provider}`,
          workspaceId,
          entityKind: ISSUE_ENTITY_KIND,
          entityId: issueId,
          provider,
          kind: ISSUE_KIND,
          externalId: String(remote.number),
          url: remote.url,
          state: { number: remote.number, updatedAt: remote.updatedAt },
          syncHash: projection.hash,
          externalUpdatedAt: Number.isFinite(remoteAt) ? remoteAt : now(),
          syncedAt: now(),
          createdAt: now(),
        })
      })
      created += 1
      continue
    }

    if (link.syncHash === projection.hash) {
      // The projection matches what we last pushed: nothing to send.
      skipped += 1
      continue
    }

    const remote = await client.updateIssue(repo, Number(link.externalId), projection.input)
    const remoteAt = Date.parse(remote.updatedAt)
    db.transaction((tx) => {
      tx.externalLinks.update(link.id, {
        ...(remote.url === "" ? {} : { url: remote.url }),
        state: { number: remote.number, updatedAt: remote.updatedAt },
        syncHash: projection.hash,
        externalUpdatedAt: Number.isFinite(remoteAt) ? remoteAt : now(),
        syncedAt: now(),
      })
    })
    updated += 1
    void actorId
  }

  return { created, updated, skipped, next: head }
}

/**
 * Split GitHub labels back into Matter's kind / area / priority / free labels.
 * @param labels - GitHub label names.
 * @returns parsed fields.
 */
function parseLabels(labels: readonly string[]): {
  readonly kind: string | undefined
  readonly areas: readonly string[]
  readonly priority: IssuePriority | undefined
  readonly rest: readonly string[]
} {
  let kind: string | undefined
  const areas: string[] = []
  let priority: IssuePriority | undefined
  const rest: string[] = []
  for (const label of labels) {
    if (label.startsWith("kind/")) {
      kind = label.slice("kind/".length)
      continue
    }
    if (label.startsWith("area/")) {
      areas.push(label.slice("area/".length))
      continue
    }
    if (/^p[0-3]$/.test(label)) {
      priority = label as IssuePriority
      continue
    }
    rest.push(label)
  }
  return { kind, areas, priority, rest }
}

/**
 * Map a GitHub state pair back onto a Matter status.
 * @param remote - remote issue.
 * @returns Matter status.
 */
function statusOf(remote: RemoteIssue): IssueStatus {
  if (remote.state !== "closed") return "todo"
  if (remote.stateReason === "not_planned") return "canceled"
  if (remote.stateReason === "duplicate") return "duplicate"
  return "done"
}

/**
 * Import one GitHub issue that has no Matter link yet.
 *
 * The imported issue's link records the local projection hash, so the outbound
 * sync that follows the created `issue/created` event sees the projection as
 * already pushed and skips it instead of writing back. `externalUpdatedAt` takes
 * the remote timestamp so the next poll recognizes the snapshot as known.
 * @param options - sync options carrying database, workspace and actor id.
 * @param remote - remote issue as GitHub reports it.
 * @returns whether a new issue was created and its id.
 */
function importRemoteIssue(
  options: GitHubSyncOptions,
  remote: RemoteIssue,
): { readonly created: boolean; readonly issueId: string } {
  const { db, workspaceId } = options
  const provider = options.provider ?? DEFAULT_PROVIDER
  const now = options.now ?? Date.now
  const actorId = options.actorId ?? "sync"
  const actor: ActorContext = { kind: "service", actorId, workspaceId }

  return db.transaction((tx) => {
    const logins = new Map<string, string>()
    const assignees: string[] = []
    for (const login of new Set(remote.assignees)) {
      const identity = tx.externalIdentities.findByLogin(provider, login)
      if (identity === undefined) continue
      logins.set(identity.memberId, identity.login ?? login)
      if (!assignees.includes(identity.memberId)) assignees.push(identity.memberId)
    }
    const parsed = parseLabels(remote.labels)
    const issue = createIssue(db, actor, {
      requestId: `github-import:${String(remote.number)}`,
      title: remote.title.trim() === "" ? `GitHub #${String(remote.number)}` : remote.title,
      issueType: "task",
      status: statusOf(remote),
      md: stripAnchor(remote.body),
      ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
      ...(parsed.areas.length === 0 ? {} : { areas: parsed.areas }),
      ...(parsed.priority === undefined ? {} : { priority: parsed.priority }),
      ...(parsed.rest.length === 0 ? {} : { labels: parsed.rest }),
      ...(assignees.length === 0 ? {} : { assignees }),
    }, { now })

    const existing = tx.externalLinks.findByExternal(workspaceId, provider, ISSUE_KIND, String(remote.number))
    if (existing !== undefined) return { created: false, issueId: issue.id }

    const memberIds = tx.issues.assignees(issue.id)
    const projection = project(issue, memberIds, (memberId) => logins.get(memberId))
    const remoteAt = Date.parse(remote.updatedAt)
    tx.externalLinks.insert({
      id: `XL-${issue.id}-${provider}`,
      workspaceId,
      entityKind: ISSUE_ENTITY_KIND,
      entityId: issue.id,
      provider,
      kind: ISSUE_KIND,
      externalId: String(remote.number),
      url: remote.url,
      state: { number: remote.number, updatedAt: remote.updatedAt, imported: true },
      syncHash: projection.hash,
      externalUpdatedAt: Number.isFinite(remoteAt) ? remoteAt : now(),
      syncedAt: now(),
      createdAt: now(),
    })
    return { created: true, issueId: issue.id }
  })
}

/**
 * Poll GitHub for changes and separate echoes from external edits.
 * @param options - database, workspace, repo and client.
 * @param input - optional `since` ISO timestamp for the GitHub listing.
 * @returns counts.
 */
export async function pollInbound(
  options: GitHubSyncOptions,
  input: { readonly since?: string } = {},
): Promise<InboundReport> {
  const { db, workspaceId, repo, client } = options
  const provider = options.provider ?? DEFAULT_PROVIDER
  const now = options.now ?? Date.now
  const actorId = options.actorId ?? "sync"

  const remotes = await client.listIssues(repo, input.since === undefined ? {} : { since: input.since })

  let echoes = 0
  let conflicts = 0
  let imported = 0

  for (const remote of remotes) {
    const link = db.read((tx) => tx.externalLinks.findByExternal(workspaceId, provider, ISSUE_KIND, String(remote.number)))
    if (link === undefined) {
      // Opened on GitHub: import it as a Matter work item and link it both ways.
      const result = importRemoteIssue(options, remote)
      if (result.created) imported += 1
      continue
    }
    if (link.syncHash === remoteHashOf(remote)) {
      echoes += 1
      continue
    }
    const remoteAt = Date.parse(remote.updatedAt)
    const stamp = Number.isFinite(remoteAt) ? remoteAt : now()
    // Already reported this remote revision: a poller that runs every five minutes
    // must not append the same conflict activity twice.
    if (link.externalUpdatedAt === stamp) continue

    const recorded = db.transaction((tx) => {
      const uid = `${link.entityId}:external-conflict:${String(stamp)}`
      try {
        tx.activity.append({
          entityKind: ISSUE_ENTITY_KIND,
          entityId: link.entityId,
          event: "issue/external-conflict",
          actorId,
          at: now(),
          uid,
          payload: {
            number: remote.number,
            url: remote.url,
            remoteUpdatedAt: remote.updatedAt,
            remoteState: remote.state,
            remoteTitle: remote.title,
          },
        })
      } catch (error) {
        if (error instanceof StorageError && error.code === "storage/conflict") return false
        throw error
      }
      tx.externalLinks.update(link.id, {
        ...(link.url === undefined ? {} : { url: link.url }),
        ...(link.state === undefined ? {} : { state: link.state }),
        ...(link.syncHash === undefined ? {} : { syncHash: link.syncHash }),
        externalUpdatedAt: stamp,
        syncedAt: now(),
      })
      return true
    })
    if (recorded) conflicts += 1
  }

  let watermark: string | undefined
  for (const remote of remotes) {
    if (watermark === undefined || remote.updatedAt > watermark) watermark = remote.updatedAt
  }
  return { scanned: remotes.length, echoes, conflicts, imported, watermark }
}

/**
 * Read one issue's GitHub link, for callers that want to show or deep-link it.
 * @param options - database, workspace and provider.
 * @param issueId - Matter issue id.
 * @returns the link, or `undefined`.
 */
export function linkOfIssue(
  options: Pick<GitHubSyncOptions, "db" | "workspaceId" | "provider">,
  issueId: string,
): { readonly number: number; readonly url: string | undefined } | undefined {
  const link = options.db.read((tx) => tx.externalLinks.findByEntity(
    options.workspaceId,
    ISSUE_ENTITY_KIND,
    issueId,
    options.provider ?? DEFAULT_PROVIDER,
    ISSUE_KIND,
  ))
  if (link === undefined) return undefined
  return { number: Number(link.externalId), url: link.url }
}

/** Re-export remote issue type for host convenience. */
export type { RemoteIssue }
