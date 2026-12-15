/**
 * Client plugin body: registers Matter as ONE right-sidebar page.
 *
 * ## 一个 page 类型
 *
 * - `matter`（id `matter-ui-matter`）：Matter 页。页内是工作区（头、分组标签、
 *   工单列表/看板、其它空状态段）与单条工单详情两个状态；点开工单在页内切到
 *   详情，返回列表不丢工作区状态。
 * - 通过右栏引导页的 `guide` 条目进入。
 *
 * ## 为什么都在右栏
 *
 * 全局面板激活时官方把「在屏会话」置空，右栏整体隐藏且 `sidebarRight.openTab`
 * 抛 `no session surface is mounted`。因此 Matter 不注册主面板，只注册这个
 * 右栏页面类型；中栏是会话，右侧是 Matter。需要更多宽度时用右栏自带的展开。
 *
 * ## 形态约束（真机验证得来，违反不报错）
 *
 * ① `sidebarRightTabs.register()` 必须包在自己的 `ctx.effect()` 里。
 * ② `slots.register` 第二参是组件本身，不是 thunk。
 * ③ pane key 必须等于 tab definition 的 `id`。
 *
 * 文案一律经 `t()` 取。
 *
 * @module @matter/ui-matter/client/apply
 */

import { createElement, type ReactNode } from "react"
import { createTranslator, en, zh, type Translate } from "../locale.ts"
import { createMatterSource } from "../source.ts"
import { matterDetailBlocksService, type MatterDetailBlocksService } from "../detail/registry.ts"
import { MatterPage } from "../views/MatterPage.tsx"

/** Client services this plugin requires from the shell. */
export const inject = ["slots", "sidebarRightTabs", "sidebarRight", "locale", "remote"] as const

/** Right-sidebar tab type id; also the body slot key and the guide entry id. */
export const MATTER_TAB_ID = "matter-ui-matter"

/** Right-sidebar tab kind and the name the page calls itself by. */
export const MATTER_KIND = "matter"

/** One guide capsule entry published by a tab type. */
export interface SidebarRightGuideEntry {
  readonly id: string
  readonly order: number
  readonly title: () => string
  readonly description?: () => string
}

/** Tab type definition as the right-sidebar registry accepts it. */
export interface SidebarRightTabDefinition {
  readonly id: string
  readonly kind: string
  readonly title: (address: string) => string
  readonly guide?: readonly SidebarRightGuideEntry[]
}

/** Right-sidebar tab type registry. */
export interface SidebarRightTabsRegistry {
  register(definition: SidebarRightTabDefinition): unknown
}

/** The slot registry surface this plugin uses. */
export interface SlotRegistry {
  inject(name: string, callback: () => unknown): void
  register(definition: {
    readonly name: string
    readonly key?: string
    readonly id?: string
    readonly order?: number
    readonly label?: () => string
    readonly locale?: string
  }, component: unknown): unknown
}

/** Minimal client context surface this plugin uses. */
export interface MatterClientContext {
  readonly slots: SlotRegistry
  readonly sidebarRightTabs: SidebarRightTabsRegistry
  /** Official right-sidebar service; opens session-scoped resources such as changes-review. */
  readonly sidebarRight?: {
    openResource(address: string, options?: Readonly<{ params?: Readonly<Record<string, unknown>> }>): void
  }
  readonly remote?: { $mount(contribution: unknown): Promise<unknown> }
  /** Publish the detail block registry for other client plugins. */
  provide?(name: "matterDetailBlocks", value: MatterDetailBlocksService): void
  get?(name: string): unknown
  effect(execute: () => unknown, label?: string): void
  readonly locale?: {
    bind(namespace: "matter.panel"): Translate
    register?(namespace: "matter.panel", dictionaries: {
      readonly zh: Readonly<Record<string, string>>
      readonly en: Readonly<Record<string, string>>
    }): void
  }
}

/**
 * Register the Matter right-sidebar page.
 * @param ctx - client context with the right-sidebar services and locale.
 */
export function apply(ctx: MatterClientContext): void {
  ctx.provide?.("matterDetailBlocks", matterDetailBlocksService)
  if (ctx.locale?.register !== undefined) ctx.locale.register("matter.panel", { zh, en })
  const t: Translate = ctx.locale?.bind("matter.panel") ?? createTranslator()
  const handle = createMatterSource(ctx)
  const source = ctx.sidebarRight === undefined
    ? handle.source
    : {
      ...handle.source,
      openSessionResource: (address: string) => {
        ctx.sidebarRight?.openResource(address)
      },
    }

  /** The page body: workspace or one work item's detail, both inside this page. */
  function MatterBody(): ReactNode {
    return createElement(MatterPage, { source, sourceKind: handle.kind, t })
  }

  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: MATTER_TAB_ID,
    kind: MATTER_KIND,
    title: () => t("panel"),
    guide: [{
      id: MATTER_TAB_ID,
      order: 20,
      title: () => t("guideListTitle"),
      description: () => t("guideListDescription"),
    }],
  }), "ui-matter: matter tab type")

  ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
    name: "sidebar.right.pane.tab",
    key: MATTER_TAB_ID,
    locale: "matter.panel",
  }, MatterBody)), "ui-matter: matter tab body")
}
