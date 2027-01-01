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

import { decideRequest, type Decision } from "@matter/authorize"
import { channelEntityVisible, createAgentChannelService } from "@matter/agent-channel"
import { createInteractionService } from "@matter/comment"
import {
  addDocumentRelation,
  createDocument,
  getDocument,
  listDocumentRelations,
  listDocuments,
  removeDocumentRelation,
  updateDocumentContent,
  updateDocumentMeta,
} from "@matter/document"
import { createEventStream, listTimeline, type MatterEvent } from "@matter/events"
import { createIdentityService } from "@matter/identity"
import { documentVisible as teamDocumentVisible, entityTeamVisible, teamScopeVisible } from "@matter/team"
import { appendBotTimeline, getIssue } from "@matter/issue"
import {
  archiveProject,
  createProject,
  createProjectMilestone,
  createProjectUpdate,
  deleteProjectMilestone,
  deleteProjectUpdate,
  getLatestProjectUpdate,
  getProject,
  getProjectMilestone,
  getProjectMilestoneProgress,
  getProjectProgress,
  getProjectUpdate,
  healthStale,
  listProjectMembers,
  listProjectMilestones,
  listProjectUpdates,
  listProjects,
  milestoneState,
  purgeProject,
  reorderProjectMilestones,
  restoreProject,
  setProjectMembers,
  trashProject,
  unarchiveProject,
  updateProject,
  updateProjectMilestone,
  updateProjectMilestoneContent,
  updateProjectUpdate,
} from "@matter/project"
import {
  createSavedView,
  deleteSavedView,
  listSavedViews,
  reorderSavedViews,
  updateSavedView,
} from "@matter/saved-view"
import type { ActorContext, DocumentRecord, IssueRecord, MatterDb } from "@matter/storage"
import type { AuthorizationAction, MemberRole } from "@matter/vocab"
import { permissionOf, toolOf, tools } from "./tools.ts"
import { runIssueAction } from "@matter/tool-issue"
import type { Block } from "@matter/blocks"

/** Upper bound for one `matter_watch` poll page. */
const WATCH_MAX_LIMIT = 200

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
    now, workspaceId, validateMembers: true,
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

  const decideFor = (
    caller: { readonly role: MemberRole; readonly scopes: readonly string[] },
    action: AuthorizationAction,
  ): Decision => decideRequest({ role: caller.role, scopes: caller.scopes, action })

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
    const decision = decideFor(caller, permission)
    if (!decision.allowed) {
      throw new Error(decision.reason === "scope"
        ? `forbidden: token scope does not grant ${permission} for ${name}/${action}`
        : `forbidden: role ${caller.role} may not call ${name}/${action} (${permission})`)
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
    const teamVisible = (teamId: string | undefined): boolean => teamScopeVisible(db, {
      workspaceId,
      userId: caller.actor.actorId,
      role: caller.role,
    }, teamId)
    const documentVisible = (record: DocumentRecord): boolean => teamDocumentVisible(db, {
      workspaceId,
      userId: caller.actor.actorId,
      role: caller.role,
      scopes: caller.scopes,
    }, record)
    const eventVisible = (event: MatterEvent): boolean => {
      if (!entityTeamVisible(db, { workspaceId, userId: caller.actor.actorId, role: caller.role }, event.entity.kind, event.entity.id)) {
        return false
      }
      if (!channelEntityVisible(db, caller.actor.actorId, event.entity)) return false
      if (event.entity.kind !== "document") return true
      const record = db.read(tx => tx.documents.get(event.entity.id))
      return record !== undefined && record.workspaceId === workspaceId && record.deletedAt === undefined && documentVisible(record)
    }

    switch (name) {
      case "matter_issue": {
        return runIssueAction({
          db,
          workspaceId,
          actor: caller.actor,
          canView: (issue: IssueRecord) => teamVisible(issue.teamId),
          ...(options.now === undefined ? {} : { now: options.now }),
        }, action, args)
      }
      case "matter_project": {
        const model = (record: ReturnType<typeof getProject>) => {
          const latest = getLatestProjectUpdate(db, workspaceId, record.id)
          return {
            ...record,
            memberIds: listProjectMembers(db, workspaceId, record.id),
            progress: getProjectProgress(db, workspaceId, record.id),
            ...(latest === undefined
              ? {}
              : { health: latest.health, healthUpdatedAt: latest.createdAt }),
            ...(healthStale(latest?.createdAt, record.updateCadence, now()) ? { healthStale: true } : {}),
          }
        }
        if (action === "list") {
          return listProjects(db, workspaceId, { includeArchived: false })
            .filter(record => teamVisible(record.teamId))
            .map(model)
        }
        if (action === "get") {
          const record = getProject(db, workspaceId, text("projectId"))
          if (!teamVisible(record.teamId)) throw new Error("project not found")
          return model(record)
        }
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
            ...(optionalText("summary") === undefined ? {} : { summary: text("summary") }),
            ...(optionalText("icon") === undefined ? {} : { icon: text("icon") }),
            ...(optionalText("color") === undefined ? {} : { color: text("color") }),
            ...(optionalText("updateCadence") === undefined ? {} : { updateCadence: text("updateCadence") as never }),
          }, { now }).project)
        }
        if (action === "update") {
          const patch: Record<string, unknown> = {}
          for (const key of [
            "title", "status", "priority", "leadId", "startDate", "startResolution", "targetDate", "targetResolution",
            "summary", "icon", "color", "updateCadence",
          ]) {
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
        if (action === "trash") {
          return model(trashProject(db, caller.actor, {
            projectId: text("projectId"),
            baseRev: number("baseRev"),
          }, { now }))
        }
        if (action === "restore") {
          return model(restoreProject(db, caller.actor, {
            projectId: text("projectId"),
            baseRev: number("baseRev"),
          }, { now }))
        }
        if (action === "purge") {
          const purged = purgeProject(db, caller.actor, {
            projectId: text("projectId"),
            baseRev: number("baseRev"),
          }, { now })
          return { ...purged, memberIds: [], progress: getProjectProgress(db, workspaceId, purged.id) }
        }
        if (action === "listActivity") {
          const projectId = text("projectId")
          const record = getProject(db, workspaceId, projectId)
          if (!teamVisible(record.teamId)) throw new Error("project not found")
          const limit = typeof args["limit"] === "number" ? Math.min(100, Math.max(1, Math.floor(args["limit"]))) : 20
          const beforeSeq = typeof args["beforeSeq"] === "number" ? args["beforeSeq"] : undefined
          const rows = db.read(tx => tx.activity.list("project", projectId, 1000))
            .filter(row => beforeSeq === undefined || row.seq < beforeSeq)
          const pageRows = rows.slice(Math.max(0, rows.length - limit))
          const oldest = pageRows[0]
          return {
            items: [...pageRows].reverse().map(row => ({
              id: `matter:activity:${String(row.seq)}`,
              source: "matter",
              kind: "event",
              eventType: row.event,
              seq: row.seq,
              actorId: row.actorId,
              at: row.at,
              ...(row.payload === undefined ? {} : { payloadJson: JSON.stringify(row.payload) }),
            })),
            ...(rows.length > pageRows.length && oldest !== undefined ? { nextBeforeSeq: oldest.seq } : {}),
          }
        }
        if (action === "listLinks") {
          const projectId = text("projectId")
          const record = getProject(db, workspaceId, projectId)
          if (!teamVisible(record.teamId)) throw new Error("project not found")
          return db.read(tx => tx.externalLinks.listForEntity(workspaceId, "project", projectId)).map(link => ({
            id: link.id,
            provider: link.provider,
            kind: link.kind,
            externalId: link.externalId,
            ...(link.url === undefined ? {} : { url: link.url }),
            ...(typeof (link.state as Record<string, unknown> | undefined)?.["label"] === "string"
              ? { label: String((link.state as Record<string, unknown>)["label"]) }
              : {}),
          }))
        }
        if (action === "addLink") {
          const projectId = text("projectId")
          const record = getProject(db, workspaceId, projectId)
          if (!teamVisible(record.teamId)) throw new Error("project not found")
          const url = text("url").trim()
          if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new Error("project link URL must be an http(s) URL")
          const label = optionalText("label")?.trim()
          const at = now()
          return db.transaction((tx) => {
            const id = `LNK-${String(tx.sequences.next("external-link"))}`
            tx.externalLinks.insert({
              id,
              workspaceId,
              entityKind: "project",
              entityId: projectId,
              provider: "manual",
              kind: "link",
              externalId: url,
              url,
              ...(label === undefined || label === "" ? {} : { state: { label } }),
              syncedAt: at,
              createdAt: at,
            })
            tx.activity.append({
              entityKind: "project", entityId: projectId, event: "project/changed", actorId: caller.actor.actorId,
              at, uid: `${id}:${optionalText("requestId") ?? String(at)}`,
              payload: { fields: { links: { added: url } } },
            })
            tx.outbox.append({
              type: "project/changed", entityKind: "project", entityId: projectId, rev: record.rev,
              actorId: caller.actor.actorId, at, payload: { fields: { links: { added: url } } },
            })
            return {
              id, provider: "manual", kind: "link", externalId: url, url,
              ...(label === undefined || label === "" ? {} : { label }),
            }
          })
        }
        if (action === "draftUpdate") {
          const projectId = text("projectId")
          const record = getProject(db, workspaceId, projectId)
          if (!teamVisible(record.teamId)) throw new Error("project not found")
          const progress = getProjectProgress(db, workspaceId, projectId)
          const today = new Date(now()).toISOString().slice(0, 10)
          const milestones = listProjectMilestones(db, workspaceId, projectId)
          const readings = milestones.map((entry) => {
            const milestoneProgress = getProjectMilestoneProgress(db, workspaceId, entry)
            return { entry, progress: milestoneProgress, base: milestoneState(entry, milestoneProgress, today) }
          })
          const focus = readings.find(reading => reading.base === "open")
          const lines = [
            `## ${record.title} 进展草稿`,
            `- 进度：${progress.progress === null ? "无有效工单" : `${String(Math.round(progress.progress * 100))}%（${String(progress.completed)}/${String(progress.scope)}）`}`,
            ...readings.map(({ entry, progress: milestoneProgress, base }) => {
              const state = base === "open" && entry.id === focus?.entry.id ? "next" : base
              return `- 里程碑「${entry.title}」：${state}${milestoneProgress.progress === null ? "" : ` · ${String(Math.round(milestoneProgress.progress * 100))}%`}`
            }),
            "",
            "> 这是只读草稿，发布仍走 createUpdate 写动作并冻结快照。",
          ]
          return {
            projectId,
            draft: true,
            health: "on-track",
            md: lines.join("\n"),
            citations: [
              { kind: "project", id: projectId },
              ...milestones.map(entry => ({ kind: "project-milestone", id: entry.id })),
            ],
          }
        }
        if (action === "listViews") {
          const scopeKind = text("scopeKind")
          const scopeId = text("scopeId")
          if (scopeKind !== "workspace") {
            const record = getProject(db, workspaceId, scopeId)
            if (!teamVisible(record.teamId)) throw new Error("project not found")
          }
          return listSavedViews(db, workspaceId, scopeKind, scopeId)
        }
        if (action === "createView") {
          const scopeKind = text("scopeKind")
          const scopeId = text("scopeId")
          if (scopeKind !== "workspace") {
            const record = getProject(db, workspaceId, scopeId)
            if (!teamVisible(record.teamId)) throw new Error("project not found")
          }
          const config = args["config"]
          if (config === null || typeof config !== "object" || Array.isArray(config)) {
            throw new Error("matter_project/createView needs a config object")
          }
          return createSavedView(db, caller.actor, {
            requestId: text("requestId"),
            scopeKind: scopeKind as never,
            scopeId,
            name: text("name"),
            config: config as never,
            ...(optionalText("sortKey") === undefined ? {} : { sortKey: text("sortKey") }),
          }, { now })
        }
        if (action === "updateView") {
          const viewId = text("viewId")
          const current = db.read(tx => tx.savedViews.get(viewId))
          if (current === undefined || current.workspaceId !== workspaceId) throw new Error("saved view not found")
          if (current.scopeKind !== "workspace") {
            const record = getProject(db, workspaceId, current.scopeId)
            if (!teamVisible(record.teamId)) throw new Error("saved view not found")
          }
          const patch: Record<string, unknown> = {}
          if (typeof args["name"] === "string") patch["name"] = args["name"]
          if (typeof args["sortKey"] === "string") patch["sortKey"] = args["sortKey"]
          if (args["config"] !== undefined) {
            if (args["config"] === null || typeof args["config"] !== "object" || Array.isArray(args["config"])) {
              throw new Error("matter_project/updateView needs a config object")
            }
            patch["config"] = args["config"]
          }
          return updateSavedView(db, caller.actor, {
            viewId,
            baseRev: number("baseRev"),
            patch: patch as never,
          }, { now })
        }
        if (action === "deleteView") {
          const viewId = text("viewId")
          const current = db.read(tx => tx.savedViews.get(viewId))
          if (current === undefined || current.workspaceId !== workspaceId) throw new Error("saved view not found")
          if (current.scopeKind !== "workspace") {
            const record = getProject(db, workspaceId, current.scopeId)
            if (!teamVisible(record.teamId)) throw new Error("saved view not found")
          }
          return deleteSavedView(db, caller.actor, { viewId, baseRev: number("baseRev") }, { now })
        }
        if (action === "reorderViews") {
          const scopeKind = text("scopeKind")
          const scopeId = text("scopeId")
          if (scopeKind !== "workspace") {
            const record = getProject(db, workspaceId, scopeId)
            if (!teamVisible(record.teamId)) throw new Error("project not found")
          }
          if (!Array.isArray(args["ids"])) throw new Error("matter_project/reorderViews needs an array ids")
          return reorderSavedViews(db, caller.actor, {
            scopeKind: scopeKind as never,
            scopeId,
            ids: args["ids"].map(String),
          }, { now })
        }
        const milestoneModel = (record: ReturnType<typeof getProjectMilestone>) => {
          const progress = getProjectMilestoneProgress(db, workspaceId, record)
          const today = new Date(now()).toISOString().slice(0, 10)
          const siblings = listProjectMilestones(db, workspaceId, record.projectId)
          const readings = siblings.map(entry => ({
            record: entry,
            base: milestoneState(entry, entry.id === record.id ? progress : getProjectMilestoneProgress(db, workspaceId, entry), today),
          }))
          const focus = readings.find(reading => reading.base === "open")
          const base = readings.find(reading => reading.record.id === record.id)?.base
            ?? milestoneState(record, progress, today)
          return { ...record, progress, state: base === "open" && focus?.record.id === record.id ? "next" : base }
        }
        if (action === "listMilestones") {
          const projectId = text("projectId")
          const today = new Date(now()).toISOString().slice(0, 10)
          const records = listProjectMilestones(db, workspaceId, projectId)
          const readings = records.map(entry => ({
            record: entry,
            progress: getProjectMilestoneProgress(db, workspaceId, entry),
            base: milestoneState(entry, getProjectMilestoneProgress(db, workspaceId, entry), today),
          }))
          const focus = readings.find(reading => reading.base === "open")
          return readings.map(({ record: entry, progress, base }) => ({
            ...entry,
            progress,
            state: base === "open" && entry.id === focus?.record.id ? "next" : base,
          }))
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
        if (action === "tree") return listDocuments(db, workspaceId, { canView: documentVisible })
        if (action === "list") return listDocuments(db, workspaceId, { canView: documentVisible })
        if (action === "read") {
          const record = getDocument(db, workspaceId, text("documentId"))
          if (!documentVisible(record)) throw new Error("document not found")
          return record
        }
        if (action === "create") {
          return createDocument(db, caller.actor, {
            requestId: text("requestId"),
            kind: text("kind") as "folder" | "doc",
            source: text("source") as "matter" | "repo",
            title: text("title"),
            ...(optionalText("md") === undefined ? {} : { md: text("md") }),
            ...(optionalText("status") === undefined ? {} : { status: text("status") }),
            ...(optionalText("visibility") === undefined ? {} : { visibility: text("visibility") }),
            ...(Array.isArray(args["labels"]) ? { labels: args["labels"].map(String) } : {}),
          }, { now })
        }
        if (action === "setMeta") {
          const documentId = text("documentId")
          const record = getDocument(db, workspaceId, documentId)
          if (!documentVisible(record)) throw new Error("document not found")
          return updateDocumentMeta(db, caller.actor, {
            documentId,
            baseRev: number("baseRev"),
            patch: {
              ...(optionalText("title") === undefined ? {} : { title: text("title") }),
              ...(optionalText("status") === undefined ? {} : { status: text("status") }),
              ...(optionalText("visibility") === undefined ? {} : { visibility: text("visibility") }),
              ...(Array.isArray(args["labels"]) ? { labels: args["labels"].map(String) } : {}),
            },
          }, { now })
        }
        if (action === "listRelations") {
          const record = getDocument(db, workspaceId, text("documentId"))
          if (!documentVisible(record)) throw new Error("document not found")
          return listDocumentRelations(db, workspaceId, record.id, { canView: documentVisible })
        }
        if (action === "addRelation") {
          const record = getDocument(db, workspaceId, text("documentId"))
          if (!documentVisible(record)) throw new Error("document not found")
          const target = getDocument(db, workspaceId, text("targetDocumentId"))
          if (!documentVisible(target)) throw new Error("document not found")
          return addDocumentRelation(db, caller.actor, {
            documentId: record.id,
            targetDocumentId: target.id,
            ...(optionalText("relationType") === undefined ? {} : { relationType: text("relationType") }),
            ...(optionalText("description") === undefined ? {} : { description: text("description") }),
          }, { now, canViewTarget: documentVisible })
        }
        if (action === "removeRelation") {
          return removeDocumentRelation(db, caller.actor, {
            relationId: text("relationId"),
            ...(optionalText("documentId") === undefined ? {} : { documentId: text("documentId") }),
          }, { now })
        }
        const doc = getDocument(db, workspaceId, text("documentId"))
        if (!documentVisible(doc)) throw new Error("document not found")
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
        if (action === "append") {
          const payload = args["payload"]
          if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
            throw new Error("matter_timeline/append needs object payload")
          }
          const issueId = text("issueId")
          const issue = getIssue(db, workspaceId, issueId).issue
          if (!teamVisible(issue.teamId)) throw new Error("issue not found")
          const result = appendBotTimeline(db, caller.actor, {
            requestId: text("requestId"),
            issueId,
            sourceKind: text("sourceKind") as never,
            sourceId: text("sourceId"),
            event: text("event") as never,
            payload: payload as Readonly<Record<string, unknown>>,
          }, { now })
          return {
            issueId,
            seq: result.row.seq,
            event: result.row.event,
            actorId: result.row.actorId,
            at: result.row.at,
            payload: result.row.payload,
            duplicate: result.duplicate,
          }
        }
        return listTimeline(db, {
          subjectKind: text("subjectKind"),
          subjectId: text("subjectId"),
          ...(typeof args["since"] === "number" ? { since: args["since"] } : {}),
        })
      }
      case "matter_channel": {
        const who = { memberId: caller.actor.actorId, role: caller.role }
        if (action === "list") return channels.listChannels(who)
        if (action === "get") {
          const channelId = text("channelId")
          return { ...channels.getChannel(who, channelId), workers: channels.listWorkers(who, channelId) }
        }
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
          ? Math.max(0, Math.floor(args["since"]))
          : 0
        const requestedLimit = typeof args["limit"] === "number" && Number.isFinite(args["limit"]) && args["limit"] > 0
          ? Math.floor(args["limit"])
          : 50
        const limit = Math.min(WATCH_MAX_LIMIT, Math.max(1, requestedLimit))
        return createEventStream(db).poll({ since, limit, visible: eventVisible })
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
          const readDecision = decideFor(caller, "resource.view")
          if (!readDecision.allowed) {
            throw new Error(readDecision.reason === "scope"
              ? "forbidden: token scope does not grant resource.view"
              : `forbidden: role ${caller.role} may not read resources`)
          }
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
