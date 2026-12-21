/**
 * The Matter access policy for DSH's remote-access service.
 *
 * One explicit map from Remote endpoint to the P4a authorization action, and one
 * policy that projects the role matrix onto the `global` resource. Matter's Remote
 * methods declare no per-call resources, so the Gateway resolves every call to
 * `global` alone; the binding there is what admits or refuses it.
 *
 * The map is exhaustive by test, not by convention: `policy.spec.ts` reads the
 * `@Remote` decorators out of the controller sources and fails when an
 * endpoint is missing. A new controller method therefore cannot ship without an
 * access decision.
 *
 * @module @matter/auth-host/policy
 */

import { decide } from "@matter/authorize"
import type { MatterMemberPrincipal } from "@matter/identity"
import type { AuthorizationAction, MemberRole } from "@matter/vocab"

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

  "matterIssues/list": "resource.view",
  "matterIssues/get": "resource.view",
  "matterIssues/getForEditor": "resource.view",
  "matterIssues/create": "issue.write",
  "matterIssues/update": "issue.write",
  "matterIssues/updateContent": "issue.write",
  "matterIssues/setAssignees": "issue.write",
  "matterIssues/setStatus": "issue.write",
  "matterIssues/linkDocument": "issue.write",
  "matterIssues/unlinkDocument": "issue.write",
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

  // Optional project references use the same workspace actions as matter_channel;
  // the domain additionally requires the requester or channel owner.
  "matterChannels/linkIssue": "issue.write",
  "matterChannels/linkDocument": "document.write",
  "matterChannels/promoteToIssue": "issue.write",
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

/** One binding on the `global` resource: a role plus the endpoints it allows. */
export interface MatterPolicyBinding {
  readonly role: {
    readonly name: string
    readonly resource: "global"
    readonly actions: readonly string[]
  }
  readonly resource: { readonly kind: "global" }
}

/**
 * The policy shape the DSH remote-access service consumes.
 *
 * Declared structurally rather than as `RemoteAccessPolicy<MatterMemberPrincipal>`:
 * `dsh-api-remote-access@0.3.0-rc.1` pins its own `dsh-typert-protocol` (rc.1) while
 * the workspace runs rc.2, so its `PrincipalMap` type never receives the
 * `matter-member` augmentation. The registry dispatches by string at runtime, so
 * the structural interface describes the real contract.
 */
export interface MatterPolicy {
  bindings(principal: MatterMemberPrincipal): readonly MatterPolicyBinding[]
  explain(request: { readonly principal: MatterMemberPrincipal; readonly action: string }): string
}

/**
 * Channel actions admitted by a token's scopes. Sessions and empty-scope
 * tokens keep the role-only convention used by `matter_channel`; a non-empty
 * list must explicitly carry the endpoint's `channel.*` action. Scopes narrow
 * only the channel namespace, leaving every other Remote endpoint unchanged.
 * @param principal - caller with optional PAT scopes.
 * @returns actions admitted for channel endpoints.
 */
function channelScopesOf(principal: MatterMemberPrincipal): readonly string[] {
  const scopes = principal.scopes
  if (scopes === undefined || scopes.length === 0) return ["channel.read", "channel.post", "channel.manage"]
  return scopes
}

/**
 * Build the remote-access policy for `matter-member` principals.
 * @returns the policy.
 */
export function createMatterPolicy(): MatterPolicy {
  return {
    bindings(principal): readonly MatterPolicyBinding[] {
      const scoped = channelScopesOf(principal)
      const actions = allowedEndpoints(principal.role).filter((endpoint) => {
        if (!endpoint.startsWith("matterChannels/")) return true
        const action = actionOfEndpoint(endpoint) ?? ""
        // Only channel.* actions are PAT-scoped, mirroring matter_channel. Project
        // references stay governed by the workspace role action alone.
        return action.startsWith("channel.") ? scoped.includes(action) : true
      })
      if (actions.length === 0) return []
      // Matter declares no Typert resource kinds, so every call resolves to
      // `global`; the role's action list is the whole grant.
      return [{
        role: { name: `matter-${principal.role}`, resource: "global", actions },
        resource: { kind: "global" },
      }]
    },
    explain(request) {
      return `role ${request.principal.role} may not call ${request.action}`
    },
  }
}
