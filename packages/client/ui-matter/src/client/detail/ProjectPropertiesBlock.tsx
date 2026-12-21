/**
 * Project properties detail block. It uses the same capsule language and
 * shared property pickers as the issue properties block, backed
 * by `updateProject` and `setProjectMembers` under the project's current `rev`.
 * Title editing stays in the shared inline detail title.
 *
 * @module @matter/ui-matter/client/detail/ProjectPropertiesBlock
 */

import type { ReactNode } from "react"
import { ISSUE_PRIORITIES, LABEL_COLORS, PROJECT_DATE_RESOLUTIONS, PROJECT_STATUSES, PROJECT_UPDATE_CADENCES } from "@matter/vocab"
import type { MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { DetailFields, type TemplateField } from "../templates/detail-template.tsx"
import {
  ChoiceField, DateFieldProps, LabelsField, TagCapsules, TextFieldProps, splitList,
} from "./IssuePropertiesBlock.tsx"
import { PersonPicker } from "../components/PersonPicker.tsx"
import { LABEL_COLOR_HEX, LABEL_COLOR_NAME_KEYS } from "../domain/labels.ts"
import {
  Capsule,
  CapsuleList,
  PersonCapsule,
  PriorityCapsuleIcon,
  type CapsuleTone,
} from "../components/Capsule.tsx"
import { useLabelCatalog } from "../components/useLabelCatalog.ts"
import { visiblePropertyKeys } from "./layout.ts"
import { PropertyRowMenu } from "./property-menu.tsx"
import { useDetailPropertyLayout } from "./property-layout.tsx"
import type { PropertyFieldKind, PropertyInfo, PropertyOption } from "./property-info.tsx"
import propertyCss from "./property-editor.module.css"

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
  const labelCatalog = useLabelCatalog(props.source)
  const { source, project, t, archived, onProjectChange } = props
  const propertyLayout = useDetailPropertyLayout()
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
    ? <Capsule label={t("noValue")} empty />
    : <Capsule label={t(`priority_${project.priority}`)} icon={<PriorityCapsuleIcon priority={project.priority} />} />
  const statusValue = (
    <Capsule
      label={t(`projectStatus_${project.status}`)}
      tone={projectStatusTone(project.status)}
    />
  )
  const leadValue = project.leadId === undefined || project.leadId === ""
    ? <Capsule label={t("unassigned")} empty />
    : <PersonCapsule label={project.leadId} />
  const labelsValue = <TagCapsules tags={labels} t={t} />
  const membersValue = members.length === 0
    ? <Capsule label={t("unassigned")} empty />
    : <CapsuleList>{members.map(member => <PersonCapsule key={member} label={member} />)}</CapsuleList>
  const dateValue = (value: string | undefined): ReactNode => value === undefined
    ? <Capsule label={t("projectNoDate")} dot={false} empty />
    : <Capsule label={value} dot={false} />
  const resolutionOptions = PROJECT_DATE_RESOLUTIONS.map(value => ({ value, label: t(`projectResolution_${value}`) }))
  const resolutionValue = (value: string | undefined): ReactNode => (
    <Capsule label={t(`projectResolution_${value ?? "day"}`)} />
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
          source.listMembers !== undefined
            ? (
              <PersonPicker
                source={source}
                label={t("projectLead")}
                trigger={leadValue}
                value={project.leadId === undefined || project.leadId === "" ? [] : [project.leadId]}
                t={t}
                onReload={reload}
                onSave={async (ids) => {
                  await saveLead(ids[0] ?? "")
                }}
              />
            )
            : (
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
        )
        : leadValue,
    },
    {
      key: "labels", label: t("field_labels"),
      value: canPatch
        ? (
          <LabelsField
            label={t("field_labels")}
            trigger={labelsValue}
            current={labels}
            source={source}
            customLabels={labelCatalog.labels}
            onCustomLabelsChange={labelCatalog.setLabels}
            t={t}
            onReload={reload}
            onSave={(value) => patchProject({ labels: value })}
          />
        )
        : labelsValue,
    },
    {
      key: "members", label: t("projectMembers"),
      value: canEditMembers
        ? (
          source.listMembers !== undefined
            ? (
              <PersonPicker
                source={source}
                label={t("projectMembers")}
                trigger={membersValue}
                value={members}
                multiple
                t={t}
                onReload={reload}
                onSave={async (ids) => {
                  if (setProjectMembers === undefined) throw new Error(t("projectNoPort"))
                  const next = ids.includes(project.leadId ?? "") || project.leadId === undefined || project.leadId === ""
                    ? ids
                    : [...ids, project.leadId]
                  const updated = await setProjectMembers.call(source, {
                    projectId: project.id,
                    baseRev: project.rev,
                    memberIds: next,
                  })
                  onProjectChange(updated, true)
                }}
              />
            )
            : (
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
        )
        : membersValue,
    },
    {
      key: "summary", label: t("projectSummary"),
      value: canPatch
        ? (
          <TextFieldProps
            label={t("projectSummary")}
            trigger={project.summary === undefined || project.summary === ""
              ? <Capsule label={t("noValue")} empty dot={false} />
              : <Capsule label={project.summary} />}
            initial={project.summary ?? ""}
            kind="text"
            placeholder={t("projectSummaryPlaceholder")}
            t={t}
            onReload={reload}
            onSave={(value) => patchProject({ summary: value.trim() === "" ? null : value })}
          />
        )
        : (project.summary === undefined || project.summary === ""
          ? <Capsule label={t("noValue")} empty dot={false} />
          : <Capsule label={project.summary} />),
    },
    {
      key: "icon", label: t("projectIcon"),
      value: canPatch
        ? (
          <ChoiceField
            label={t("projectIcon")}
            trigger={project.icon === undefined ? <Capsule label={t("noValue")} empty dot={false} /> : <Capsule label={project.icon} />}
            current={project.icon ?? ""}
            options={[
              { value: "", label: t("noValue") },
              ...["🚀", "🎯", "📦", "🧭", "🛠", "🧪", "📚", "🌱", "💡", "📐"].map(icon => ({ value: icon, label: icon })),
              ...(project.icon === undefined || ["🚀", "🎯", "📦", "🧭", "🛠", "🧪", "📚", "🌱", "💡", "📐"].includes(project.icon)
                ? []
                : [{ value: project.icon, label: project.icon }]),
            ]}
            t={t}
            onReload={reload}
            onSave={(value) => patchProject({ icon: value === "" ? null : value })}
          />
        )
        : <Capsule label={project.icon ?? t("noValue")} empty={project.icon === undefined} dot={false} />,
    },
    {
      key: "color", label: t("projectColor"),
      value: canPatch
        ? (
          <ChoiceField
            label={t("projectColor")}
            trigger={project.color === undefined
              ? <Capsule label={t("noValue")} empty dot={false} />
              : <Capsule label={t(LABEL_COLOR_NAME_KEYS[project.color as keyof typeof LABEL_COLOR_NAME_KEYS] ?? "field_color")} dotColor={LABEL_COLOR_HEX[project.color as keyof typeof LABEL_COLOR_HEX]} />}
            current={project.color ?? "gray"}
            options={LABEL_COLORS.map(color => ({
              value: color,
              label: t(LABEL_COLOR_NAME_KEYS[color]),
              icon: <span className={propertyCss.optionDot} style={{ background: LABEL_COLOR_HEX[color] }} aria-hidden="true" />,
            }))}
            t={t}
            onReload={reload}
            onSave={(value) => patchProject({ color: value })}
          />
        )
        : <Capsule label={project.color ?? t("noValue")} empty={project.color === undefined} dot={false} />,
    },
    {
      key: "updateCadence", label: t("projectUpdateCadence"),
      value: canPatch
        ? (
          <ChoiceField
            label={t("projectUpdateCadence")}
            trigger={<Capsule label={t(`projectCadence_${project.updateCadence ?? "off"}`)} />}
            current={project.updateCadence ?? "off"}
            options={PROJECT_UPDATE_CADENCES.map(cadence => ({ value: cadence, label: t(`projectCadence_${cadence}`) }))}
            t={t}
            onReload={reload}
            onSave={(value) => patchProject({ updateCadence: value })}
          />
        )
        : <Capsule label={t(`projectCadence_${project.updateCadence ?? "off"}`)} />,
    },
    {
      key: "start", label: t("projectStart"),
      value: canPatch
        ? (
          <DateFieldProps
            label={t("projectStart")}
            trigger={dateValue(project.startDate)}
            value={project.startDate ?? ""}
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
          <DateFieldProps
            label={t("projectEnd")}
            trigger={dateValue(project.targetDate)}
            value={project.targetDate ?? ""}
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
      value: (
        <>
          {project.health === undefined
            ? <Capsule label={t("projectView_unreported")} empty dot={false} />
            : <Capsule label={t(`health_${project.health}`)} tone={healthTone(project.health)} />}
          {project.healthStale === true
            ? <Capsule label={t("projectHealthStale")} tone="warning" />
            : null}
        </>
      ),
    },
  ]

  const defaultKeys = fields.map((field) => field.key)
  const kindByKey: Readonly<Record<string, PropertyFieldKind>> = {
    status: "status",
    priority: "select",
    lead: "person",
    labels: "multi",
    members: "person",
    summary: "text",
    icon: "select",
    color: "select",
    updateCadence: "select",
    start: "date",
    startResolution: "select",
    target: "date",
    targetResolution: "select",
    health: "status",
  }
  const propertyResolutionOptions: readonly PropertyOption[] = PROJECT_DATE_RESOLUTIONS.map((value) => ({
    id: value,
    label: t(`projectResolution_${value}`),
  }))
  const optionsByKey: Readonly<Record<string, readonly PropertyOption[] | undefined>> = {
    status: PROJECT_STATUSES.map((status) => ({ id: status, label: t(`projectStatus_${status}`) })),
    priority: ISSUE_PRIORITIES.map((priority) => ({
      id: priority,
      label: t(`priority_${priority}`),
      icon: <PriorityCapsuleIcon priority={priority} />,
    })),
    updateCadence: PROJECT_UPDATE_CADENCES.map((cadence) => ({ id: cadence, label: t(`projectCadence_${cadence}`) })),
    startResolution: propertyResolutionOptions,
    targetResolution: propertyResolutionOptions,
  }
  const infos: readonly PropertyInfo[] = fields.map((field) => {
    const name = typeof field.label === "string" ? field.label : field.key
    const options = optionsByKey[field.key]
    return {
      key: field.key,
      name,
      kind: kindByKey[field.key] ?? "text",
      ...(options === undefined ? {} : { options }),
    }
  })
  const infoByKey = new Map(infos.map((info) => [info.key, info]))
  const fieldByKey = new Map(fields.map((field) => [field.key, field]))
  const visibleFields: TemplateField[] = []
  for (const key of visiblePropertyKeys(defaultKeys, propertyLayout?.properties)) {
    const field = fieldByKey.get(key)
    const info = infoByKey.get(key)
    if (field === undefined || info === undefined) continue
    visibleFields.push({
      ...field,
      label: <PropertyRowMenu info={info} infos={infos} t={t} />,
      rowMenu: true,
    })
  }
  if (fields.length > 0 && visibleFields.length === 0) {
    return (
      <div className={propertyCss.allHidden} data-property-all-hidden="">
        <span>{t("propertyAllHidden")}</span>
        <button type="button" className={propertyCss.resetLayoutBtn} onClick={() => { propertyLayout?.reset() }}>
          {t("propertyResetLayout")}
        </button>
      </div>
    )
  }
  return <DetailFields fields={visibleFields} />
}
