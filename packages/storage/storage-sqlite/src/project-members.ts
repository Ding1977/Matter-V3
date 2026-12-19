/**
 * Project roster repository.
 *
 * The roster is a plain join table keyed by project + member. `replace` keeps
 * existing members' original `addedAt` and only inserts new or deletes removed
 * rows, so ordering reflects when someone joined rather than the last edit.
 *
 * @module @matter/storage-sqlite/project-members
 */

import type { ProjectMemberRecord, ProjectMemberStore } from "@matter/storage"
import type { Prepare } from "./projects.ts"

const LIST = `
SELECT project_id, member_id, added_by, added_at
FROM project_member
WHERE project_id = ?
ORDER BY added_at ASC, member_id ASC
`

const INSERT = `
INSERT OR IGNORE INTO project_member (project_id, member_id, added_by, added_at)
VALUES (?, ?, ?, ?)
`

const DELETE = "DELETE FROM project_member WHERE project_id = ? AND member_id = ?"

/**
 * Build the roster repository.
 * @param prepare - statement cache accessor.
 * @returns the repository.
 */
export function createProjectMemberStore(prepare: Prepare): ProjectMemberStore {
  return {
    list: (projectId) => prepare(LIST).all(projectId).map(row => ({
      projectId: String(Reflect.get(row, "project_id")),
      memberId: String(Reflect.get(row, "member_id")),
      addedBy: String(Reflect.get(row, "added_by")),
      addedAt: Number(Reflect.get(row, "added_at")),
    })) as readonly ProjectMemberRecord[],
    replace: (projectId, memberIds, addedBy, at) => {
      const next = new Set(memberIds)
      const current = prepare(LIST).all(projectId).map(row => String(Reflect.get(row, "member_id")))
      for (const memberId of current) {
        if (!next.has(memberId)) prepare(DELETE).run(projectId, memberId)
      }
      for (const memberId of memberIds) prepare(INSERT).run(projectId, memberId, addedBy, at)
    },
  }
}
