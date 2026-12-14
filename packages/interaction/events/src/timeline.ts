/**
 * Activity timeline: a projection of `activity`, never a second truth.
 *
 * `rebuildTimeline` drops one workspace's entries and replays `activity` into them.
 * The store's unique `(source_kind, source_id)` makes the replay idempotent, so a
 * rebuild can run on a healthy table without duplicating history — which is what
 * "it can be rebuilt" has to mean to be useful.
 *
 * The projection carries the event skeleton (who, what, when, about what). Richer
 * summaries (`from` / `to`, titles, counts) come from the write path in P5b; a
 * rebuild cannot invent them, so they stay `undefined` here.
 *
 * @module @matter/events/timeline
 */

import type { MatterDb, TimelineEntry } from "@matter/storage"

/** Outcome of one rebuild. */
export interface TimelineRebuildResult {
  /** Rows dropped before the replay. */
  readonly cleared: number
  /** Rows written by the replay. */
  readonly inserted: number
}

/** Page size used while replaying activity. */
const REPLAY_PAGE = 500

/**
 * Rebuild one workspace's timeline from its activity.
 * @param db - open Matter database.
 * @param workspaceId - workspace to rebuild.
 * @returns how many rows were cleared and inserted.
 */
export function rebuildTimeline(db: MatterDb, workspaceId: string): TimelineRebuildResult {
  return db.transaction((tx) => {
    const cleared = tx.timeline.clearWorkspace(workspaceId)
    let inserted = 0
    let cursor = 0
    for (;;) {
      const rows = tx.activity.listWorkspace(workspaceId, { since: cursor, limit: REPLAY_PAGE })
      if (rows.length === 0) break
      for (const row of rows) {
        const written = tx.timeline.insert({
          workspaceId,
          subjectKind: row.entityKind,
          subjectId: row.entityId,
          kind: row.event,
          actorId: row.actorId,
          at: row.at,
          // Activity's own payload is already a summary; copy it verbatim.
          ...(row.payload === undefined ? {} : { payload: row.payload as Readonly<Record<string, unknown>> }),
          visibility: "workspace",
          sourceKind: "activity",
          sourceId: String(row.seq),
        })
        if (written) inserted += 1
      }
      const last = rows.at(-1)
      if (last === undefined || rows.length < REPLAY_PAGE) break
      cursor = last.seq
    }
    return { cleared, inserted }
  })
}

/**
 * Read one subject's timeline.
 * @param db - open Matter database.
 * @param input - subject, optional cursor, page size and workspace scope.
 * @returns ascending entries.
 */
export function listTimeline(db: MatterDb, input: {
  readonly subjectKind: string
  readonly subjectId: string
  readonly since?: number
  readonly limit?: number
  readonly workspaceId?: string
}): readonly TimelineEntry[] {
  return db.read((tx) => tx.timeline.list(input.subjectKind, input.subjectId, {
    ...(input.since === undefined ? {} : { since: input.since }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
    ...(input.workspaceId === undefined ? {} : { workspaceId: input.workspaceId }),
  }))
}
