/**
 * Full-page team detail: metadata edit (name and visibility), whole-roster
 * replacement (lead/member roles, at least one lead validated before saving)
 * and archive/restore. Read and write controls stay visible but disabled when
 * the caller is not a lead or workspace owner/admin; backend failures keep the
 * draft and show the mapped error.
 *
 * @module @matter/ui-matter/client/views/TeamDetailView
 */

import { useEffect, useState, type ReactNode } from "react"
import type { MemberDto, WhoAmIDto } from "@matter/identity-controller/types"
import type { TeamDto, TeamMemberInputDto } from "@matter/team-controller/types"
import { TEAM_VISIBILITIES } from "@matter/vocab"
import type { MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import {
  rosterDraftOf,
  teamAccess,
  teamErrorMessage,
  teamEditable,
  validateRoster,
} from "../teams-domain.ts"
import { TeamRosterEditor } from "./TeamRosterEditor.tsx"
import css from "./teams.module.css"

/** Props of the team detail view. */
export interface TeamDetailViewProps {
  /** Source carrying the team read/write port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Team id to read. */
  readonly teamId: string
  /** Increment to re-read the team from the source. */
  readonly refreshKey?: number
  /** Called after a successful write with the returned team. */
  readonly onChanged?: (team: TeamDto) => void
}

type TeamDetailLoad =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
    readonly status: "ready"
    readonly team: TeamDto
    readonly members: readonly MemberDto[]
    readonly me: WhoAmIDto | undefined
  }

type Notice = { readonly kind: "error" | "success" | "warn"; readonly text: string }

/**
 * Render one team's full-page detail.
 * @param props - source, dictionary, team id and change callback.
 * @returns the detail element.
 */
export function TeamDetailView(props: TeamDetailViewProps): ReactNode {
  const { source, t, teamId, refreshKey = 0, onChanged } = props
  const [load, setLoad] = useState<TeamDetailLoad>({ status: "loading" })
  const [name, setName] = useState("")
  const [visibility, setVisibility] = useState<string>("workspace")
  const [roster, setRoster] = useState<readonly TeamMemberInputDto[]>([])
  const [notice, setNotice] = useState<Notice | undefined>(undefined)
  const [busy, setBusy] = useState<"meta" | "roster" | "archive" | undefined>(undefined)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let alive = true
    setLoad({ status: "loading" })
    setNotice(undefined)
    const getTeam = source.getTeam
    const listTeams = source.listTeams
    if (getTeam === undefined && listTeams === undefined) {
      setLoad({ status: "error", message: t("teamNoPort") })
      return
    }
    const teamPromise = getTeam !== undefined
      ? getTeam.call(source, teamId)
      : listTeams!.call(source, { includeArchived: true }).then((teams) => {
        const found = teams.find(entry => entry.id === teamId)
        if (found === undefined) return Promise.reject(new Error(t("teamNotFound")))
        return found
      })
    Promise.all([
      teamPromise,
      source.listMembers === undefined ? Promise.resolve([]) : source.listMembers().catch(() => []),
      source.whoami === undefined ? Promise.resolve(undefined) : source.whoami().catch(() => undefined),
    ]).then(([team, members, me]) => {
      if (!alive) return
      setLoad({ status: "ready", team, members, me })
      setName(team.name)
      setVisibility(team.visibility === "private" ? "private" : "workspace")
      setRoster(rosterDraftOf(team))
    }).catch((cause: unknown) => {
      if (!alive) return
      setLoad({ status: "error", message: teamErrorMessage(cause, t) })
    })
    return () => { alive = false }
  }, [source, teamId, reload, refreshKey, t])

  if (load.status === "loading") {
    return (
      <div className={css.detailRoot} role="status" aria-label={t("teamLoading")} data-team-detail-state="loading">
        <p className={css.hint}>{t("teamLoading")}</p>
      </div>
    )
  }
  if (load.status === "error") {
    return (
      <div className={css.detailRoot} role="alert" data-team-detail-state="error">
        <div className={css.card}>
          <h2 className={css.cardTitle}>{t("teamLoadFailed")}</h2>
          <p className={css.hint}>{load.message}</p>
          <div className={css.actionsRow}>
            <button type="button" className={css.btn} onClick={() => { setReload(value => value + 1) }}>{t("retry")}</button>
          </div>
        </div>
      </div>
    )
  }

  const { team, members, me } = load
  const archived = team.archivedAt !== undefined
  const access = teamAccess(me, team)
  const editable = teamEditable(team, me)
  const canUpdateMeta = editable && source.updateTeam !== undefined
  const canSaveRoster = editable && source.setTeamMembers !== undefined
  const archiveMethod = archived ? source.unarchiveTeam : source.archiveTeam
  const archiveReason = !access.canArchive
    ? t("teamArchiveForbidden")
    : archiveMethod === undefined ? t("teamNoPort") : undefined
  const canArchive = archiveReason === undefined
  const rosterIssue = validateRoster(roster, true)
  const disabledAll = busy !== undefined

  const saveMeta = async (): Promise<void> => {
    if (busy !== undefined) return
    const trimmed = name.trim()
    if (trimmed === "") {
      setNotice({ kind: "error", text: t("teamNameRequired") })
      return
    }
    const updateTeam = source.updateTeam
    if (updateTeam === undefined) {
      setNotice({ kind: "error", text: t("teamNoPort") })
      return
    }
    setBusy("meta")
    setNotice(undefined)
    try {
      const updated = await updateTeam.call(source, {
        teamId: team.id,
        patch: {
          name: trimmed,
          visibility: visibility === "private" ? "private" : "workspace",
        },
      })
      setLoad(current => current.status === "ready" ? { ...current, team: updated } : current)
      setName(updated.name)
      setVisibility(updated.visibility === "private" ? "private" : "workspace")
      setNotice({ kind: "success", text: t("teamSavedInfo") })
      onChanged?.(updated)
    } catch (caught: unknown) {
      setNotice({ kind: "error", text: teamErrorMessage(caught, t) })
    } finally {
      setBusy(undefined)
    }
  }

  const saveRoster = async (): Promise<void> => {
    if (busy !== undefined) return
    if (rosterIssue !== null) {
      setNotice({ kind: "error", text: t(rosterIssue) })
      return
    }
    const setTeamMembers = source.setTeamMembers
    if (setTeamMembers === undefined) {
      setNotice({ kind: "error", text: t("teamNoPort") })
      return
    }
    setBusy("roster")
    setNotice(undefined)
    try {
      const updated = await setTeamMembers.call(source, {
        teamId: team.id,
        members: roster.map(member => ({
          memberId: member.memberId,
          role: member.role === "lead" ? "lead" : "member",
        })),
      })
      setLoad(current => current.status === "ready" ? { ...current, team: updated } : current)
      setRoster(rosterDraftOf(updated))
      setNotice({ kind: "success", text: t("teamSavedRoster") })
      onChanged?.(updated)
    } catch (caught: unknown) {
      setNotice({ kind: "error", text: teamErrorMessage(caught, t) })
    } finally {
      setBusy(undefined)
    }
  }

  const toggleArchive = async (): Promise<void> => {
    if (busy !== undefined) return
    const method = archived ? source.unarchiveTeam : source.archiveTeam
    if (method === undefined) {
      setNotice({ kind: "error", text: t("teamNoPort") })
      return
    }
    setBusy("archive")
    setNotice(undefined)
    try {
      const updated = await method.call(source, team.id)
      setLoad(current => current.status === "ready" ? { ...current, team: updated } : current)
      setName(updated.name)
      setVisibility(updated.visibility === "private" ? "private" : "workspace")
      setRoster(rosterDraftOf(updated))
      setNotice(undefined)
      onChanged?.(updated)
    } catch (caught: unknown) {
      setNotice({ kind: "error", text: teamErrorMessage(caught, t) })
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div className={css.detailRoot} data-matter-team-detail={team.id}>
      <div className={css.detailStack}>
        {notice === undefined
          ? null
          : (
            <p
              className={`${css.notice} ${notice.kind === "error" ? css.noticeError : notice.kind === "success" ? css.noticeSuccess : css.noticeWarn}`}
              role={notice.kind === "error" ? "alert" : "status"}
              data-team-notice={notice.kind}
            >
              {notice.text}
            </p>
          )}
        {archived
          ? <p className={`${css.notice} ${css.noticeWarn}`} role="status" data-team-archived-notice="">{t("teamArchivedNotice")}</p>
          : !access.canManage
            ? <p className={`${css.notice} ${css.noticeWarn}`} role="status" data-team-readonly-notice="">{t("teamReadOnly")}</p>
            : null}
        <section className={css.card} aria-label={t("teamBasicInfo")} data-team-meta-section="">
          <header className={css.cardHead}>
            <h2 className={css.cardTitle}>{t("teamBasicInfo")}</h2>
            <span className={css.cardMeta} data-team-slug="">{team.slug}</span>
          </header>
          <div className={css.formGrid}>
            <label className={css.field}>
              <span className={css.label}>{t("teamName")}</span>
              <input
                className={css.input}
                name="team-name"
                aria-label={t("teamName")}
                value={name}
                maxLength={100}
                disabled={!canUpdateMeta || disabledAll}
                onChange={(event) => { setName(event.target.value); setNotice(undefined) }}
              />
            </label>
            <label className={css.field}>
              <span className={css.label}>{t("teamVisibility")}</span>
              <select
                className={css.select}
                name="team-visibility"
                aria-label={t("teamVisibility")}
                value={visibility}
                disabled={!canUpdateMeta || disabledAll}
                onChange={(event) => {
                  setVisibility(event.target.value === "private" ? "private" : "workspace")
                  setNotice(undefined)
                }}
              >
                {TEAM_VISIBILITIES.map(entry => (
                  <option key={entry} value={entry}>{t(`teamVisibility_${entry}`)}</option>
                ))}
              </select>
              <span className={css.hint}>{t(`teamVisibilityHint_${visibility}`)}</span>
            </label>
          </div>
          <div className={css.actionsRow}>
            <button
              type="button"
              className={css.btn}
              data-team-save-meta=""
              disabled={!canUpdateMeta || disabledAll}
              onClick={() => { void saveMeta() }}
            >
              {busy === "meta" ? t("saving") : t("teamSaveInfo")}
            </button>
          </div>
        </section>

        <section className={css.card} aria-label={t("teamRoster")} data-team-roster-section="">
          <header className={css.cardHead}>
            <h2 className={css.cardTitle}>{t("teamRoster")}</h2>
            <span className={css.cardMeta}>{t("teamMemberCount", { count: roster.length })}</span>
          </header>
          <TeamRosterEditor
            members={members}
            roster={roster}
            onChange={(next) => { setRoster(next); setNotice(undefined) }}
            t={t}
            disabled={!canSaveRoster || disabledAll}
          />
          {rosterIssue !== null && canSaveRoster
            ? <p className={`${css.notice} ${css.noticeError}`} role="alert" data-team-roster-error="">{t(rosterIssue)}</p>
            : null}
          <div className={css.actionsRow}>
            <button
              type="button"
              className={css.btn}
              data-team-save-roster=""
              disabled={!canSaveRoster || disabledAll}
              onClick={() => { void saveRoster() }}
            >
              {busy === "roster" ? t("saving") : t("teamSaveRoster")}
            </button>
          </div>
        </section>

        <section className={css.card} aria-label={t("teamStatus")} data-team-status-section="">
          <header className={css.cardHead}>
            <h2 className={css.cardTitle}>{t("teamStatus")}</h2>
            <span className={css.cardMeta} data-team-status={archived ? "archived" : "active"}>
              {archived ? t("teamArchived") : t("teamActive")}
            </span>
          </header>
          <p className={css.hint}>{archived ? t("teamArchivedNotice") : t("teamArchiveHint")}</p>
          <div className={css.actionsRow}>
            {archiveReason === undefined
              ? null
              : <span className={css.hint} data-team-archive-hint="">{archiveReason}</span>}
            <button
              type="button"
              className={`${css.btn} ${archived ? "" : css.btnDanger}`}
              data-team-archive=""
              disabled={!canArchive || disabledAll}
              title={archiveReason}
              onClick={() => { void toggleArchive() }}
            >
              {busy === "archive" ? t("saving") : archived ? t("teamUnarchive") : t("teamArchive")}
            </button>
          </div>
        </section>
      </div>
    </div>
  )
}
