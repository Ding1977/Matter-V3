/**
 * Endpoint-to-authorization-action map shared by every Matter transport.
 *
 * One explicit map from a Matter method endpoint (`<namespace>/<method>`) to the
 * authorization action it requires. The DSH Remote policy, the standalone data
 * service and any future transport read this table; none keeps a second copy.
 *
 * The map is exhaustive by test, not by convention: the policy spec reads the
 * `@Remote` decorators out of the controller sources and fails when an endpoint
 * is missing. A new controller method therefore cannot ship without an access
 * decision.
 *
 * @module @matter/authorize/endpoints
 */

import type { AuthorizationAction, MemberRole } from "@matter/vocab"
import { decideRequest } from "./decision.ts"

/** Endpoint-to-action map for every Matter Remote method. */
const ENDPOINT_ACTIONS: Readonly<Record<string, AuthorizationAction>> = {
  "matterProjects/list": "resource.view",
  "matterProjects/get": "resource.view",
  "matterProjects/create": "project.create",
  "matterProjects/update": "project.write",
  "matterProjects/setMembers": "project.write",
  "matterProjects/listMilestones": "resource.view",
  "matterProjects/getMilestoneForEditor": "resource.view",
  "matterProjects/createMilestone": "project.write",
  "matterProjects/updateMilestone": "project.write",
  "matterProjects/updateMilestoneContent": "project.write",
  "matterProjects/deleteMilestone": "project.write",
  "matterProjects/reorderMilestones": "project.write",
  "matterProjects/listUpdates": "resource.view",
  "matterProjects/getUpdateForEditor": "resource.view",
  "matterProjects/createUpdate": "project.write",
  "matterProjects/updateUpdate": "project.write",
  "matterProjects/deleteUpdate": "project.write",
  "matterProjects/archive": "project.archive",
  "matterProjects/unarchive": "project.archive",
  "matterProjects/trash": "project.archive",
  "matterProjects/restore": "project.archive",
  "matterProjects/purge": "project.archive",
  "matterProjects/listActivity": "resource.view",
  "matterProjects/listLinks": "resource.view",
  "matterProjects/addLink": "project.write",
  "matterProjects/listViews": "resource.view",
  "matterProjects/createView": "project.write",
  "matterProjects/updateView": "project.write",
  "matterProjects/deleteView": "project.write",
  "matterProjects/reorderViews": "project.write",

  "matterIssues/list": "resource.view",
  "matterIssues/get": "resource.view",
  "matterIssues/getActivity": "resource.view",
  "matterIssues/appendBotTimeline": "issue.write",
  "matterIssues/answerAsk": "issue.write",
  "matterIssues/listBotStates": "resource.view",
  "matterIssues/getForEditor": "resource.view",
  "matterIssues/getSessions": "resource.view",
  "matterIssues/create": "issue.write",
  "matterIssues/update": "issue.write",
  "matterIssues/updateContent": "issue.write",
  "matterIssues/setAssignees": "issue.write",
  "matterIssues/setStatus": "issue.write",
  "matterIssues/linkDocument": "issue.write",
  "matterIssues/unlinkDocument": "issue.write",
  "matterIssues/listProperties": "resource.view",
  "matterIssues/createProperty": "issue.write",
  "matterIssues/updateProperty": "issue.write",
  "matterIssues/deleteProperty": "issue.write",
  "matterIssues/listLabels": "resource.view",
  "matterIssues/createLabel": "issue.write",
  "matterIssues/updateLabel": "issue.write",
  "matterIssues/deleteLabel": "issue.write",
  // Recycle bin actions map to the wide delete action: a member may not delete
  // or restore rows they do not own, and ownership is not an argument here.
  "matterIssues/trash": "entity.deleteAny",
  "matterIssues/restore": "entity.deleteAny",

  "matterDocuments/tree": "resource.view",
  "matterDocuments/list": "resource.view",
  "matterDocuments/get": "resource.view",
  "matterDocuments/getForEditor": "resource.view",
  "matterDocuments/getActivity": "resource.view",
  "matterDocuments/listLinks": "resource.view",
  "matterDocuments/listRelations": "resource.view",
  "matterDocuments/addRelation": "document.write",
  "matterDocuments/removeRelation": "document.write",
  "matterDocuments/create": "document.write",
  "matterDocuments/update": "document.write",
  "matterDocuments/updateContent": "document.write",
  "matterDocuments/move": "document.write",
  "matterDocuments/rebuildMd": "document.write",
  "matterDocuments/delete": "entity.deleteAny",

  // The realtime stream is a read: subscribing shows nothing the reader could
  // not also list.
  "matterEvents/follow": "resource.view",

  // Reference reads expose a body and its citations; the service applies the
  // document's own visibility on top of this endpoint gate.
  "matterReferences/documentReferences": "resource.view",
  "matterReferences/issueReferences": "resource.view",

  // Agent Channels: workspace role gates the gateway endpoint; the channel
  // domain additionally requires participation, channel role, ownership and
  // active handoff leases. These actions mirror the MCP channel permission map.
  "matterChannels/list": "channel.read",
  "matterChannels/get": "channel.read",
  "matterChannels/readMessages": "channel.read",
  "matterChannels/ackMessages": "channel.read",
  "matterChannels/getCursor": "channel.read",
  "matterChannels/getHandoff": "channel.read",
  "matterChannels/listApprovals": "channel.read",
  "matterChannels/listWebhooks": "channel.read",
  "matterChannels/listWebhookDeliveries": "channel.read",
  "matterChannels/listWebhookAlerts": "channel.read",
  "matterChannels/cancel": "channel.read",
  "matterChannels/create": "channel.manage",
  "matterChannels/addParticipant": "channel.manage",
  "matterChannels/setParticipantRole": "channel.manage",
  "matterChannels/removeParticipant": "channel.manage",
  "matterChannels/pause": "channel.manage",
  "matterChannels/resume": "channel.manage",
  "matterChannels/archive": "channel.manage",
  "matterChannels/updatePolicy": "channel.manage",
  "matterChannels/decideApproval": "channel.manage",
  "matterChannels/registerWebhook": "channel.manage",
  "matterChannels/rotateWebhookSecret": "channel.manage",
  "matterChannels/updateWebhook": "channel.manage",
  "matterChannels/setWebhookEnabled": "channel.manage",
  "matterChannels/removeWebhook": "channel.manage",
  "matterChannels/dispatcherHealth": "channel.manage",
  "matterChannels/acknowledgeWebhookAlert": "channel.manage",
  "matterChannels/replayWebhookDelivery": "channel.manage",
  "matterChannels/post": "channel.post",
  "matterChannels/request": "channel.post",
  "matterChannels/retry": "channel.post",
  "matterChannels/linkIssue": "issue.write",
  "matterChannels/linkDocument": "document.write",
  "matterChannels/promoteToIssue": "issue.write",
  // Identity administration: self-service endpoints use the own actions;
  // administrator endpoints use the any actions and member governance actions.
  "matterIdentity/whoami": "resource.view",
  "matterIdentity/getWorkspace": "resource.view",
  "matterIdentity/updateWorkspace": "workspace.settings",
  "matterIdentity/listResourceGrants": "workspace.settings",
  "matterIdentity/changeOwnPassword": "identity.manageOwn",
  "matterIdentity/resetUserPassword": "identity.manageAny",
  "matterIdentity/grantResource": "workspace.settings",
  "matterIdentity/revokeResource": "workspace.settings",
  "matterIdentity/registerAgent": "member.invite",
  "matterIdentity/createAgentRegistrationCode": "member.invite",
  "matterIdentity/listAgentChannels": "channel.read",
  "matterIdentity/listMemberChannels": "channel.read",
  "matterIdentity/listMembers": "resource.view",
  "matterIdentity/listMemberDirectory": "resource.view",
  "matterIdentity/getMemberProfile": "resource.view",
  "matterIdentity/inviteMember": "member.invite",
  "matterIdentity/listInvites": "member.invite",
  "matterIdentity/revokeInvite": "member.invite",
  "matterIdentity/setMemberRole": "member.setRole",
  "matterIdentity/removeMember": "member.remove",
  "matterIdentity/setAccountStatus": "member.setStatus",
  "matterIdentity/listOwnTokens": "token.manageOwn",
  "matterIdentity/createOwnToken": "token.manageOwn",
  "matterIdentity/revokeOwnToken": "token.manageOwn",
  "matterIdentity/rotateOwnToken": "token.manageOwn",
  "matterIdentity/listUserTokens": "token.manageAny",
  "matterIdentity/createUserToken": "token.manageAny",
  "matterIdentity/revokeUserToken": "token.manageAny",
  "matterIdentity/rotateUserToken": "token.manageAny",
  "matterIdentity/listOwnSessions": "token.manageOwn",
  "matterIdentity/revokeOwnSession": "token.manageOwn",
  "matterIdentity/revokeOwnSessions": "token.manageOwn",
  "matterIdentity/listUserSessions": "token.manageAny",
  "matterIdentity/revokeUserSession": "token.manageAny",
  "matterIdentity/revokeUserSessions": "token.manageAny",
  "matterIdentity/listOwnExternalIdentities": "identity.manageOwn",
  "matterIdentity/linkOwnExternalIdentity": "identity.manageOwn",
  "matterIdentity/unlinkOwnExternalIdentity": "identity.manageOwn",
  "matterIdentity/listUserExternalIdentities": "identity.manageAny",
  "matterIdentity/unlinkUserExternalIdentity": "identity.manageAny",
  // Comments: visibility of the commented entity is enforced by the comment
  // controller; the endpoint gates only decide who may read or write comments.
  "matterComments/list": "resource.view",
  "matterComments/create": "comment.write",

  // Teams: team-private visibility and resource-level lead rules are enforced
  // by the team controller; these endpoint gates bound workspace roles and scopes.
  "matterTeams/list": "resource.view",
  "matterTeams/get": "resource.view",
  "matterTeams/create": "team.create",
  "matterTeams/update": "team.manageOwn",
  "matterTeams/setMembers": "team.manageOwn",
  "matterTeams/archive": "team.archive",
  "matterTeams/unarchive": "team.archive",
}

/** Every endpoint the map covers, for tests and diagnostics. */
export function mappedEndpoints(): readonly string[] {
  return Object.keys(ENDPOINT_ACTIONS)
}

/**
 * The authorization action one endpoint maps to.
 * @param endpoint - `<namespace>/<method>`.
 * @returns the action, or `undefined` for an endpoint outside the map.
 */
export function actionOfEndpoint(endpoint: string): AuthorizationAction | undefined {
  return ENDPOINT_ACTIONS[endpoint]
}

/**
 * Endpoints one role may call, optionally narrowed by token scopes.
 * @param role - workspace role.
 * @param scopes - token scopes; undefined or empty means the full role.
 * @returns sorted endpoints whose mapped action the role and scope allow.
 */
export function allowedEndpoints(role: MemberRole, scopes?: readonly string[]): readonly string[] {
  return Object.entries(ENDPOINT_ACTIONS)
    .filter(([, action]) => decideRequest({ role, action, ...(scopes === undefined ? {} : { scopes }) }).allowed)
    .map(([endpoint]) => endpoint)
    .sort()
}
