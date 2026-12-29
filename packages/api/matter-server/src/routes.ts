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

import { decideRequest } from "@matter/authorize"
import { hasResourceGrant, type IdentityService } from "@matter/identity"
import { teamScopeVisible } from "@matter/team"
import type { IdentityCaller } from "@matter/identity-controller/service"
import { IdentityControllerService } from "@matter/identity-controller/service"
import { CommentControllerService } from "@matter/comment-controller/service"
import { DocumentService } from "@matter/document-controller/service"
import { IssueService } from "@matter/issue-controller/service"
import type { ListBotStatesRequest } from "@matter/issue-controller/types"
import { ProjectService } from "@matter/project-controller/service"
import { AgentChannelControllerService, type ChannelControllerCaller } from "@matter/agent-channel-controller/service"
import { createRepoReader } from "@matter/references-controller/reader"
import { ReferencesService } from "@matter/references-controller/service"
import type { TeamCaller } from "@matter/team-controller/service"
import { TeamControllerService } from "@matter/team-controller/service"
import type { ActorContext, DocumentRecord, MatterDb } from "@matter/storage"
import type { MemberRole } from "@matter/vocab"
import {
  addDocumentRelationSchema,
  archiveProjectSchema,
  createDocumentSchema,
  appendBotTimelineSchema,
  answerAskSchema,
  listBotStatesSchema,
  createIssuePropertySchema,
  createIssueSchema,
  createLabelSchema,
  deleteLabelSchema,
  deleteSavedViewSchema,
  getIssueActivitySchema,
  issueListOptions,
  addProjectLinkSchema,
  createCommentSchema,
  listProjectActivitySchema,
  listSavedViewsSchema,
  projectTrashSchema,
  createSavedViewSchema,
  reorderSavedViewsSchema,
  updateSavedViewSchema,
  grantResourceSchema,
  listResourceGrantsSchema,
  revokeResourceSchema,
  createMilestoneSchema,
  createOwnTokenSchema,
  createProjectSchema,
  createProjectUpdateSchema,
  createTeamSchema,
  changeOwnPasswordSchema,
  createAgentRegistrationCodeSchema,
  registerAgentSchema,
  resetUserPasswordSchema,
  createUserTokenSchema,
  deleteDocumentSchema,
  getDocumentActivitySchema,
  deleteIssuePropertySchema,
  updateIssuePropertySchema,
  updateLabelSchema,
  deleteMilestoneSchema,
  deleteProjectUpdateSchema,
  inviteMemberSchema,
  linkDocumentSchema,
  linkOwnExternalIdentitySchema,
  moveDocumentSchema,
  projectListOptions,
  removeDocumentRelationSchema,
  reorderMilestonesSchema,
  setAssigneesSchema,
  setProjectMembersSchema,
  setStatusSchema,
  unarchiveProjectSchema,
  unlinkOwnExternalIdentitySchema,
  unlinkUserExternalIdentitySchema,
  revokeUserSessionSchema,
  revokeUserTokenSchema,
  rotateOwnTokenSchema,
  rotateUserTokenSchema,
  setAccountStatusSchema,
  setMemberRoleSchema,
  setTeamMembersSchema,
  teamListOptionsSchema,
  updateDocumentContentSchema,
  updateDocumentSchema,
  updateIssueContentSchema,
  updateIssueSchema,
  updateMilestoneContentSchema,
  updateMilestoneSchema,
  updateProjectSchema,
  updateProjectUpdateSchema,
  updateTeamSchema,
  updateWorkspaceSchema,
} from "./schemas.ts"
import { isRecord, object, optional, string, ValidationError, type Schema } from "./validate.ts"

/** Caller identity resolved from a bearer personal token. */
export interface Caller {
  /** Domain actor for the caller's workspace. */
  readonly actor: ActorContext
  /** Workspace role driving authorization. */
  readonly role: MemberRole
  /** Token scopes; empty means the token carries the full role. */
  readonly scopes: readonly string[]
}

/** Dependencies shared by every endpoint of one service instance. */
export interface EndpointDeps {
  readonly db: MatterDb
  readonly identity: IdentityService
  readonly workspaceId: string
  readonly now: () => number
  /** Repository checkouts by `repoId` for reading `source = repo` document bodies. */
  readonly repoRoots?: Readonly<Record<string, string>>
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

const channelArgs: Schema<Record<string, unknown>> = {
  parse(value, path) {
    if (!isRecord(value)) throw new ValidationError(path, "expected object")
    return value
  },
}

function channelString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== "string") throw new ValidationError(`args.${key}`, "expected string")
  return value
}

function channelNumber(args: Record<string, unknown>, key: string): number {
  const value = args[key]
  if (typeof value !== "number" || !Number.isFinite(value)) throw new ValidationError(`args.${key}`, "expected finite number")
  return value
}

function channelRequest<T>(args: Record<string, unknown>): T {
  const value = args["request"]
  if (!isRecord(value)) throw new ValidationError("args.request", "expected object")
  return value as T
}

function channelOptions(args: Record<string, unknown>): Record<string, unknown> {
  const value = args["options"]
  if (value === undefined) return {}
  if (!isRecord(value)) throw new ValidationError("args.options", "expected object")
  return value
}

const projectIdArgs = object<{ projectId: string }>({ projectId: string() })
const milestoneIdArgs = object<{ milestoneId: string }>({ milestoneId: string() })
const updateIdArgs = object<{ updateId: string }>({ updateId: string() })
const issueIdArgs = object<{ issueId: string }>({ issueId: string() })
const documentIdArgs = object<{ documentId: string }>({ documentId: string() })
const userIdArgs = object<{ userId: string }>({ userId: string() })
const tokenIdArgs = object<{ tokenId: string }>({ tokenId: string() })
const sessionIdArgs = object<{ sessionId: string }>({ sessionId: string() })
const inviteIdArgs = object<{ inviteId: string }>({ inviteId: string() })
const teamIdArgs = object<{ teamId: string }>({ teamId: string() })

/** Schema for `{ request }` endpoints. */
function requestArgs<T extends object>(request: Schema<T>): Schema<{ request: T }> {
  return object<{ request: T }>({ request })
}

/** Visibility predicate for one resolved role and token scope list. */
function documentVisible(role: MemberRole, scopes: readonly string[], db: MatterDb): (actor: ActorContext, document: DocumentRecord) => boolean {
  return (actor, document) => {
    if (actor.kind === "owner") return true
    const action = document.visibility === "private" ? "document.viewPrivate" : "resource.view"
    const granted = document.visibility === "private" && actor.kind === "member"
      && hasResourceGrant(db, {
        workspaceId: document.workspaceId,
        resourceKind: "document",
        resourceId: document.id,
        memberId: actor.actorId,
        action: "document.viewPrivate",
      })
    return decideRequest({ role, scopes, action, ...(granted ? { granted: true } : {}) }).allowed
      && teamScopeVisible(db, { workspaceId: actor.workspaceId, userId: actor.actorId, role }, document.teamId)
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
  const identityService = new IdentityControllerService(deps.db, deps.now)
  const teamService = new TeamControllerService(deps.db, deps.now)
  const channelService = new AgentChannelControllerService(deps.db, {
    workspaceId: deps.workspaceId,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  })
  const referencesService = new ReferencesService(
    deps.db,
    deps.repoRoots === undefined ? undefined : createRepoReader(deps.repoRoots),
  )
  const documentServiceFor = (role: MemberRole, scopes: readonly string[]): DocumentService =>
    new DocumentService(deps.db, undefined, documentVisible(role, scopes, deps.db))
  const commentServiceFor = (role: MemberRole, scopes: readonly string[]): CommentControllerService =>
    new CommentControllerService(deps.db, deps.now, documentVisible(role, scopes, deps.db))

  const callerOf = (ctx: EndpointContext) => ({ actor: ctx.caller.actor, role: ctx.caller.role })
  const identityCallerOf = (ctx: EndpointContext): IdentityCaller => ({
    actor: ctx.caller.actor,
    role: ctx.caller.role,
    ...(ctx.caller.scopes.length === 0 ? {} : { scopes: ctx.caller.scopes }),
  })
  const teamCallerOf = (ctx: EndpointContext): TeamCaller => ({
    actor: ctx.caller.actor,
    role: ctx.caller.role,
    ...(ctx.caller.scopes.length === 0 ? {} : { scopes: ctx.caller.scopes }),
  })
  const channelCallerOf = (ctx: EndpointContext): ChannelControllerCaller => ({
    memberId: ctx.caller.actor.actorId,
    role: ctx.caller.role,
    ...(ctx.caller.scopes.length === 0 ? {} : { scopes: ctx.caller.scopes }),
  })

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
    endpoint("matterIssues", "getSessions", issueIdArgs, (ctx, args) =>
      issueService.getSessions(callerOf(ctx), args.issueId)),
    endpoint("matterIssues", "getActivity", requestArgs(getIssueActivitySchema), (ctx, args) =>
      issueService.getActivity(callerOf(ctx), args.request)),
    endpoint("matterIssues", "appendBotTimeline", requestArgs(appendBotTimelineSchema), (ctx, args) =>
      issueService.appendBotTimeline(callerOf(ctx), args.request)),
    endpoint("matterIssues", "answerAsk", requestArgs(answerAskSchema), (ctx, args) =>
      issueService.answerAsk(callerOf(ctx), args.request)),
    endpoint("matterIssues", "listBotStates", object<{ request?: ListBotStatesRequest }>({
      request: optional(listBotStatesSchema),
    }), (ctx, args) => issueService.listBotStates(callerOf(ctx), args.request ?? {})),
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
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).tree(callerOf(ctx))),
    endpoint("matterDocuments", "list", object<Record<string, never>>({}), (ctx) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).list(callerOf(ctx))),
    endpoint("matterDocuments", "get", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).get(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "getForEditor", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).getForEditor(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "getActivity", requestArgs(getDocumentActivitySchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).getActivity(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "listLinks", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).listLinks(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "listRelations", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).listRelations(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "addRelation", requestArgs(addDocumentRelationSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).addRelation(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "removeRelation", requestArgs(removeDocumentRelationSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).removeRelation(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "create", requestArgs(createDocumentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).create(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "update", requestArgs(updateDocumentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).update(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "updateContent", requestArgs(updateDocumentContentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).updateContent(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "move", requestArgs(moveDocumentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).move(callerOf(ctx), args.request)),
    endpoint("matterDocuments", "rebuildMd", documentIdArgs, (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).rebuildMd(callerOf(ctx), args.documentId)),
    endpoint("matterDocuments", "delete", requestArgs(deleteDocumentSchema), (ctx, args) =>
      documentServiceFor(ctx.caller.role, ctx.caller.scopes).delete(callerOf(ctx), args.request)),

    // References
    endpoint("matterReferences", "documentReferences", documentIdArgs, (ctx, args) =>
      referencesService.documentReferences(ctx.caller, args.documentId)),
    endpoint("matterReferences", "issueReferences", issueIdArgs, (ctx, args) =>
      referencesService.issueReferences(ctx.caller, args.issueId)),

    // Identity administration
    endpoint("matterIdentity", "whoami", object<Record<string, never>>({}), (ctx) =>
      identityService.whoami(identityCallerOf(ctx))),
    endpoint("matterIdentity", "getWorkspace", object<Record<string, never>>({}), (ctx) =>
      identityService.getWorkspace(identityCallerOf(ctx))),
    endpoint("matterIdentity", "updateWorkspace", requestArgs(updateWorkspaceSchema), (ctx, args) =>
      identityService.updateWorkspace(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "changeOwnPassword", requestArgs(changeOwnPasswordSchema), (ctx, args) =>
      identityService.changeOwnPassword(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "resetUserPassword", requestArgs(resetUserPasswordSchema), (ctx, args) =>
      identityService.resetUserPassword(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "listResourceGrants", requestArgs(listResourceGrantsSchema), (ctx, args) =>
      identityService.listResourceGrants(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "grantResource", requestArgs(grantResourceSchema), (ctx, args) =>
      identityService.grantResource(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "revokeResource", requestArgs(revokeResourceSchema), (ctx, args) =>
      identityService.revokeResource(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "createAgentRegistrationCode", requestArgs(createAgentRegistrationCodeSchema), (ctx, args) =>
      identityService.createAgentRegistrationCode(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "registerAgent", requestArgs(registerAgentSchema), (ctx, args) =>
      identityService.registerAgent(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "listAgentChannels", object<Record<string, never>>({}), (ctx) =>
      identityService.listAgentChannels(identityCallerOf(ctx))),
    endpoint("matterIdentity", "listMemberChannels", object<Record<string, never>>({}), (ctx) =>
      identityService.listMemberChannels(identityCallerOf(ctx))),
    endpoint("matterIdentity", "listMembers", object<Record<string, never>>({}), (ctx) =>
      identityService.listMembers(identityCallerOf(ctx))),
    endpoint("matterIdentity", "listMemberDirectory", object<Record<string, never>>({}), (ctx) =>
      identityService.listMemberDirectory(identityCallerOf(ctx))),
    endpoint("matterIdentity", "getMemberProfile", userIdArgs, (ctx, args) =>
      identityService.getMemberProfile(identityCallerOf(ctx), args.userId)),
    endpoint("matterIdentity", "inviteMember", requestArgs(inviteMemberSchema), (ctx, args) =>
      identityService.inviteMember(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "listInvites", object<Record<string, never>>({}), (ctx) =>
      identityService.listInvites(identityCallerOf(ctx))),
    endpoint("matterIdentity", "revokeInvite", inviteIdArgs, (ctx, args) =>
      identityService.revokeInvite(identityCallerOf(ctx), args.inviteId)),
    endpoint("matterIdentity", "setMemberRole", requestArgs(setMemberRoleSchema), (ctx, args) =>
      identityService.setMemberRole(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "removeMember", userIdArgs, (ctx, args) =>
      identityService.removeMember(identityCallerOf(ctx), args.userId)),
    endpoint("matterIdentity", "setAccountStatus", requestArgs(setAccountStatusSchema), (ctx, args) =>
      identityService.setAccountStatus(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "listOwnTokens", object<Record<string, never>>({}), (ctx) =>
      identityService.listOwnTokens(identityCallerOf(ctx))),
    endpoint("matterIdentity", "createOwnToken", requestArgs(createOwnTokenSchema), (ctx, args) =>
      identityService.createOwnToken(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "revokeOwnToken", tokenIdArgs, (ctx, args) =>
      identityService.revokeOwnToken(identityCallerOf(ctx), args.tokenId)),
    endpoint("matterIdentity", "rotateOwnToken", requestArgs(rotateOwnTokenSchema), (ctx, args) =>
      identityService.rotateOwnToken(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "listUserTokens", userIdArgs, (ctx, args) =>
      identityService.listUserTokens(identityCallerOf(ctx), args.userId)),
    endpoint("matterIdentity", "createUserToken", requestArgs(createUserTokenSchema), (ctx, args) =>
      identityService.createUserToken(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "revokeUserToken", requestArgs(revokeUserTokenSchema), (ctx, args) =>
      identityService.revokeUserToken(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "rotateUserToken", requestArgs(rotateUserTokenSchema), (ctx, args) =>
      identityService.rotateUserToken(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "listOwnSessions", object<Record<string, never>>({}), (ctx) =>
      identityService.listOwnSessions(identityCallerOf(ctx))),
    endpoint("matterIdentity", "revokeOwnSession", sessionIdArgs, (ctx, args) =>
      identityService.revokeOwnSession(identityCallerOf(ctx), args.sessionId)),
    endpoint("matterIdentity", "revokeOwnSessions", object<Record<string, never>>({}), (ctx) =>
      identityService.revokeOwnSessions(identityCallerOf(ctx))),
    endpoint("matterIdentity", "listUserSessions", userIdArgs, (ctx, args) =>
      identityService.listUserSessions(identityCallerOf(ctx), args.userId)),
    endpoint("matterIdentity", "revokeUserSession", requestArgs(revokeUserSessionSchema), (ctx, args) =>
      identityService.revokeUserSession(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "revokeUserSessions", userIdArgs, (ctx, args) =>
      identityService.revokeUserSessions(identityCallerOf(ctx), args.userId)),
    endpoint("matterIdentity", "listOwnExternalIdentities", object<Record<string, never>>({}), (ctx) =>
      identityService.listOwnExternalIdentities(identityCallerOf(ctx))),
    endpoint("matterIdentity", "linkOwnExternalIdentity", requestArgs(linkOwnExternalIdentitySchema), (ctx, args) =>
      identityService.linkOwnExternalIdentity(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "unlinkOwnExternalIdentity", requestArgs(unlinkOwnExternalIdentitySchema), (ctx, args) =>
      identityService.unlinkOwnExternalIdentity(identityCallerOf(ctx), args.request)),
    endpoint("matterIdentity", "listUserExternalIdentities", userIdArgs, (ctx, args) =>
      identityService.listUserExternalIdentities(identityCallerOf(ctx), args.userId)),
    endpoint("matterIdentity", "unlinkUserExternalIdentity", requestArgs(unlinkUserExternalIdentitySchema), (ctx, args) =>
      identityService.unlinkUserExternalIdentity(identityCallerOf(ctx), args.request)),

    // Comments
    endpoint("matterComments", "list", object<{ entityKind: string; entityId: string }>({
      entityKind: string(),
      entityId: string(),
    }), (ctx, args) =>
      commentServiceFor(ctx.caller.role, ctx.caller.scopes).list(callerOf(ctx), args.entityKind, args.entityId)),
    endpoint("matterComments", "create", requestArgs(createCommentSchema), (ctx, args) =>
      commentServiceFor(ctx.caller.role, ctx.caller.scopes).create(callerOf(ctx), args.request)),

    // Teams
    endpoint("matterTeams", "list", object<{ options?: { readonly includeArchived?: boolean } }>({
      options: optional(teamListOptionsSchema),
    }), (ctx, args) => teamService.list(teamCallerOf(ctx), args.options ?? {})),
    endpoint("matterTeams", "get", teamIdArgs, (ctx, args) =>
      teamService.get(teamCallerOf(ctx), args.teamId)),
    endpoint("matterTeams", "create", requestArgs(createTeamSchema), (ctx, args) =>
      teamService.create(teamCallerOf(ctx), args.request)),
    endpoint("matterTeams", "update", requestArgs(updateTeamSchema), (ctx, args) =>
      teamService.update(teamCallerOf(ctx), args.request)),
    endpoint("matterTeams", "setMembers", requestArgs(setTeamMembersSchema), (ctx, args) =>
      teamService.setMembers(teamCallerOf(ctx), args.request)),
    endpoint("matterTeams", "archive", teamIdArgs, (ctx, args) =>
      teamService.archive(teamCallerOf(ctx), args.teamId)),
    endpoint("matterTeams", "unarchive", teamIdArgs, (ctx, args) =>
      teamService.unarchive(teamCallerOf(ctx), args.teamId)),

    // Agent Channels (human/member Remote surface; worker lease RPC stays on /api/v1/agent-worker)
    endpoint("matterChannels", "list", channelArgs, (ctx) =>
      channelService.list(channelCallerOf(ctx))),
    endpoint("matterChannels", "get", channelArgs, (ctx, args) =>
      channelService.get(channelCallerOf(ctx), channelString(args, "channelId"))),
    endpoint("matterChannels", "readMessages", channelArgs, (ctx, args) =>
      channelService.readMessages(channelCallerOf(ctx), channelString(args, "channelId"), channelOptions(args) as never)),
    endpoint("matterChannels", "getHandoff", channelArgs, (ctx, args) =>
      channelService.getHandoff(channelCallerOf(ctx), channelString(args, "handoffId"))),
    endpoint("matterChannels", "ackMessages", channelArgs, (ctx, args) =>
      channelService.ackMessages(channelCallerOf(ctx), channelString(args, "channelId"), channelNumber(args, "throughSeq"))),
    endpoint("matterChannels", "getCursor", channelArgs, (ctx, args) =>
      channelService.getCursor(channelCallerOf(ctx), channelString(args, "channelId"))),
    endpoint("matterChannels", "create", channelArgs, (ctx, args) =>
      channelService.create(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "addParticipant", channelArgs, (ctx, args) =>
      channelService.addParticipant(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "setParticipantRole", channelArgs, (ctx, args) =>
      channelService.setParticipantRole(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "removeParticipant", channelArgs, (ctx, args) =>
      channelService.removeParticipant(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "pause", channelArgs, (ctx, args) =>
      channelService.pause(channelCallerOf(ctx), channelString(args, "channelId"))),
    endpoint("matterChannels", "resume", channelArgs, (ctx, args) =>
      channelService.resume(channelCallerOf(ctx), channelString(args, "channelId"))),
    endpoint("matterChannels", "archive", channelArgs, (ctx, args) =>
      channelService.archive(channelCallerOf(ctx), channelString(args, "channelId"))),
    endpoint("matterChannels", "post", channelArgs, (ctx, args) =>
      channelService.post(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "request", channelArgs, (ctx, args) =>
      channelService.request(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "cancel", channelArgs, (ctx, args) =>
      channelService.cancel(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "retry", channelArgs, (ctx, args) =>
      channelService.retry(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "linkIssue", channelArgs, (ctx, args) =>
      channelService.linkIssue(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "linkDocument", channelArgs, (ctx, args) =>
      channelService.linkDocument(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "promoteToIssue", channelArgs, (ctx, args) =>
      channelService.promoteToIssue(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "updatePolicy", channelArgs, (ctx, args) =>
      channelService.updatePolicy(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "listApprovals", channelArgs, (ctx, args) =>
      channelService.listApprovals(channelCallerOf(ctx), channelString(args, "channelId"), channelOptions(args) as never)),
    endpoint("matterChannels", "decideApproval", channelArgs, (ctx, args) =>
      channelService.decideApproval(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "registerWebhook", channelArgs, (ctx, args) =>
      channelService.registerWebhook(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "listWebhooks", channelArgs, (ctx, args) =>
      channelService.listWebhooks(channelCallerOf(ctx), channelString(args, "channelId"))),
    endpoint("matterChannels", "rotateWebhookSecret", channelArgs, (ctx, args) =>
      channelService.rotateWebhookSecret(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "updateWebhook", channelArgs, (ctx, args) =>
      channelService.updateWebhook(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "setWebhookEnabled", channelArgs, (ctx, args) =>
      channelService.setWebhookEnabled(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "removeWebhook", channelArgs, (ctx, args) =>
      channelService.removeWebhook(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "listWebhookDeliveries", channelArgs, (ctx, args) =>
      channelService.listWebhookDeliveries(channelCallerOf(ctx), channelString(args, "channelId"))),
    endpoint("matterChannels", "listWebhookAlerts", channelArgs, (ctx, args) =>
      channelService.listWebhookAlerts(channelCallerOf(ctx), channelString(args, "channelId"), channelOptions(args) as never)),
    endpoint("matterChannels", "dispatcherHealth", channelArgs, (ctx, args) =>
      channelService.dispatcherHealth(channelCallerOf(ctx), channelString(args, "channelId"))),
    endpoint("matterChannels", "acknowledgeWebhookAlert", channelArgs, (ctx, args) =>
      channelService.acknowledgeWebhookAlert(channelCallerOf(ctx), channelRequest(args))),
    endpoint("matterChannels", "replayWebhookDelivery", channelArgs, (ctx, args) =>
      channelService.replayWebhookDelivery(channelCallerOf(ctx), channelRequest(args))),
  ]
}
