/**
 * Project properties detail block. It uses the same capsule language and
 * local Popover/native property pickers as the issue properties block, backed
 * by `updateProject` and `setProjectMembers` under the project's current `rev`.
 * Title editing stays in the shared inline detail title.
 *
 * @module @matter/ui-matter/client/detail/ProjectPropertiesBlock
 */

import type { ReactNode } from "react"
import { ISSUE_PRIORITIES, PROJECT_DATE_RESOLUTIONS, PROJECT_STATUSES } from "@matter/vocab"
import type { MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailFields, type TemplateField } from "../templates/detail-template.tsx"
import { ChoiceField, TagCapsules, TextFieldProps, splitList } from "./IssuePropertiesBlock.tsx"
import {
  PersonCapsule,
  PriorityCapsuleIcon,
  PropertyCapsule,
  PropertyChipList,
  type CapsuleTone,
} from "./PropertyCapsule.tsx"

/** Props of the project properties block. */
export interface ProjectPropertiesBlockProps {
  /** Read/write source carrying the project ports. */
  readonly source: MatterIssueSource
  /** Current project DTO. */
  readonly project: ProjectDto
  /** Dictionary lookup. */
  readonly t: Translate
  /** Archived projects render read-only values without picker triggers. */
  readonly archived: boolean
  /**
   * Propagate a fresh project row. `saved` is true only for a successful
   * user edit, false for reloads or a committed partial save.
   */
  readonly onProjectChange: (project: ProjectDto, saved: boolean) => void
}

/** Capsule tone for a project workflow status. */
function projectStatusTone(status: string): CapsuleTone {
  switch (status) {
    case "active": return "info"
    case "paused": return "warning"
    case "completed": return "success"
    case "canceled": return "danger"
    default: return "neutral"
  }
}

/** Capsule tone for derived project health. */
function healthTone(health: string): CapsuleTone {
  switch (health) {
    case "on-track": return "success"
    case "at-risk": return "warning"
    case "off-track": return "danger"
    default: return "neutral"
  }
}

/**
 * Render project properties as editable value capsules through the shared
 * detail fields layout.
 * @param props - source, project, dictionary, archive state and change callback.
 * @returns property rows.
 */
export function ProjectPropertiesBlock(props: ProjectPropertiesBlockProps): ReactNode {
  const { source, project, t, archived, onProjectChange } = props
  const updateProject = source.updateProject
  const setProjectMembers = source.setProjectMembers
  const canPatch = !archived && updateProject !== undefined
  const canEditMembers = !archived && setProjectMembers !== undefined

  const reload = async (): Promise<void> => {
    const listProjects = source.listProjects
    if (listProjects === undefined) throw new Error(t("projectNoPort"))
    const found = (await listProjects.call(source, { includeArchived: true })).find(entry => entry.id === project.id)
    if (found === undefined) throw new Error(t("projectNotFound"))
    onProjectChange(found, false)
  }

  const patchProject = async (patch: Parameters<NonNullable<MatterIssueSource["updateProject"]>>[0]["patch"]): Promise<void> => {
    if (updateProject === undefined) throw new Error(t("projectNoPort"))
    const updated = await updateProject.call(source, { projectId: project.id, baseRev: project.rev, patch })
    onProjectChange(updated, true)
  }

  const saveLead = async (value: string): Promise<void> => {
    if (updateProject === undefined) throw new Error(t("projectNoPort"))
    const lead = value.trim()
    let updated = await updateProject.call(source, {
      projectId: project.id,
      baseRev: project.rev,
      patch: { leadId: lead === "" ? null : lead },
    })
    if (lead !== "" && setProjectMembers !== undefined) {
      const members = updated.memberIds ?? project.memberIds ?? []
      if (!members.includes(lead)) {
        try {
          updated = await setProjectMembers.call(source, {
            projectId: updated.id,
            baseRev: updated.rev,
            memberIds: [...members, lead],
          })
        } catch (error: unknown) {
          // Lead already committed; sync the parent to its new revision before reporting the roster failure.
          onProjectChange(updated, false)
          throw error
        }
      }
    }
    onProjectChange(updated, true)
  }

  const saveMembers = async (value: string): Promise<void> => {
    if (setProjectMembers === undefined) throw new Error(t("projectNoPort"))
    const members = splitList(value)
    const lead = project.leadId
    if (lead !== undefined && lead !== "" && !members.includes(lead)) members.push(lead)
    const updated = await setProjectMembers.call(source, {
      projectId: project.id,
      baseRev: project.rev,
      memberIds: members,
    })
    onProjectChange(updated, true)
  }

  const labels = project.labels ?? []
  const members = project.memberIds ?? []
  const priorityValue = project.priority === undefined || project.priority === "none"
    ? <PropertyCapsule label={t("noValue")} empty />
    : <PropertyCapsule label={t(`priority_${project.priority}`)} icon={<PriorityCapsuleIcon priority={project.priority} />} />
  const statusValue = (
    <PropertyCapsule
      label={t(`projectStatus_${project.status}`)}
      tone={projectStatusTone(project.status)}
    />
  )
  const leadValue = project.leadId === undefined || project.leadId === ""
    ? <PropertyCapsule label={t("unassigned")} empty />
    : <PersonCapsule label={project.leadId} />
  const labelsValue = <TagCapsules tags={labels} t={t} />
  const membersValue = members.length === 0
    ? <PropertyCapsule label={t("unassigned")} empty />
    : <PropertyChipList>{members.map(member => <PersonCapsule key={member} label={member} />)}</PropertyChipList>
  const dateValue = (value: string | undefined): ReactNode => value === undefined
    ? <PropertyCapsule label={t("projectNoDate")} dot={false} empty />
    : <PropertyCapsule label={value} dot={false} />
  const resolutionOptions = PROJECT_DATE_RESOLUTIONS.map(value => ({ value, label: t(`projectResolution_${value}`) }))
  const resolutionValue = (value: string | undefined): ReactNode => (
    <PropertyCapsule label={t(`projectResolution_${value ?? "day"}`)} />
  )

  const fields: TemplateField[] = [
    {
      key: "status", label: t("field_status"),
      value: canPatch
        ? (
          <ChoiceField
            label={t("field_status")}
            trigger={statusValue}
            current={project.status}
            options={PROJECT_STATUSES.map(status => ({ value: status, label: t(`projectStatus_${status}`) }))}
            t={t}
            onReload={reload}
            onSave={(value) => patchProject({ status: value })}
          />
        )
        : statusValue,
    },
    {
      key: "priority", label: t("field_priority"),
      value: canPatch
        ? (
          <ChoiceField
            label={t("field_priority")}
            trigger={priorityValue}
            current={project.priority !== undefined && project.priority !== "none" ? project.priority : "none"}
            options={ISSUE_PRIORITIES.map(priority => ({
              value: priority,
              label: t(`priority_${priority}`),
              icon: <PriorityCapsuleIcon priority={priority} />,
            }))}
            t={t}
            onReload={reload}
            onSave={(value) => patchProject({ priority: value === "none" ? null : value })}
          />
        )
        : priorityValue,
    },
    {
      key: "lead", label: t("projectLead"),
      value: canPatch
        ? (
          <TextFieldProps
            label={t("projectLead")}
            trigger={leadValue}
            initial={project.leadId ?? ""}
            kind="text"
            placeholder={t("projectLeadPlaceholder")}
            t={t}
            onReload={reload}
            onSave={saveLead}
          />
        )
        : leadValue,
    },
    {
      key: "labels", label: t("field_labels"),
      value: canPatch
        ? (
          <TextFieldProps
            label={t("field_labels")}
            trigger={labelsValue}
            initial={labels.join(", ")}
            kind="text"
            placeholder={t("projectLabelsPlaceholder")}
            t={t}
            onReload={reload}
            onSave={(value) => patchProject({ labels: splitList(value) })}
          />
        )
        : labelsValue,
    },
    {
      key: "members", label: t("projectMembers"),
      value: canEditMembers
        ? (
          <TextFieldProps
            label={t("projectMembers")}
            trigger={membersValue}
            initial={members.join(", ")}
            kind="text"
            placeholder={t("projectMembersPlaceholder")}
            t={t}
            onReload={reload}
            onSave={saveMembers}
          />
        )
        : membersValue,
    },
    {
      key: "start", label: t("projectStart"),
      value: canPatch
        ? (
          <TextFieldProps
            label={t("projectStart")}
            trigger={dateValue(project.startDate)}
            initial={project.startDate ?? ""}
            kind="date"
            t={t}
            onReload={reload}
            onSave={(value) => patchProject(value === ""
              ? { startDate: null }
              : { startDate: value, startResolution: project.startResolution ?? "day" })}
          />
        )
        : dateValue(project.startDate),
    },
    ...(project.startDate === undefined
      ? []
      : [{
        key: "startResolution", label: t("projectResolution"),
        value: canPatch
          ? (
            <ChoiceField
              label={t("projectResolution")}
              trigger={resolutionValue(project.startResolution)}
              current={project.startResolution ?? "day"}
              options={resolutionOptions}
              t={t}
              onReload={reload}
              onSave={(value) => patchProject({ startResolution: value })}
            />
          )
          : resolutionValue(project.startResolution),
      }]),
    {
      key: "target", label: t("projectEnd"),
      value: canPatch
        ? (
          <TextFieldProps
            label={t("projectEnd")}
            trigger={dateValue(project.targetDate)}
            initial={project.targetDate ?? ""}
            kind="date"
            t={t}
            onReload={reload}
            onSave={(value) => patchProject(value === ""
              ? { targetDate: null }
              : { targetDate: value, targetResolution: project.targetResolution ?? "day" })}
          />
        )
        : dateValue(project.targetDate),
    },
    ...(project.targetDate === undefined
      ? []
      : [{
        key: "targetResolution", label: t("projectResolution"),
        value: canPatch
          ? (
            <ChoiceField
              label={t("projectResolution")}
              trigger={resolutionValue(project.targetResolution)}
              current={project.targetResolution ?? "day"}
              options={resolutionOptions}
              t={t}
              onReload={reload}
              onSave={(value) => patchProject({ targetResolution: value })}
            />
          )
          : resolutionValue(project.targetResolution),
      }]),
    {
      key: "health", label: t("projectHealth"),
      value: project.health === undefined
        ? <PropertyCapsule label={t("projectView_unreported")} empty dot={false} />
        : <PropertyCapsule label={t(`health_${project.health}`)} tone={healthTone(project.health)} />,
    },
  ]

  return <DetailFields fields={fields} />
}
