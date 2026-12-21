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
import { decide } from "./matrix.ts"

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
  "matterIssues/getForEditor": "resource.view",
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
 * Endpoints one role may call.
 * @param role - workspace role.
 * @returns sorted endpoints whose mapped action the role is allowed.
 */
export function allowedEndpoints(role: MemberRole): readonly string[] {
  return Object.entries(ENDPOINT_ACTIONS)
    .filter(([, action]) => decide({ role, action }).allowed)
    .map(([endpoint]) => endpoint)
    .sort()
}
