import { describe, expect, it } from "vitest"
import { actorOfInvocation, PrincipalError, type MatterMemberPrincipal } from "../src/index.ts"
import type { Principal } from "@deepseek-ai/dsh-typert-protocol"
import type { ActorContext } from "@matter/storage"

const OWNER: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "default" }

/**
 * Shape a minimal invocation for one principal.
 * @param principal - principal the peer speaks for.
 * @returns the invocation slice `actorOfInvocation` reads.
 */
function invocationOf(principal: Principal | { readonly kind: string }): { readonly peer: { readonly principal: Principal } } {
  return { peer: { principal: principal as Principal } }
}

describe("actorOfInvocation", () => {
  it("falls back to the owner outside a Remote call", () => {
    expect(actorOfInvocation(undefined, OWNER)).toBe(OWNER)
  })

  it("answers the owner for an owner principal", () => {
    expect(actorOfInvocation(invocationOf({ kind: "owner" }), OWNER)).toBe(OWNER)
  })

  it("maps a matter-member principal to a member actor", () => {
    const principal: MatterMemberPrincipal = {
      kind: "matter-member", memberId: "USR-2", workspaceId: "WS-9", role: "member",
    }
    expect(actorOfInvocation(invocationOf(principal), OWNER)).toEqual({
      kind: "member", actorId: "USR-2", workspaceId: "WS-9",
    })
  })

  it("refuses an unknown principal kind instead of degrading to owner", () => {
    expect(() => actorOfInvocation(invocationOf({ kind: "stranger" }), OWNER)).toThrow(PrincipalError)
    expect(() => actorOfInvocation(invocationOf({ kind: "stranger" }), OWNER)).toThrow(/not supported by Matter/)
  })
})
