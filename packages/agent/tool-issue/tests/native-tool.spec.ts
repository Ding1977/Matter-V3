import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { HarnessError } from "@deepseek-ai/dsh-error"
import type { ToolDefinition, ToolRunContext } from "@deepseek-ai/dsh-tools"
import { projectToolSchema, ToolArgsError } from "@deepseek-ai/dsh-tools"
import { Context } from "@deepseek-ai/cordis"
import { describe, expect, it } from "vitest"
import { StorageError } from "@matter/storage"
import { openMatterDb } from "@matter/storage-sqlite"
import { apply, createMatterIssueTool } from "../src/host.ts"
import { ToolIssueError } from "../src/errors.ts"
import { normalizeToolIssueFailure, ToolIssueAbortError, ToolIssueNormalizedError } from "../src/host.ts"
import { ISSUE_TOOL_ACTIONS, ISSUE_TOOL_PARAMETERS, issueToolMcpSchema } from "../src/contract.ts"
import { runIssueAction } from "../src/operations.ts"

/** Run a synchronous call expected to throw and return the thrown value. */
function caught(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  throw new Error("expected the call to throw")
}

/** Await a call expected to reject and return the rejection reason. */
async function rejected(pending: Promise<unknown>): Promise<unknown> {
  try {
    await pending
  } catch (error) {
    return error
  }
  throw new Error("expected the call to reject")
}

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
      expect(created).toMatchObject({ id: "ISS-1", status: "todo" })

      const detail = await tool.execute({ action: "get", issueId: "ISS-1" }, exec) as {
        readonly issue: { readonly id: string; readonly md: string }
        readonly assignees: readonly string[]
      }
      expect(detail.issue.id).toBe("ISS-1")
      expect(detail.issue.md).toContain("保留来源会话摘录")

      const updated = await tool.execute({
        action: "update", issueId: "ISS-1", baseRev: 1, title: "从会话提炼需求并写入 Issue（含来源会话）", priority: "p1",
      }, exec) as { readonly title: string; readonly priority: string; readonly rev: number }
      expect(updated).toMatchObject({ title: "从会话提炼需求并写入 Issue（含来源会话）", priority: "p1", rev: 2 })

      const content = await tool.execute({
        action: "updateContent", issueId: "ISS-1", baseContentRev: 1, md: "## 验收\n\n人工确认后写入本地工单。",
      }, exec) as { readonly md: string; readonly contentRev: number }
      expect(content).toMatchObject({ contentRev: 2 })
      expect(content.md).toContain("人工确认")

      const refused = await tool.execute({ action: "status", issueId: "ISS-1", baseRev: 2, status: "done" }, exec)
        .then(() => undefined, (error: unknown) => error)
      expect(refused).toBeInstanceOf(Error)
      expect(refused).toBeInstanceOf(HarnessError)
      expect(refused).toMatchObject({ name: "StorageError", code: "storage/invalid-request" })
      expect((refused as Error).message).toContain("deliverable")

      const activities = db.read((tx) => tx.activity.list("issue", "ISS-1", 100))
      expect(activities.some((row) => row.event === "issue/created" && row.actorId === "dsh:session-42")).toBe(true)
      expect(db.read((tx) => tx.outbox.head())).toBeGreaterThan(0)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("normalizes a domain failure into the dsh-tools HarnessError identity at the native host boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-domain-error-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    try {
      const tool = createMatterIssueTool({ db, workspaceId: "WS-1", now: () => 1_000 })
      const exec = { agent: { id: "session-domain" }, signal: new AbortController().signal } as unknown as ToolRunContext
      const created = await tool.execute({
        action: "create", requestId: "domain-r1", title: "域错误", issueType: "task",
      }, exec) as { readonly id: string; readonly rev: number }
      expect(created).toMatchObject({ id: "ISS-1", rev: 1 })

      const direct = caught(() => runIssueAction({
        db,
        workspaceId: "WS-1",
        actor: { kind: "service", actorId: "dsh:session-domain", workspaceId: "WS-1" },
        now: () => 1_000,
      }, "status", { issueId: created.id, baseRev: created.rev, status: "done" }))
      expect(direct).toBeInstanceOf(StorageError)
      expect(direct).toMatchObject({ name: "StorageError", code: "storage/invalid-request" })
      expect(direct).not.toBeInstanceOf(ToolIssueNormalizedError)

      const native = await rejected(tool.execute({
        action: "status", issueId: created.id, baseRev: created.rev, status: "done",
      }, exec))
      const dshToolsHarnessError = Object.getPrototypeOf(ToolArgsError) as typeof HarnessError
      expect(native).toBeInstanceOf(dshToolsHarnessError)
      expect(native).toBeInstanceOf(ToolIssueNormalizedError)
      expect(native).not.toBeInstanceOf(StorageError)
      expect(native).toMatchObject({ name: "StorageError", code: "storage/invalid-request" })
      const wrapped = native as Error
      expect(wrapped.message).toContain("deliverable")
      expect(wrapped.cause).toBeInstanceOf(StorageError)
      expect(wrapped.cause).toMatchObject({ name: "StorageError", code: "storage/invalid-request" })
      expect((wrapped.cause as Error).message).toBe(wrapped.message)
      expect((wrapped.cause as Error).cause).toEqual({ issueId: "ISS-1", role: "deliverable" })
      expect(db.read((tx) => tx.issues.list("WS-1"))[0]?.status).toBe("todo")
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

      const nullable = [
        "priority", "kind", "projectId", "parentId", "milestone", "startDate", "dueDate",
      ] as const
      for (const key of nullable) {
        const mcpProperty = mcpSchema.properties[key] as { readonly oneOf?: readonly { readonly type?: string }[] }
        const nativeProperty = nativeSchema.properties[key] as { readonly oneOf?: readonly { readonly type?: string }[] }
        expect(mcpProperty.oneOf?.some((branch) => branch.type === "null")).toBe(true)
        expect(nativeProperty.oneOf?.some((branch) => branch.type === "null")).toBe(true)
      }
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("treats schema-accepted null create fields as absent and keeps null clearing on update", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-nullable-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    try {
      const tool = createMatterIssueTool({ db, workspaceId: "WS-1", now: () => 1_000 })
      const exec = { agent: { id: "session-nullable" }, signal: new AbortController().signal } as unknown as ToolRunContext
      const nullFields = {
        priority: null,
        kind: null,
        projectId: null,
        parentId: null,
        milestone: null,
        startDate: null,
        dueDate: null,
      } as const

      const created = await tool.execute({
        action: "create", requestId: "nullable-r1", title: "空字段创建", issueType: "task", ...nullFields,
      }, exec) as Record<string, unknown>
      expect(created).toMatchObject({ id: "ISS-1", status: "todo" })
      for (const key of Object.keys(nullFields)) expect(created).not.toHaveProperty(key)

      const populated = await tool.execute({
        action: "create",
        requestId: "nullable-r2",
        title: "填满字段",
        issueType: "task",
        priority: "p1",
        kind: "bug",
        projectId: "PRJ-1",
        parentId: "ISS-1",
        milestone: "M1",
        startDate: "2026-01-01",
        dueDate: "2026-01-02",
      }, exec) as Record<string, unknown>
      expect(populated).toMatchObject({
        priority: "p1",
        kind: "bug",
        projectId: "PRJ-1",
        parentId: "ISS-1",
        milestone: "M1",
        startDate: "2026-01-01",
        dueDate: "2026-01-02",
      })

      const cleared = await tool.execute({
        action: "update",
        issueId: populated["id"],
        baseRev: populated["rev"],
        ...nullFields,
      }, exec) as Record<string, unknown>
      expect(cleared["rev"]).toBe((populated["rev"] as number) + 1)
      for (const key of Object.keys(nullFields)) expect(cleared).not.toHaveProperty(key)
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
      expect(denied).toBeInstanceOf(ToolIssueNormalizedError)
      expect(denied).toBeInstanceOf(HarnessError)
      expect(denied).toMatchObject({ name: "ToolIssueError", code: "TOOL_ISSUE_PERMISSION_DENIED" })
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
      const nativeError = await rejected(tool.execute({ action: "archiveAll" }, exec))
      expect(nativeError).toBeInstanceOf(ToolArgsError)
      expect(nativeError).toBeInstanceOf(HarnessError)
      expect(nativeError).toMatchObject({ name: "ToolArgsError", code: "INVALID_ARGS" })
      expect((nativeError as Error).message).toMatch(/action/)

      const operationError = caught(() => runIssueAction({
        db,
        workspaceId: "WS-1",
        actor: { kind: "service", actorId: "agent-tool", workspaceId: "WS-1" },
      }, "archiveAll", {}))
      expect(operationError).toBeInstanceOf(ToolIssueError)
      expect(operationError).toMatchObject({ name: "ToolIssueError", code: "TOOL_ISSUE_UNKNOWN_ACTION" })
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("reports manual argument validation failures with the shared INVALID_ARGS code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-args-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    try {
      const tool = createMatterIssueTool({ db, workspaceId: "WS-1" })
      const exec = { agent: { id: "session-args" }, signal: new AbortController().signal } as unknown as ToolRunContext
      const failures = [
        await rejected(tool.execute({
          action: "create", requestId: "missing-title", issueType: "task",
        }, exec)),
        await rejected(tool.execute({ action: "create", requestId: "missing-type", title: "缺类型" }, exec)),
        await rejected(tool.execute({ action: "list", limit: "ten" }, exec)),
        await rejected(tool.execute({ action: "update", issueId: "ISS-1", baseRev: 1, title: null }, exec)),
        await rejected(tool.execute({ action: "update", issueId: "ISS-1", baseRev: 1 }, exec)),
        await rejected(tool.execute({ action: "get" }, exec)),
        await rejected(tool.execute({
          action: "updateContent", issueId: "ISS-1", baseContentRev: 1, md: ["not", "text"],
        }, exec)),
      ]
      for (const failure of failures) {
        expect(failure).toBeInstanceOf(ToolArgsError)
        expect(failure).toBeInstanceOf(HarnessError)
        expect(failure).toMatchObject({ name: "ToolArgsError", code: "INVALID_ARGS" })
      }
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("reports cancellation with the DSH AbortError identity before touching the database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "matter-native-abort-"))
    const db = openMatterDb({ file: join(dir, "matter.sqlite"), workspaceId: "WS-1" })
    try {
      const tool = createMatterIssueTool({ db, workspaceId: "WS-1" })
      const controller = new AbortController()
      controller.abort()
      const exec = { agent: { id: "session-abort" }, signal: controller.signal } as unknown as ToolRunContext
      const aborted = await rejected(tool.execute({
        action: "create", requestId: "aborted-r1", title: "不应写入", issueType: "task",
      }, exec))
      expect(aborted).toBeInstanceOf(ToolIssueAbortError)
      expect(aborted).toBeInstanceOf(HarnessError)
      expect(aborted).toMatchObject({ name: "AbortError", code: "ABORTED" })
      expect(db.read((tx) => tx.issues.list("WS-1"))).toEqual([])
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
