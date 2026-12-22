/**
 * Local-first operations behind the native `matter_project` tool.
 * @module @matter/tool-project/operations
 */

import {
  createProjectUpdate,
  getLatestProjectUpdate,
  getProject,
  getProjectMilestoneProgress,
  getProjectProgress,
  healthStale,
  listProjectMembers,
  listProjectMilestones,
  listProjects,
  milestoneState,
} from "@matter/project"
import type { ActorContext, MatterDb } from "@matter/storage"
import type { ProjectToolAction } from "./contract.ts"

export interface ProjectOperationContext {
  readonly db: MatterDb
  readonly workspaceId: string
  readonly actor: ActorContext
  readonly canView?: (project: { readonly teamId?: string }) => boolean
  readonly now?: () => number
}

export type ProjectToolArgs = Readonly<Record<string, unknown>>

function text(args: ProjectToolArgs, key: string): string {
  const value = args[key]
  if (typeof value !== "string" || value.trim() === "") throw new Error(`matter_project needs a non-blank ${key}`)
  return value.trim()
}

function optionalText(args: ProjectToolArgs, key: string): string | undefined {
  const value = args[key]
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") throw new Error(`matter_project expects a string ${key}`)
  return value
}

function projectModel(db: MatterDb, workspaceId: string, record: ReturnType<typeof getProject>, now: number) {
  const latest = getLatestProjectUpdate(db, workspaceId, record.id)
  return {
    id: record.id,
    workspaceId: record.workspaceId,
    key: record.key,
    title: record.title,
    status: record.status,
    ...(record.priority === undefined ? {} : { priority: record.priority }),
    ...(record.leadId === undefined ? {} : { leadId: record.leadId }),
    ...(record.summary === undefined ? {} : { summary: record.summary }),
    ...(record.icon === undefined ? {} : { icon: record.icon }),
    ...(record.color === undefined ? {} : { color: record.color }),
    ...(record.updateCadence === undefined ? {} : { updateCadence: record.updateCadence }),
    ...(record.startDate === undefined ? {} : { startDate: record.startDate }),
    ...(record.targetDate === undefined ? {} : { targetDate: record.targetDate }),
    ...(record.archivedAt === undefined ? {} : { archivedAt: record.archivedAt }),
    ...(record.deletedAt === undefined ? {} : { deletedAt: record.deletedAt }),
    labels: [...record.labels],
    memberIds: listProjectMembers(db, workspaceId, record.id),
    progress: getProjectProgress(db, workspaceId, record.id),
    ...(latest === undefined ? {} : { health: latest.health, healthUpdatedAt: latest.createdAt }),
    ...(healthStale(latest?.createdAt, record.updateCadence, now) ? { healthStale: true } : {}),
  }
}

/**
 * Run one `matter_project` action against local Matter.
 * @param context - database, workspace, actor and clock.
 * @param action - declared action name.
 * @param args - flat tool arguments.
 * @returns model-facing JSON result.
 */
export function runProjectAction(context: ProjectOperationContext, action: string, args: ProjectToolArgs): unknown {
  const { db, workspaceId, actor } = context
  const now = (context.now ?? Date.now)()
  const options = { now: () => now }
  const visible = (record: { readonly teamId?: string }): boolean => context.canView === undefined || context.canView(record)

  switch (action as ProjectToolAction) {
    case "list":
      return listProjects(db, workspaceId, { includeArchived: false })
        .filter(record => record.deletedAt === undefined && visible(record))
        .map(record => projectModel(db, workspaceId, record, now))
    case "get": {
      const record = getProject(db, workspaceId, text(args, "projectId"))
      if (!visible(record)) throw new Error("project not found")
      return projectModel(db, workspaceId, record, now)
    }
    case "draftUpdate": {
      const projectId = text(args, "projectId")
      const record = getProject(db, workspaceId, projectId)
      if (!visible(record)) throw new Error("project not found")
      const progress = getProjectProgress(db, workspaceId, projectId)
      const today = new Date(now).toISOString().slice(0, 10)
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
    case "createUpdate": {
      const projectId = text(args, "projectId")
      const update = createProjectUpdate(db, actor, {
        requestId: text(args, "requestId"),
        projectId,
        health: text(args, "health") as never,
        ...(optionalText(args, "md") === undefined ? {} : { md: text(args, "md") }),
      }, options)
      const record = getProject(db, workspaceId, projectId)
      return { ...projectModel(db, workspaceId, record, now), update: { id: update.id, health: update.health, rev: update.rev, contentRev: update.contentRev, snapshot: update.snapshot } }
    }
    default:
      throw new Error(`unknown action for matter_project: ${action}`)
  }
}
