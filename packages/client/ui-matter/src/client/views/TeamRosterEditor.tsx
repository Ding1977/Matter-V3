/**
 * Shared editable team roster: one row per member with a lead/member role
 * select and remove action, plus an add row fed by the workspace member
 * directory (human and Agent accounts). Callers own the draft and validate it
 * before writing; this component only emits complete roster drafts.
 *
 * @module @matter/ui-matter/client/views/TeamRosterEditor
 */

import { useState, type ReactNode } from "react"
import type { MemberDto } from "@matter/identity-controller/types"
import type { TeamMemberInputDto } from "@matter/team-controller/types"
import type { Translate } from "../locale.ts"
import { PersonAvatar } from "../components/Capsule.tsx"
import { memberLabel, memberOptionLabel } from "../teams-domain.ts"
import membersCss from "./members.module.css"
import css from "./teams.module.css"

/** Props of the shared roster editor. */
export interface TeamRosterEditorProps {
  /** Workspace member directory; empty when unavailable. */
  readonly members: readonly MemberDto[]
  /** Current draft roster in display order. */
  readonly roster: readonly TeamMemberInputDto[]
  /** Replace the draft roster after an add, remove or role change. */
  readonly onChange: (next: readonly TeamMemberInputDto[]) => void
  /** Dictionary lookup. */
  readonly t: Translate
  /** Disable every control while a write runs or the team is read-only. */
  readonly disabled?: boolean
  /** Member ids whose role and row are fixed, such as the creator lead on create. */
  readonly lockedMemberIds?: readonly string[]
}

/**
 * Render the roster draft editor.
 * @param props - member directory, draft roster and change callback.
 * @returns the roster section body.
 */
export function TeamRosterEditor(props: TeamRosterEditorProps): ReactNode {
  const { members, roster, onChange, t, disabled = false, lockedMemberIds = [] } = props
  const [selectedId, setSelectedId] = useState("")
  const active = members.filter(member => member.status === undefined || member.status === "active")
  const available = active.filter(member => !roster.some(entry => entry.memberId === member.userId))
  const currentId = available.some(member => member.userId === selectedId)
    ? selectedId
    : (available[0]?.userId ?? "")
  const addDisabled = disabled || currentId === ""

  const add = (): void => {
    if (addDisabled) return
    onChange([...roster, { memberId: currentId, role: "member" }])
    setSelectedId("")
  }

  return (
    <div data-team-roster-editor="">
      <div className={css.addRow}>
        <label className={`${css.field} ${css.addField}`}>
          <span className={css.label}>{t("teamAddMember")}</span>
          <select
            className={css.select}
            aria-label={t("teamAddMember")}
            value={currentId}
            disabled={disabled || available.length === 0}
            onChange={(event) => { setSelectedId(event.target.value) }}
          >
            {available.length === 0
              ? <option value="">{t(members.length === 0 ? "teamDirectoryUnavailable" : "teamNoAvailableMembers")}</option>
              : available.map(member => (
                <option key={member.userId} value={member.userId}>{memberOptionLabel(member, t)}</option>
              ))}
          </select>
        </label>
        <button
          type="button"
          className={css.btn}
          data-team-add-member=""
          disabled={addDisabled}
          onClick={add}
        >
          {t("teamAddMemberAction")}
        </button>
      </div>
      {members.length === 0
        ? <p className={css.hint} data-team-directory-hint="">{t("teamDirectoryUnavailableHint")}</p>
        : null}
      {roster.length === 0
        ? <p className={css.hint}>{t("teamRosterEmpty")}</p>
        : (
          <ul className={css.rosterList} data-team-roster-list="">
            {roster.map((entry) => {
              const member = members.find(row => row.userId === entry.memberId)
              const label = memberLabel(members, entry.memberId)
              const locked = lockedMemberIds.includes(entry.memberId)
              const role = entry.role === "lead" ? "lead" : "member"
              const meta = member === undefined
                ? entry.memberId
                : [member.email, member.userId].filter(part => part !== "").join(" · ")
              return (
                <li key={entry.memberId} className={css.rosterRow} data-team-roster-row={entry.memberId}>
                  <PersonAvatar name={label} />
                  <div className={css.rosterMain}>
                    <span className={css.rosterTitle}>
                      <span>{label}</span>
                      {member?.kind === "agent"
                        ? <span className={membersCss.badge} data-team-agent-badge="true">{t("membersKindAgent")}</span>
                        : null}
                      {locked
                        ? <span className={membersCss.badge} data-team-creator-badge="true">{t("teamCreatorLead")}</span>
                        : null}
                    </span>
                    <span className={css.rosterMeta}>{meta}</span>
                  </div>
                  <select
                    className={`${css.select} ${css.rosterSelect}`}
                    aria-label={t("teamMemberRoleLabel", { name: label })}
                    value={role}
                    disabled={disabled || locked}
                    onChange={(event) => {
                      const nextRole = event.target.value === "lead" ? "lead" : "member"
                      onChange(roster.map(row => row.memberId === entry.memberId ? { ...row, role: nextRole } : row))
                    }}
                  >
                    <option value="lead">{t("teamRole_lead")}</option>
                    <option value="member">{t("teamRole_member")}</option>
                  </select>
                  <button
                    type="button"
                    className={`${css.btn} ${css.btnDanger}`}
                    disabled={disabled || locked}
                    onClick={() => {
                      onChange(roster.filter(row => row.memberId !== entry.memberId))
                    }}
                  >
                    {t("membersRemove")}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
    </div>
  )
}
