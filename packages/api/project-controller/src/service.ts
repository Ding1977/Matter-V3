/**
 * Project orchestration used by the Remote surface.
 *
 * The service owns no storage and no rules: it calls the project domain inside
 * the caller's database and lets domain failures travel unchanged. Every method
 * takes the acting principal explicitly, so the same logic is testable without a
 * Cordis context and no per-call state lives on the instance.
 *
 * @module @matter/project-controller/service
 */

import {
  archiveProject,
  createProject,
  getProject,
  listProjects,
  updateProject,
} from "@matter/project"
import type { ActorContext, MatterDb, ProjectRecord } from "@matter/storage"
import { toProjectDto, type CreateProjectRequest, type ProjectDto, type UpdateProjectRequest } from "./dto.ts"

/** The acting principal for one call, resolved from the transport. */
export interface ProjectCaller {
  /** Actor context; never taken from client input. */
  readonly actor: ActorContext
}

/** Project orchestration over one database handle. */
export class ProjectService {
  /**
   * @param db - database handle.
   * @param now - clock override.
   */
  constructor(
    private readonly db: MatterDb,
    private readonly now?: () => number,
  ) {}

  /**
   * List the caller's workspace projects.
   * @param caller - acting principal.
   * @returns projects in creation order.
   */
  list(caller: ProjectCaller): readonly ProjectDto[] {
    return listProjects(this.db, caller.actor.workspaceId).map(record => toProjectDto(record))
  }

  /**
   * Read one project.
   * @param caller - acting principal.
   * @param projectId - project id.
   * @returns the project.
   */
  get(caller: ProjectCaller, projectId: string): ProjectDto {
    return toProjectDto(getProject(this.db, caller.actor.workspaceId, projectId))
  }

  /**
   * Create a project.
   * @param caller - acting principal.
   * @param input - request id, title, and optional fields.
   * @returns the created project.
   */
  create(caller: ProjectCaller, input: CreateProjectRequest): ProjectDto {
    const domainInput = {
      requestId: input.requestId,
      title: input.title,
      ...(input.key === undefined ? {} : { key: input.key }),
      ...(input.priority === undefined ? {} : { priority: input.priority as never }),
      ...(input.leadId === undefined ? {} : { leadId: input.leadId }),
      ...(input.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: input.dshWorkspaceId }),
    }
    return toProjectDto(createProject(this.db, caller.actor, domainInput, this.options()).project)
  }

  /**
   * Update a project.
   * @param caller - acting principal.
   * @param input - project id, revision, and patch.
   * @returns the updated project.
   */
  update(caller: ProjectCaller, input: UpdateProjectRequest): ProjectDto {
    const domainInput = {
      projectId: input.projectId,
      baseRev: input.baseRev,
      patch: {
        ...(input.patch.title === undefined ? {} : { title: input.patch.title }),
        ...(input.patch.priority === undefined ? {} : { priority: input.patch.priority as never }),
        ...(input.patch.leadId === undefined ? {} : { leadId: input.patch.leadId }),
        ...(input.patch.dshWorkspaceId === undefined ? {} : { dshWorkspaceId: input.patch.dshWorkspaceId }),
      },
    }
    return toProjectDto(updateProject(this.db, caller.actor, domainInput, this.options()))
  }

  /**
   * Archive a project.
   * @param caller - acting principal.
   * @param input - project id and revision.
   * @returns the archived project.
   */
  archive(caller: ProjectCaller, input: { readonly projectId: string; readonly baseRev: number }): ProjectDto {
    return toProjectDto(archiveProject(this.db, caller.actor, input, this.options()))
  }

  /**
   * Build domain options.
   * @returns options with the configured clock.
   */
  private options(): { readonly now?: () => number } {
    return this.now === undefined ? {} : { now: this.now }
  }
}
