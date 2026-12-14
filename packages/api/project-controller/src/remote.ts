/**
 * Remote surface for projects.
 *
 * Every method resolves the acting principal from the transport, delegates to
 * {@link ProjectService}, and converts a domain failure into one stable Remote
 * code. No storage or rule logic lives here.
 *
 * @module @matter/project-controller/remote
 */

import type { Context } from "@deepseek-ai/cordis"
import { Remote, RemoteError, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol"
import { StorageError, type ActorContext } from "@matter/storage"
import type { CreateProjectRequest, ProjectDto, UpdateProjectRequest } from "./dto.ts"
import type { ProjectService } from "./service.ts"

declare module "@deepseek-ai/dsh-typert-protocol" {
  interface RemoteErrorDetailsMap {
    /** The project revision the caller read is stale. */
    "project/conflict": { readonly projectId: string; readonly rev: number }
    /** No project carries that id in this workspace. */
    "project/not-found": { readonly projectId: string }
  }
}

/** Resolves who is calling. P3 always answers the deployment owner. */
export type CallerResolver = (invocation: Context["invocation"]) => ActorContext

/** Remote namespace for projects. */
export class ProjectRemoteService extends TypertRemoteService {
  /**
   * @param ctx - owning context.
   * @param service - orchestration behind the surface.
   * @param resolveCaller - principal resolver supplied by the host.
   */
  constructor(
    ctx: Context,
    private readonly service: ProjectService,
    private readonly resolveCaller: CallerResolver,
  ) {
    super(ctx, "matterProjects")
  }

  /** List projects in the caller's workspace. */
  @Remote("list")
  async list(): Promise<readonly ProjectDto[]> {
    return translate(() => this.service.list({ actor: this.resolveCaller(this.ctx.invocation) }))
  }

  /**
   * Read one project.
   * @param projectId - project id.
   * @returns the project.
   */
  @Remote("get")
  async get(projectId: string): Promise<ProjectDto> {
    return translate(() => this.service.get({ actor: this.resolveCaller(this.ctx.invocation) }, projectId))
  }

  /**
   * Create a project.
   * @param request - request id, title, and optional fields.
   * @returns the created project.
   */
  @Remote("create")
  async create(request: CreateProjectRequest): Promise<ProjectDto> {
    return translate(() => this.service.create({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Update a project.
   * @param request - project id, revision, and patch.
   * @returns the updated project.
   */
  @Remote("update")
  async update(request: UpdateProjectRequest): Promise<ProjectDto> {
    return translate(() => this.service.update({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }

  /**
   * Archive a project.
   * @param request - project id and revision.
   * @returns the archived project.
   */
  @Remote("archive")
  async archive(request: { readonly projectId: string; readonly baseRev: number }): Promise<ProjectDto> {
    return translate(() => this.service.archive({ actor: this.resolveCaller(this.ctx.invocation) }, request))
  }
}

/**
 * Run one domain call and map a storage failure onto a Remote failure.
 * @param run - domain call.
 * @returns its result.
 */
function translate<T>(run: () => T): T {
  try {
    return run()
  } catch (error) {
    throw remoteErrorOf(error)
  }
}

/**
 * Map a domain failure onto one Remote code.
 * @param error - thrown value.
 * @returns the Remote failure.
 */
function remoteErrorOf(error: unknown): unknown {
  if (error instanceof StorageError) {
    if (error.code === "storage/conflict") {
      const cause = error.cause
      const detail = cause !== null && typeof cause === "object" ? cause : {}
      return new RemoteError("project/conflict", error.message, {
        projectId: Reflect.get(detail, "id") ?? "",
        rev: Number(Reflect.get(detail, "rev") ?? 0),
      })
    }
    if (error.code === "storage/not-found") {
      return new RemoteError("project/not-found", error.message, { projectId: "" })
    }
    return new RemoteError("gateway/bad-request", error.message, {})
  }
  return error
}
