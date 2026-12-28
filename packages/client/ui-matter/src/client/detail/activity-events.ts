/**
 * Declarative description table for local activity event types. Event names,
 * localized prose, icon keys and tones live here; renderers are selected by
 * normalized item kind. New host event types must add one descriptor.
 *
 * @module @matter/ui-matter/client/detail/activity-events
 */

import type { IssueActivityItemDto } from "../contract/index.ts"
import { priorityLabelKey, statusLabelKey, typeLabelKey } from "../domain/index.ts"
import type { Translate } from "../locale.ts"

/** Icon keys the activity renderer knows how to draw. */
export type ActivityIconKey =
  | "created" | "status" | "priority" | "pencil" | "content" | "assignee" | "link"
  | "trash" | "restore" | "conflict" | "generic"

/** Semantic tone for the timeline node. */
export type ActivityTone = "neutral" | "business" | "success" | "warning" | "danger" | "muted"

/** One field change pill: status and priority receive their canonical icons. */
export interface ActivityChangeView {
  readonly label: string
  readonly from?: string
  readonly to?: string
  /** Raw canonical values for icons when the display text is localized. */
  readonly rawFrom?: string
  readonly rawTo?: string
  readonly kind?: "status" | "priority" | "plain"
}

/** Rendered meaning of one event descriptor. */
export interface ActivityDescription {
  readonly summary: string
  readonly iconKey: ActivityIconKey
  readonly tone: ActivityTone
  readonly changes?: readonly ActivityChangeView[]
  readonly detail?: string
}

/** One descriptor row. */
export interface ActivityEventDescriptor {
  readonly describe: (payload: ActivityPayload, t: Translate) => ActivityDescription
}

type ActivityPayload = Readonly<Record<string, unknown>>

const FIELD_LABEL_KEYS: Readonly<Record<string, string>> = {
  title: "field_title",
  priority: "field_priority",
  startDate: "field_start",
  dueDate: "field_due",
  projectId: "field_project",
  milestone: "field_milestone",
  labels: "field_labels",
  areas: "field_areas",
  assignees: "field_assignees",
  kind: "activityFieldKind",
  issueType: "field_type",
  status: "field_status",
  parentId: "activityFieldParent",
}

/** Parse serialized detail JSON; malformed text degrades to an empty payload. */
export function parseActivityPayload(item: Pick<IssueActivityItemDto, "payloadJson">): ActivityPayload {
  if (item.payloadJson === undefined) return {}
  try {
    const parsed: unknown = JSON.parse(item.payloadJson)
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as ActivityPayload
      : {}
  } catch {
    return {}
  }
}

function recordOf(value: unknown): ActivityPayload {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ActivityPayload : {}
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

function statusPair(payload: ActivityPayload): { from?: string; to?: string } | undefined {
  const status = recordOf(recordOf(payload["fields"])["status"])
  const from = stringOf(status["from"]) ?? stringOf(payload["from"])
  const to = stringOf(status["to"]) ?? stringOf(payload["to"])
  return to === undefined ? undefined : { ...(from === undefined ? {} : { from }), to }
}

function fieldLabel(field: string, t: Translate): string {
  const key = FIELD_LABEL_KEYS[field]
  return key === undefined ? field : t(key)
}

function fieldValueLabel(field: string, value: unknown, t: Translate): string {
  if (value === undefined || value === null || value === "") return t("noValue")
  if (field === "issueType" && typeof value === "string") return t(typeLabelKey(value))
  if (field === "priority" && typeof value === "string") return t(priorityLabelKey(value))
  if (field === "status" && typeof value === "string") return t(statusLabelKey(value))
  if (Array.isArray(value)) return value.map(item => String(item)).join(", ")
  return String(value)
}

function statusDescription(
  summary: string,
  pair: { from?: string; to?: string } | undefined,
  t: Translate,
): ActivityDescription {
  if (pair === undefined) return { summary, iconKey: "status", tone: "business" }
  return {
    summary,
    iconKey: "status",
    tone: pair.to === "done" ? "success" : pair.to === "canceled" || pair.to === "duplicate" ? "muted" : "business",
    changes: [{
      label: t("field_status"),
      ...(pair.from === undefined ? {} : { from: t(statusLabelKey(pair.from)) }),
      to: t(statusLabelKey(pair.to ?? "")),
      ...(pair.from === undefined ? {} : { rawFrom: pair.from }),
      rawTo: pair.to ?? "",
      kind: "status",
    }],
  }
}

const PROJECT_FIELD_LABEL_KEYS: Readonly<Record<string, string>> = {
  title: "field_title",
  key: "projectKey",
  status: "field_status",
  priority: "field_priority",
  leadId: "projectLead",
  members: "projectMembers",
  labels: "field_labels",
  summary: "projectSummary",
  icon: "projectIcon",
  color: "projectColor",
  updateCadence: "projectUpdateCadence",
  startDate: "projectStart",
  startResolution: "projectResolution",
  targetDate: "projectEnd",
  targetResolution: "projectResolution",
  dshWorkspaceId: "projectWorkspace",
  teamId: "activityFieldTeam",
}

function projectFieldLabel(field: string, t: Translate): string {
  const key = PROJECT_FIELD_LABEL_KEYS[field]
  return key === undefined ? field : t(key)
}

function projectFieldValue(field: string, value: unknown, t: Translate): string {
  if (value === undefined || value === null || value === "") return t("noValue")
  if (Array.isArray(value)) return value.length === 0 ? t("noValue") : value.map(item => String(item)).join(", ")
  if (field === "status" && typeof value === "string") return t(`projectStatus_${value}`)
  if (field === "priority" && typeof value === "string") return t(priorityLabelKey(value))
  if (field === "updateCadence" && typeof value === "string") return t(`projectCadence_${value}`)
  if ((field === "startResolution" || field === "targetResolution") && typeof value === "string") return t(`projectResolution_${value}`)
  return String(value)
}

function projectChangesOf(payload: ActivityPayload, t: Translate): readonly ActivityChangeView[] {
  const fields = recordOf(payload["fields"])
  const changes: ActivityChangeView[] = []
  for (const field of Object.keys(fields)) {
    const entry = fields[field]
    const pair = entry !== null && typeof entry === "object" && !Array.isArray(entry)
      && ("from" in entry || "to" in entry)
      ? entry as ActivityPayload
      : undefined
    const from = pair?.from
    const to = pair === undefined ? entry : pair.to
    changes.push({
      label: projectFieldLabel(field, t),
      ...(from === undefined ? {} : { from: projectFieldValue(field, from, t) }),
      to: projectFieldValue(field, to, t),
      kind: "plain",
    })
  }
  return changes
}

const DOC_FIELD_LABEL_KEYS: Readonly<Record<string, string>> = {
  title: "field_title",
  status: "docStatusLabel",
  visibility: "docVisibilityLabel",
  labels: "field_labels",
  teamId: "activityFieldTeam",
  docTier: "activityFieldDocTier",
  lifecycle: "activityFieldLifecycle",
  repoPath: "activityFieldRepoPath",
}

function docFieldLabel(field: string, t: Translate): string {
  const key = DOC_FIELD_LABEL_KEYS[field]
  return key === undefined ? field : t(key)
}

function docFieldValue(field: string, value: unknown, t: Translate): string {
  if (value === undefined || value === null || value === "") return t("noValue")
  if (field === "status" && typeof value === "string") {
    const key = `docStatus_${value}`
    const translated = t(key)
    return translated === key ? value : translated
  }
  if (field === "visibility" && typeof value === "string") {
    const key = `docVisibility_${value}`
    const translated = t(key)
    return translated === key ? value : translated
  }
  if (Array.isArray(value)) return value.length === 0 ? t("noValue") : value.map(item => String(item)).join(", ")
  return String(value)
}

function documentChangesOf(payload: ActivityPayload, t: Translate): readonly ActivityChangeView[] {
  const fields = recordOf(payload["fields"])
  const changes: ActivityChangeView[] = []
  for (const field of Object.keys(fields)) {
    const entry = fields[field]
    const pair = entry !== null && typeof entry === "object" && !Array.isArray(entry)
      && ("from" in entry || "to" in entry)
      ? entry as ActivityPayload
      : undefined
    const from = pair?.from
    const to = pair === undefined ? entry : pair.to
    changes.push({
      label: docFieldLabel(field, t),
      ...(from === undefined || from === null ? {} : { from: docFieldValue(field, from, t) }),
      to: docFieldValue(field, to, t),
      kind: "plain",
    })
  }
  if (changes.length === 0 && Array.isArray(payload["labels"])) {
    changes.push({ label: t("field_labels"), to: docFieldValue("labels", payload["labels"], t), kind: "plain" })
  }
  return changes
}

/** Single source of event → localized prose / icon / tone for current local events. */
export const ACTIVITY_EVENT_DESCRIPTORS: Readonly<Record<string, ActivityEventDescriptor>> = {
  "document/created": { describe: (_payload, t) => ({ summary: t("activityDocumentCreated"), iconKey: "created", tone: "neutral" }) },
  "document/changed": {
    describe: (payload, t) => {
      const fields = recordOf(payload["fields"])
      const keys = Object.keys(fields)
      const changes = documentChangesOf(payload, t)
      const labels = keys.length > 0
        ? keys.map(key => docFieldLabel(key, t)).join(t("activityListSeparator"))
        : t("field_title")
      const statusPairValue = keys.includes("status") ? recordOf(fields["status"]) : undefined
      const tone: ActivityTone = statusPairValue !== undefined && statusPairValue["to"] === "implemented"
        ? "success"
        : statusPairValue !== undefined && statusPairValue["to"] === "rejected"
          ? "danger"
          : "neutral"
      return {
        summary: t("activityUpdatedFields", { fields: labels }),
        iconKey: keys.includes("status") && keys.length === 1 ? "status" : "pencil",
        tone,
        ...(changes.length === 0 ? {} : { changes: changes.slice(0, 4) }),
      }
    },
  },
  "document/linked": {
    describe: (payload, t) => {
      const target = stringOf(payload["targetDocumentId"]) ?? stringOf(payload["issueId"])
      const relation = stringOf(payload["relationType"]) ?? stringOf(payload["role"])
      return {
        summary: t("activityDocumentLinked"),
        iconKey: "link",
        tone: "neutral",
        ...(target === undefined ? {} : { detail: relation === undefined ? target : `${target} · ${relation}` }),
      }
    },
  },
  "document/unlinked": {
    describe: (payload, t) => {
      const target = stringOf(payload["targetDocumentId"]) ?? stringOf(payload["issueId"])
      const relation = stringOf(payload["relationType"]) ?? stringOf(payload["role"])
      return {
        summary: t("activityDocumentUnlinked"),
        iconKey: "link",
        tone: "muted",
        ...(target === undefined ? {} : { detail: relation === undefined ? target : `${target} · ${relation}` }),
      }
    },
  },
  "document/permission-granted": { describe: (_payload, t) => ({ summary: t("activityDocumentPermissionGranted"), iconKey: "link", tone: "neutral" }) },
  "document/permission-revoked": { describe: (_payload, t) => ({ summary: t("activityDocumentPermissionRevoked"), iconKey: "link", tone: "muted" }) },
  "document/content": { describe: (_payload, t) => ({ summary: t("activityDocumentContent"), iconKey: "content", tone: "neutral" }) },
  "document/deleted": { describe: (_payload, t) => ({ summary: t("activityDocumentDeleted"), iconKey: "trash", tone: "muted" }) },
  "document/moved": { describe: (_payload, t) => ({ summary: t("activityDocumentMoved"), iconKey: "pencil", tone: "neutral" }) },
  "document/rebuilt": { describe: (_payload, t) => ({ summary: t("activityDocumentRebuilt"), iconKey: "content", tone: "neutral" }) },
  "issue/created": {
    describe: (payload, t) => {
      const status = stringOf(payload["status"])
      return {
        summary: t("activityCreatedIssue"),
        iconKey: "created",
        tone: "neutral",
        ...(status === undefined ? {} : { detail: `${t("field_status")} · ${t(statusLabelKey(status))}` }),
      }
    },
  },
  "issue/changed": {
    describe: (payload, t) => {
      const fields = recordOf(payload["fields"])
      const keys = Object.keys(fields)
      if (keys.length === 0) return { summary: t("activityUpdatedIssue"), iconKey: "pencil", tone: "neutral" }
      if (keys.length === 1 && keys[0] === "priority") {
        return {
          summary: t("activityUpdatedPriority"),
          iconKey: "priority",
          tone: "neutral",
          changes: [{
            label: t("field_priority"),
            to: fieldValueLabel("priority", fields["priority"], t),
            ...(typeof fields["priority"] === "string" ? { rawTo: fields["priority"] } : {}),
            kind: "priority",
          }],
        }
      }
      const labels = keys.map(key => fieldLabel(key, t)).join(t("activityListSeparator"))
      return {
        summary: t("activityUpdatedFields", { fields: labels }),
        iconKey: "pencil",
        tone: "neutral",
        ...(keys.length <= 3
          ? { changes: keys.map(key => ({ label: fieldLabel(key, t), to: fieldValueLabel(key, fields[key], t), kind: "plain" as const })) }
          : {}),
      }
    },
  },
  "issue/content": { describe: (_payload, t) => ({ summary: t("activityUpdatedContent"), iconKey: "content", tone: "neutral" }) },
  "issue/assigned": {
    describe: (payload, t) => {
      const assignees = payload["assignees"]
      const names = Array.isArray(assignees) ? assignees.map(entry => String(entry)).join(", ") : t("unassigned")
      return {
        summary: t("activityUpdatedAssignees"),
        iconKey: "assignee",
        tone: "neutral",
        changes: [{ label: t("field_assignees"), to: names }],
      }
    },
  },
  "link/created": {
    describe: (payload, t) => {
      const documentId = stringOf(payload["documentId"])
      const role = stringOf(payload["role"])
      return {
        summary: t("activityLinkedDocument"),
        iconKey: "link",
        tone: "neutral",
        ...(documentId === undefined ? {} : { detail: role === undefined ? documentId : `${documentId} · ${role}` }),
      }
    },
  },
  "link/removed": {
    describe: (payload, t) => {
      const documentId = stringOf(payload["documentId"])
      const role = stringOf(payload["role"])
      return {
        summary: t("activityUnlinkedDocument"),
        iconKey: "link",
        tone: "muted",
        ...(documentId === undefined ? {} : { detail: role === undefined ? documentId : `${documentId} · ${role}` }),
      }
    },
  },
  "issue/status": {
    describe: (payload, t) => statusDescription(t("activityChangedStatus"), statusPair(payload), t),
  },
  "issue/trashed": { describe: (_payload, t) => ({ summary: t("activityTrashedIssue"), iconKey: "trash", tone: "muted" }) },
  "issue/restored": { describe: (_payload, t) => ({ summary: t("activityRestoredIssue"), iconKey: "restore", tone: "success" }) },
  "issue/external-conflict": {
    describe: (_payload, t) => ({ summary: t("activityExternalConflict"), iconKey: "conflict", tone: "warning" }),
  },
  "project/created": {
    describe: (payload, t) => {
      const title = stringOf(payload["title"])
      const key = stringOf(payload["key"])
      return {
        summary: t("projectActivityEvent_project_created"),
        iconKey: "created",
        tone: "neutral",
        ...(title === undefined
          ? {}
          : { changes: [{ label: t("field_title"), to: title, kind: "plain" as const }] }),
        ...(key === undefined ? {} : { detail: key }),
      }
    },
  },
  "project/changed": {
    describe: (payload, t) => {
      const changes = projectChangesOf(payload, t)
      return {
        summary: t("projectActivityEvent_project_changed"),
        iconKey: "pencil",
        tone: "neutral",
        ...(changes.length === 0 ? {} : { changes: changes.slice(0, 4) }),
        ...(payload["autoStart"] === true ? { detail: t("projectAutoStart") } : {}),
      }
    },
  },
  "project/archived": { describe: (_payload, t) => ({ summary: t("projectActivityEvent_project_archived"), iconKey: "pencil", tone: "warning" }) },
  "project/unarchived": { describe: (_payload, t) => ({ summary: t("projectActivityEvent_project_unarchived"), iconKey: "restore", tone: "success" }) },
  "project/trashed": { describe: (_payload, t) => ({ summary: t("projectActivityEvent_project_trashed"), iconKey: "trash", tone: "muted" }) },
  "project/restored": { describe: (_payload, t) => ({ summary: t("projectActivityEvent_project_restored"), iconKey: "restore", tone: "success" }) },
  "project/purged": { describe: (_payload, t) => ({ summary: t("projectActivityEvent_project_purged"), iconKey: "trash", tone: "danger" }) },
  // Bot timeline projection rows written by Bots (task-projection): a DSH todo
  // step batch snapshot and a worker terminal report. Summaries stay bounded to
  // the stored payload and never invent a transcript.
  "bots/step": {
    describe: (payload, t) => {
      const content = stringOf(payload["content"])
      const status = stringOf(payload["status"]) ?? "pending"
      const progress = recordOf(payload["progress"])
      const done = typeof progress["done"] === "number" ? progress["done"] : undefined
      const total = typeof progress["total"] === "number" ? progress["total"] : undefined
      const tone: ActivityTone = status === "done"
        ? "success"
        : status === "blocked"
          ? "warning"
          : status === "active"
            ? "business"
            : "neutral"
      const statusKey = `activityBotStep_${status}`
      const localizedStatus = t(statusKey)
      const changes: ActivityChangeView[] = [{
        label: t("activityFieldStep"),
        to: localizedStatus === statusKey ? status : localizedStatus,
        kind: "plain",
      }]
      if (done !== undefined && total !== undefined) {
        changes.push({ label: t("activityFieldProgress"), to: `${String(done)}/${String(total)}`, kind: "plain" })
      }
      return {
        summary: t("activityBotStep"),
        iconKey: "generic",
        tone,
        changes,
        ...(content === undefined ? {} : { detail: content }),
      }
    },
  },
  "bots/report": {
    describe: (payload, t) => {
      const summaryText = stringOf(payload["summary"])
      const status = stringOf(payload["status"]) ?? "succeeded"
      const tone: ActivityTone = status === "succeeded" ? "success" : status === "failed" ? "danger" : "muted"
      const iconKey: ActivityIconKey = status === "succeeded" ? "created" : status === "failed" ? "conflict" : "generic"
      const statusKey = `activityBotReport_${status}`
      const localizedStatus = t(statusKey)
      return {
        summary: t("activityBotReport"),
        iconKey,
        tone,
        changes: [{
          label: t("activityFieldReport"),
          to: localizedStatus === statusKey ? status : localizedStatus,
          kind: "plain",
        }],
        ...(summaryText === undefined ? {} : { detail: summaryText }),
      }
    },
  },
}

/** Describe one normalized event item, including a localized fallback for unknown event types. */
export function describeActivityEvent(item: IssueActivityItemDto, t: Translate): ActivityDescription {
  const descriptor = ACTIVITY_EVENT_DESCRIPTORS[item.eventType]
  if (descriptor === undefined) return { summary: t("activityUnknown"), iconKey: "generic", tone: "neutral" }
  return descriptor.describe(parseActivityPayload(item), t)
}

/** Actor presentation; never guesses a person's name from an opaque id. */
export function activityActorOf(
  item: Pick<IssueActivityItemDto, "actorId"> & { readonly actorName?: string },
  t: Translate,
): { label: string; agent: boolean; system: boolean } {
  if (item.actorName !== undefined && item.actorName.trim() !== "") {
    return { label: item.actorName, agent: false, system: false }
  }
  if (item.actorId === "owner") return { label: t("activityActorOwner"), agent: false, system: false }
  if (item.actorId.startsWith("dsh:")) return { label: t("activityActorAgent"), agent: true, system: false }
  if (item.actorId === "sync" || item.actorId === "system") return { label: t("activityActorSystem"), agent: false, system: true }
  return { label: item.actorId, agent: false, system: false }
}

/** Local display for an activity timestamp (YYYY-MM-DD HH:mm). */
export function formatActivityTime(at: number): string {
  if (!Number.isFinite(at)) return "—"
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return "—"
  const pad = (value: number): string => String(value).padStart(2, "0")
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * Relative age of an activity timestamp ("5 分钟前", "3 小时前", …). Uses the
 * same buckets and dictionary keys as list cells; future timestamps clamp to
 * "just now". The absolute UTC time stays in the element's `title`.
 * @param at - epoch milliseconds of the activity item.
 * @param now - current epoch milliseconds.
 * @param t - dictionary lookup.
 * @returns localized relative time, or an em dash for invalid timestamps.
 */
export function formatActivityRelativeTime(at: number, now: number, t: Translate): string {
  if (!Number.isFinite(at)) return "—"
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return t("time_now")
  if (minutes < 60) return `${String(minutes)}${t("time_minutes")}`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${String(hours)}${t("time_hours")}`
  const days = Math.floor(hours / 24)
  if (days < 31) return `${String(days)}${t("time_days")}`
  const months = Math.floor(days / 30)
  if (months < 12) return `${String(months)}${t("time_months")}`
  return `${String(Math.floor(months / 12))}${t("time_years")}`
}
