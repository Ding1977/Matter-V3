import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import type { RemoteInvocation } from "@deepseek-ai/dsh-typert-protocol"
import { afterEach, describe, expect, it } from "vitest"
import { actorOfInvocation } from "@matter/identity"
import { openMatterDb } from "@matter/storage-sqlite"
import type { ActorContext, MatterDb } from "@matter/storage"
import { IssueRemoteService, IssueService } from "../src/index.ts"

const dirs: string[] = []
const OWNER: ActorContext = { kind: "owner", actorId: "owner", workspaceId: "default" }

/**
 * Build one full Remote invocation for a member principal.
 * @param memberId - account id.
 * @param workspaceId - workspace the member acts in.
 * @returns the invocation.
 */
function invocationOf(memberId: string, workspaceId: string): RemoteInvocation {
  const controller = new AbortController()
  return {
    request: { namespace: "matterIssues", method: "create", args: {} },
    service: "matterIssues",
    peer: {
      id: "peer-1",
      principal: { kind: "matter-member", memberId, workspaceId, role: "member" },
      ctx: undefined as never,
      signal: controller.signal,
    },
    signal: controller.signal,
  } as unknown as RemoteInvocation
}

/**
 * Open a database and a Remote service that resolves callers from the context.
 * @returns the context, database and service.
 */
function host(): { readonly ctx: Context; readonly db: MatterDb; readonly remote: IssueRemoteService } {
  const dir = mkdtempSync(join(tmpdir(), "matter-issue-principal-"))
  dirs.push(dir)
  const ctx = new Context()
  const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "default" })
  const remote = new IssueRemoteService(ctx, new IssueService(db), (invocation) => actorOfInvocation(invocation, OWNER))
  return { ctx, db, remote }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("IssueRemoteService caller resolution", () => {
  it("falls back to the owner when no invocation is present", async () => {
    const { db, remote } = host()
    const created = await remote.create({ requestId: "r1", title: "owner 写的", issueType: "task" })
    expect(created.workspaceId).toBe("default")
    db.close()
  })

  it("acts in the member's own workspace when the call carries a matter-member principal", async () => {
    const { ctx, db } = host()
    // Gateway derives a Context carrying `invocation`; Cordis rebinds `this.ctx`
    // to it, so the service method reads the caller through `this.ctx.invocation`.
    const scoped = ctx.extend({ invocation: invocationOf("USR-2", "WS-9") }).get("matterIssues") as IssueRemoteService
    const created = await scoped.create({ requestId: "r1", title: "member 写的", issueType: "task" })
    expect(created.workspaceId).toBe("WS-9")
    db.close()
  })
})
