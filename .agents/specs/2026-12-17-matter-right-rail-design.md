# Matter 可复用右侧栏组件设计

状态：已实现（`@matter/ui-right-rail`；主页 `@matter/ui-workspace-hub` 0.5.0，`@matter/ui-matter` 中央面板共用）
日期：2026-12-17（评审修复与幽灵滚动条：2026-12-18）
依据：[官方右侧栏调研](./2026-12-17-right-sidebar-research.md)

## 1. 定位与边界

- 右侧栏是 **Matter 可复用的前端组件**，不是主页专用面板；主页和其他以 `main` 槽出现的 Matter 功能共用。
- 组件包位于 `packages/client/ui-right-rail`（`@matter/ui-right-rail`），只依赖 React 和 DSH CSS 主题 token。它不是 DSH 插件，不注册 slot，不调用 `ctx.sidebarRight` 或 `ctx.layout`，也不包含网络请求、投影读取或业务数据；只含布局、UI 状态和滚动显隐计时器。
- **负责**：打开/收起、活动 tab、宽度与响应式、tab strip、内容区滚动、焦点/ARIA、主面板 header 的开合按钮、幽灵滚动条的滚动显隐 hook。
- **不负责**：读取 timeline/token/工作树、决定选中哪个 Session/Issue、路由、业务状态恢复、官方 DSH 文件/终端/浏览器标签。
- **不是官方 `dsh-client-ui-sidebar-right` 的替代品**。DSH 右侧栏属于 conversation；本组件属于 Matter 的主页面。两者不共用 store、localStorage key 或快捷键。
- 一个主面板实例只有一个 `RightRail`；`useRightRail` 每次调用持有独立状态，无全局单例。主页和另一功能不能互控对方的 rail。
- 现有 `@matter/ui-matter` 的中央面板与 `@matter/ui-workspace-hub` 主页均以 `RightRailLayout` / `RightRail` / `RightRailToggle` 使用本组件；一个 `main` 面板一个实例。官方 `ctx.sidebarRight.openResource` 行为不变。

## 2. 与官方对齐的开关落点

- 主面板 header 右侧操作区的末端放 `RightRailToggle`（官方对应 `conversation.session.header.corner`），在主页里顺序为快捷键提示 → 刷新 → 右栏按钮。它是单独的 28×28 紧凑图标按钮，不并入刷新/快捷键文字组。
- 图标使用主题 sprite 的 `dsw-icon-panel-left-outline-regular` 并镜像 `scaleX(-1)`，对应官方 ExpandButton 用左侧栏图标镜像的做法；颜色 `label-secondary`，hover 背景 `interactive-bg-hover`，28px 方形圆角 `radius-sm`，使用 focus ring token。
- label 由调用功能的 locale 字典给 `RightRailLabels.expandAria`；中文为“打开右侧栏”。按钮设有 `aria-label`、`aria-controls`、`aria-expanded`（`title` 是补充）。不支持快捷键元数据（`aria-keyshortcuts`）与官方 Tooltip。
- **关闭时**：按钮可见；点击展开。
- **push 展开时**：按钮 `disabled` 且 `display:none`（布局不保留其宽度），收起由 strip 末端的按钮负责。
- **overlay 展开时**：按钮保留挂载但 `disabled`、`visibility:hidden`、`pointer-events:none`，保留 28px 占位避免 header 跳位。
- 打开时焦点进入活动 tab；没有 tab 进入收起按钮。通过 strip 收起后，焦点还回 `aria-controls` 指向同一个 rail 的 header 开关。通过卡片入口关闭时焦点留在该卡片按钮。
- 右栏顶部没有独立 header/title row：顶部是 38px strip（10px 顶部留白 + 28px 控件带），左起 tab chips，末尾是同一个镜像图标的收起按钮。**不使用** split/add/fullscreen 控件。

## 3. 布局与状态

### 3.1 两栏布局

- 调用结构：`RightRailLayout` 提供主内容帧 + 右栏；主内容 header 放 `RightRailToggle`；正常时主内容有项目栏 + 会话栏，右栏是打开后才占空间的第三列。
- 关闭时右栏 `hidden` 且普通 tab body 卸载，主内容使用可用宽度；没有空列或留白。
- 打开时由 `ResizeObserver` 实测 frame 内容宽度（`getBoundingClientRect().width`），与当前 `rail.width` 和 `minMainWidth`（默认 390）比较：`frameWidth - railWidth < minMainWidth` 为 **overlay**，否则为 **push**。没有 ResizeObserver 时退回 `window.resize`；首次量到 0 的隐藏/SSR 状态按 push（`railNeedsOverlay(0, …) === false`）。
- **push** 的网格是 `minmax(0,1fr) var(--matter-right-rail-width)`，主区按 rail width 变窄，右栏不是 overlay；frame 800 不再是阈值。
- **overlay** 时布局减为一列，右栏 `position:absolute; inset:0; z-index:30; width:100%` 覆盖整个 frame，主区保持原宽度。此时主区 `inert` 且 `aria-hidden="true"`；关闭或 resize 回 push 时移除。主区的 DOM 与滚动不销毁，overlay 期间不接收键盘焦点或指针。
- 页面改变 `rail.width`、拖动窗口或容器大小都会使 mode 重新计算；`RightRailLayout` 显式提供 `minMainWidth?`。此判定与官方以整窗 <768px 决定 fullscreen 不同，因为组件只得到主面板 frame 且宽度可变。
- 390px 宽时是 overlay 而不是把主区压窄；无横向溢出。窗口级 DSH sidebar 仍独立于本组件。
- 主区与右栏 body 是各自独立的滚动列（`overflow-y:auto`），strip 固定；overlay 的 `.main` 与 `.rail` 同宽覆盖。两列滚动条都是幽灵样式：`useGhostScrollbar` 在滚动时写入 `data-scrolling` 约 900ms 后清除；轨道与静止 thumb 透明，滚动中或 `:focus-within` 显示主题 thumb；WebKit 用 `::-webkit-scrollbar`，Firefox 由 `@supports not selector(::-webkit-scrollbar)` 走 `scrollbar-color` 回退，令牌沿用 ui-theme 的 scrollbar skin。

### 3.2 官方几何基线

- 面板：背景 `--dsw-alias-bg-base`，`--dsw-alias-label-primary` 文本，左缘 `0.5px solid var(--dsw-alias-border-l4)`；不是 raised card，无外投影。
- strip：38px 高，padding `10px 6px 0 10px`，gap 4px；tabList 横向 `overflow-x:auto`，隐藏滚动条（可由键盘把焦点滚入视口）。
- tab chip：28px 高，80–170px 宽，padding `0 10px`，圆角 `radius-sm`，文字 `label-secondary`，13px（`--dsw-font-xs-13`）/1 行高（显式 line-height:1 对齐）；hover 为 `interactive-bg-hover`；active 为 `label-primary` + `--dsw-alias-markdown-tag`。只有一个 tab 时用 `quiet tab`（min/max 放宽、无 active 背景）。
- 按钮：收起和 header 开合均 28×28 无边框圆角按钮，图标 15px，颜色 `label-secondary`，hover `interactive-bg-hover`，focus ring 使用 `--dsw-focus-ring-width` 与 `--dsw-alias-state-business-primary`。
- 右栏内容由 `role=tabpanel` 的 tab body 填充，内容自带内边距和滚动；`prefers-reduced-motion:no-preference` 才启用颜色过渡。`pointer:coarse` 下控制和 tab 至少 36px 高。
- 颜色/字体/圆角只用 DSH token；没有字面颜色或字面字号（固定 px 仅用于布局/几何尺寸）。

## 4. API 与状态

```text
const rail = useRightRail({ defaultOpen?, defaultTab?, defaultWidth?, minWidth?, maxWidth?, storageKey? })
rail.open / activeTabId / width / panelId
rail.toggle() / close() / openTab(id?) / setActiveTab(id | null) / setWidth(px)

<RightRailLayout rail={rail} minMainWidth={390}
  railElement={<RightRail rail={rail} tabs={tabs} labels={labels} ariaLabel?/>}>
  ...
  <RightRailToggle rail={rail} labels={labels} />
</RightRailLayout>
```

| 项 | 行为 |
|---|---|
| `RightRailTab` | `{ id, title: ReactNode, icon?: ReactNode, content: ReactNode, keepMounted?: boolean }`。数据由调用方提供；`title`/`content` 经调用方字典或业务数据生成 |
| `RightRailLabels` | `expandAria`, `collapseAria`, `tabsAria`, `emptyTitle?`, `emptyBody?`；组件不读 locale |
| width | 默认 360，min 300、max 520；hook 的 `setWidth` 与持久化值被 clamp。无拖拽 resizer |
| `storageKey?` | 仅当传入时以 localStorage 保存/恢复 `{open, activeTabId, width}`。主页未传入；无跨设备同步 |
| 关闭 | `open=false`；tabs、activeTabId、选中业务对象保留；普通 body 卸载，已访问且 `keepMounted:true` 的 body 保持挂载而隐藏 |
| 切 tab | 当前选中 body 渲染；其他普通 body 卸载；`keepMounted` 的已访问 body 隐藏保留 |
| activeTab 失效 | 找不到 activeTabId 时 UI 退回第一个 tab 或空态，不抛错；不自动修改 controller 的 activeTabId，点击/调用 setActiveTab 后同步 |
| 空态 | 没有 tabs 或 active 不存在时显示调用方的 empty 文案与 panel glyph；strip 保留收起按钮 |
| `RightRailToggle` | 关闭时显示；open 时 disabled；push 隐藏，overlay 保留布局占位并不可见 |

## 5. 可访问性、焦点与键盘

- tab list 用 `role="tablist"`，tab 为 `role="tab"`、`aria-selected`、`aria-controls`，面板为 `role="tabpanel"` + `aria-labelledby`。单 quiet tab 仍保留 tab 语义与唯一可达 tab stop。
- manual activation：ArrowLeft/Right 循环，Home/End 到两端；移动焦点不选中；Enter/Space 走原生 button click 选中。选中 tab 的 `tabIndex` 为 0，其他为 -1；tabpanel `tabIndex=0`。
- 打开时聚焦活动 tab/collapse；关闭时只有 strip 收起按钮触发的关闭才把焦点还给对应 `aria-controls` 的 header 开关。useEffect 只在 open 变化时做迁移。`wasOpen`/`restoreFocusOnClose` 记录状态。
- overlay 下 `.main` 的 `inert`/`aria-hidden` 把被覆盖的主区从焦点和可访问性树移除；主区中的 header toggle 不再可达。关闭后恢复。
- 这不是覆盖整个 DSH shell 的模态焦点陷阱：其余可见 chrome 仍可聚焦；没有遮罩，也没有 Escape 关闭。overlay 占满主面板并保留 tab strip 的显式收起按钮。
- 收起后未保留的 body 被卸载，所以其 DOM 输入/滚动状态不会保留；“重新打开保留选中业务对象和活动 tab id”由 controller 做到。需要保留表单/滚动则使用 `keepMounted:true`。

## 6. 有意不做（v1）

- 多 pane split、浮动窗口、tab 拖拽排序、拖到 pane、fullscreen 按钮、add/close tab 管理、宽度 resizer。
- 全局快捷键与 `aria-keyshortcuts`；快捷键仍由功能所有者注册到 DSH，组件不监听 keydown。
- 官方 DSH 的 files/terminal/browser 标签内容。需要这些时仍通过官方会话右栏的入口/resources 打开。

## 7. 主页接入（已实现）

- `HomePage.tsx` 使用 `useRightRail`（默认 340，范围 300–520，初始收起）、`RightRailLayout`、`RightRailToggle`、`RightRail`。`overview` tab 的 content 是 `SessionDetails`，有 Timeline 投影时追加只读 `timeline` tab（`keepMounted: true`）。
- 主面板 header 顺序：快捷键提示 → 刷新 → `RightRailToggle`。push 展开时按钮 `display:none`，overlay 展开时按钮 `visibility:hidden; pointer-events:none` 占位；strip 收起按钮控制关闭，收起后焦点回 header 开关。卡片入口打开时 focus 落活动 tab。
- 卡片展开按钮是上下文入口：选中该 session 并 `rail.openTab("timeline")`（无 Timeline 时退回 `"overview"`）；同一 session 同一 tab 已打开时再次点击调用 `rail.close()`。关闭后选中 session 保留（卡片仍带 data-selected），再次打开恢复；换项目/清空筛选仍沿用既有上下文逻辑。
- Forge worktree follow 在 `rail.open && selectedSession 有工作树` 时建立，Timeline follow 在 `rail.open && activeTabId === "timeline" && selectedSession 有 Timeline` 时建立；关闭、换选择、卸载 abort + release，重开重建。普通 tab body 关闭后卸载，`keepMounted` 的 Timeline body 保留已访问状态。
- 会话列表容器为 `div role="list" aria-label="会话"`，`SessionCard` 根为 `div role="listitem"`；经 DSH list slot 渲染时 `ul` 不再接收 `div[data-slot]`/`div[data-slot-item]` 包装。没有 slot 的 SSR/tests fallback 同样使用该角色结构。
- 主页内部 `.page` 为 2 列 `minmax(160px,200px) minmax(0,1fr)`（gap 24、padding `--hub-page-top` 24px / 48px，窄屏 16px）；main 的 `@container hub` ≤800px 把项目栏放顶部，≤640px 收 padding/隐藏 rail summary；macOS 桌面端按 `--dsh-frame-top-clearance` / `--dsh-frame-leading-clearance` 避让系统按钮。这个容器查询只管主页内部布局，右栏 push/overlay 由共享 RightRailLayout 的 frame 测量决定。
- 刷新按钮：pending 时显示“刷新中…”并 disabled + `aria-busy`；重复点击由 ref 守护。`runtime.refreshList()` reject → 页头 dataNotice 中 `role="alert"` 显示“刷新失败” + “重试”，console.warn 保留；重试清旧错误，成功/拒绝后按请求 token 清理（unmount 后不 setState）。逐会话投影加载/读取失败提示仍独立存在。
- 空态区分：`workspaceCount===0 && totalSessions===0` → “还没有工作区”；有工作区但会话 0 → “暂无会话/在左侧栏新建会话…”；筛选/项目无匹配 → “没有符合条件的会话” + 清除。`time.justNow` 字典键用于 <60 秒的“刚刚/Just now”，helper 不再硬编码文案。
- 清除的旧死代码：`Header.headerData`、`runtime.startJobSearch`、未用时区/分组/旧详情 locale 键（`detail.reportUncertainties` 等）。

## 8. 验证记录

- `pnpm --filter @matter/ui-right-rail run typecheck`、`pnpm --filter @matter/ui-workspace-hub run typecheck` 通过。
- `pnpm exec vitest run packages/client/ui-right-rail/tests packages/client/ui-workspace-hub/tests`：5 个文件、32 项通过。RightRail 11 项（含动态 threshold、inert overlay、普通关闭卸载/keepMounted 保留、storage、双实例）；Hub 21 项（model 11、apply 5、SSR 4、刷新反馈交互 1）。
- 包 build：`@matter/ui-workspace-hub/lib/client.js` 约 154 KB、2 个 scoped stylesheet；`@matter/ui-right-rail` 的 `tsc -b` 通过。
- 真实隔离 DSH `0.3.0-rc.3` Web 宿主（复制真实 sessions/workspaces/storages，启用 Timeline + Forge bundle）+ Chrome：
  - 实测 1024 视口 frame 744：340 宽右栏为 push（404 + 340）；786 视口 frame 730：push（390 + 340）；785 视口 frame 729：overlay（主区 729、rail 729，inert）；768 frame 712：overlay；390 frame 390：overlay。动态阈值是 `frame - width < 390`，不是固定 800。
  - 390 overlay 打开：rail 390×796、main 同宽 390 被覆盖，main `inert` 且 aria-hidden true；对底层“全部会话”按钮调用 `focus()` 不改变 activeElement（仍是收起按钮，底层 85 个控件全在 inert 子树）；关闭后 inert/aria-hidden 移除，header 开关回焦；无横向溢出。
  - list DOM：`DIV[role=list][aria-label=会话] > DIV[data-slot=workspaceHub.session.card][display:contents] > DIV[data-slot-item][display:contents] > DIV[role=listitem][data-status]`；页面无 `ul` 直接包 slot 包装。Chrome AX 仍报 list/listitem。活动与变更请求继续用普通 `ul/li`。
  - 关闭 lifecycle：选 `调研dsh的右侧栏的布局是否可` 后右栏 1 个 tabpanel、计划正文存在；收起后 tabpanel 0、计划字样消失、data-selected 保留；重新点 header 开关后 tabpanel 1、计划恢复；等待后 Forge follow 显示“相对起点 36 个文件 · +5741 −0”。
  - 浅色与深色主题、1470 默认 push、390/768/785/786/1024/1470 的 `scrollWidth === innerWidth` 已检查；当时注册的快捷键往返切换正常。
- 刷新 pending/拒绝/重试及清 alert、无工作区/无会话空态、中英文 justNow 由 jsdom/SSR 测试验证；真实 Chrome 未注入失败响应，也未在真实触屏/Windows/Linux 复测。

当前限制：共享组件已由 `@matter/ui-matter` 与 `@matter/ui-workspace-hub` 使用；官方 files/terminal/browser 标签仍回到会话右栏。未实现多 pane、浮层、拖拽排序、宽度 resizer、tab 添加/关闭管理、完整应用 shell 焦点陷阱、遮罩或 Escape 关闭。主页 bundle 内联共享组件构建产物；本环境网络安装仍受限，未进行 clean install。
