/**
 * Shared work-item operations behind both the MCP tool surface and the
 * in-session DSH native tool. Both adapters authenticate/identify their caller
 * themselves and delegate validation, local-first writes, outbox events, and
 * model-facing projections here so the two surfaces cannot drift.
 *
 * @module @matter/tool-issue/operations
 */

import { randomUUID } from "node:crypto"
import {
  createIssue,
  getIssue,
  listIssues,
  setIssueStatus,
  updateIssue,
  updateIssueContent,
  type IssueFieldsPatch,
} from "@matter/issue"
import { StorageError, type ActorContext, type IssueRecord, type MatterDb } from "@matter/storage"
import {
  ISSUE_STATUS_ACTIONS,
  ISSUE_STATUS_TRANSITIONS,
  issueStatusOf,
  type IssuePriority,
  type IssueStatus,
  type IssueType,
} from "@matter/vocab"

/** Identity and clock context for one tool action. */
export interface IssueOperationContext {
  /** Open database. */
  readonly db: MatterDb
  /** Workspace the action belongs to. */
  readonly workspaceId: string
  /** Authenticated caller; never taken from tool arguments. */
  readonly actor: ActorContext
  /** Optional clock override. */
  readonly now?: () => number
}

/** Flat arguments accepted by the `matter_issue` tool. */
export type IssueToolArgs = Readonly<Record<string, unknown>>

/** Serialized issue summary returned to models on list/create/update. */
export interface IssueToolSummary {
  readonly id: string
  readonly title: string
  readonly status: string
  readonly issueType: string
  readonly rev: number
  readonly contentRev: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly kind?: string
  readonly priority?: string
  readonly areas?: readonly string[]
  readonly labels?: readonly string[]
  readonly projectId?: string
  readonly parentId?: string
  readonly milestone?: string
  readonly startDate?: string
  readonly dueDate?: string
  readonly noDeliverableReason?: string
}

/** One selected argument. */
function optionalText(args: IssueToolArgs, key: string): string | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new Error(`matter_issue needs a string ${key}`)
  return value
}

/** One required string argument. */
function text(args: IssueToolArgs, key: string): string {
  const value = optionalText(args, key)
  if (value === undefined) throw new Error(`matter_issue needs ${key}`)
  return value
}

/** One required finite number argument. */
function number(args: IssueToolArgs, key: string): number {
  const value = args[key]
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`matter_issue needs a numeric ${key}`)
  return value
}

/** One optional finite number argument. */
function optionalNumber(args: IssueToolArgs, key: string): number | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`matter_issue needs a numeric ${key}`)
  return value
}

/** One optional string-array argument. */
function optionalStrings(args: IssueToolArgs, key: string): readonly string[] | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`matter_issue needs ${key} as an array of strings`)
  }
  return value as string[]
}

/** One patch field that accepts a string or null to clear it. */
function patchText(args: IssueToolArgs, key: string): string | null | undefined {
  const value = args[key]
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== "string") throw new Error(`matter_issue needs ${key} as a string or null`)
  return value
}

/**
 * Model-facing issue projection: stable fields only, never internal storage
 * rows, block trees, or workspace internals.
 * @param issue - stored issue.
 * @returns summary for tool output.
 */
export function summaryOf(issue: IssueRecord): IssueToolSummary {
  return {
    id: issue.id,
    title: issue.title,
    status: issue.status,
    issueType: issue.issueType,
    rev: issue.rev,
    contentRev: issue.contentRev,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    ...(issue.kind === undefined ? {} : { kind: issue.kind }),
    ...(issue.priority === undefined ? {} : { priority: issue.priority }),
    ...(issue.areas.length === 0 ? {} : { areas: [...issue.areas] }),
    ...(issue.labels.length === 0 ? {} : { labels: [...issue.labels] }),
    ...(issue.projectId === undefined ? {} : { projectId: issue.projectId }),
    ...(issue.parentId === undefined ? {} : { parentId: issue.parentId }),
    ...(issue.milestone === undefined ? {} : { milestone: issue.milestone }),
    ...(issue.startDate === undefined ? {} : { startDate: issue.startDate }),
    ...(issue.dueDate === undefined ? {} : { dueDate: issue.dueDate }),
    ...(issue.noDeliverableReason === undefined ? {} : { noDeliverableReason: issue.noDeliverableReason }),
  }
}

/**
 * Run one `matter_issue` action against local Matter state.
 * @param context - caller identity, workspace, database, and clock.
 * @param action - one of the declared actions.
 * @param args - flat tool arguments.
 * @returns canonical JSON value for the model.
 */
export function runIssueAction(context: IssueOperationContext, action: string, args: IssueToolArgs): unknown {
  const { db, workspaceId, actor } = context
  const options = context.now === undefined ? {} : { now: context.now }
  switch (action) {
    case "list": {
      const query = optionalText(args, "query")?.trim().toLowerCase()
      const status = optionalText(args, "status")
      const limit = optionalNumber(args, "limit")
      const issues = listIssues(db, workspaceId)
        .filter((issue) => status === undefined || issue.status === status)
        .filter((issue) => query === undefined || query === ""
          || issue.id.toLowerCase().includes(query)
          || issue.title.toLowerCase().includes(query))
        .slice(0, limit === undefined ? undefined : Math.max(0, Math.floor(limit)))
      return issues.map(summaryOf)
    }
    case "get": {
      const view = getIssue(db, workspaceId, text(args, "issueId"))
      const status = issueStatusOf(view.issue.status) ?? "backlog"
      return {
        issue: {
          ...summaryOf(view.issue),
          allowedTransitions: [...ISSUE_STATUS_TRANSITIONS[status]],
          actions: [...ISSUE_STATUS_ACTIONS[status]],
          md: view.issue.md ?? "",
        },
        assignees: [...view.assignees],
        links: view.links.map((link) => ({
          documentId: link.documentId,
          role: link.role,
          createdBy: link.createdBy,
          createdAt: link.createdAt,
        })),
      }
    }
    case "create": {
      const requestId = optionalText(args, "requestId")?.trim()
      const areas = optionalStrings(args, "areas")
      const labels = optionalStrings(args, "labels")
      const assignees = optionalStrings(args, "assignees")
      const md = optionalText(args, "md")
      const status = optionalText(args, "status")
      const issue = createIssue(db, actor, {
        requestId: requestId === undefined || requestId === "" ? randomUUID() : requestId,
        title: text(args, "title"),
        issueType: text(args, "issueType") as IssueType,
        ...(optionalText(args, "projectId") === undefined ? {} : { projectId: text(args, "projectId") }),
        ...(optionalText(args, "parentId") === undefined ? {} : { parentId: text(args, "parentId") }),
        ...(optionalText(args, "kind") === undefined ? {} : { kind: text(args, "kind") }),
        ...(optionalText(args, "priority") === undefined ? {} : { priority: text(args, "priority") as IssuePriority }),
        ...(areas === undefined ? {} : { areas }),
        ...(labels === undefined ? {} : { labels }),
        ...(optionalText(args, "milestone") === undefined ? {} : { milestone: text(args, "milestone") }),
        ...(optionalText(args, "startDate") === undefined ? {} : { startDate: text(args, "startDate") }),
        ...(optionalText(args, "dueDate") === undefined ? {} : { dueDate: text(args, "dueDate") }),
        ...(assignees === undefined ? {} : { assignees }),
        ...(status === undefined ? {} : { status: status as IssueStatus }),
        ...(md === undefined ? {} : { md }),
      }, options)
      return summaryOf(issue)
    }
    case "update": {
      const patch: Record<string, unknown> = {}
      const title = patchText(args, "title")
      if (title !== undefined) {
        if (title === null) throw new Error("matter_issue needs title as a string")
        patch["title"] = title
      }
      const issueType = patchText(args, "issueType")
      if (issueType !== undefined) {
        if (issueType === null) throw new Error("matter_issue needs issueType as a string")
        patch["issueType"] = issueType as IssueType
      }
      const kind = patchText(args, "kind")
      if (kind !== undefined) patch["kind"] = kind
      const priority = patchText(args, "priority")
      if (priority !== undefined) patch["priority"] = priority as IssuePriority | null
      const areas = optionalStrings(args, "areas")
      if (areas !== undefined) patch["areas"] = areas
      const labels = optionalStrings(args, "labels")
      if (labels !== undefined) patch["labels"] = labels
      const milestone = patchText(args, "milestone")
      if (milestone !== undefined) patch["milestone"] = milestone
      const startDate = patchText(args, "startDate")
      if (startDate !== undefined) patch["startDate"] = startDate
      const dueDate = patchText(args, "dueDate")
      if (dueDate !== undefined) patch["dueDate"] = dueDate
      const projectId = patchText(args, "projectId")
      if (projectId !== undefined) patch["projectId"] = projectId
      const parentId = patchText(args, "parentId")
      if (parentId !== undefined) patch["parentId"] = parentId
      if (Object.keys(patch).length === 0) throw new Error("matter_issue update needs at least one field to change")
      const issue = updateIssue(db, actor, {
        issueId: text(args, "issueId"),
        baseRev: number(args, "baseRev"),
        patch: patch as IssueFieldsPatch,
      }, options)
      return summaryOf(issue)
    }
    case "updateContent": {
      const issue = updateIssueContent(db, actor, {
        issueId: text(args, "issueId"),
        baseContentRev: number(args, "baseContentRev"),
        channel: { md: text(args, "md") },
      }, options)
      return { ...summaryOf(issue), md: issue.md ?? "" }
    }
    case "status": {
      const reason = optionalText(args, "noDeliverableReason")
      let issue: IssueRecord
      try {
        issue = setIssueStatus(db, actor, {
          issueId: text(args, "issueId"),
          baseRev: number(args, "baseRev"),
          status: text(args, "status") as IssueStatus,
          ...(reason === undefined ? {} : { noDeliverableReason: reason }),
        }, options)
      } catch (error) {
        if (error instanceof StorageError && error.code === "storage/invalid-request"
          && error.cause !== null && typeof error.cause === "object") {
          const detail = error.cause as Record<string, unknown>
          if (typeof detail["issueId"] === "string" && typeof detail["from"] === "string"
            && typeof detail["to"] === "string" && Array.isArray(detail["allowed"])) {
            throw Object.assign(new Error(error.message, { cause: error }), {
              name: "IssueTransitionError",
              code: "issue/transition-invalid",
              details: {
                issueId: detail["issueId"],
                from: detail["from"],
                to: detail["to"],
                allowed: detail["allowed"],
              },
            })
          }
        }
        throw error
      }
      return summaryOf(issue)
    }
    default:
      throw new Error(`unknown action for matter_issue: ${action === "" ? "(missing)" : action}`)
  }
}
