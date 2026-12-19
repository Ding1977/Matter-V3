import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools"
import { projectToolSchema } from "@deepseek-ai/dsh-tools"
import { Context } from "@deepseek-ai/cordis"
import { describe, expect, it } from "vitest"
import { openMatterDb } from "@matter/storage-sqlite"
import { apply, createMatterIssueTool } from "../src/host.ts"
import { ISSUE_TOOL_ACTIONS, ISSUE_TOOL_PARAMETERS, issueToolMcpSchema } from "../src/contract.ts"

describe("native DSH matter_issue tool", () => {
  it("creates, reads, updates and changes status locally using the session actor", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-tool-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    try {
      const tool = createMatterIssueTool({ db, workspaceId: "WS-1", now: () => 1_000 })
      const exec = {
        agent: { id: "session-42" },
        signal: new AbortController().signal,
      } as unknown as ToolRunContext

      const created = await tool.execute({
        action: "create",
        requestId: "native-r1",
        title: "从会话提炼客户需求并写入 Issue",
        issueType: "feature",
        priority: "p2",
        areas: ["pm"],
        md: "## 需求\n\n保留来源会话摘录，不复制 transcript。",
      }, exec) as { readonly id: string; readonly status: string }
      expect(created).toMatchObject({ id: "ISS-1", status: "backlog" })

      const detail = await tool.execute({ action: "get", issueId: "ISS-1" }, exec) as {
        readonly issue: {
          readonly id: string
          readonly md: string
          readonly allowedTransitions: readonly string[]
          readonly actions: readonly string[]
        }
        readonly assignees: readonly string[]
      }
      expect(detail.issue.id).toBe("ISS-1")
      expect(detail.issue.md).toContain("保留来源会话摘录")
      expect(detail.issue.allowedTransitions).toEqual(["todo", "canceled", "duplicate"])
      expect(detail.issue.actions).toEqual(["proposal", "clarification", "design", "planning"])

      const updated = await tool.execute({
        action: "update", issueId: "ISS-1", baseRev: 1, title: "从会话提炼需求并写入 Issue（含来源会话）", priority: "p1",
      }, exec) as { readonly title: string; readonly priority: string; readonly rev: number }
      expect(updated).toMatchObject({ title: "从会话提炼需求并写入 Issue（含来源会话）", priority: "p1", rev: 2 })

      const content = await tool.execute({
        action: "updateContent", issueId: "ISS-1", baseContentRev: 1, md: "## 验收\n\n人工确认后写入本地工单。",
      }, exec) as { readonly md: string; readonly contentRev: number }
      expect(content).toMatchObject({ contentRev: 2 })
      expect(content.md).toContain("人工确认")

      const skipped = await tool.execute({ action: "status", issueId: "ISS-1", baseRev: 2, status: "done" }, exec)
        .then(() => undefined, (error: unknown) => error)
      expect(skipped).toBeInstanceOf(Error)
      expect(skipped).toMatchObject({ name: "IssueTransitionError", code: "issue/transition-invalid" })

      let rev = updated.rev
      for (const status of ["todo", "in_progress", "in_review"] as const) {
        const moved = await tool.execute({ action: "status", issueId: "ISS-1", baseRev: rev, status }, exec) as { readonly rev: number }
        rev = moved.rev
      }
      const refused = await tool.execute({ action: "status", issueId: "ISS-1", baseRev: rev, status: "done" }, exec)
        .then(() => undefined, (error: unknown) => error)
      expect(refused).toBeInstanceOf(Error)
      expect((refused as Error).message).toContain("deliverable")

      const activities = db.read((tx) => tx.activity.list("issue", "ISS-1", 100))
      expect(activities.some((row) => row.event === "issue/created" && row.actorId === "dsh:session-42")).toBe(true)
      expect(db.read((tx) => tx.outbox.head())).toBeGreaterThan(0)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("registers the host plugin on a real Cordis context", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-host-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    const ctx = new Context()
    const registered: ToolDefinition[] = []
    try {
      ctx.provide("matterDb", db)
      ctx.provide("tools", {
        register(definition: ToolDefinition) {
          registered.push(definition)
          return () => { registered.splice(0, registered.length) }
        },
      })
      apply(ctx, { workspaceId: "WS-1" })
      await new Promise((resolve) => setTimeout(resolve, 5))
      expect(registered.map((tool) => tool.name)).toEqual(["matter_issue"])
      await ctx.fiber.dispose()
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("keeps the native and MCP matter_issue schemas on the same contract", () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-schema-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    try {
      const native = projectToolSchema(createMatterIssueTool({ db, workspaceId: "WS-1" }), false)
      const mcpSchema = issueToolMcpSchema() as {
        readonly properties: Record<string, unknown>
        readonly required: readonly string[]
      }
      const nativeSchema = native.parameters as {
        readonly properties: Record<string, unknown>
        readonly required?: readonly string[]
      }
      expect(Object.keys(nativeSchema.properties).sort()).toEqual(
        ISSUE_TOOL_PARAMETERS.map((parameter) => parameter.key).sort(),
      )
      expect(Object.keys(mcpSchema.properties).sort()).toEqual(
        ISSUE_TOOL_PARAMETERS.map((parameter) => parameter.key).sort(),
      )
      expect([...(nativeSchema.required ?? [])].sort()).toEqual(["action"])
      expect([...mcpSchema.required].sort()).toEqual(["action"])
      const actionSchema = nativeSchema.properties["action"] as { enum?: readonly string[] }
      expect(actionSchema.enum).toEqual([...ISSUE_TOOL_ACTIONS])
      expect(native.name).toBe("matter_issue")
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("refuses viewer writes through the shared authorization matrix", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-auth-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    try {
      const tool = createMatterIssueTool({ db, workspaceId: "WS-1", role: "viewer" })
      const exec = { agent: { id: "session-viewer" }, signal: new AbortController().signal } as unknown as ToolRunContext
      const listed = await tool.execute({ action: "list" }, exec)
      expect(listed).toEqual([])
      const denied = await tool.execute({
        action: "create", requestId: "viewer-r1", title: "越权需求", issueType: "feature",
      }, exec).then(() => undefined, (error: unknown) => error)
      expect(denied).toBeInstanceOf(Error)
      expect((denied as Error).message).toMatch(/forbidden: role viewer may not call matter_issue\/create \(issue.write\)/)
      expect(db.read((tx) => tx.issues.list("WS-1"))).toEqual([])
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("rejects an unknown action", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-tool-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    try {
      const tool = createMatterIssueTool({ db, workspaceId: "WS-1" })
      const exec = { agent: { id: "session-42" }, signal: new AbortController().signal } as unknown as ToolRunContext
      await expect(tool.execute({ action: "archiveAll" }, exec)).rejects.toThrow(/action|unknown/)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
