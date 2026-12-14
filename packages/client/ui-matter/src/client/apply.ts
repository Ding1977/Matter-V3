/**
 * Client plugin body: registers the Matter work-item panel on the official right
 * sidebar as one tab kind.
 *
 * ## 三条形态约束（真机验证得来，违反不报错）
 *
 * ① `ctx.sidebarRightTabs.register()` 必须包在自己的 `ctx.effect()` 里。官方
 *   `register()` 内部也调 `ctx.effect(...)`；在 `apply` 里裸调会让浏览器 boot
 *   无错误地卡住。
 * ② `slots.register` 第二参是组件本身，不是返回组件的 thunk —— 官方 renderer 做
 *   `const Comp = entry.component; <Comp {...props} />`。
 * ③ pane key 必须等于 tab definition 的 `id`（官方按 id 派发）。
 *
 * ## 文案走字典
 *
 * 标题与说明一律经 `t()` 取，不写裸中文字面量，语言切换与门禁都依赖这一点。
 *
 * @module @matter/ui-matter/client/apply
 */

import { createElement } from "react"
import { MatterIssuePanel } from "./panel.tsx"
import { createTranslator, en, zh } from "./locale.ts"

/** Client services required by this plugin. */
export const inject = ["slots", "sidebarRightTabs", "locale"] as const

/** Tab kind published to the right sidebar. */
export const ISSUE_KIND = "matter.issue"

/** Tab definition id, also used as the pane key. */
const ISSUE_TAB_ID = "matter-ui-matter/issue"

/** Minimal shape of the official right-sidebar tab registry. */
interface SidebarRightTabs {
  register(definition: {
    readonly id: string
    readonly kind: string
    readonly title: () => string
    readonly guide: readonly {
      readonly id: string
      readonly order: number
      readonly title: () => string
      readonly description: () => string
    }[]
  }): unknown
}

/** Minimal shape of the official slot registry. */
interface Slots {
  inject(name: "sidebar.right.pane.tab", callback: () => unknown): void
  register(definition: { readonly name: "sidebar.right.pane.tab"; readonly key: string }, component: unknown): unknown
}

/** Minimal client context surface this plugin uses. */
export interface MatterClientContext {
  readonly slots: Slots
  readonly sidebarRightTabs: SidebarRightTabs
  effect(execute: () => unknown, label?: string): void
  readonly locale?: {
    bind(namespace: "matter.panel"): (key: string) => string
    register?(namespace: "matter.panel", dictionaries: {
      readonly zh: Readonly<Record<string, string>>
      readonly en: Readonly<Record<string, string>>
    }): void
  }
}

/**
 * Register the work-item tab and its panel body.
 * @param ctx - client root context with `slots` and `sidebarRightTabs`.
 */
export function apply(ctx: MatterClientContext): void {
  if (ctx.locale?.register !== undefined) ctx.locale.register("matter.panel", { zh, en })
  const t = ctx.locale?.bind("matter.panel") ?? createTranslator()

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: ISSUE_TAB_ID,
    kind: ISSUE_KIND,
    title: () => t("title"),
    guide: [{
      id: ISSUE_TAB_ID,
      order: 10,
      title: () => t("guideTitle"),
      description: () => t("guideDescription"),
    }],
  }), "ui-matter: issue tab type")

  /** 面板体：只接座位标准 props。 */
  function Panel(props: { readonly inputActions?: unknown }): ReturnType<typeof createElement> {
    return createElement(MatterIssuePanel, { slot: props, t })
  }

  ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
    name: "sidebar.right.pane.tab",
    key: ISSUE_TAB_ID,
  }, Panel)), "ui-matter: issue tab body")
}
