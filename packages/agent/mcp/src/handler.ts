/**
 * JSON-RPC handler for the Matter MCP server.
 *
 * Five methods are served — `initialize`, `tools/list`, `tools/call`,
 * `resources/list`, `resources/read` — which is the whole MCP surface a stdio
 * agent client needs. The transport (newline-delimited JSON on stdin/stdout) lives
 * in `serve.ts`; this module takes and returns plain objects, so the protocol is
 * testable without spawning anything.
 *
 * ## Authorization on every call
 *
 * The token is checked per request, not per connection: a revoked token stops
 * working on the next call, and a request with no token fails before any domain
 * function runs. The role matrix (`decide`) is asked with the action the tool
 * declares, so a viewer can read and cannot create.
 *
 * @module @matter/mcp/handler
 */

import { decide } from "@matter/authorize"
import { createAgentChannelService } from "@matter/agent-channel"
import { createInteractionService } from "@matter/comment"
import { createDocument, getDocument, listDocuments, updateDocumentContent } from "@matter/document"
import { createEventStream, listTimeline } from "@matter/events"
import { createIdentityService } from "@matter/identity"
import { getIssue } from "@matter/issue"
import {
  archiveProject,
  createProject,
  createProjectMilestone,
  createProjectUpdate,
  deleteProjectMilestone,
  deleteProjectUpdate,
  getProject,
  getProjectMilestone,
  getProjectMilestoneProgress,
  getProjectProgress,
  getProjectUpdate,
  listProjectMembers,
  listProjectMilestones,
  listProjectUpdates,
  listProjects,
  milestoneState,
  reorderProjectMilestones,
  setProjectMembers,
  unarchiveProject,
  updateProject,
  updateProjectMilestone,
  updateProjectMilestoneContent,
  updateProjectUpdate,
} from "@matter/project"
import type { ActorContext, MatterDb } from "@matter/storage"
import type { AuthorizationAction, MemberRole } from "@matter/vocab"
import { permissionOf, toolOf, tools } from "./tools.ts"
import { runIssueAction } from "@matter/tool-issue"
import type { Block } from "@matter/blocks"

/** One JSON-RPC request. */
export interface JsonRpcRequest {
  readonly jsonrpc?: string
  readonly id?: string | number | null
  readonly method: string
  readonly params?: Record<string, unknown>
}

/** One JSON-RPC response. */
export interface JsonRpcResponse {
  readonly jsonrpc: "2.0"
  readonly id: string | number | null
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string }
}

/** Options for one handler instance. */
export interface McpHandlerOptions {
  /** Open database. */
  readonly db: MatterDb
  /** Workspace every call acts in. */
  readonly workspaceId: string
  /**
   * Token resolver; called once per request so a revocation takes effect on the
   * next call. Returning `undefined` refuses the request.
   */
  readonly resolveToken: () => string | undefined
  /** Resolve caller from a non-PAT authenticated transport (e.g. verified browser session cookie, CSRF already checked). */
  readonly resolveCaller?: () => { readonly actor: ActorContext; readonly role: MemberRole; readonly scopes: readonly string[] } | undefined
  /** Clock override. */
  readonly now?: () => number
  /** Explicit deployment allowlist for non-public webhook receiver hostnames; public hosts stay allowed by default. */
  readonly webhookAllowedHosts?: readonly string[]
}

/** The handler signature. */
export type McpHandler = (request: JsonRpcRequest) => JsonRpcResponse

/**
 * Build the JSON-RPC handler.
 * @param options - database, workspace and token source.
 * @returns the handler.
 */
export function createMcpHandler(options: McpHandlerOptions): McpHandler {
  const { db, workspaceId } = options
  const now = options.now ?? Date.now
  const identity = createIdentityService(db, { now })
  const interaction = createInteractionService(db, { now })
  const channels = createAgentChannelService(db, {
    now, workspaceId,
    ...(options.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: options.webhookAllowedHosts }),
  })

  /** Resolve the caller for one request, or `undefined` when the token is not usable. */
  const callerOf = (): { readonly actor: ActorContext; readonly role: MemberRole; readonly scopes: readonly string[] } | undefined => {
    if (options.resolveCaller !== undefined) return options.resolveCaller()
    const token = options.resolveToken()
    if (token === undefined || token === "") return undefined
    const verified = identity.verifyPersonalToken({ token })
    if (verified === undefined) return undefined
    const principal = identity.resolvePrincipal({ workspaceId, userId: verified.userId })
    if (principal === undefined) return undefined
    return {
      actor: { kind: "member", actorId: verified.userId, workspaceId },
      role: principal.role,
      scopes: verified.scopes,
    }
  }

  const allowed = (role: MemberRole, action: AuthorizationAction): boolean => decide({ role, action }).allowed

  const ok = (id: JsonRpcResponse["id"], result: unknown): JsonRpcResponse => ({ jsonrpc: "2.0", id, result })
  const fail = (id: JsonRpcResponse["id"], code: number, message: string): JsonRpcResponse =>
    ({ jsonrpc: "2.0", id, error: { code, message } })

  /**
   * Run one tool action.
   * @param name - tool name.
   * @param args - arguments including `action`.
   * @param caller - resolved caller.
   * @returns plain result object.
   */
  const runTool = (
    name: string,
    args: Readonly<Record<string, unknown>>,
    caller: { readonly actor: ActorContext; readonly role: MemberRole; readonly scopes: readonly string[] },
  ): unknown => {
    const tool = toolOf(name)
    if (tool === undefined) throw new Error(`unknown tool: ${name}`)
    const action = typeof args["action"] === "string" ? args["action"] : ""
    if (!tool.actions.includes(action)) throw new Error(`unknown action for ${name}: ${action === "" ? "(missing)" : action}`)
    const permission = permissionOf(tool, action)
    if (!allowed(caller.role, permission)) {
      throw new Error(`forbidden: role ${caller.role} may not call ${name}/${action} (${permission})`)
    }
    // PAT scopes are additive restrictions for channel tools. Empty scopes keep
    // the existing owner/member deployment convention for older tools.
    if (name === "matter_channel" && permission.startsWith("channel.") && caller.scopes.length > 0 && !caller.scopes.includes(permission)) {
      throw new Error(`forbidden: token scope does not grant ${permission}`)
    }
    const text = (key: string): string => {
      const value = args[key]
      if (typeof value !== "string") throw new Error(`${name}/${action} needs a string ${key}`)
      return value
    }
    const number = (key: string): number => {
      const value = args[key]
      if (typeof value !== "number") throw new Error(`${name}/${action} needs a numeric ${key}`)
      return value
    }
    const optionalText = (key: string): string | undefined => {
      const value = args[key]
      return typeof value === "string" ? value : undefined
    }

    switch (name) {
      case "matter_issue": {
        return runIssueAction({
          db,
          workspaceId,
          actor: caller.actor,
          ...(options.now === undefined ? {} : { now: options.now }),
        }, action, args)
      }
      case "matter_project": {
        const model = (record: ReturnType<typeof getProject>) => ({
          ...record,
          memberIds: listProjectMembers(db, workspaceId, record.id),
          progress: getProjectProgress(db, workspaceId, record.id),
        })
        if (action === "list") return listProjects(db, workspaceId, { includeArchived: false }).map(model)
        if (action === "get") return model(getProject(db, workspaceId, text("projectId")))
        if (action === "create") {
          const labels = Array.isArray(args["labels"]) ? args["labels"].map(String) : undefined
          return model(createProject(db, caller.actor, {
            requestId: text("requestId"),
            title: text("title"),
            ...(optionalText("key") === undefined ? {} : { key: text("key") }),
            ...(optionalText("status") === undefined ? {} : { status: text("status") as never }),
            ...(optionalText("priority") === undefined ? {} : { priority: text("priority") as never }),
            ...(optionalText("leadId") === undefined ? {} : { leadId: text("leadId") }),
            ...(labels === undefined ? {} : { labels }),
            ...(optionalText("startDate") === undefined ? {} : { startDate: text("startDate") }),
            ...(optionalText("startResolution") === undefined ? {} : { startResolution: text("startResolution") as never }),
            ...(optionalText("targetDate") === undefined ? {} : { targetDate: text("targetDate") }),
            ...(optionalText("targetResolution") === undefined ? {} : { targetResolution: text("targetResolution") as never }),
          }, { now }).project)
        }
        if (action === "update") {
          const patch: Record<string, unknown> = {}
          for (const key of ["title", "status", "priority", "leadId", "startDate", "startResolution", "targetDate", "targetResolution"]) {
            if (args[key] === null || typeof args[key] === "string") patch[key] = args[key]
          }
          if (Array.isArray(args["labels"])) patch["labels"] = args["labels"].map(String)
          return model(updateProject(db, caller.actor, {
            projectId: text("projectId"),
            baseRev: number("baseRev"),
            patch: patch as never,
          }, { now }))
        }
        if (action === "setMembers") {
          if (!Array.isArray(args["memberIds"])) throw new Error("matter_project/setMembers needs an array memberIds")
          return model(setProjectMembers(db, caller.actor, {
            projectId: text("projectId"),
            baseRev: number("baseRev"),
            memberIds: args["memberIds"].map(String),
          }, { now }))
        }
        if (action === "archive") {
          return model(archiveProject(db, caller.actor, {
            projectId: text("projectId"),
            baseRev: number("baseRev"),
          }, { now }))
        }
        if (action === "unarchive") {
          return model(unarchiveProject(db, caller.actor, {
            projectId: text("projectId"),
            baseRev: number("baseRev"),
            ...(optionalText("status") === undefined ? {} : { status: text("status") as never }),
          }, { now }))
        }
        const milestoneModel = (record: ReturnType<typeof getProjectMilestone>) => {
          const progress = getProjectMilestoneProgress(db, workspaceId, record)
          const today = new Date(now()).toISOString().slice(0, 10)
          return { ...record, progress, state: milestoneState(record, progress, today) }
        }
        if (action === "listMilestones") {
          return listProjectMilestones(db, workspaceId, text("projectId")).map(milestoneModel)
        }
        if (action === "getMilestoneForEditor") {
          const record = getProjectMilestone(db, workspaceId, text("milestoneId"))
          return { id: record.id, md: record.md ?? "", blocksJson: JSON.stringify(record.blocks ?? []), contentRev: record.contentRev }
        }
        if (action === "createMilestone") {
          return milestoneModel(createProjectMilestone(db, caller.actor, {
            requestId: text("requestId"),
            projectId: text("projectId"),
            title: text("title"),
            ...(optionalText("targetDate") === undefined ? {} : { targetDate: text("targetDate") }),
            ...(optionalText("sortKey") === undefined ? {} : { sortKey: text("sortKey") }),
            ...(optionalText("md") === undefined ? {} : { md: text("md") }),
          }, { now }))
        }
        if (action === "updateMilestone") {
          const patch: { title?: string; targetDate?: string | null } = {}
          if (typeof args["title"] === "string") patch.title = args["title"]
          if (args["targetDate"] === null || typeof args["targetDate"] === "string") patch.targetDate = args["targetDate"]
          return milestoneModel(updateProjectMilestone(db, caller.actor, {
            milestoneId: text("milestoneId"), baseRev: number("baseRev"), patch: patch as never,
          }, { now }))
        }
        if (action === "updateMilestoneContent") {
          return milestoneModel(updateProjectMilestoneContent(db, caller.actor, {
            milestoneId: text("milestoneId"),
            baseContentRev: number("baseContentRev"),
            channel: { md: text("md") },
          }, { now }))
        }
        if (action === "deleteMilestone") {
          return milestoneModel(deleteProjectMilestone(db, caller.actor, {
            milestoneId: text("milestoneId"), baseRev: number("baseRev"),
          }, { now }))
        }
        if (action === "reorderMilestones") {
          if (!Array.isArray(args["ids"])) throw new Error("matter_project/reorderMilestones needs an array ids")
          return reorderProjectMilestones(db, caller.actor, {
            projectId: text("projectId"), ids: args["ids"].map(String),
          }, { now }).map(milestoneModel)
        }
        if (action === "listUpdates") return listProjectUpdates(db, workspaceId, text("projectId"))
        if (action === "getUpdateForEditor") {
          const record = getProjectUpdate(db, workspaceId, text("updateId"))
          return { id: record.id, md: record.md ?? "", blocksJson: JSON.stringify(record.blocks ?? []), contentRev: record.contentRev }
        }
        if (action === "createUpdate") {
          return createProjectUpdate(db, caller.actor, {
            requestId: text("requestId"), projectId: text("projectId"), health: text("health") as never,
            ...(optionalText("md") === undefined ? {} : { md: text("md") }),
          }, { now })
        }
        if (action === "updateUpdate") {
          return updateProjectUpdate(db, caller.actor, {
            updateId: text("updateId"), baseRev: number("baseRev"),
            ...(optionalText("health") === undefined ? {} : { health: text("health") as never }),
            ...(optionalText("md") === undefined ? {} : { md: text("md") }),
            ...(typeof args["baseContentRev"] === "number" ? { baseContentRev: number("baseContentRev") } : {}),
          }, { now })
        }
        return deleteProjectUpdate(db, caller.actor, { updateId: text("updateId"), baseRev: number("baseRev") }, { now })
      }
      case "matter_doc": {
        if (action === "tree") return listDocuments(db, workspaceId)
        if (action === "list") return listDocuments(db, workspaceId)
        if (action === "read") return getDocument(db, workspaceId, text("documentId"))
        if (action === "create") {
          return createDocument(db, caller.actor, {
            requestId: text("requestId"),
            kind: text("kind") as "folder" | "doc",
            source: text("source") as "matter" | "repo",
            title: text("title"),
            ...(optionalText("md") === undefined ? {} : { md: text("md") }),
            ...(optionalText("parentId") === undefined ? {} : { parentId: text("parentId") }),
          }, { now })
        }
        return updateDocumentContent(db, caller.actor, {
          documentId: text("documentId"),
          baseContentRev: number("baseContentRev"),
          channel: { md: text("md") },
        }, { now })
      }
      case "matter_comment": {
        if (action === "list") {
          return interaction.listComments({ entityKind: text("entityKind"), entityId: text("entityId") })
        }
        const blocks: readonly Block[] = [{
          id: "b1", rev: 1, type: "paragraph",
          inline: [{ type: "text", text: text("text") }],
        } as Block]
        return interaction.createComment({
          requestId: text("requestId"),
          workspaceId,
          entityKind: text("entityKind"),
          entityId: text("entityId"),
          authorId: caller.actor.actorId,
          blocks,
        })
      }
      case "matter_timeline": {
        return listTimeline(db, {
          subjectKind: text("subjectKind"),
          subjectId: text("subjectId"),
          ...(typeof args["since"] === "number" ? { since: args["since"] } : {}),
        })
      }
      case "matter_channel": {
        const who = { memberId: caller.actor.actorId, role: caller.role }
        if (action === "list") return channels.listChannels(who)
        if (action === "get") return channels.getChannel(who, text("channelId"))
        if (action === "create") {
          const policy = typeof args["policy"] === "object" && args["policy"] !== null ? args["policy"] as never : undefined
          return channels.createChannel(who, {
            requestId: text("requestId"), name: text("name"),
            ...(optionalText("purposeMd") === undefined ? {} : { purposeMd: text("purposeMd") }),
            ...(policy === undefined ? {} : { policy }),
          })
        }
        if (action === "addParticipant") return channels.addParticipant(who, text("channelId"), text("memberId"), text("role") as never)
        if (action === "setParticipantRole") return channels.setParticipantRole(who, text("channelId"), text("memberId"), text("role") as never)
        if (action === "removeParticipant") return channels.removeParticipant(who, text("channelId"), text("memberId"))
        if (action === "updatePolicy") {
          const policy = args["policy"]
          if (policy === null || typeof policy !== "object" || Array.isArray(policy)) throw new Error("policy must be an object")
          return channels.updatePolicy(who, { channelId: text("channelId"), policy: policy as never, ...(optionalText("requestId") === undefined ? {} : { requestId: text("requestId") }) })
        }
        if (action === "updateWebhook") {
          const url = optionalText("url"), events = Array.isArray(args["events"]) ? args["events"] as string[] : undefined
          return channels.updateWebhook(who, { channelId: text("channelId"), webhookId: text("webhookId"), ...(url === undefined ? {} : { url }), ...(events === undefined ? {} : { events }) })
        }
        if (action === "registerWebhook") return channels.registerWebhook(who, {
          channelId: text("channelId"), url: text("url"),
          ...(Array.isArray(args["events"]) ? { events: args["events"] as string[] } : {}),
          ...(args["purpose"] === undefined ? {} : { purpose: text("purpose") as never }),
        })
        if (action === "listWebhooks") return channels.listWebhooks(who, text("channelId"))
        if (action === "rotateWebhookSecret") return channels.rotateWebhookSecret(who, text("channelId"), text("webhookId"))
        if (action === "setWebhookEnabled") {
          const enabled = args["enabled"]
          if (typeof enabled !== "boolean") throw new Error("enabled must be boolean")
          return channels.setWebhookEnabled(who, text("channelId"), text("webhookId"), enabled)
        }
        if (action === "removeWebhook") return channels.removeWebhook(who, text("channelId"), text("webhookId"))
        if (action === "listWebhookDeliveries") return channels.listWebhookDeliveries(who, text("channelId"))
        if (action === "listWebhookAlerts") return channels.listWebhookAlerts(who, text("channelId"), args["limit"] === undefined ? {} : { limit: number("limit") })
        if (action === "dispatcherHealth") return channels.getDispatcherHealth(who, text("channelId"))
        if (action === "acknowledgeWebhookAlert") return channels.acknowledgeWebhookAlert(who, text("channelId"), text("alertId"))
        if (action === "listApprovals") return channels.listApprovals(who, text("channelId"), args["limit"] === undefined ? {} : { limit: number("limit") })
        if (action === "decideApproval") return channels.decideApproval(who, text("channelId"), text("approvalId"), text("decision") as never)
        if (action === "replayWebhookDelivery") return channels.replayWebhookDelivery(who, text("channelId"), text("deliveryId"))
        if (action === "pause") return channels.pauseChannel(who, text("channelId"))
        if (action === "resume") return channels.resumeChannel(who, text("channelId"))
        if (action === "archive") return channels.archiveChannel(who, text("channelId"))
        if (action === "post") return channels.postMessage(who, {
          requestId: text("requestId"), channelId: text("channelId"), bodyMd: text("bodyMd"),
          ...(optionalText("replyToMessageId") === undefined ? {} : { replyToMessageId: text("replyToMessageId") }),
        })
        if (action === "read") return channels.readMessages(who, text("channelId"), {
          ...(typeof args["since"] === "number" ? { since: args["since"] } : {}),
          ...(typeof args["limit"] === "number" ? { limit: args["limit"] } : {}),
        })
        if (action === "ack") return channels.ackMessages(who, text("channelId"), number("throughSeq"))
        if (action === "cursor") return channels.getCursor(who, text("channelId"))
        if (action === "request") return channels.requestHandoff(who, {
          requestId: text("requestId"), channelId: text("channelId"), assigneeId: text("assigneeId"), bodyMd: text("bodyMd"),
          ...(typeof args["maxAttempts"] === "number" ? { maxAttempts: number("maxAttempts") } : {}),
          ...(optionalText("replyToMessageId") === undefined ? {} : { replyToMessageId: text("replyToMessageId") }),
        })
        if (action === "getHandoff") return channels.getHandoff(who, text("handoffId"))
        if (action === "cancel") return channels.cancel(who, { requestId: text("requestId"), handoffId: text("handoffId") })
        if (action === "retry") return channels.retry(who, {
          requestId: text("requestId"), handoffId: text("handoffId"),
          ...(optionalText("bodyMd") === undefined ? {} : { bodyMd: text("bodyMd") }),
        })
        if (action === "linkIssue") return channels.linkIssue(who, text("handoffId"), text("issueId"))
        if (action === "linkDocument") return channels.linkDocument(who, text("handoffId"), text("documentId"))
        if (action === "promoteIssue") return channels.promoteToIssue(who, {
          requestId: text("requestId"), handoffId: text("handoffId"),
          ...(optionalText("title") === undefined ? {} : { title: text("title") }),
          ...(optionalText("issueType") === undefined ? {} : { issueType: text("issueType") as never }),
          ...(optionalText("priority") === undefined ? {} : { priority: text("priority") as never }),
        })
      }
      case "matter_watch": {
        const since = typeof args["since"] === "number" && Number.isFinite(args["since"])
          ? Math.max(0, args["since"])
          : 0
        const limit = typeof args["limit"] === "number" && Number.isFinite(args["limit"]) && args["limit"] > 0
          ? Math.floor(args["limit"])
          : 50
        const memberId = caller.actor.actorId
        const visible = (event: { readonly type: string; readonly entity: { readonly kind: string; readonly id: string } }): boolean => {
          // Channel/Handoff events are visible only to current channel participants.
          // Non-channel events retain the legacy resource.view behavior.
          if (event.entity.kind === "channel") return db.read(tx => tx.channelParticipants.get(event.entity.id, memberId) !== undefined)
          if (event.entity.kind === "message") {
            return db.read((tx) => {
              const message = tx.channelMessages.get(event.entity.id)
              return message !== undefined && tx.channelParticipants.get(message.channelId, memberId) !== undefined
            })
          }
          if (event.entity.kind === "handoff") {
            return db.read((tx) => {
              const handoff = tx.channelHandoffs.get(event.entity.id)
              return handoff !== undefined && tx.channelParticipants.get(handoff.channelId, memberId) !== undefined
            })
          }
          return true
        }
        return createEventStream(db).poll({ since, limit, visible })
      }
      default:
        throw new Error(`unknown tool: ${name}`)
    }
  }

  return (request) => {
    const id = request.id ?? null
    const params = request.params ?? {}

    if (request.method === "initialize") {
      return ok(id, {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "matter-mcp", version: "0.0.0" },
      })
    }

    if (request.method === "tools/list") {
      return ok(id, {
        tools: tools().map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
        })),
      })
    }

    if (request.method === "resources/list") {
      return ok(id, {
        resources: [
          { uri: "matter://issue/{id}", name: "issue", description: "One work item" },
          { uri: "matter://doc/{id}", name: "doc", description: "One document" },
          { uri: "matter://timeline/{kind}/{id}", name: "timeline", description: "One entity's timeline" },
        ],
      })
    }

    if (request.method === "tools/call" || request.method === "resources/read") {
      const caller = callerOf()
      if (caller === undefined) return fail(id, -32001, "unauthorized: a valid personal access token is required")
      try {
        if (request.method === "resources/read") {
          const uri = typeof params["uri"] === "string" ? params["uri"] : ""
          const { kind, id: targetId } = parseUri(uri)
          if (kind === "issue") {
            return ok(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(getIssue(db, workspaceId, targetId)) }] })
          }
          if (kind === "doc") {
            return ok(id, { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(getDocument(db, workspaceId, targetId)) }] })
          }
          if (kind === "timeline") {
            const [subjectKind = "", subjectId = ""] = targetId.split("/")
            return ok(id, {
              contents: [{ uri, mimeType: "application/json", text: JSON.stringify(listTimeline(db, { subjectKind, subjectId })) }],
            })
          }
          return fail(id, -32602, `unsupported resource uri: ${uri}`)
        }
        const name = typeof params["name"] === "string" ? params["name"] : ""
        const args = (params["arguments"] ?? {}) as Readonly<Record<string, unknown>>
        const result = runTool(name, args, caller)
        return ok(id, {
          content: [{ type: "text", text: JSON.stringify(result) }],
          isError: false,
        })
      } catch (error) {
        // A refused call is a tool error, not a transport error: the model needs to
        // read the reason and try something else.
        return ok(id, {
          content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
          isError: true,
        })
      }
    }

    return fail(id, -32601, `method not found: ${request.method}`)
  }
}

/**
 * Split one `matter://` URI into its kind and id.
 * @param uri - resource URI.
 * @returns kind and remaining id.
 */
function parseUri(uri: string): { readonly kind: string; readonly id: string } {
  const rest = uri.startsWith("matter://") ? uri.slice("matter://".length) : uri
  const slash = rest.indexOf("/")
  if (slash < 0) return { kind: rest, id: "" }
  return { kind: rest.slice(0, slash), id: rest.slice(slash + 1) }
}
