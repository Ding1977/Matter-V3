/**
 * The MCP tool surface: six resources, each addressed with an `action`.
 *
 * Two-part addressing ("resource + action") is deliberate: an agent tool list with
 * one entry per operation grows into dozens of near-duplicates that the model has
 * to tell apart. Six tools with a closed action set keeps the vocabulary small
 * and makes the permission question one lookup per call.
 *
 * Every action declares which authorization action it needs, so the handler can
 * ask `decide` before touching a domain function. A tool that forgets to declare
 * one defaults to a read; nothing in here can mutate without a matching write
 * action.
 *
 * @module @matter/mcp/tools
 */

import type { AuthorizationAction } from "@matter/vocab"
import {
  ISSUE_TOOL_ACTIONS,
  ISSUE_TOOL_DESCRIPTION,
  ISSUE_TOOL_PERMISSIONS,
  issueToolMcpSchema,
} from "@matter/tool-issue"

/** Actions one tool accepts. */
export type ToolAction = string

/** One tool in the MCP list. */
export interface ToolDefinition {
  /** Tool name, `matter_<resource>`. */
  readonly name: string
  /** One-line description shown to the model. */
  readonly description: string
  /** JSON Schema for the arguments. */
  readonly inputSchema: Readonly<Record<string, unknown>>
  /** Accepted `action` values. */
  readonly actions: readonly ToolAction[]
  /** Authorization action each `action` requires; unknown actions fall back to a read. */
  readonly permission: Readonly<Record<ToolAction, AuthorizationAction>>
}

/** Fields every tool shares: the action plus free-form arguments. */
const COMMON = {
  action: { type: "string" },
} as const

/**
 * Every tool the server exposes.
 * @returns the tool definitions.
 */
export function tools(): readonly ToolDefinition[] {
  return [
    {
      name: "matter_issue",
      description: ISSUE_TOOL_DESCRIPTION,
      inputSchema: issueToolMcpSchema(),
      actions: [...ISSUE_TOOL_ACTIONS],
      permission: { ...ISSUE_TOOL_PERMISSIONS },
    },
    {
      name: "matter_project",
      description: "Projects and milestones: plan metadata/roster, milestones with derived progress, archive/unarchive, and progress updates with frozen snapshots/health.",
      inputSchema: {
        type: "object",
        properties: {
          ...COMMON,
          projectId: { type: "string" },
          title: { type: "string" },
          key: { type: "string" },
          requestId: { type: "string" },
          baseRev: { type: "number" },
          status: { type: "string", enum: ["planned", "active", "paused", "completed", "canceled"] },
          priority: { type: "string", enum: ["p0", "p1", "p2", "p3", "none"] },
          summary: { type: ["string", "null"] },
          icon: { type: ["string", "null"] },
          color: { type: ["string", "null"] },
          updateCadence: { type: ["string", "null"], enum: ["off", "weekly", "biweekly", "monthly", null] },
          scopeKind: { type: "string", enum: ["project", "workspace"] },
          scopeId: { type: "string" },
          viewId: { type: "string" },
          name: { type: "string" },
          config: { type: "object" },
          url: { type: "string" },
          label: { type: "string" },
          leadId: { type: ["string", "null"] },
          labels: { type: "array", items: { type: "string" } },
          startDate: { type: ["string", "null"] },
          startResolution: { type: ["string", "null"], enum: ["year", "half_year", "quarter", "month", "day", null] },
          targetDate: { type: ["string", "null"] },
          targetResolution: { type: ["string", "null"], enum: ["year", "half_year", "quarter", "month", "day", null] },
          memberIds: { type: "array", items: { type: "string" } },
          milestoneId: { type: "string" },
          milestoneIds: { type: "array", items: { type: "string" } },
          sortKey: { type: "string", description: "Optional order key: a non-negative decimal integer rounded to ten digits." },
          ids: { type: "array", items: { type: "string" } },
          md: { type: "string" },
          baseContentRev: { type: "number" },
          updateId: { type: "string" },
          health: { type: "string", enum: ["on-track", "at-risk", "off-track"] },
        },
        required: ["action"],
      },
      actions: [
        "list", "get", "create", "update", "setMembers", "archive", "unarchive",
        "trash", "restore", "purge", "listActivity", "listLinks", "addLink", "draftUpdate",
        "listViews", "createView", "updateView", "deleteView", "reorderViews",
        "listMilestones", "getMilestoneForEditor", "createMilestone", "updateMilestone",
        "updateMilestoneContent", "deleteMilestone", "reorderMilestones",
        "listUpdates", "getUpdateForEditor", "createUpdate", "updateUpdate", "deleteUpdate",
      ],
      permission: {
        list: "resource.view",
        get: "resource.view",
        create: "project.create",
        update: "project.write",
        setMembers: "project.write",
        archive: "project.archive",
        unarchive: "project.archive",
        trash: "project.archive",
        restore: "project.archive",
        purge: "project.archive",
        listActivity: "resource.view",
        listLinks: "resource.view",
        addLink: "project.write",
        draftUpdate: "resource.view",
        listViews: "resource.view",
        createView: "project.write",
        updateView: "project.write",
        deleteView: "project.write",
        reorderViews: "project.write",
        listMilestones: "resource.view",
        getMilestoneForEditor: "resource.view",
        createMilestone: "project.write",
        updateMilestone: "project.write",
        updateMilestoneContent: "project.write",
        deleteMilestone: "project.write",
        reorderMilestones: "project.write",
        listUpdates: "resource.view",
        getUpdateForEditor: "resource.view",
        createUpdate: "project.write",
        updateUpdate: "project.write",
        deleteUpdate: "project.write",
      },
    },
    {
      name: "matter_doc",
      description: "Documents: tree, list, read, create, update content or metadata, and manage document relations.",
      inputSchema: {
        type: "object",
        properties: {
          ...COMMON,
          documentId: { type: "string" },
          title: { type: "string" },
          kind: { type: "string", enum: ["folder", "doc"] },
          source: { type: "string", enum: ["matter", "repo"] },
          md: { type: "string" },
          parentId: { type: "string" },
          requestId: { type: "string" },
          baseContentRev: { type: "number" },
          baseRev: { type: "number" },
          status: { type: "string", enum: ["proposed", "implemented", "rejected", "archived"] },
          visibility: { type: "string", enum: ["workspace", "private"] },
          labels: { type: "array", items: { type: "string" } },
          targetDocumentId: { type: "string" },
          relationType: { type: "string" },
          relationId: { type: "string" },
          description: { type: "string" },
        },
        required: ["action"],
      },
      actions: ["tree", "list", "read", "create", "update", "setMeta", "listRelations", "addRelation", "removeRelation"],
      permission: {
        tree: "resource.view",
        list: "resource.view",
        read: "resource.view",
        listRelations: "resource.view",
        create: "document.write",
        update: "document.write",
        setMeta: "document.write",
        addRelation: "document.write",
        removeRelation: "document.write",
      },
    },
    {
      name: "matter_comment",
      description: "Comments: list one entity's comments or add one.",
      inputSchema: {
        type: "object",
        properties: {
          ...COMMON,
          entityKind: { type: "string" },
          entityId: { type: "string" },
          text: { type: "string" },
          requestId: { type: "string" },
        },
        required: ["action"],
      },
      actions: ["list", "create"],
      permission: {
        list: "resource.view",
        create: "comment.write",
      },
    },
    {
      name: "matter_timeline",
      description: "Activity timeline of one entity, plus bounded bot activity writes (step, report, secondary state, ask, answer, or wait) with actor attribution and idempotent retry.",
      inputSchema: {
        type: "object",
        properties: {
          ...COMMON,
          subjectKind: { type: "string" },
          subjectId: { type: "string" },
          since: { type: "number" },
          issueId: { type: "string", description: "Work-item id for append." },
          requestId: { type: "string", description: "Stable idempotency key; reuse on retry." },
          sourceKind: {
            type: "string",
            enum: ["dsh-todo", "dsh-report", "dsh-bot-state", "dsh-bot-ask", "dsh-bot-answer", "dsh-bot-wait"],
            description: "Source family paired with event.",
          },
          sourceId: { type: "string", description: "Source-local idempotency key; reuse on retry." },
          event: {
            type: "string",
            enum: ["bots/step", "bots/report", "bots/state", "bots/ask", "bots/answer", "bots/wait"],
            description: "Bot timeline event name.",
          },
          payload: { type: "object", description: "Bounded structured summary payload (at most 16 KiB)." },
        },
        required: ["action"],
      },
      actions: ["list", "append"],
      permission: {
        list: "resource.view",
        append: "issue.write",
      },
    },
    {
      name: "matter_channel",
      description: "Agent Channel: durable peer channels, messages, read/ack cursors and optional leased task handoffs for model-safe operations; lease accept/heartbeat/complete/fail are worker-host RPC only. Handoff state tracks delivery only; message bodies are never copied into events.",
      inputSchema: {
        type: "object",
        properties: {
          ...COMMON,
          channelId: { type: "string" },
          handoffId: { type: "string" },
          memberId: { type: "string" },
          role: { type: "string", enum: ["worker", "observer"] },
          assigneeId: { type: "string" },
          name: { type: "string" },
          purposeMd: { type: "string" },
          bodyMd: { type: "string" },
          replyToMessageId: { type: "string" },
          throughSeq: { type: "number" },
          since: { type: "number" },
          limit: { type: "number" },
          requestId: { type: "string" },
          issueId: { type: "string" },
          documentId: { type: "string" },
          title: { type: "string" },
          issueType: { type: "string", enum: ["feature", "bug", "task"] },
          priority: { type: "string", enum: ["p0", "p1", "p2", "p3", "none"] },
          url: { type: "string" },
          webhookId: { type: "string" },
          deliveryId: { type: "string" },
          alertId: { type: "string" },
          approvalId: { type: "string" },
          decision: { type: "string", enum: ["approve", "deny"] },
          purpose: { type: "string", enum: ["business", "alerts"] },
          enabled: { type: "boolean" },
          events: { type: "array", items: { type: "string" } },
          maxAttempts: { type: "number" },
          leaseMs: { type: "number" },
          policy: { type: "object" },
        },
        required: ["action"],
      },
      actions: [
        "list", "get", "create", "addParticipant", "setParticipantRole", "removeParticipant", "pause", "resume", "archive",
        "updatePolicy", "updateWebhook", "registerWebhook", "listWebhooks", "rotateWebhookSecret", "setWebhookEnabled", "removeWebhook", "listWebhookDeliveries", "listWebhookAlerts", "dispatcherHealth", "acknowledgeWebhookAlert", "replayWebhookDelivery",
        "listApprovals", "decideApproval",
        "post", "read", "ack", "cursor", "request", "getHandoff", "cancel", "retry",
        "linkIssue", "linkDocument", "promoteIssue",
      ],
      permission: {
        list: "channel.read", get: "channel.read", read: "channel.read", ack: "channel.read", cursor: "channel.read",
        getHandoff: "channel.read", cancel: "channel.read",
        listWebhooks: "channel.read", listWebhookDeliveries: "channel.read", listWebhookAlerts: "channel.read", listApprovals: "channel.read", decideApproval: "channel.manage",
        create: "channel.manage", addParticipant: "channel.manage", setParticipantRole: "channel.manage",
        removeParticipant: "channel.manage", pause: "channel.manage", resume: "channel.manage", archive: "channel.manage",
        updatePolicy: "channel.manage", updateWebhook: "channel.manage", registerWebhook: "channel.manage", rotateWebhookSecret: "channel.manage", setWebhookEnabled: "channel.manage", removeWebhook: "channel.manage", dispatcherHealth: "channel.manage", acknowledgeWebhookAlert: "channel.manage", replayWebhookDelivery: "channel.manage",
        post: "channel.post", request: "channel.post", retry: "channel.post",
        linkIssue: "issue.write", linkDocument: "document.write", promoteIssue: "issue.write",
      },
    },
    {
      name: "matter_watch",
      description: "Event stream: poll new events after a cursor; returns { events, next, reset }; reset=true means reload and resume from 0.",
      inputSchema: {
        type: "object",
        properties: {
          ...COMMON,
          since: { type: "number" },
          limit: { type: "number" },
        },
        required: ["action"],
      },
      actions: ["poll"],
      permission: {
        poll: "resource.view",
      },
    },
  ]
}

/**
 * Look one tool up by name.
 * @param name - tool name.
 * @returns the definition, or `undefined`.
 */
export function toolOf(name: string): ToolDefinition | undefined {
  return tools().find((tool) => tool.name === name)
}

/**
 * The permission one call needs.
 * @param tool - tool definition.
 * @param action - requested action.
 * @returns the authorization action; unknown actions need a read, which the
 *   dispatcher will then reject as unknown before any write happens.
 */
export function permissionOf(tool: ToolDefinition, action: string): AuthorizationAction {
  return tool.permission[action] ?? "resource.view"
}
