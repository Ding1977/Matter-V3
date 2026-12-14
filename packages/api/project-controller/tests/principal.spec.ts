import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteInvocation } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { actorOfInvocation } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { ProjectRemoteService, ProjectService } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "default" }

/**
 * Build one full Remote invocation for a member principal.
 * @returns the invocation.
 */
function invocationOf(): RemoteInvocation {
  const controller = new AbortController()
  return {
    request: { namespace: "matterProjects", method: "create", args: {} },
    service: "matterProjects",
    peer: {
      id: "peer-1",
      principal: { kind: "matter-member", memberId: "USR-2", workspaceId: "WS-9", role: "member" },
      ctx: undefined as never,
      signal: controller.signal,
    },
    signal: controller.signal,
  } as unknown as RemoteInvocation
}

/**
 * Open a database and the Remote service.
 * @returns the context, database and service.
 */
function host(): { readonly ctx: Context; readonly db: MatterDb } {
  const dir = mkdtempSync(join(tmpdir(), "matter-project-principal-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default" })
  new ProjectRemoteService(ctx, new ProjectService(db), (invocation) => actorOfInvocation(invocation, OWNER))
  return { ctx, db }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("ProjectRemoteService caller resolution", () => {
  it("acts in the member's workspace when the call carries a matter-member principal", async () => {
    const { ctx, db } = host()
    const scoped = ctx.extend({ invocation: invocationOf() }).get("matterProjects") as ProjectRemoteService
    const created = await scoped.create({ requestId: "r1", title: "member 建的", key: "MEM" })
    expect(created.workspaceId).toBe("WS-9")
    db.close()
  })
})
