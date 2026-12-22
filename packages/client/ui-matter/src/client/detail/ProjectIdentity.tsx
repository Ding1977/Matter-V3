/**
 * Project identity controls shared by the detail header: the icon/color
 * picker, inline summary editor and the project settings popover. All writes
 * patch the project under its current revision; identity is not a property
 * row.
 *
 * @module @matter/ui-matter/client/detail/ProjectIdentity
 */

import { useState, type FormEvent, type ReactNode } from "react"
import { Box } from "lucide-react"
import { LABEL_COLORS, type LabelColor } from "@matter/vocab"
import type { MatterIssueSource, ProjectDto } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { LABEL_COLOR_HEX, LABEL_COLOR_NAME_KEYS } from "../domain/labels.ts"
import { Popover } from "../views/Popover.tsx"
import { IconCatalogPicker } from "../components/IconCatalogPicker.tsx"
import { renderPropertyIcon } from "../components/PropertyIcon.tsx"
import css from "./project-identity.module.css"

/** Human-readable failure message. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Patch target shape accepted by the project update port. */
type ProjectPatch = Parameters<NonNullable<MatterIssueSource["updateProject"]>>[0]["patch"]

/** Props of the identity controls. */
export interface ProjectIdentityProps {
  readonly source: MatterIssueSource
  readonly project: ProjectDto
  readonly t: Translate
  readonly archived: boolean
  readonly onProjectChange: (project: ProjectDto, saved: boolean) => void
}

/** Shared writer for one project patch under the current revision. */
function useProjectPatch(props: ProjectIdentityProps): {
  readonly busy: boolean
  readonly error: string | null
  readonly canEdit: boolean
  readonly setError: (message: string | null) => void
  readonly save: (patch: ProjectPatch) => Promise<void>
} {
  const { source, project, t, archived, onProjectChange } = props
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const updateProject = source.updateProject
  const canEdit = !archived && updateProject !== undefined
  const save = async (patch: ProjectPatch): Promise<void> => {
    if (busy || updateProject === undefined) return
    setBusy(true)
    setError(null)
    try {
      const updated = await updateProject.call(source, { projectId: project.id, baseRev: project.rev, patch })
      onProjectChange(updated, true)
    } catch (caught: unknown) {
      setError(`${t("editorSaveFailed")}: ${messageOf(caught)}`)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, canEdit, setError, save }
}

/**
 * Project icon tile with an icon and color picker popover.
 * @param props - source, project, dictionary, archive state and update callback.
 * @returns the tile button or read-only tile.
 */
export function ProjectIconPicker(props: ProjectIdentityProps): ReactNode {
  const { project, t, archived } = props
  const { busy, error, canEdit, save } = useProjectPatch(props)
  const [open, setOpen] = useState(false)
  const colorHex = project.color === undefined
    ? undefined
    : LABEL_COLOR_HEX[project.color as LabelColor]
  const tileStyle = colorHex === undefined
    ? undefined
    : { background: colorHex, color: "#ffffff" }
  const rendered = project.icon === undefined || project.icon === ""
    ? null
    : renderPropertyIcon(project.icon, 16)
  const catalogCurrent = rendered === null ? undefined : project.icon
  const glyph = project.icon === undefined || project.icon === ""
    ? <Box size={16} strokeWidth={1.75} aria-hidden="true" />
    : (
      <span className={css.iconEmoji} data-project-header-icon={project.icon} aria-hidden="true">
        {rendered === null ? project.icon : rendered}
      </span>
    )
  const tile = (
    <span className={css.iconGlyph} data-project-header-color={project.color}>
      {glyph}
    </span>
  )
  if (!canEdit) {
    return (
      <span className={css.iconWrap}>
        <span className={css.iconTile} style={tileStyle} aria-hidden="true">{tile}</span>
      </span>
    )
  }
  return (
    <span className={css.iconWrap}>
      <Popover
        open={open}
        onOpenChange={(next) => { if (!busy) setOpen(next) }}
        label={t("projectIcon")}
        width={312}
        align="start"
        panelAttrs={{ "data-project-icon-picker": "" }}
        trigger={(toggle) => (
          <button
            type="button"
            className={css.iconTile}
            style={tileStyle}
            aria-label={t("editField", { field: t("projectIcon") })}
            aria-haspopup="dialog"
            aria-expanded={open}
            disabled={busy || archived}
            onClick={toggle}
          >
            {tile}
          </button>
        )}
      >
        <IconCatalogPicker
          current={catalogCurrent}
          title={t("projectIcon")}
          removeLabel={t("projectIconReset")}
          canRemove={project.icon !== undefined && project.icon !== ""}
          disabled={busy}
          t={t}
          onSelect={(icon) => { void save({ icon }) }}
          onRemove={() => { void save({ icon: null }) }}
          footer={(
            <div className={css.colorSection}>
              <span className={css.pickerLabel}>{t("projectColor")}</span>
              <div className={css.colorGrid} role="group" aria-label={t("projectColor")}>
                {LABEL_COLORS.map((color) => {
                  const selected = project.color === color
                  const label = t(LABEL_COLOR_NAME_KEYS[color])
                  return (
                    <button
                      key={color}
                      type="button"
                      className={css.colorSwatch}
                      style={{ background: LABEL_COLOR_HEX[color] }}
                      aria-label={label}
                      title={label}
                      aria-pressed={selected}
                      disabled={busy}
                      onClick={() => { void save({ color }) }}
                    />
                  )
                })}
              </div>
              {project.color === undefined
                ? null
                : (
                  <button
                    type="button"
                    className={css.resetColor}
                    disabled={busy}
                    onClick={() => { void save({ color: null }) }}
                  >
                    {t("projectColorNone")}
                  </button>
                )}
            </div>
          )}
        />
        {error === null
          ? null
          : <span className={css.pickerError} role="alert">{error}</span>}
      </Popover>
    </span>
  )
}

/**
 * Inline editable project summary shown beside the header metadata.
 * @param props - source, project, dictionary, archive state and update callback.
 * @returns the summary control or read-only summary text.
 */
export function ProjectSummaryInline(props: ProjectIdentityProps): ReactNode {
  const { project, t } = props
  const { busy, error, canEdit, save } = useProjectPatch(props)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(project.summary ?? "")
  const summary = project.summary ?? ""

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (busy) return
    const next = draft.trim()
    if (next === summary) {
      setEditing(false)
      return
    }
    void save({ summary: next === "" ? null : next }).then(() => { setEditing(false) })
  }

  if (editing) {
    return (
      <span className={css.summaryWrap}>
        <form className={css.summaryForm} onSubmit={submit}>
          <input
            className={css.summaryInput}
            value={draft}
            autoFocus
            disabled={busy}
            aria-label={t("projectSummary")}
            placeholder={t("projectSummaryPlaceholder")}
            onChange={(event) => { setDraft(event.currentTarget.value) }}
            onKeyDown={(event) => {
              if (event.key !== "Escape") return
              event.preventDefault()
              setDraft(summary)
              setEditing(false)
            }}
          />
        </form>
        {error === null ? null : <span className={css.summaryError} role="alert">{error}</span>}
      </span>
    )
  }

  if (summary === "") {
    if (!canEdit) return null
    return (
      <span className={css.summaryWrap}>
        <button
          type="button"
          className={css.summaryEmpty}
          aria-label={t("projectSummaryAdd")}
          disabled={busy}
          onClick={() => {
            setDraft("")
            setEditing(true)
          }}
        >
          {t("projectSummaryAdd")}
        </button>
      </span>
    )
  }

  if (!canEdit) {
    return (
      <span className={css.summaryWrap}>
        <span className={css.summaryText} data-project-header-summary>{summary}</span>
      </span>
    )
  }

  return (
    <span className={css.summaryWrap}>
      <button
        type="button"
        className={css.summaryButton}
        data-project-header-summary
        aria-label={t("editField", { field: t("projectSummary") })}
        title={summary}
        disabled={busy}
        onClick={() => {
          setDraft(summary)
          setEditing(true)
        }}
      >
        {summary}
      </button>
      {error === null ? null : <span className={css.summaryError} role="alert">{error}</span>}
    </span>
  )
}
