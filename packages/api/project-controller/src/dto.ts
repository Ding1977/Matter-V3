/**
 * Wire shape for projects.
 *
 * The Remote contract carries only JSON-safe scalars, so the domain record's
 * `props` escape hatch never crosses the wire; a caller that needs extension
 * fields reads them from the domain.
 *
 * @module @matter/project-controller/dto
 */

import type { ProjectRecord } from "@matter/storage"

/** One project as the client receives it. */
export interface ProjectDto {
  /** Project id. */
  readonly id: string
  /** Owning workspace. */
  readonly workspaceId: string
  /** Short key. */
  readonly key: string
  /** Display title. */
  readonly title: string
  /** Lifecycle status. */
  readonly status: string
  /** Priority, when set. */
  readonly priority?: string
  /** Lead member id, when assigned. */
  readonly leadId?: string
  /** Linked DSH workspace, when any. */
  readonly dshWorkspaceId?: string
  /** Metadata revision. */
  readonly rev: number
  /** Creation instant in epoch milliseconds. */
  readonly createdAt: number
  /** Last write instant in epoch milliseconds. */
  readonly updatedAt: number
}

/**
 * Project a stored project onto the wire shape.
 * @param record - stored project.
 * @returns the wire value.
 */
export function toProjectDto(record: ProjectRecord): ProjectDto {
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    key: record.key,
    title: record.title,
    status: record.status,
    rev: record.rev,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.priority === undefined ? {} : { priority: record.priority }),
    ...(record.leadId === undefined ? {} : { leadId: record.leadId }),
    ...(record.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: record.dshWorkspaceId }),
  }
}

/** Create request on the wire; extension `props` stay off the contract. */
export interface CreateProjectRequest {
  /** Client request id. */
  readonly requestId: string
  /** Display title. */
  readonly title: string
  /** Short key; derived when omitted. */
  readonly key?: string
  /** Priority value from the shared vocabulary. */
  readonly priority?: string
  /** Lead member id. */
  readonly leadId?: string
  /** Linked DSH workspace. */
  readonly dshWorkspaceId?: string
}

/** Update request on the wire. */
export interface UpdateProjectRequest {
  /** Project id. */
  readonly projectId: string
  /** Revision the caller read. */
  readonly baseRev: number
  /** Fields to change; `null` clears a nullable field. */
  readonly patch: {
    /** New title. */
    readonly title?: string
    /** New priority. */
    readonly priority?: string | null
    /** New lead. */
    readonly leadId?: string | null
    /** New linked DSH workspace. */
    readonly dshWorkspaceId?: string | null
  }
}
