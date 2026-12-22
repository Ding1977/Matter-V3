/**
 * Members and personal-token panel for the OpenCode desktop plugin.
 *
 * Uses the same host `ui.*` nodes and semantic tokens as the issue panel. A
 * source without the identity RPC methods shows a short unavailable message.
 *
 * @module @matter/oc-matter/gui-src/views/members
 */

import ui from "@opencode/ui"
import { failureDescription, tt, versionOf, type ViewEnv } from "./common"
import type { MemberDto } from "../types"

const ROLES = ["owner", "admin", "member", "viewer"] as const

function nextRole(role: string): string {
  const index = ROLES.indexOf(role as (typeof ROLES)[number])
  return ROLES[(index + 1) % ROLES.length] ?? "member"
}

async function promptText(env: ViewEnv, title: string, body: string, initial = ""): Promise<string | null> {
  const answer = await env.dialog.PromptAsync({ title, body, initial, confirmLabel: tt(env, "common.save"), cancelLabel: tt(env, "common.cancel") })
  if (answer === null) return null
  const trimmed = answer.trim()
  return trimmed === "" ? null : trimmed
}

/** Render the member and token management panel body. */
export function MembersPanelView(env: ViewEnv, view: View): UiNode | null {
  const controller = env.controller
  return view.Memo("matter-members-panel", versionOf(env), () => {
    const state = controller.state.members
    const canManage = state.me?.role === "owner" || state.me?.role === "admin"
    const selfId = state.me?.userId

    const head = ui.row({ key: "members-head", w: "full", h: 44, px: 12, gap: 8, align: "center", shrink: false, fill: "bg-base" }, [
      ui.icon("matter-issues", { size: 16, color: "icon-base" }),
      ui.text(tt(env, "members.title"), { size: 13, weight: "medium", lineHeight: 20, color: "text-strong" }),
      ui.text(tt(env, "members.count", { count: state.members.length }), { size: 12, lineHeight: 18, color: "text-weaker", tabular: true }),
      ui.spacer(),
      ...(canManage
        ? [ui.button({
          key: "members-invite",
          text: tt(env, "members.invite"),
          icon: "matter-plus",
          size: "small",
          variant: "primary",
          disabled: state.status === "loading",
          onPress: () => {
            void (async () => {
              const email = await promptText(env, tt(env, "members.inviteTitle"), tt(env, "members.inviteEmail"))
              if (email === null) return
              const role = await promptText(env, tt(env, "members.inviteTitle"), tt(env, "members.inviteRole"), "member")
              if (role === null) return
              await controller.inviteMember(email, role)
            })()
          },
        })]
        : []),
      ui.iconButton({
        key: "members-refresh",
        icon: "matter-refresh",
        label: tt(env, "common.refresh"),
        size: "small",
        variant: "ghost",
        disabled: state.status === "loading",
        onPress: () => { void controller.refreshMembers() },
      }),
    ])

    if (state.status === "idle" || state.status === "loading") {
      return ui.col({ key: "matter-members-panel", w: "full", h: "full", fill: "bg-base" }, [
        head,
        ui.col({ key: "members-loading", w: "full", grow: 1, align: "center", justify: "center", gap: 6 }, [
          ui.icon("matter-issues", { size: 20, color: "icon-weaker" }),
          ui.text(tt(env, "loading.short"), { size: 12, color: "text-weak" }),
        ]),
      ])
    }
    if (state.status === "error") {
      return ui.col({ key: "matter-members-panel", w: "full", h: "full", fill: "bg-base" }, [
        head,
        ui.col({ key: "members-error", w: "full", grow: 1, align: "center", justify: "center", gap: 8, pad: 24, role: "alert" }, [
          ui.icon("matter-alert", { size: 20, color: "status-danger" }),
          ui.text(tt(env, "members.loadFailed"), { size: 13, weight: "medium", color: "text-base" }),
          ui.text(failureDescription(env, state.failure), { size: 12, color: "text-weak", textAlign: "center", maxW: 360 }),
          ui.button({
            key: "members-retry", text: tt(env, "common.retry"), size: "small", variant: "outline",
            onPress: () => { void controller.refreshMembers() },
          }),
        ]),
      ])
    }

    const rows: UiNode[] = []
    const workspace = state.workspace
    if (workspace !== undefined) {
      rows.push(ui.row({
        key: "members-org", w: "full", minH: 44, px: 12, py: 6, gap: 8, align: "center",
        border: "border-weak", borderWidth: 0.5, role: "status",
      }, [
        ui.col({ key: "org-info", grow: 1, minW: 0, gap: 1 }, [
          ui.text(`${tt(env, "members.orgTitle")} · ${workspace.slug}`, { size: 11, color: "text-weaker", truncate: true }),
          ui.text(workspace.name, { size: 13, weight: "medium", lineHeight: 18, color: "text-base", truncate: true }),
          ...(workspace.description === undefined || workspace.description === ""
            ? []
            : [ui.text(workspace.description, { size: 11, lineHeight: 16, color: "text-weak", truncate: true })]),
        ]),
        ...(canManage
          ? [ui.button({
            key: "org-edit",
            text: tt(env, "members.orgEdit"),
            size: "small",
            variant: "outline",
            onPress: () => {
              void (async () => {
                const name = await env.dialog.PromptAsync({
                  title: tt(env, "members.orgTitle"),
                  body: tt(env, "members.orgName"),
                  initial: workspace.name,
                  confirmLabel: tt(env, "common.save"),
                  cancelLabel: tt(env, "common.cancel"),
                })
                if (name === null || name.trim() === "") return
                const description = await env.dialog.PromptAsync({
                  title: tt(env, "members.orgTitle"),
                  body: tt(env, "members.orgDescription"),
                  initial: workspace.description ?? "",
                  confirmLabel: tt(env, "common.save"),
                  cancelLabel: tt(env, "common.cancel"),
                })
                if (description === null) return
                await controller.updateWorkspace(name.trim(), description.trim())
              })()
            },
          })]
          : []),
      ]))
    }
    rows.push(ui.text(tt(env, "members.sectionMembers"), { key: "members-section-title", size: 11, weight: "medium", color: "text-weaker" }))
    if (state.members.length === 0) {
      rows.push(ui.text(tt(env, "members.empty"), { key: "members-empty", size: 12, color: "text-weak", py: 8 }))
    }
    for (const member of state.members as readonly MemberDto[]) {
      const self = member.userId === selfId
      const ownerProtected = member.role === "owner" && state.me?.role !== "owner"
      const editable = canManage && !self && !ownerProtected
      rows.push(ui.row({
        key: `member-${member.userId}`, w: "full", minH: 40, px: 12, py: 4, gap: 8, align: "center",
        border: "border-weak", borderWidth: 0.5, role: "listitem",
      }, [
        ui.col({ key: "info", grow: 1, minW: 0, gap: 1 }, [
          ui.text(`${member.name}${member.kind === "agent" ? ` · ${tt(env, "members.agent")}` : ""}`, {
            size: 13, weight: "medium", lineHeight: 18, color: "text-base", truncate: true,
          }),
          ui.text(`${member.email} · ${member.userId}`, { size: 11, lineHeight: 16, color: "text-weak", truncate: true }),
        ]),
        ui.badge({ key: "role", text: tt(env, `members.role.${member.role}`), variant: "neutral" }),
        ...(editable
          ? [
            ui.button({
              key: "role-change",
              text: tt(env, "members.changeRole"),
              size: "small",
              variant: "outline",
              onPress: () => { void controller.changeMemberRole(member.userId, nextRole(member.role)) },
            }),
            ui.iconButton({
              key: "remove",
              icon: "matter-delete",
              label: tt(env, "members.remove"),
              size: "small",
              variant: "ghost",
              onPress: () => {
                void (async () => {
                  const ok = await env.dialog.ConfirmAsync({
                    title: tt(env, "members.remove"),
                    body: tt(env, "members.removeConfirm", { name: member.name }),
                    confirmLabel: tt(env, "common.delete"),
                    cancelLabel: tt(env, "common.cancel"),
                    destructive: true,
                  })
                  if (ok) await controller.removeMember(member.userId)
                })()
              },
            }),
          ]
          : []),
      ]))
    }
    if (state.invites.length > 0) {
      rows.push(ui.text(tt(env, "members.sectionInvites"), { key: "invites-title", size: 11, weight: "medium", color: "text-weaker", pt: 8 }))
      for (const invite of state.invites) {
        rows.push(ui.row({
          key: `invite-${invite.inviteId}`, w: "full", minH: 32, px: 12, py: 4, gap: 8, align: "center",
          border: "border-weak", borderWidth: 0.5, role: "listitem",
        }, [
          ui.text(`${invite.email} · ${tt(env, `members.role.${invite.role}`)}`, {
            size: 12, lineHeight: 18, color: "text-base", grow: 1, minW: 0, truncate: true,
          }),
          ui.badge({
            key: "invite-state",
            text: tt(env, invite.acceptedAt === undefined ? "members.pending" : "members.accepted"),
            variant: invite.acceptedAt === undefined ? "warning" : "success",
          }),
          ...(canManage && invite.acceptedAt === undefined
            ? [ui.iconButton({
              key: "revoke", icon: "matter-delete", label: tt(env, "members.revokeInvite"), size: "small", variant: "ghost",
              onPress: () => { void controller.revokeInvite(invite.inviteId) },
            })]
            : []),
        ]))
      }
    }
    rows.push(ui.row({ key: "tokens-head", w: "full", px: 12, pt: 10, gap: 8, align: "center" }, [
      ui.text(tt(env, "members.sectionTokens"), { size: 11, weight: "medium", color: "text-weaker", grow: 1 }),
      ui.button({
        key: "token-create",
        text: tt(env, "members.createToken"),
        size: "small",
        variant: "outline",
        onPress: () => {
          void (async () => {
            const name = await promptText(env, tt(env, "members.createToken"), tt(env, "members.tokenName"))
            if (name === null) return
            const scopesText = await promptText(env, tt(env, "members.createToken"), tt(env, "members.tokenScopes"))
            const scopes = scopesText === null ? [] : scopesText.split(/[,\s]+/).map(part => part.trim()).filter(part => part !== "")
            await controller.createOwnToken(name, scopes)
          })()
        },
      }),
    ]))
    rows.push(ui.text(tt(env, "members.tokenHint"), {
      key: "token-hint", w: "full", px: 12, py: 2, size: 11, lineHeight: 16, color: "text-weaker", wrap: true,
    }))
    if (state.tokens.length === 0) {
      rows.push(ui.text(tt(env, "members.noTokens"), { key: "tokens-empty", size: 12, color: "text-weak", px: 12, py: 4 }))
    }
    for (const token of state.tokens) {
      rows.push(ui.row({
        key: `token-${token.tokenId}`, w: "full", minH: 36, px: 12, py: 4, gap: 8, align: "center",
        border: "border-weak", borderWidth: 0.5, role: "listitem",
      }, [
        ui.col({ key: "info", grow: 1, minW: 0, gap: 1 }, [
          ui.text(token.name, { size: 12, weight: "medium", lineHeight: 18, color: "text-base", truncate: true }),
          ui.text(token.scopes.length === 0 ? tt(env, "members.fullRole") : token.scopes.join(", "), {
            size: 11, lineHeight: 16, color: "text-weak", truncate: true,
          }),
        ]),
        ...(token.revokedAt === undefined
          ? [
            ui.button({
              key: "rotate", text: tt(env, "members.rotate"), size: "small", variant: "outline",
              onPress: () => { void controller.rotateOwnToken(token) },
            }),
            ui.iconButton({
              key: "revoke-token", icon: "matter-delete", label: tt(env, "members.revokeToken"), size: "small", variant: "ghost",
              onPress: () => { void controller.revokeOwnToken(token.tokenId) },
            }),
          ]
          : [ui.badge({ key: "revoked", text: tt(env, "members.revoked"), variant: "neutral" })]),
      ]))
    }

    const secret = controller.state.membersSecret
    const banner = secret === undefined
      ? null
      : ui.row({ key: "members-secret", w: "full", px: 12, py: 6, gap: 6, align: "center", fill: "status-warning-bg", wrap: true, role: "status" }, [
        ui.text(tt(env, secret.kind === "invite" ? "members.inviteSecret" : "members.tokenSecret"), {
          size: 11, color: "text-base", shrink: false,
        }),
        ui.text(secret.text, { size: 11, color: "text-base", grow: 1, wrap: true, selectable: true }),
      ])
    const failure = state.failure === undefined
      ? null
      : ui.row({ key: "members-action-error", w: "full", px: 12, py: 6, gap: 6, align: "center", fill: "status-danger-bg", role: "alert" }, [
        ui.text(failureDescription(env, state.failure), { size: 12, color: "text-base", grow: 1, wrap: true }),
      ])

    return ui.col({ key: "matter-members-panel", w: "full", h: "full", fill: "bg-base" }, [
      head,
      banner,
      failure,
      ui.col({ key: "members-list", w: "full", grow: 1, gap: 0, scrollY: true }, rows),
    ])
  })
}
