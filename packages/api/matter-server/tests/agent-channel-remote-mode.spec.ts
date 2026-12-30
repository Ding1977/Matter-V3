import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import { afterEach, describe, expect, it } from "vitest"
import { addMember, bootstrap } from "../src/admin.ts"
import { startMatterServer, type RunningMatterServer } from "../src/server.ts"
import { apply as applyChannels } from "../../agent-channel-controller/src/host.ts"
import type { AgentChannelRemoteService } from "../../agent-channel-controller/src/remote.ts"

const dirs: string[] = []
const servers: RunningMatterServer[] = []
const contexts: Context[] = []

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const server of servers.splice(0)) await server.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("Agent Channel controller in remote mode", () => {
  it("forwards matterChannels over HTTP without opening a local database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-channel-remote-mode-"))
    dirs.push(dir)
    const dbFile = join(dir, "matter.sqlite")
    const owner = bootstrap({ dbFile, workspaceId: "WS-1", email: "owner@example.com", name: "Owner" })
    const worker = addMember({ dbFile, workspaceId: "WS-1", email: "worker@example.com", name: "Worker", role: "member" })
    const server = await startMatterServer({ host: "127.0.0.1", port: 0, dbFile, workspaceId: "WS-1", now: () => 1_000 })
    servers.push(server)

    process.env["MATTER_CHANNEL_REMOTE_TOKEN"] = owner.token
    const ctx = new Context()
    contexts.push(ctx)
    applyChannels(ctx, { workspaceId: "WS-1", remote: { url: server.url, tokenEnv: "MATTER_CHANNEL_REMOTE_TOKEN" } })

    expect(ctx.get("matterDb")).toBeUndefined()
    const channels = ctx.get("matterChannels") as AgentChannelRemoteService

    const created = await channels.create({ requestId: "create-1", name: "Remote Channel", purposeMd: "forwarded" })
    expect(created).toMatchObject({ id: "CHN-1", workspaceId: "WS-1", name: "Remote Channel", createdBy: owner.userId })
    expect(await channels.list()).toEqual([created])

    expect(await channels.addParticipant({ channelId: "CHN-1", memberId: worker.userId, role: "worker" }))
      .toMatchObject({ channelId: "CHN-1", memberId: worker.userId, role: "worker" })

    const posted = await channels.post({ requestId: "post-1", channelId: "CHN-1", bodyMd: "through HTTP" })
    expect(posted).toMatchObject({ channelId: "CHN-1", bodyMd: "through HTTP" })
    expect(await channels.readMessages("CHN-1")).toMatchObject({ messages: [{ id: posted.id }] })

    const detail = await channels.get("CHN-1")
    expect(detail.channel.id).toBe("CHN-1")
    expect(detail.participants.map(participant => participant.memberId)).toContain(worker.userId)

    // The standalone service maps channel failures to `channel/failure` + `domainCode`; the gateway keeps that shape.
    await expect(channels.get("CHN-404")).rejects.toMatchObject({
      code: "channel/failure",
      details: { domainCode: expect.stringContaining("channel/") },
    })

    // The remote backend never opens a database, so the server stays the only writer.
    expect(server.db.read(tx => tx.agentChannels.list("WS-1")).map(channel => channel.id)).toEqual(["CHN-1"])
  })
})
