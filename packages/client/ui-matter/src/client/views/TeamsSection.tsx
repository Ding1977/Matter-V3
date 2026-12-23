/**
 * Teams list section of the Matter workspace: name, visibility, lead and
 * member count for every visible team, with loading, empty, error and
 * unavailable states. Create is a management action: the button stays visible
 * but disabled with an explanation when the caller is not a workspace
 * owner/admin (or the token scope lacks team.create).
 *
 * @module @matter/ui-matter/client/views/TeamsSection
 */

import { useCallback, useEffect, useState, type ReactNode } from "react"
import { ChevronRight } from "lucide-react"
import type { MemberDto, WhoAmIDto } from "@matter/identity-controller/types"
import type { TeamDto } from "@matter/team-controller/types"
import type { MatterIssueSource } from "../contract/index.ts"
import type { Translate } from "../locale.ts"
import { memberLabel, teamAccess, teamErrorMessage, teamLeads, teamMemberCount } from "../teams-domain.ts"
import { TeamCreateDialog } from "./TeamCreateDialog.tsx"
import membersCss from "./members.module.css"
import css from "./teams.module.css"

/** Props of the teams section. */
export interface TeamsSectionProps {
  /** Work-item source that also carries the team port. */
  readonly source: MatterIssueSource
  /** Dictionary lookup. */
  readonly t: Translate
  /** Open one team in the full-page detail; omitted keeps rows read-only. */
  readonly onOpenTeam?: (team: TeamDto) => void
  /** Selected team id highlighted in the list. */
  readonly selectedTeamId?: string
  /** Bump to refetch after a detail write. */
  readonly refreshKey?: number
}

type TeamsLoad =
  | { readonly status: "loading" }
  | { readonly status: "unavailable" }
  | { readonly status: "error"; readonly message: string }
  | {
    readonly status: "ready"
    readonly teams: readonly TeamDto[]
    readonly members: readonly MemberDto[]
    readonly me: WhoAmIDto | undefined
  }

/**
 * Render the teams list.
 * @param props - source, dictionary, selection and refresh hooks.
 * @returns the section element.
 */
export function TeamsSection(props: TeamsSectionProps): ReactNode {
  const { source, t, onOpenTeam, selectedTeamId, refreshKey = 0 } = props
  const [load, setLoad] = useState<TeamsLoad>(() => typeof source.listTeams === "function" ? { status: "loading" } : { status: "unavailable" })
  const [reload, setReload] = useState(0)
  const [createOpen, setCreateOpen] = useState(false)

  useEffect(() => {
    const subscribe = source.subscribeChanges
    if (subscribe === undefined) return
    return subscribe((change) => {
      if (change.kind === "reset" || change.kind === "team") setReload(value => value + 1)
    })
  }, [source])

  useEffect(() => {
    const listTeams = source.listTeams
    if (listTeams === undefined) {
      setLoad({ status: "unavailable" })
      return
    }
    let alive = true
    setLoad({ status: "loading" })
    Promise.all([
      listTeams.call(source, { includeArchived: true }),
      source.listMembers === undefined ? Promise.resolve([]) : source.listMembers().catch(() => []),
      source.whoami === undefined ? Promise.resolve(undefined) : source.whoami().catch(() => undefined),
    ]).then(([teams, members, me]) => {
      if (!alive) return
      setLoad({ status: "ready", teams, members, me })
    }).catch((cause: unknown) => {
      if (!alive) return
      setLoad({ status: "error", message: teamErrorMessage(cause, t) })
    })
    return () => { alive = false }
  }, [source, reload, refreshKey, t])

  const retry = useCallback((): void => {
    setReload(value => value + 1)
  }, [])

  if (load.status === "unavailable") {
    return (
      <div className={css.empty} data-matter-empty="teams">
        <h2 className={css.emptyTitle}>{t("teamsUnavailableTitle")}</h2>
        <p className={css.emptyBody}>{t("teamsUnavailableBody")}</p>
      </div>
    )
  }
  if (load.status === "loading") {
    return (
      <div className={css.empty} role="status" aria-label={t("teamsLoading")} data-team-loading="true">
        <ul className={css.skeletonList} aria-hidden="true">
          {[0, 1, 2].map(index => (
            <li key={index} className={css.skeletonRow}>
              <span className={css.skeletonMark} />
              <span className={`${css.skeletonLine} ${css.skeletonWide}`} />
              <span className={`${css.skeletonLine} ${css.skeletonShort}`} />
            </li>
          ))}
        </ul>
      </div>
    )
  }
  if (load.status === "error") {
    return (
      <div className={css.empty} role="alert" data-teams-error="true">
        <span className={css.emptyTitle}>{t("teamsLoadFailed")}</span>
        <span className={css.emptyBody}>{load.message}</span>
        <button type="button" className={css.btn} onClick={retry}>{t("retry")}</button>
      </div>
    )
  }

  const { teams, members, me } = load
  const access = teamAccess(me)
  const hasCreatePort = typeof source.createTeam === "function"
  const canCreate = hasCreatePort && access.canCreate
  const createReason = !hasCreatePort ? t("teamNoPort") : access.canCreate ? undefined : t("teamCreateForbidden")

  return (
    <div className={membersCss.root} data-matter-section="teams">
      <header className={membersCss.head}>
        <h2 className={membersCss.heading}>{t("teamsTitle")}</h2>
        <span className={membersCss.count}>{teams.length}</span>
        <span className={membersCss.spacer} />
        <button type="button" className={membersCss.btn} onClick={retry}>{t("teamsRefresh")}</button>
        <button
          type="button"
          className={membersCss.btn}
          data-team-create=""
          disabled={!canCreate}
          title={createReason}
          onClick={() => { setCreateOpen(true) }}
        >
          {t("teamCreate")}
        </button>
      </header>
      {createReason !== undefined
        ? <p className={css.hint} role="status" data-team-create-forbidden="">{createReason}</p>
        : null}
      {teams.length === 0
        ? (
          <div className={css.empty} data-matter-empty="teams">
            <h2 className={css.emptyTitle}>{t("teamsEmptyTitle")}</h2>
            <p className={css.emptyBody}>{canCreate ? t("teamsEmptyBodyCreate") : t("teamsEmptyBody")}</p>
          </div>
        )
        : (
          <ul className={membersCss.list} data-team-list="">
            {teams.map((team) => {
              const archived = team.archivedAt !== undefined
              const leads = teamLeads(team).map(member => memberLabel(members, member.memberId))
              const leadText = leads.length === 0 ? t("teamNoLead") : leads.join(t("teamLeadSeparator"))
              return (
                <li
                  key={team.id}
                  className={membersCss.row}
                  data-team-row={team.id}
                  data-selected={selectedTeamId === team.id ? "true" : undefined}
                >
                  <button
                    type="button"
                    className={css.rowButton}
                    disabled={onOpenTeam === undefined}
                    onClick={() => { onOpenTeam?.(team) }}
                  >
                    <span className={membersCss.rowMain}>
                      <span className={membersCss.rowTitle}>
                        {team.name}
                        {archived
                          ? <span className={membersCss.badge} data-team-archived="true">{t("teamArchived")}</span>
                          : null}
                      </span>
                      <span className={css.teamMeta}>
                        <span className={css.visibilityBadge} data-team-visibility={team.visibility}>
                          <span className={css.visibilityDot} aria-hidden="true" />
                          {t(`teamVisibility_${team.visibility}`)}
                        </span>
                        <span className={css.leadText} data-team-leads="">
                          {t("teamLeadsSummary", { names: leadText })}
                        </span>
                        <span data-team-member-count="">{t("teamMemberCount", { count: teamMemberCount(team) })}</span>
                        <span>{team.slug}</span>
                      </span>
                    </span>
                    <span className={css.chevron} aria-hidden="true"><ChevronRight size={14} strokeWidth={1.5} /></span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      {createOpen
        ? (
          <TeamCreateDialog
            source={source}
            t={t}
            members={members}
            {...(me === undefined ? {} : { me })}
            onClose={() => { setCreateOpen(false) }}
            onCreated={(created) => {
              setCreateOpen(false)
              setReload(value => value + 1)
              onOpenTeam?.(created)
            }}
          />
        )
        : null}
    </div>
  )
}
