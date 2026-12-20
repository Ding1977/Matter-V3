/**
 * Shared layout primitives for the Matter panel views.
 *
 * Everything here builds host `@opencode/ui` nodes with semantic tokens and
 * native controls only; no custom styles or colors are introduced.
 *
 * @module @matter/oc-matter/gui-src/views/common
 */

import ui from "@opencode/ui"
import type { EditorLike, FailureInfo, MatterController } from "../controller"
import { isConfigurationError } from "../errors"
import { avatarLetter, avatarTokenFor } from "../domain/labels"

/** Present the controller's structural editor handle as a host Editor field. */
export function asHostEditor(editor: EditorLike): Editor {
  return editor as unknown as Editor
}

/** View environment injected by the plugin setup. */
export interface ViewEnv {
  readonly controller: MatterController
  readonly i18n: I18nService
  readonly menu: MenuService
  readonly popover: PopoverService
  readonly dialog: DialogService
}

/** Translate one locale key. */
export function tt(env: ViewEnv, key: string, args?: Record<string, unknown>): string {
  return env.i18n.T(key, args)
}

/** Memo key helper including change version, locale and optional extra state. */
export function versionOf(env: ViewEnv, extra = ""): string {
  return `${String(env.controller.version())}:${env.i18n.Locale().id}:${extra}`
}

/** Readable error text for one stored failure. */
export function failureDescription(env: ViewEnv, failure: FailureInfo | undefined, fallback = ""): string {
  return env.controller.explain(failure, fallback)
}

/** Compact status or priority badge. */
export function labelBadge(env: ViewEnv, text: string, key?: string): UiNode {
  return ui.badge({ key, text, variant: "neutral" })
}

/** Avatar tile for a member id. */
export function MemberAvatar(memberId: string, key?: string): UiNode {
  return ui.row(
    {
      key,
      w: 20,
      h: 20,
      center: true,
      radius: 999,
      fill: avatarTokenFor(memberId),
      border: "avatar-ring",
      borderWidth: 0.5,
      shrink: false,
      label: memberId,
      help: memberId,
    },
    [ui.text(avatarLetter(memberId), { size: 11, weight: "medium", lineHeight: 20, color: "avatar-text" })],
  )
}

/** Centered loading line with shimmer. */
export function loadingRows(env: ViewEnv, key: string, rows = 5): UiNode {
  const children: UiNode[] = []
  for (let index = 0; index < rows; index += 1) {
    children.push(
      ui.row({ key: `row-${String(index)}`, w: "full", px: 16, py: 7, gap: 8, align: "center" }, [
        ui.icon("matter-status-todo", { size: 14, color: "icon-weaker" }),
        ui.shimmer(tt(env, "loading.placeholder"), { size: 13, lineHeight: 18, color: "text-weaker", grow: 1 }),
      ]),
    )
  }
  return ui.col({ key, w: "full", gap: 2, role: "status", label: tt(env, "loading.label") }, children)
}

/** Empty-state column. */
export function emptyState(env: ViewEnv, key: string, title: string, body: string, action?: UiNode): UiNode {
  const children: UiNode[] = [
    ui.icon("matter-issues", { size: 22, color: "icon-weaker", mb: 2 }),
    ui.text(title, { size: 13, weight: "medium", lineHeight: 18, color: "text-base", textAlign: "center" }),
    ui.text(body, { size: 12, lineHeight: 18, color: "text-weak", textAlign: "center", maxW: 320 }),
  ]
  if (action !== undefined) children.push(action)
  return ui.col({ key, w: "full", grow: 1, align: "center", justify: "center", gap: 6, pad: 24 }, children)
}

/** Inline failure block with a retry action. */
export function errorState(
  env: ViewEnv,
  key: string,
  title: string,
  failure: FailureInfo | undefined,
  onRetry?: () => void,
): UiNode {
  const children: UiNode[] = [
    ui.icon("matter-alert", { size: 20, color: "status-danger", mb: 2 }),
    ui.text(title, { size: 13, weight: "medium", lineHeight: 18, color: "text-base", textAlign: "center" }),
    ui.text(failureDescription(env, failure), {
      size: 12,
      lineHeight: 18,
      color: "text-weak",
      textAlign: "center",
      maxW: 360,
    }),
  ]
  if (onRetry !== undefined) {
    children.push(ui.button({ key: `${key}-retry`, text: tt(env, "common.retry"), size: "small", variant: "outline", onPress: onRetry }))
  }
  return ui.col({ key, w: "full", grow: 1, align: "center", justify: "center", gap: 6, pad: 24, role: "alert" }, children)
}

/** Connection or configuration banner shown above the panel content. */
export function ConnectionBanner(env: ViewEnv, failure: FailureInfo | null): UiNode | null {
  if (failure === null) return null
  const controller = env.controller
  const configIssue = isConfigurationError(failure)
  const warning = configIssue || failure.code === "matter/unreachable" || failure.code === "matter/invalid-response"
  const background = warning ? "status-warning-bg" : "status-danger-bg"
  const children: UiNode[] = [
    ui.icon(configIssue ? "matter-settings" : "matter-alert", {
      size: 14,
      color: warning ? "status-warning" : "status-danger",
    }),
    ui.text(failureDescription(env, failure), {
      size: 12,
      lineHeight: 18,
      color: "text-base",
      wrap: true,
      grow: 1,
    }),
  ]
  if (configIssue) {
    children.push(
      ui.button({
        key: "banner-settings",
        text: tt(env, "settings.title"),
        size: "small",
        variant: "ghost",
        onPress: () => controller.openSettings(),
      }),
    )
  } else {
    children.push(
      ui.button({
        key: "banner-retry",
        text: tt(env, "common.retry"),
        size: "small",
        variant: "ghost",
        onPress: () => {
          void controller.retryConnection()
        },
      }),
    )
  }
  return ui.row(
    {
      key: "matter-connection-banner",
      w: "full",
      gap: 8,
      px: 12,
      py: 7,
      align: "center",
      fill: background,
      role: "alert",
    },
    children,
  )
}

/** Hairline vertical separation for inline metadata groups. */
export function Hairline(key: string): UiNode {
  return ui.divider({ key, color: "border-weak" })
}

/** Translate a document link role, falling back to the raw vocabulary value. */
export function roleText(env: ViewEnv, role: string): string {
  const key = `role.${role}`
  const translated = tt(env, key)
  return translated === key ? role : translated
}

/** Translate a status value, falling back to the raw value for unknown statuses. */
export function statusText(env: ViewEnv, status: string): string {
  const key = `status.${status}`
  const translated = tt(env, key)
  return translated === key ? status : translated
}

/** Section heading with its block of rows. */
export function DetailSection(key: string, title: string, children: (UiNode | null | undefined | false)[], trailing?: UiNode): UiNode {
  const head: UiNode[] = [
    ui.text(title, { key: `${key}-title`, size: 12, weight: "medium", lineHeight: 18, color: "text-weak", grow: 1 }),
  ]
  if (trailing !== undefined) head.push(trailing)
  return ui.col({ key, w: "full", gap: 6 }, [
    ui.row({ key: `${key}-head`, w: "full", gap: 8, align: "center" }, head),
    ui.col({ key: `${key}-body`, w: "full", gap: 4 }, children),
  ])
}

/** Label/key text used in detail property rows. */
export function PropertyLabel(text: string, key?: string): UiNode {
  return ui.text(text, { key, size: 12, lineHeight: 18, color: "text-weak", w: 72, shrink: false })
}

/** Muted metadata text. */
export function MutedText(content: string | number, props: UiTextProps = {}, key?: string): UiNode {
  return ui.text(content, { key, size: 12, lineHeight: 18, color: "text-weak", ...props })
}
