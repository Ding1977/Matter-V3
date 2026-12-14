/**
 * Work-item create, metadata-edit and Markdown-edit dialogs.
 *
 * Each dialog keeps its own draft while the Host request is running. Failed
 * writes stay on screen with the draft intact; a revision conflict refreshes
 * only the baseline revision so the user can decide when to submit again.
 *
 * @module @matter/ui-matter/client/views/IssueForms
 */

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react"
import { ISSUE_PRIORITIES, ISSUE_TYPES } from "@matter/vocab"
import type {
  IssueDetailDto,
  IssueDto,
  MatterIssueCreateInput,
  MatterIssueFieldsInput,
  MatterIssueSource,
  MatterNamedRef,
} from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { priorityLabelKey, typeLabelKey } from "../domain/index.ts"
import css from "./issue-forms.module.css"

/** Machine-readable failure as the page sees it. */
export interface IssueFailure {
  readonly code: string
  readonly message: string
}

/** Normalize an unknown rejection without parsing its message for routing. */
export function issueFailureOf(error: unknown): IssueFailure {
  if (typeof error === "object" && error !== null) {
    const code = Reflect.get(error, "code")
    const message = Reflect.get(error, "message")
    if (typeof code === "string") {
      return { code, message: typeof message === "string" ? message : code }
    }
  }
  return { code: "client/transport", message: error instanceof Error ? error.message : String(error) }
}

/** Split comma/newline separated labels and remove blank/duplicate values. */
function tokensOf(raw: string): string[] {
  return [...new Set(raw.split(/[,\n]/).map((value) => value.trim()).filter((value) => value !== ""))]
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

/** Stable idempotency key for one create-form session. */
export function newIssueRequestId(): string {
  const randomUUID = globalThis.crypto?.randomUUID
  if (typeof randomUUID === "function") return randomUUID.call(globalThis.crypto)
  return `issue-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

/** Minimal modal frame shared by the three forms. */
export function IssueDialog(props: {
  readonly title: string
  readonly t: Translate
  readonly busy: boolean
  readonly onClose: () => void
  readonly children: ReactNode
  readonly footer?: ReactNode
}): ReactNode {
  const { title, t, busy, onClose, children, footer } = props
  const titleId = useId()
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault()
        onClose()
      }
    }
    document.addEventListener("keydown", onKey)
    return () => { document.removeEventListener("keydown", onKey) }
  }, [busy, onClose])
  return (
    <div
      className={css.overlay}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose()
      }}
    >
      <div className={css.dialog} role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header className={css.head}>
          <H2 id={titleId} text={title} />
          <button type="button" className={css.close} aria-label={t("close")} disabled={busy} onClick={onClose}>×</button>
        </header>
        <div className={css.body}>{children}</div>
        {footer === undefined ? null : <footer className={css.footer}>{footer}</footer>}
      </div>
    </div>
  )
}

/** Local heading wrapper keeps the dialog header markup in one place. */
function H2(props: { readonly id: string; readonly text: string }): ReactNode {
  return <h2 id={props.id} className={css.title}>{props.text}</h2>
}

/** One labelled control. */
function Field(props: {
  readonly label: string
  readonly wide?: boolean
  readonly children: ReactNode
  readonly error?: string
}): ReactNode {
  return (
    <label className={props.wide === true ? `${css.field} ${css.fieldWide}` : css.field}>
      <span className={css.label}>{props.label}</span>
      {props.children}
      {props.error === undefined ? null : <span className={css.fieldError}>{props.error}</span>}
    </label>
  )
}

/** Project choices including a current id that is not in the loaded reference list. */
function projectChoices(projects: readonly MatterNamedRef[], current: string): readonly MatterNamedRef[] {
  if (current === "none" || projects.some((project) => project.id === current)) return projects
  return [...projects, { id: current, title: current }]
}

/** Props for the create dialog. */
export interface IssueCreateDialogProps {
  readonly source: MatterIssueSource
  readonly projects: readonly MatterNamedRef[]
  readonly t: Translate
  readonly requestId: string
  readonly onClose: () => void
  readonly onCreated: (issue: IssueDto) => void
}

/**
 * Create one work item. The caller supplies a request id that stays stable for
 * every retry of this form session.
 */
export function IssueCreateDialog(props: IssueCreateDialogProps): ReactNode {
  const { source, projects, t, requestId, onClose, onCreated } = props
  const [title, setTitle] = useState("")
  const [issueType, setIssueType] = useState("task")
  const [priority, setPriority] = useState("none")
  const [projectId, setProjectId] = useState("none")
  const [dueDate, setDueDate] = useState("")
  const [milestone, setMilestone] = useState("")
  const [kind, setKind] = useState("")
  const [areas, setAreas] = useState("")
  const [labels, setLabels] = useState("")
  const [md, setMd] = useState("")
  const [busy, setBusy] = useState(false)
  const [titleError, setTitleError] = useState<string | undefined>(undefined)
  const [failure, setFailure] = useState<IssueFailure | undefined>(undefined)
  const titleRef = useRef<HTMLInputElement>(null)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy) return
    const normalizedTitle = title.trim()
    if (normalizedTitle === "") {
      setTitleError(t("titleRequired"))
      titleRef.current?.focus()
      return
    }
    setTitleError(undefined)
    setFailure(undefined)
    const createIssue = source.create
    if (createIssue === undefined) {
      setFailure({ code: "client/read-only", message: t("sampleReadOnly") })
      return
    }
    const parsedAreas = tokensOf(areas)
    const parsedLabels = tokensOf(labels)
    const request: MatterIssueCreateInput = {
      requestId,
      title: normalizedTitle,
      issueType,
      ...(priority === "none" ? {} : { priority }),
      ...(projectId === "none" ? {} : { projectId }),
      ...(dueDate === "" ? {} : { dueDate }),
      ...(milestone.trim() === "" ? {} : { milestone: milestone.trim() }),
      ...(kind.trim() === "" ? {} : { kind: kind.trim() }),
      ...(parsedAreas.length === 0 ? {} : { areas: parsedAreas }),
      ...(parsedLabels.length === 0 ? {} : { labels: parsedLabels }),
      ...(md.trim() === "" ? {} : { md }),
    }
    setBusy(true)
    try {
      const created = await createIssue(request)
      setBusy(false)
      onCreated(created)
    } catch (error) {
      setBusy(false)
      setFailure(issueFailureOf(error))
    }
  }

  return (
    <form className={css.form} onSubmit={(event) => { void submit(event) }} noValidate>
      <IssueDialog
        title={t("createIssue")}
        t={t}
        busy={busy}
        onClose={onClose}
        footer={(
          <>
            <button type="button" className={`${css.button} ${css.secondary}`} disabled={busy} onClick={onClose}>
              {t("cancel")}
            </button>
            <button type="submit" className={`${css.button} ${css.primary}`} disabled={busy}>
              {busy ? t("saving") : t("save")}
            </button>
          </>
        )}
      >
        {failure === undefined
          ? null
          : (
            <div className={`${css.banner} ${css.error}`} role="alert">
              <strong>{t("createFailed")}</strong>
              <span>{failure.message}</span>
            </div>
          )}
        <Field label={t("field_title")} wide error={titleError}>
          <input
            ref={titleRef}
            className={titleError === undefined ? css.input : `${css.input} ${css.invalid}`}
            value={title}
            required
            autoFocus
            aria-invalid={titleError === undefined ? "false" : "true"}
            aria-label={t("field_title")}
            onChange={(event) => { setTitle(event.target.value); setTitleError(undefined) }}
          />
        </Field>
        <div className={css.grid}>
          <Field label={t("field_type")}>
            <select className={css.select} aria-label={t("field_type")} value={issueType}
              onChange={(event) => { setIssueType(event.target.value) }}>
              {ISSUE_TYPES.map((type) => (
                <option key={type} value={type}>{t(typeLabelKey(type))}</option>
              ))}
            </select>
          </Field>
          <Field label={t("field_priority")}>
            <select className={css.select} aria-label={t("field_priority")} value={priority}
              onChange={(event) => { setPriority(event.target.value) }}>
              {ISSUE_PRIORITIES.map((value) => (
                <option key={value} value={value}>{t(priorityLabelKey(value))}</option>
              ))}
            </select>
          </Field>
          <Field label={t("field_project")}>
            <select className={css.select} aria-label={t("field_project")} value={projectId}
              onChange={(event) => { setProjectId(event.target.value) }}>
              <option value="none">{t("noOption")}</option>
              {projectChoices(projects, projectId).map((project) => (
                <option key={project.id} value={project.id}>{project.title}</option>
              ))}
            </select>
          </Field>
          <Field label={t("field_due")}>
            <input className={css.input} type="date" aria-label={t("field_due")} value={dueDate}
              onChange={(event) => { setDueDate(event.target.value) }} />
          </Field>
          <Field label={t("field_milestone")}>
            <input className={css.input} aria-label={t("field_milestone")} value={milestone}
              onChange={(event) => { setMilestone(event.target.value) }} />
          </Field>
          <Field label={t("field_kind")}>
            <input className={css.input} aria-label={t("field_kind")} value={kind}
              onChange={(event) => { setKind(event.target.value) }} />
          </Field>
          <Field label={t("field_areas")}>
            <input className={css.input} aria-label={t("field_areas")} value={areas}
              placeholder={t("listHint")} onChange={(event) => { setAreas(event.target.value) }} />
          </Field>
          <Field label={t("field_labels")}>
            <input className={css.input} aria-label={t("field_labels")} value={labels}
              placeholder={t("listHint")} onChange={(event) => { setLabels(event.target.value) }} />
          </Field>
        </div>
        <Field label={t("field_markdown")} wide>
          <textarea className={`${css.textarea} ${css.md}`} aria-label={t("field_markdown")} value={md}
            placeholder={t("markdownHint")} onChange={(event) => { setMd(event.target.value) }} />
        </Field>
      </IssueDialog>
    </form>
  )
}

/** Editable metadata draft. Arrays are kept as comma-separated text. */
interface FieldDraft {
  readonly title: string
  readonly priority: string
  readonly projectId: string
  readonly dueDate: string
  readonly milestone: string
  readonly kind: string
  readonly areas: string
  readonly labels: string
}

function fieldDraftOf(issue: IssueDto): FieldDraft {
  return {
    title: issue.title,
    priority: issue.priority ?? "none",
    projectId: issue.projectId ?? "none",
    dueDate: issue.dueDate ?? "",
    milestone: issue.milestone ?? "",
    kind: issue.kind ?? "",
    areas: issue.areas.join(", "),
    labels: issue.labels.join(", "),
  }
}

function fieldPatchOf(issue: IssueDto, draft: FieldDraft): NonNullable<MatterIssueFieldsInput["patch"]> {
  const patch: {
    title?: string
    priority?: string | null
    projectId?: string | null
    dueDate?: string | null
    milestone?: string | null
    kind?: string | null
    areas?: readonly string[]
    labels?: readonly string[]
  } = {}
  const title = draft.title.trim()
  if (title !== issue.title) patch.title = title
  const priority = draft.priority === "none" ? null : draft.priority
  if (priority !== (issue.priority ?? null)) patch.priority = priority
  const projectId = draft.projectId === "none" ? null : draft.projectId
  if (projectId !== (issue.projectId ?? null)) patch.projectId = projectId
  const dueDate = draft.dueDate === "" ? null : draft.dueDate
  if (dueDate !== (issue.dueDate ?? null)) patch.dueDate = dueDate
  const milestone = draft.milestone.trim() === "" ? null : draft.milestone.trim()
  if (milestone !== (issue.milestone ?? null)) patch.milestone = milestone
  const kind = draft.kind.trim() === "" ? null : draft.kind.trim()
  if (kind !== (issue.kind ?? null)) patch.kind = kind
  const areas = tokensOf(draft.areas)
  if (!sameList(areas, issue.areas)) patch.areas = areas
  const labels = tokensOf(draft.labels)
  if (!sameList(labels, issue.labels)) patch.labels = labels
  return patch
}

/** Props for the metadata editor. */
export interface IssueFieldEditorProps {
  readonly source: MatterIssueSource
  readonly issue: IssueDto
  readonly projects: readonly MatterNamedRef[]
  readonly t: Translate
  readonly onClose: () => void
  readonly onSaved: (issue: IssueDto) => void
  readonly onLatest?: (detail: IssueDetailDto) => void
}

/** Edit one work item's metadata under its field revision. */
export function IssueFieldEditor(props: IssueFieldEditorProps): ReactNode {
  const { source, issue, projects, t, onClose, onSaved, onLatest } = props
  const [original] = useState<IssueDto>(issue)
  const [draft, setDraft] = useState<FieldDraft>(() => fieldDraftOf(issue))
  const [baseRev, setBaseRev] = useState(issue.rev)
  const [busy, setBusy] = useState(false)
  const [titleError, setTitleError] = useState<string | undefined>(undefined)
  const [failure, setFailure] = useState<IssueFailure | undefined>(undefined)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  const titleRef = useRef<HTMLInputElement>(null)

  const update = (patch: Partial<FieldDraft>): void => { setDraft({ ...draft, ...patch }) }

  const reloadLatest = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setFailure(undefined)
    try {
      const latest = await source.get(issue.id, { refresh: true })
      setBaseRev(latest.issue.rev)
      setConflict(false)
      setNotice(t("conflictReloaded"))
      onLatest?.(latest)
    } catch (error) {
      setFailure(issueFailureOf(error))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy) return
    if (draft.title.trim() === "") {
      setTitleError(t("titleRequired"))
      titleRef.current?.focus()
      return
    }
    setTitleError(undefined)
    setFailure(undefined)
    setNotice(undefined)
    const patch = fieldPatchOf(original, draft)
    if (Object.keys(patch).length === 0) {
      setFailure({ code: "client/no-changes", message: t("noChanges") })
      return
    }
    const updateFields = source.updateFields
    if (updateFields === undefined) {
      setFailure({ code: "client/read-only", message: t("sampleReadOnly") })
      return
    }
    setBusy(true)
    try {
      const updated = await updateFields({ issueId: issue.id, baseRev, patch })
      setBusy(false)
      onSaved(updated)
    } catch (error) {
      setBusy(false)
      const next = issueFailureOf(error)
      if (next.code === "issue/conflict") {
        setConflict(true)
      } else {
        setFailure(next)
      }
    }
  }

  return (
    <form className={css.form} onSubmit={(event) => { void submit(event) }} noValidate>
      <IssueDialog
        title={t("editFields")}
        t={t}
        busy={busy}
        onClose={onClose}
        footer={(
          <>
            <button type="button" className={`${css.button} ${css.secondary}`} disabled={busy} onClick={onClose}>
              {t("cancel")}
            </button>
            <button type="submit" className={`${css.button} ${css.primary}`} disabled={busy}>
              {busy ? t("saving") : t("save")}
            </button>
          </>
        )}
      >
        {conflict
          ? (
            <div className={`${css.banner} ${css.error}`} role="alert">
              <strong>{t("conflictTitle")}</strong>
              <span>{t("conflictFieldsBody")}</span>
              <button type="button" className={css.linkButton} disabled={busy} onClick={() => { void reloadLatest() }}>
                {t("reloadLatest")}
              </button>
            </div>
          )
          : null}
        {notice === undefined ? null : <div className={css.notice} role="status">{notice}</div>}
        {failure === undefined
          ? null
          : (
            <div className={`${css.banner} ${css.error}`} role="alert">
              <strong>{t("saveFailed")}</strong>
              <span>{failure.message}</span>
            </div>
          )}
        <Field label={t("field_title")} wide error={titleError}>
          <input
            ref={titleRef}
            className={titleError === undefined ? css.input : `${css.input} ${css.invalid}`}
            value={draft.title}
            required
            aria-invalid={titleError === undefined ? "false" : "true"}
            aria-label={t("field_title")}
            onChange={(event) => { update({ title: event.target.value }); setTitleError(undefined) }}
          />
        </Field>
        <div className={css.grid}>
          <div className={css.field}>
            <span className={css.label}>{t("field_type")}</span>
            <span className={css.readonly}>{t(typeLabelKey(issue.issueType))}</span>
          </div>
          <Field label={t("field_priority")}>
            <select className={css.select} aria-label={t("field_priority")} value={draft.priority}
              onChange={(event) => { update({ priority: event.target.value }) }}>
              {ISSUE_PRIORITIES.map((value) => (
                <option key={value} value={value}>{t(priorityLabelKey(value))}</option>
              ))}
            </select>
          </Field>
          <Field label={t("field_project")}>
            <select className={css.select} aria-label={t("field_project")} value={draft.projectId}
              onChange={(event) => { update({ projectId: event.target.value }) }}>
              <option value="none">{t("noOption")}</option>
              {projectChoices(projects, draft.projectId).map((project) => (
                <option key={project.id} value={project.id}>{project.title}</option>
              ))}
            </select>
          </Field>
          <Field label={t("field_due")}>
            <input className={css.input} type="date" aria-label={t("field_due")} value={draft.dueDate}
              onChange={(event) => { update({ dueDate: event.target.value }) }} />
          </Field>
          <Field label={t("field_milestone")}>
            <input className={css.input} aria-label={t("field_milestone")} value={draft.milestone}
              onChange={(event) => { update({ milestone: event.target.value }) }} />
          </Field>
          <Field label={t("field_kind")}>
            <input className={css.input} aria-label={t("field_kind")} value={draft.kind}
              onChange={(event) => { update({ kind: event.target.value }) }} />
          </Field>
          <Field label={t("field_areas")}>
            <input className={css.input} aria-label={t("field_areas")} value={draft.areas}
              placeholder={t("listHint")} onChange={(event) => { update({ areas: event.target.value }) }} />
          </Field>
          <Field label={t("field_labels")}>
            <input className={css.input} aria-label={t("field_labels")} value={draft.labels}
              placeholder={t("listHint")} onChange={(event) => { update({ labels: event.target.value }) }} />
          </Field>
        </div>
      </IssueDialog>
    </form>
  )
}

/** Props for the Markdown editor. */
export interface IssueContentEditorProps {
  readonly source: MatterIssueSource
  readonly issueId: string
  readonly t: Translate
  readonly onClose: () => void
  readonly onSaved: (issue: IssueDto) => void
}

/** Edit canonical Markdown under its content revision. */
export function IssueContentEditor(props: IssueContentEditorProps): ReactNode {
  const { source, issueId, t, onClose, onSaved } = props
  const [status, setStatus] = useState<"loading" | "error" | "ready">("loading")
  const [loadError, setLoadError] = useState<string>("")
  const [epoch, setEpoch] = useState(0)
  const [originalMd, setOriginalMd] = useState("")
  const [draft, setDraft] = useState("")
  const [contentRev, setContentRev] = useState(0)
  const [latest, setLatest] = useState<{ readonly md: string; readonly contentRev: number } | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<IssueFailure | undefined>(undefined)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  useEffect(() => {
    let alive = true
    setStatus("loading")
    const getForEditor = source.getForEditor
    if (getForEditor === undefined) {
      setLoadError(t("editorUnavailable"))
      setStatus("error")
      return () => { alive = false }
    }
    getForEditor(issueId, epoch > 0 ? { refresh: true } : undefined).then((editor) => {
      if (!alive) return
      setOriginalMd(editor.md)
      setDraft(editor.md)
      setContentRev(editor.contentRev)
      setStatus("ready")
    }).catch((error: unknown) => {
      if (!alive) return
      setLoadError(issueFailureOf(error).message)
      setStatus("error")
    })
    return () => { alive = false }
  }, [source, issueId, epoch, t])

  const reloadLatest = async (): Promise<void> => {
    if (busy) return
    const getForEditor = source.getForEditor
    if (getForEditor === undefined) {
      setFailure({ code: "client/read-only", message: t("editorUnavailable") })
      return
    }
    setBusy(true)
    setFailure(undefined)
    try {
      const editor = await getForEditor(issueId, { refresh: true })
      setContentRev(editor.contentRev)
      setLatest({ md: editor.md, contentRev: editor.contentRev })
      setConflict(false)
      setNotice(t("conflictReloaded"))
    } catch (error) {
      setFailure(issueFailureOf(error))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (busy) return
    setFailure(undefined)
    setNotice(undefined)
    if (draft === originalMd) {
      setFailure({ code: "client/no-changes", message: t("noChanges") })
      return
    }
    const updateContent = source.updateContent
    if (updateContent === undefined) {
      setFailure({ code: "client/read-only", message: t("sampleReadOnly") })
      return
    }
    setBusy(true)
    try {
      const updated = await updateContent({ issueId, baseContentRev: contentRev, md: draft })
      setBusy(false)
      onSaved(updated)
    } catch (error) {
      setBusy(false)
      const next = issueFailureOf(error)
      if (next.code === "issue/conflict") {
        setConflict(true)
      } else {
        setFailure(next)
      }
    }
  }

  if (status === "loading") {
    return (
      <IssueDialog title={t("editContent")} t={t} busy onClose={onClose}
        footer={<button type="button" className={`${css.button} ${css.secondary}`} disabled onClick={onClose}>{t("cancel")}</button>}>
        <span className={css.hint}>{t("loading")}</span>
      </IssueDialog>
    )
  }
  if (status === "error") {
    return (
      <IssueDialog title={t("editContent")} t={t} busy={false} onClose={onClose}
        footer={(
          <>
            <button type="button" className={`${css.button} ${css.secondary}`} onClick={onClose}>{t("cancel")}</button>
            <button type="button" className={`${css.button} ${css.primary}`} onClick={() => { setEpoch((value) => value + 1) }}>
              {t("retry")}
            </button>
          </>
        )}>
        <div className={`${css.banner} ${css.error}`} role="alert">
          <strong>{t("loadFailed")}</strong>
          <span>{loadError}</span>
        </div>
      </IssueDialog>
    )
  }

  return (
    <form className={css.form} onSubmit={(event) => { void submit(event) }}>
      <IssueDialog
        title={t("editContent")}
        t={t}
        busy={busy}
        onClose={onClose}
        footer={(
          <>
            <button type="button" className={`${css.button} ${css.secondary}`} disabled={busy} onClick={onClose}>
              {t("cancel")}
            </button>
            <button type="submit" className={`${css.button} ${css.primary}`} disabled={busy || draft === originalMd}>
              {busy ? t("saving") : t("save")}
            </button>
          </>
        )}
      >
        {conflict
          ? (
            <div className={`${css.banner} ${css.error}`} role="alert">
              <strong>{t("conflictTitle")}</strong>
              <span>{t("conflictContentBody")}</span>
              <button type="button" className={css.linkButton} disabled={busy} onClick={() => { void reloadLatest() }}>
                {t("reloadLatest")}
              </button>
            </div>
          )
          : null}
        {notice === undefined ? null : <div className={css.notice} role="status">{notice}</div>}
        {latest === undefined
          ? null
          : (
            <details className={css.banner}>
              <summary>{t("latestVersion")}</summary>
              <pre className={css.latest}>{latest.md}</pre>
              <div className={css.actionsRow}>
                <button type="button" className={css.linkButton} onClick={() => {
                  setDraft(latest.md)
                  setOriginalMd(latest.md)
                }}>
                  {t("useLatest")}
                </button>
              </div>
            </details>
          )}
        {failure === undefined
          ? null
          : (
            <div className={`${css.banner} ${css.error}`} role="alert">
              <strong>{t("saveFailed")}</strong>
              <span>{failure.message}</span>
            </div>
          )}
        <div className={css.field}>
          <label className={css.label} htmlFor="matter-issue-markdown">{t("field_markdown")}</label>
          <textarea
            id="matter-issue-markdown"
            className={`${css.textarea} ${css.md}`}
            value={draft}
            onChange={(event) => { setDraft(event.target.value) }}
            placeholder={t("markdownHint")}
          />
        </div>
      </IssueDialog>
    </form>
  )
}
