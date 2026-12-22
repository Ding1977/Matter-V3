/**
 * HTTP endpoint registry for the standalone Matter data service.
 *
 * Every endpoint mirrors one existing controller `@Remote` method: same
 * namespace, same method name, same named parameters and same DTO result. The
 * registry owns only transport plumbing; authorization, validation and business
 * rules stay in their Matter-owned homes.
 *
 * @module @matter/matter-server/routes
 */

import { decide } from "@matter/authorize"
import type { IdentityService } from "@matter/identity"
import { DocumentService } from "@matter/document-controller/service"
import { IssueService } from "@matter/issue-controller/service"
import { ProjectService } from "@matter/project-controller/service"
import { ReferencesService } from "@matter/references-controller/service"
import type { ActorContext, DocumentRecord, MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import {
  archiveProjectSchema,
  createDocumentSchema,
  createIssuePropertySchema,
  createIssueSchema,
  createLabelSchema,
  deleteLabelSchema,
  deleteSavedViewSchema,
  getIssueActivitySchema,
  issueListOptions,
  addProjectLinkSchema,
  listProjectActivitySchema,
  listSavedViewsSchema,
  projectTrashSchema,
  createSavedViewSchema,
  reorderSavedViewsSchema,
  updateSavedViewSchema,
  createMilestoneSchema,
  createProjectSchema,
  createProjectUpdateSchema,
  deleteDocumentSchema,
  getDocumentActivitySchema,
  deleteIssuePropertySchema,
  updateIssuePropertySchema,
  updateLabelSchema,
  deleteMilestoneSchema,
  deleteProjectUpdateSchema,
  linkDocumentSchema,
  moveDocumentSchema,
  projectListOptions,
  reorderMilestonesSchema,
  setAssigneesSchema,
  setProjectMembersSchema,
  setStatusSchema,
  unarchiveProjectSchema,
  updateDocumentContentSchema,
  updateDocumentSchema,
  updateIssueContentSchema,
  updateIssueSchema,
  updateMilestoneContentSchema,
  updateMilestoneSchema,
  updateProjectSchema,
  updateProjectUpdateSchema,
} from "./schemas.ts"
import { object, optional, string, type Schema } from "./validate.ts"

/** Caller identity resolved from a bearer personal token. */
export interface Caller {
  /** Domain actor for the caller's workspace. */
  readonly actor: ActorContext
  /** Workspace role driving authorization. */
  readonly role: MemberRole
}

/** Dependencies shared by every endpoint of one service instance. */
export interface EndpointDeps {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly workspaceId: string
  readonly now: () => number
}

/** Per-request context handed to an endpoint implementation. */
export interface EndpointContext extends EndpointDeps {
  readonly caller: Caller
}

/** One registered endpoint implementation. */
export interface EndpointDefinition {
  readonly namespace: string
  readonly method: string
  /** `<namespace>/<method>`, matching the policy map key. */
  readonly endpoint: string
  /** Parse raw `args` or throw a ValidationError before any authorization or domain call. */
  parse(raw: unknown): unknown
  /** Run the endpoint with previously parsed arguments. */
  run(ctx: EndpointContext, parsed: unknown): unknown | Promise<unknown>
}

/**
 * Define one endpoint with typed arguments.
 * @param namespace - controller namespace.
 * @param method - controller method name.
 * @param args - schema for the named arguments object.
 * @param run - endpoint body using the parsed arguments and caller context.
 * @returns the registered definition.
 */
function endpoint<A>(
  namespace: string,
  method: string,
  args: Schema<A>,
  run: (ctx: EndpointContext, args: A) => unknown | Promise<unknown>,
): EndpointDefinition {
  return {
    namespace,
    method,
    endpoint: `${namespace}/${method}`,
    parse: (raw) => args.parse(raw, "args"),
    run: (ctx, parsed) => run(ctx, parsed as A),
  }
}

const projectIdArgs = object<{ projectId: string }>({ projectId: string() })
const milestoneIdArgs = object<{ milestoneId: string }>({ milestoneId: string() })
const updateIdArgs = object<{ updateId: string }>({ updateId: string() })
const issueIdArgs = object<{ issueId: string }>({ issueId: string() })
const documentIdArgs = object<{ documentId: string }>({ documentId: string() })

/** Schema for `{ request }` endpoints. */
function requestArgs<T extends object>(request: Schema<T>): Schema<{ request: T }> {
  return object<{ request: T }>({ request })
}

/** Visibility predicate for one resolved role. */
function documentVisible(role: MemberRole): (actor: ActorContext, document: DocumentRecord) => boolean {
  return (actor, document) => {
    if (actor.kind === "owner") return true
    const action = document.visibility === "private" ? "document.viewPrivate" : "resource.view"
    return decide({ role, action }).allowed
  }
}

/**
 * Build all HTTP endpoints over one database.
 * @param deps - database, identity, workspace and clock.
 * @returns endpoint definitions in a stable order.
 */
export function createEndpoints(deps: EndpointDeps): readonly EndpointDefinition[] {
  const projectService = new ProjectService(deps.db)
  const issueService = new IssueService(deps.db)
  const referencesService = new ReferencesService(deps.db)
  const documentServiceFor = (role: MemberRole): DocumentService =>
    new DocumentService(deps.db, undefined, documentVisible(role))

  const callerOf = (ctx: EndpointContext) => ({ actor: ctx.caller.actor })

  return [
    // Projects
    endpoint("matterProjects", "list", object<{ options?: { readonly includeArchived?: boolean; readonly includeDeleted?: boolean } }>({
      options: optional(projectListOptions),
    }), (ctx, args) => projectService.list(callerOf(ctx), args.options ?? {})),
    endpoint("matterProjects", "get", projectIdArgs, (ctx, args) => projectService.get(callerOf(ctx), args.projectId)),
    endpoint("matterProjects", "create", requestArgs(createProjectSchema), (ctx, args) =>
      projectService.create(callerOf(ctx), args.request)),
    endpoint("matterProjects", "update", requestArgs(updateProjectSchema), (ctx, args) =>
      projectService.update(callerOf(ctx), args.request)),
    endpoint("matterProjects", "setMembers", requestArgs(setProjectMembersSchema), (ctx, args) =>
      projectService.setMembers(callerOf(ctx), args.request)),
    endpoint("matterProjects", "archive", requestArgs(archiveProjectSchema), (ctx, args) =>
      projectService.archive(callerOf(ctx), args.request)),
    endpoint("matterProjects", "unarchive", requestArgs(unarchiveProjectSchema), (ctx, args) =>
      projectService.unarchive(callerOf(ctx), args.request)),
    endpoint("matterProjects", "trash", requestArgs(projectTrashSchema), (ctx, args) =>
      projectService.trash(callerOf(ctx), args.request)),
    endpoint("matterProjects", "restore", requestArgs(projectTrashSchema), (ctx, args) =>
      projectService.restore(callerOf(ctx), args.request)),
    endpoint("matterProjects", "purge", requestArgs(projectTrashSchema), (ctx, args) =>
      projectService.purge(callerOf(ctx), args.request)),
    endpoint("matterProjects", "listActivity", requestArgs(listProjectActivitySchema), (ctx, args) =>
      projectService.listActivity(callerOf(ctx), args.request)),
    endpoint("matterProjects", "listLinks", projectIdArgs, (ctx, args) =>
      projectService.listLinks(callerOf(ctx), args.projectId)),
    endpoint("matterProjects", "addLink", requestArgs(addProjectLinkSchema), (ctx, args) =>
      projectService.addLink(callerOf(ctx), args.request)),
    endpoint("matterProjects", "listViews", requestArgs(listSavedViewsSchema), (ctx, args) =>
      projectService.listViews(callerOf(ctx), args.request)),
    endpoint("matterProjects", "createView", requestArgs(createSavedViewSchema), (ctx, args) =>
      projectService.createView(callerOf(ctx), args.request)),
    endpoint("matterProjects", "updateView", requestArgs(updateSavedViewSchema), (ctx, args) =>
      projectService.updateView(callerOf(ctx), args.request)),
    endpoint("matterProjects", "deleteView", requestArgs(deleteSavedViewSchema), (ctx, args) =>
      projectService.deleteView(callerOf(ctx), args.request)),
    endpoint("matterProjects", "reorderViews", requestArgs(reorderSavedViewsSchema), (ctx, args) =>
      projectService.reorderViews(callerOf(ctx), args.request)),
    endpoint("matterProjects", "listMilestones", projectIdArgs, (ctx, args) =>
      projectService.listMilestones(callerOf(ctx), args.projectId)),
    endpoint("matterProjects", "getMilestoneForEditor", milestoneIdArgs, (ctx, args) =>
      projectService.getMilestoneForEditor(callerOf(ctx), args.milestoneId)),
    endpoint("matterProjects", "createMilestone", requestArgs(createMilestoneSchema), (ctx, args) =>
      projectService.createMilestone(callerOf(ctx), args.request)),
    endpoint("matterProjects", "updateMilestone", requestArgs(updateMilestoneSchema), (ctx, args) =>
      projectService.updateMilestone(callerOf(ctx), args.request)),
    endpoint("matterProjects", "updateMilestoneContent", requestArgs(updateMilestoneContentSchema), (ctx, args) =>
      projectService.updateMilestoneContent(callerOf(ctx), args.request)),
    endpoint("matterProjects", "deleteMilestone", requestArgs(deleteMilestoneSchema), (ctx, args) =>
      projectService.deleteMilestone(callerOf(ctx), args.request)),
    endpoint("matterProjects", "reorderMilestones", requestArgs(reorderMilestonesSchema), (ctx, args) =>
      projectService.reorderMilestones(callerOf(ctx), args.request)),
    endpoint("matterProjects", "listUpdates", projectIdArgs, (ctx, args) =>
      projectService.listUpdates(callerOf(ctx), args.projectId)),
    endpoint("matterProjects", "getUpdateForEditor", updateIdArgs, (ctx, args) =>
      projectService.getUpdateForEditor(callerOf(ctx), args.updateId)),
    endpoint("matterProjects", "createUpdate", requestArgs(createProjectUpdateSchema), (ctx, args) =>
      projectService.createUpdate(callerOf(ctx), args.request)),
    endpoint("matterProjects", "updateUpdate", requestArgs(updateProjectUpdateSchema), (ctx, args) =>
      projectService.updateUpdate(callerOf(ctx), args.request)),
    endpoint("matterProjects", "deleteUpdate", requestArgs(deleteProjectUpdateSchema), (ctx, args) =>
      projectService.deleteUpdate(callerOf(ctx), args.request)),

    // Work items
    endpoint("matterIssues", "list", object<{ options?: import("@matter/issue-controller/types").IssueListFilters }>({
      options: optional(issueListOptions),
    }), (ctx, args) => issueService.list(callerOf(ctx), args.options ?? {})),
    endpoint("matterIssues", "get", issueIdArgs, (ctx, args) => issueService.get(callerOf(ctx), args.issueId)),
    endpoint("matterIssues", "getForEditor", issueIdArgs, (ctx, args) =>
      issueService.getForEditor(callerOf(ctx), args.issueId)),
    endpoint("matterIssues", "getActivity", requestArgs(getIssueActivitySchema), (ctx, args) =>
      issueService.getActivity(callerOf(ctx), args.request)),
    endpoint("matterIssues", "getSessions", issueIdArgs, (ctx, args) =>
      issueService.getSessions(callerOf(ctx), args.issueId)),
    endpoint("matterIssues", "create", requestArgs(createIssueSchema), (ctx, args) =>
      issueService.create(callerOf(ctx), args.request)),
    endpoint("matterIssues", "update", requestArgs(updateIssueSchema), (ctx, args) =>
      issueService.update(callerOf(ctx), args.request)),
    endpoint("matterIssues", "updateContent", requestArgs(updateIssueContentSchema), (ctx, args) =>
      issueService.updateContent(callerOf(ctx), args.request)),
    endpoint("matterIssues", "setAssignees", requestArgs(setAssigneesSchema), (ctx, args) =>
      issueService.setAssignees(callerOf(ctx), args.request)),
    endpoint("matterIssues", "setStatus", requestArgs(setStatusSchema), (ctx, args) =>
      issueService.setStatus(callerOf(ctx), args.request)),
    endpoint("matterIssues", "linkDocument", requestArgs(linkDocumentSchema), (ctx, args) =>
      issueService.linkDocument(callerOf(ctx), args.request)),
    endpoint("matterIssues", "unlinkDocument", requestArgs(linkDocumentSchema), (ctx, args) =>
      issueService.unlinkDocument(callerOf(ctx), args.request)),
    endpoint("matterIssues", "trash", issueIdArgs, (ctx, args) => issueService.trash(callerOf(ctx), args.issueId)),
    endpoint("matterIssues", "restore", issueIdArgs, (ctx, args) => issueService.restore(callerOf(ctx), args.issueId)),
    endpoint("matterIssues", "listProperties", object<Record<string, never>>({}), (ctx) =>
      issueService.listProperties(callerOf(ctx))),
    endpoint("matterIssues", "createProperty", requestArgs(createIssuePropertySchema), (ctx, args) =>
      issueService.createProperty(callerOf(ctx), args.request)),
    endpoint("matterIssues", "updateProperty", requestArgs(updateIssuePropertySchema), (ctx, args) =>
      issueService.updateProperty(callerOf(ctx), args.request)),
    endpoint("matterIssues", "deleteProperty", requestArgs(deleteIssuePropertySchema), (ctx, args) =>
      issueService.deleteProperty(callerOf(ctx), args.request)),

    // Workspace custom labels
    endpoint("matterIssues", "listLabels", object<Record<string, never>>({}), (ctx) =>
      issueService.listLabels(callerOf(ctx))),
    endpoint("matterIssues", "createLabel", requestArgs(createLabelSchema), (ctx, args) =>
      issueService.createLabel(callerOf(ctx), args.request)),
    endpoint("matterIssues", "updateLabel", requestArgs(updateLabelSchema), (ctx, args) =>
      issueService.updateLabel(callerOf(ctx), args.request)),
    endpoint("matterIssues", "deleteLabel", requestArgs(deleteLabelSchema), (ctx, args) =>
      issueService.deleteLabel(callerOf(ctx), args.request)),

    // Documents
    endpoint("matterDocuments", "tree", object<Record<string, never>>({}), (ctx) =>
      documentServiceFor(ctx.caller.role).tree(callerOf(ctx))),
    endpoint("matterDocuments", "list", object<Record<string, never>>({}), (ctx) =>
      documentServiceFor(ctx.caller.role).list(callerOf(ctx))),
    endpoint("matterDocuments", "get", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role).get(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "getForEditor", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role).getForEditor(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "getActivity", requestArgs(getDocumentActivitySchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role).getActivity(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "listLinks", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role).listLinks(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "create", requestArgs(createDocumentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role).create(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "update", requestArgs(updateDocumentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role).update(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "updateContent", requestArgs(updateDocumentContentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role).updateContent(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "move", requestArgs(moveDocumentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role).move(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "rebuildMd", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role).rebuildMd(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "delete", requestArgs(deleteDocumentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role).delete(callerOf(ctx), args.request)),

    // References
    endpoint("matterReferences", "documentReferences", documentIdArgs, (ctx, args) =>
      referencesService.documentReferences(ctx.caller, args.documentId)),
    endpoint("matterReferences", "issueReferences", issueIdArgs, (ctx, args) =>
      referencesService.issueReferences(ctx.caller, args.issueId)),
  ]
}
