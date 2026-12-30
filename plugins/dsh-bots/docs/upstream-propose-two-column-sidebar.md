# Upstream propose: optional two-column mode for `@deepseek-ai/dsh-client-ui-sidebar`

- 对象：DSH 0.4 `packages/client/ui-sidebar`（rc.1 核实；`sidebar` 单一 root 槽位、`sidebar.panellist` 列表渲染为一列）。
- 背景：Matter Bots R6（#185）按老板 2026-12-26 的「参考 orca，两列设计、官方入口全部收编」要求，把官方左侧导航做成 rail 56px 图标列 + 右列 224px 列表列；官方 `sidebar.panellist` 只渲染一列行，`sidebar.workspaces` 是 single 且始终渲染，单靠公开槽位无法得到「rail 图标 + 右列按选中项变化」的二级列表（[v1 规格 §5.2](../../../../.agents/specs/2026-12-26-matter-bots-v1-spec.md)）。
- 现状（本地 fork，`plugins/dsh-bots/fork/ui-sidebar/`，包名 `@matter/ui-sidebar-two-column`）：为不等待上游，R6 在 bundle patch 中以「停用官方 `ui-sidebar` 行 + `insert` 本地 fork 行」启用，默认 `two-column`、`DSH_BOTS_SIDEBAR_SHELL=official` 回退（[R6 报告](../audit-2026-12-28-r6-report.md)）。

## 建议的最小上游接口

1. `SlotMap` 增加可选子槽 `sidebar.rail.list`（`kind: 'keyed'`, `scope: 'root'`，key 为 panel id）：由 `sidebar` 占据者声明，feature 插件用 `key: <panelId>` 注册右列内容；官方包保留 `sidebar.panellist` 的 `id`/`order`/`label`/图标注册不变。
2. `ui-sidebar` 提供 `two-column` 布局（可选配置或内置默认）：`56px` rail（`SIDEBAR_COLLAPSED`）+ 右列（总宽 − 56，默认 224；拖拽 264–420 → 208–364），选中态的 `sidebar.panellist` 项决定右列内容；「对话」项继续渲染同一 `sidebar.workspaces` 实例（不卸载），其他项渲染 `sidebar.rail.list` 的 keyed 条目（**fork 专属槽位**：官方现在没有，合入后 `sidebar.rail.list` 迁移为官方子槽，语义与 keyed 条目不变）；没有 keyed 条目的入口不渲染二级列，只留 56px rail（rail-only，主区左缘 = rail 右缘），有二级但数据为空的列表仍占两列；rail = 固定一级入口 + 用户 pin 的面板，More 只列未 pin 的面板。布局宽度（`ui-layout`）配合 fork：`hasRailList` 由运行时 slots 决定，rail-only 时第一列固定 56px 且不改写用户拖拽偏好。
3. 其余 `sidebar.*` 子槽位（`brand.mark`/`brand.name`、`toggle.badge`、`panellist.actions`、`settings`、`footer.action`、`session.action`）与折叠/抽屉/桌面平台行为保持不变。

参考实现：`plugins/dsh-bots/fork/ui-sidebar/src/client/SidebarRoot.tsx`（约 40 KiB 的 client bundle；`SidebarRoot.module.css` 仅消费 `--dsw-alias-*` / `--dsw-specific-sidebar-fill` / `--dsh-sidebar-*` 变量）。

## 迁移路径

上游合入后，删除 `plugins/dsh-bots/fork/ui-sidebar/`、`cordis.patch.yml` 中的 `ui-sidebar` disabled 行与 `ui-sidebar-two-column` insert 行；`@matter/dsh-bots` 的 Client 面不需改动（它只注册公开 `sidebar.panellist`/`sidebar.panellist.trailing`/`main`/`sidebar.rail.list` 与 `matterDetailBlocks`）。
