import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Context } from "@deepseek-ai/cordis"
import { ToolsService } from "@deepseek-ai/dsh-tools"
import { NativeToolRegistry } from "@deepseek-ai/dsh-tools/pipeline"
import { describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import { createMatterIssueTool } from "../src/host.ts"

describe("matter_issue DSH tool pipeline", () => {
  it("keeps the normalized domain name and code in tool/result error.info", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-pipeline-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    const ctx = new Context()
    try {
      ctx.provide("systemPrompt", {
        tools: () => () => undefined,
        section: () => () => undefined,
        getSectionOrder: () => 0,
      })
      const tools = new ToolsService(ctx)
      tools.setRoot(new NativeToolRegistry("matter-issue-test"))
      tools.register(createMatterIssueTool({ db, workspaceId: "WS-1", now: () => 1_000 }))
      const signal = new AbortController().signal
      const run = (callId: string, args: Record<string, unknown>) => tools.execute({
        calls: [{ type: "tool-call", id: callId as never, name: "matter_issue", arguments: JSON.stringify(args) }],
        signal,
      })

      const created = await run("call-1", {
        action: "create", requestId: "pipeline-r1", title: "管道域错误", issueType: "task",
      })
      expect(created.results[0]?.result.isError).toBe(false)

      const refused = await run("call-2", { action: "status", issueId: "ISS-1", baseRev: 1, status: "done" })
      const result = refused.results[0]?.result
      expect(result?.isError).toBe(true)
      expect(result?.error?.info).toEqual({ name: "StorageError", code: "storage/invalid-request" })
      expect(result?.error?.message).toContain("deliverable")
    } finally {
      await ctx.fiber.dispose()
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
