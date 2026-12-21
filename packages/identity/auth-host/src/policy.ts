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

import { actionOfEndpoint, allowedEndpoints } from "@matter/authorize"
import type { MatterMemberPrincipal } from "@matter/identity"

export { actionOfEndpoint, allowedEndpoints, mappedEndpoints } from "@matter/authorize"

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
