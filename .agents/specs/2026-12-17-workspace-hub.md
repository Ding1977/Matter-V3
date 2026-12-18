# DSH 主页中央面板插件 · 实现规格

状态：已实现，对应 `@matter/ui-workspace-hub` 0.5.0；共享右侧栏由 `@matter/ui-right-rail` 提供
目标运行时：DSH `0.3.0-rc.3`
包名：`@matter/ui-workspace-hub`

## 1. 目标与边界

“主页”是 DSH 的一个中央面板：左侧项目栏筛选工作区，中间是会话卡片列表，右侧是可收起的共享 Matter RightRail（「会话面板」与只读「时间线」标签）。栏在打开前不占宽度，由主面板 header 的右栏按钮展开；入口保持 DSH 原有的左侧栏，不替换它，也不改写会话、工作区、Timeline 或 Forge 的数据。

当前范围：项目筛选、时间分组与折叠、会话卡片、左栏会话搜索与添加工作区、归档可见性、原生会话/工作区菜单、Pin/Archive 快捷动作、悬停卡、只读 Timeline 与共享右栏；工作区/会话写操作复用原生菜单与确认对话框。没有拖拽排序、主页内新建会话入口或工作区管理视图。

## 2. 页面布局与 DSH 设计复用

### 2.1 三栏

| 栏 | 内容 |
|---|---|
| 左：项目栏 | `主页` 标题、搜索/视图选项/添加工作区按钮、副标题与工作区/会话总数、`全部项目` 与工作区列表（会话数字默认显示，悬停或聚焦时让位给幽灵 `...` 原生菜单按钮）、搜索输入与结果、工作区创建错误提示 |
| 中：会话栏 | `会话` 标题与当前项目范围、工作树已检查摘要、快捷键提示、刷新与 `RightRailToggle`、内联计数的状态筛选标签、按 `今天 / 昨天 / 更早` 分组的时间组与 3×3 会话卡片（展开按钮直接打开时间线侧栏） |
| 右：共享右侧栏（打开时） | `@matter/ui-right-rail` tab strip、「会话面板」（计划/最近报告、运行统计、活动摘要、工作树与变更请求）和「时间线」（只读 Timeline 任务树/报告/讨论）；未选中会话时显示 guide 空态；初始收起 |

主内容在共享 `RightRailLayout` 内按可用宽度布局：右栏默认收起（hidden、零宽度）；打开时 `ResizeObserver` 实测 frame 宽度，若 `frameWidth - 340 < 390` 则覆盖主面板的 overlay，否则 push 出 340px 的第三栏（阈值约 frame 730，不是固定的 800）。overlay 时主区同时 `inert` 且 `aria-hidden=true`，不能聚焦或操作被覆盖的控件；关闭或回到 push 时移除。主页内部 `.page` 恒为“项目栏 + 会话栏”两列（默认 `minmax(160px,200px) minmax(0,1fr)`，gap 24）；main 的 `@container hub` ≤800px 时项目栏移到顶部成为可横向滚动的项目条，≤640px 再收 padding、隐藏 rail summary。最小验收宽度为 390 CSS px。macOS 桌面端 `html[data-platform='darwin']` 在应用侧栏折叠时按 `--dsh-frame-top-clearance` 与 `--dsh-frame-leading-clearance` 避让窗口红绿灯与外壳控制。

页头统计保持全页口径；项目筛选只影响中间卡片列表。左栏时间分组按本地日期划分，置顶优先、组内按更新时间排序；状态或进度变化不改变排序位置。工作区归属由左栏和卡片的项目标签表达。

### 2.2 官方样式与图标

插件不能直接 import 其它 Client 包。按 DSH 的 `practices.md` 约定，复制并保留以下官方组件的样式/几何，类名放在本包的 CSS module 中，使用 DSH 令牌而不是字面颜色：

- `StateDot`：会话状态列使用 StateDot 实心点/语义色/ongoing loader（复制自 `dsh-client-ui-primitives/src/client/StateDot.module.css`）作为 `role=img` 图标，带可读标签与 tooltip；状态文字在悬停卡和筛选计数中可见。
- 会话卡 3×3 网格：横向状态/内容/操作三列、纵向标题/模型/内容时间线三行；状态列含 StateDot、官方 Timeline `play-outline`/`pause-outline`/`check-outline` 图标与 Forge `branch-outline` + 生命周期 glyph；内容列含标题+项目、模型+指标 slot、Timeline 分段进度/当前任务/阻塞/活动/最近报告；操作列含快捷 Pin/Archive ghost 按钮、原生 `...` 与展开时间线按钮。`StatsPills` 指标只在卡片显示轮/步、总量 token 与缓存命中；缓存读写分项在右栏运行统计。
- 右栏 chrome 由独立的 `@matter/ui-right-rail` 提供：按官方 `dockkit` tab strip / tab chip 与 `sidebar-right` 的表面几何实现 38px strip、28px quiet/active chip、`--dsw-alias-markdown-tag` 激活态、`--dsw-alias-bg-base` 面板、`--dsw-alias-border-l4` 左缘、focus ring 和开合按钮，并由本包以 `RightRailLayout` / `RightRail` / `RightRailToggle` 使用。该共享组件不是官方 `RightbarRoot` 的引用；官方 `RightbarRoot` 在主面板 `activePanelId !== null` 时固定隐藏，因此共享组件只承载 Matter 自己的选中会话面板。
- 共享组件样式也遵循主题 token：没有字面颜色或字号；其宽度（默认 360，主页使用 340，范围 300–520）通过 CSS 自定义属性传入布局。主页主区、共享右栏 body、横向项目条与 Timeline 的滚动条为幽灵样式：通过 `useGhostScrollbar` 滚动期间显示主题 thumb，静止时透明。
- 共享 RightRail 的 overlay 隔离、阈值纯函数 `railNeedsOverlay(frameWidth, railWidth, minMainWidth)`、键盘/焦点、`keepMounted` 约定在 `@matter/ui-right-rail` README 与设计文档维护；主页只消费它们。

字体使用 `--dsw-font-*` 组合令牌，颜色用 `--dsw-alias-*`，圆角用 `--dsw-radius-*`，页面容器用强制的 DSH 字体族；没有字面颜色和字面字号。

### 2.3 会话卡片插槽

`main` 注册声明子槽 `workspaceHub.session.card`（list，root scope）；`SessionCard` 这个入口再声明子槽 `workspaceHub.session.card.metrics`（list，root scope）。

- `main` 的 owner 对每张可见会话卡调用 `props.renderSlot("workspaceHub.session.card", cardOwner)`；`cardOwner` 包括 session、selected、dict、locale、now、worktreeCheck、projectName、detailId、panelOpen、homePath、菜单绑定与回调。没有 slot 运行时的 SSR/单测 fallback 直接渲染 `SessionCard`。
- 卡片入口 id 为 `base`，渲染 3×3 网格里的状态/内容/操作单元格与快捷动作；指标行由 `props.renderSlot("workspaceHub.session.card.metrics", { session, dict })` 渲染，入口 id 为 `official-stats`。
- 两个入口都经 `ctx.slots.inject(...)` 注册，随父槽声明/折叠走 DSH 的 disposer 生命周期；以后其他插件可在不替换主页和卡片的前提下给这两个 list 槽加内容。已用真实页面 DOM 的 `[data-slot]` 核对卡片指标不是 fallback。
- DSH list slot 的条目由 `div[data-slot]` 与 `div[data-slot-item]`（`display:contents`）包装；会话列表容器用 `div role="list"`、卡片根用 `div role="listitem"`，不再把 `<li>` 经 slot 放进 `<ul>`。主页里不经 slot 的活动项/变更请求仍是普通 `ul/li`。

## 3. 插件契约

| 能力 | DSH 契约 | 本插件的值 |
|---|---|---|
| 中央页面 | `main` keyed 槽 | `key: "workspace-hub"`；`children.workspaceHub.session.card` |
| 会话卡片 | `workspaceHub.session.card` list | `id: "base"`；`children.workspaceHub.session.card.metrics` |
| 卡片指标 | `workspaceHub.session.card.metrics` list | `id: "official-stats"` |
| 左侧入口 | `sidebar.panellist` list | `id: "workspace-hub"`、`order: 5`、locale thunk 的“主页”标签与自定义 house SVG |
| 文案 | `ctx.locale.register` | 命名空间 `workspaceHub`，`zh`/`en` |
| 快捷键 | `ctx.shortcuts.register` | `workspace-hub.toggle`，见 §4 |
| 可选服务 | `ctx.inject(["jobs"])`、`ctx.inject(["remote.forgePanel"])` | 缺失时只隐藏依赖它的块 |

`inject` 为 `slots`、`locale`、`layout`、`shortcuts`、`sessions`、`uiWorkspace`、`remote`、`contextMenus`、`workspaces`。可选 `jobs` 与 `remote.forgePanel` 通过 `ctx.inject` 在运行时获取，缺失时静默降级。包有两个入口：Host 入口 `src/index.ts` 仅导出无行为的 `apply`/`name`，没有自定义 Remote 或 Host 聚合器；浏览器入口由 `dsh.client` 和 `cordis.patch.yml` 发现。页面依赖共享纯 React 包 `@matter/ui-right-rail`（workspace 依赖，在客户端 bundle 内联），它不消费 DSH 服务；页面数据和交互均在 Client 完成，不读取其它插件的 DOM、不覆盖根主题、不向 `document.body` 追加节点。右栏通过 `RightRailToggle` 放在主面板 header 操作区（快捷键提示、刷新之后）；关闭时可见，打开时桌面隐藏、窄屏保留隐藏且 disabled 的占位。

导航：侧栏点击入口选择 `workspace-hub` 面板而不更改当前会话；卡片标题调 `ctx.uiWorkspace.openSession(sessionId)`；卡片展开按钮选中该会话并调用 `rail.openTab("timeline")`（无 Timeline 时退回 `"overview"`），同一会话同一标签已打开时再次点击则 `rail.close()`。右栏收起保留选中上下文和活动 tab。离开本页时 slot 子树卸载，React effect 会取消 Forge/jobs/Timeline 订阅并释放 retain 引用。

## 4. 快捷键

| 字段 | 值 |
|---|---|
| id | `workspace-hub.toggle` |
| 标签 | `打开主页` / `Open Home` |
| defaults | 两修饰键：`desktop:macos`、`desktop:windows` 为 `{ code: "KeyH", modifiers: ["primary", "shift"] }`（⇧⌘H / Ctrl+Shift+H）；`desktop:linux`、`web:macos`、`web:windows` 为 `{ code: "KeyL", modifiers: ["primary", "shift"] }`；`web:linux` 无默认值 |
| regions / modals | `["page","editable"]` / `[]`；desktop 优先路径另由 `resolve` 拦截模态和 terminal |
| 行为 | 当前 panel id 是 `workspace-hub` 时 `selectPanel(null)` 回到当前会话，否则 `selectPanel("workspace-hub")`；`context.modal !== null` 或 `context.region === "terminal"` 返回 `pass` |

DSH 快捷键服务把 `primary+H` 视为保留（web 与 desktop Linux），因此桌面 macOS/Windows 用 Home 助记 `Mod+Shift+H`，其他已支持 profile 用同形的 `Mod+Shift+L`。两条组合都不与官方默认冲突（`session.archive` 的 `Mod+Shift+A`、`session.toggleRead` 的 `Mod+Shift+U`、web 端 `sidebar.right.toggle` 的 `Mod+Shift+B`、`session.fork` 的 `Mod+Shift+F`、`workspace.openLocal` 的 `Mod+Shift+O` 均使用其他键位），且不再使用三修饰键组合。`web:linux` 的白名单只允许单主修饰或受限标点组合，不接受该两修饰组合，所以不设默认，用户仍可在快捷键设置中绑定。页面提示读 `ctx.shortcuts.catalog` 的实际生效键位。

## 5. 数据来源与口径

| 页面信息 | 来源 | 口径 |
|---|---|---|
| 列表身份、项目、置顶 | `useSessions` / `useWorkspaces` | 以 `useSessions.ids` 为成员；排除 archived、subagent 和 side 会话；不在列表中的记录不进入页头 |
| 状态 | `useSessionStatus` | `pendingInteraction` → 等待类；否则运行的为运行中；未读完成、失败、空闲分别处理；等待文案按官方状态类别显示 |
| 计划 | `timeline` 投影 | 只测 `activeTreeId` 的当前树；独立实现原 `measureAll` 的加权规则，`retired` 不参与；无活动树不产百分比 |
| 轮次/步数 | `sessionStats` | 完整日志的已关闭步与轮；`steps === 0` 时不显示统计 pill |
| Token | `tokenUsage` | 四桶互斥，输入总量 = 未缓存输入 + 缓存读取 + 缓存写入；pill 的消耗总量再含输出 token |
| 缓存命中 | 由 `tokenUsage` 按官方 `formatCacheHitPercent` 公式计算 | `cacheRead / (uncachedInput + cacheRead + cacheWrite)`，复用官方防“部分命中显示 100%”的舍入；无 prompt token 不显示；缓存读写另列 |
| 模型 | `modelSelection.lastUsed` / `next` | 行内和“最近使用”只用 `lastUsed`；有下一次且不同则详情列“下次使用”；显示投影的 provider/model id，不查目录 |
| 活动 | `jobs` 名册、`agentTeam`、`subagentCatalog` + `subagentTiming` + 子会话状态 | 三类分别展示；活动数量不是百分比；只对当前可见会话 `watchRows` |
| 工作树身份/变更请求 | 会话摘要的 `forgeWorktree` / `forgeChangeRequests`，以及 `remote.forgePanel.changeRequestStates` 的 baseline/changed 帧 | 工作树按路径、变更请求按 URL 去重；需处理用 Forge 的 failure / changes-requested / conflicting 判定 |
| 工作树检查 | 用户选中带工作树的会话时，`sessions.retain` 后 `await ready`，`openState === "open"` 时读 `forgePanel.follow(sessionId, signal)` | 提取 `checkout`、`missing`、`restoration`、`creation.phase`、`failure` 和 `local.files` 分支范围的增减/未跟踪/omitted；关闭、换选择、刷新时 abort 并 release |

`refreshProjections` 只对可见会话调用一次，摘要与完整投影按 key 合并，显式值优先。没有普通列表行上的 `sessions.retain`。工作树面板打开时会保留一份会话引用，这是用户主动选择该会话面板的代价。

### 5.1 Timeline 与报告

活动叶的进度按 `done[0]/done[1]`，组按同级 `timeShare / 最大同级 timeShare` 加权；组状态依次考虑全部完成、有 active、有 blocked、有 paused。分段为 done / active / pending / blocked，进度上限 0.9999，全部完成才为 1。行内显示总百分比、当前 active 叶和单独的阻塞说明。最近报告取最新且非 `no-activity` 的一条，只显示一行 progress 片段。`measureAll` 是 Timeline 内部实现，没有公开服务；升级 DSH 后需要重新对照。

### 5.2 工作树范围

Forge 的 `local` 是 `branch` 范围，相对分叉点包含已提交与未提交、未跟踪内容，界面叫“相对起点”，不叫“未提交”。不在浏览器执行 Git、不扫描仓库，也不为所有冷会话检查；页头初始显示 `已检查 0/y`，选中后更新的已检查/有变更/缺失按唯一路径计数。检查错误不是成功的已检查。没有页头新鲜度、自动过期或断流后的过期提示。

## 6. 状态、交互与可访问性

- 首次加载显示骨架屏；加载完的项目/状态/进度逐个补入。`projectionErrors > 0` 时页头显示“n 个会话读取失败 · 重试”；失败行隐藏不可信字段但保留身份和其他数据。无 Timeline 时不显示进度条、进度筛选、阻塞计数。无 Forge 时隐藏工作树组和对应筛选项。
- `今天/昨天/更早` 组可折叠；状态、进度、工作树变化不重排卡片。主面板 header 的 `RightRailToggle` 打开共享右栏（`aria-expanded`、`aria-controls` 指向右栏生成 id）；打开后焦点落到活动 tab 或空态的收起按钮，push 时 header 按钮隐藏，overlay 时保留隐藏占位；strip 末端收起按钮将焦点还给 header 开关。overlay 时主区 inert/aria-hidden。卡片展开按钮是上下文入口（`aria-expanded = selected && rail.open`）；标题按钮才是打开会话。刷新会重新读取列表与投影、重建变更请求流并在右栏打开时重建当前选择的 Forge/Timeline 流；不会在浏览器里执行 Git。
- 刷新期间按钮显示“刷新中…”并 disabled + `aria-busy`，进行中重复点击被忽略；`runtime.refreshList()` 失败时，页头 dataNotice 显示 `role="alert"` 的“刷新失败”和“重试”，成功/重新开始后清除旧错误。普通 tab 内容在右栏收起后卸载，`keepMounted` 的「时间线」保留已访问 body；选中上下文与活动 tab id 保留；相对时间的“刚刚/Just now”由 `time.justNow` locale 键提供。
- 右栏会显示选中会话的完整标题；时间组之外的被截断文本不在 title 里作为唯一通路。工作树路径在右栏可换行到完整。会话卡状态以带可读标签与 tooltip 的 StateDot 图标呈现；进度条有 `role="progressbar"`、`aria-valuenow` 和可读标签；图标均带 `aria-hidden` 或可读 `role=img` 标签。
- 浅色和深色模式、390/768/785/786/1024/1470 px 视口都已在实际 DSH web 页面打开查看。右栏宽 340 时：1470 为主区 850 + 340 的 push；1024（frame 744）为 404 + 340 的 push；786（frame 730）为 390 + 340 的 push；785（frame 729）与 768（frame 712）、390（frame 390）为 overlay。390 overlay 打开时 `.main` 带 `inert` + `aria-hidden=true`，底层 85 个控件不可聚焦（focus 请求不改变 activeElement），header 开关保留隐藏、disabled 的 28px 占位；关闭后 inert/aria-hidden 移除、header 开关回焦，`scrollWidth === innerWidth`。项目条横向可滚动，无整页横向滚动。不使用依赖 hover 的唯一信息通路；`@media (pointer: coarse)` 把主要按钮/标题命中高度提升到 36px（真机触屏未验证）。
- `prefers-reduced-motion` 时关闭 StateDot 的自旋/呼吸动画。

### 6.1 失败状态

| 情况 | 表现 |
|---|---|
| 无工作区且会话数为 0 | “还没有工作区”空态 |
| 有工作区但会话数为 0 | “暂无会话”，提示在左侧栏新建会话；不显示“还没有工作区” |
| 项目/筛选下无匹配 | “没有符合条件的会话”与清除筛选（重置项目和状态筛选） |
| Timeline 未启用或 `activeTreeId` 无效 | 不显示计划块；不随意选树，不显示百分比 |
| 统计投影读取失败 | “读取失败”；页头数据提示可重试；无数据不展示假零 |
| 工作树检查中/失败 | 右栏显示“正在检查工作树…”；失败时行内/右栏显示“工作树检查失败”，不影响其他会话 |
| 缺失/恢复/创建/创建失败 | 来自 Forge 面板帧；右栏显示警示，收起该选择时只保留已选 check 的内存值，不算新检查 |
| 无会话面板选择 | 右栏提示“选择一个会话”，不占错误计数 |
| 会话列表加载中 | 中栏显示骨架，空态和真实卡片都等 `phase` ready 后才出现 |
| 刷新会话列表失败 | 按钮恢复“刷新”；页头显示 `role=alert` 的“刷新失败”+“重试”，保留现有内容 |

## 7. 验证记录与已知缺口

### 7.1 已执行

- `pnpm --filter @matter/ui-workspace-hub run typecheck`、`pnpm --filter @matter/ui-right-rail run typecheck` 与 `pnpm --filter @matter/ui-workspace-hub run build` 通过；`lib/client.js` 3 个 scoped stylesheet。
- `pnpm exec vitest run packages/client/ui-workspace-hub/tests packages/client/ui-right-rail/tests`：7 个文件、55 项通过（RightRail 12 项；主页 43 项：model 13、apply 8、SSR 4、刷新反馈 1、原生菜单/归档/搜索/悬停卡/快捷动作 12、Timeline 5）。
- `verify-client-packages`、`verify-client-ui-i18n`、`verify-css-selectors`、`verify-locale-metadata`、`verify-client-domain-graph`、`verify-md-wrap`、`verify-md-links`、`verify-doc-budgets` 与 `git diff --check` 通过。
- 隔离 web 宿主（复制真实 sessions/workspaces/storages 后冷启动 DSH web + Timeline + Forge）用真实 Chrome 页面查看：默认右栏 hidden、不占宽度；点主面板 header 右栏开关展开 340px 空 guide；点 `调研dsh的右侧栏的布局是否可` 的卡片入口后面板有 1 个 tabpanel 并显示计划、运行统计（后续观察到 15 轮 1017 步、缓存命中 98%）、活动、工作树和 Forge 相对起点检查（后续显示 36 个文件 +5741 −0；这些数值随当前会话变化）。收起后 tabpanel 变 0、计划正文消失、data-selected 保留，header 开关回焦；重开 tabpanel 恢复 1、计划与上下文恢复、Forge 流重建。
- 1470×约 757 的真实 Chrome 截图检查了浅色和深色；390/768/785/786/1024/1470 的 `innerWidth === scrollWidth`，左右 panel 的 push/overlay 测量与 §2.1 一致。真实页面槽 DOM 为 `DIV[role=list] > DIV[data-slot] > DIV[data-slot-item] > DIV[role=listitem]`，无 `<ul>` 直接包裹 slot wrapper；Chrome AX 仍报告 list/listitem。当时注册的快捷键在页面内往返切换正常。
- 刷新 pending/失败/重试与无会话空态由 jsdom/SSR 验证；真实 Chrome 中未注入失败响应，也未在触屏、Windows/Linux 重绑快捷键后的页面复测。
- 真实桌面 DSH 0.3.0-rc.3：插件安装并由 plugin manager 显示 active，sidebar 出现“主页”，点击打开新布局。桌面客户端代码热更新可以在重载后取到。

### 7.2 未完成或剩余限制

- 卸载验收未完成：通过 plugin_manager 临时停用后当前运行页仍能看到“主页”，一次 Cmd+R 也没有确认入口消失；随后已重新启用插件，不能宣称热卸载通过。
- 没有逐项制造真实 UI 的工作树缺失、恢复中、创建失败和 Git 不可读状态；这些由摘要纯函数测试覆盖。没有在触屏设备、Windows/Linux 或重绑快捷键后的页面复测。
- 官方右侧栏不能原样挂载：共享 `RightRail` 按官方设计实现了 tab strip chrome，但正文是主页的会话面板；不控制官方文件/终端/文档标签。若需要完整官方右栏，需要上游让 RightbarRoot 在非 conversation 主面板也可见，或提供可嵌入的 public 组件。
- 缓存命中按官方公式从 `tokenUsage` 计算，不额外证明提供方是否上报了缓存桶；缺失的缓存字段在官方投影中会变成 0，因此命中 0% 不能单独证明明确未命中。没有复制 StatsPills 的点击 dialog、Tooltip clipping、每秒速度读数。
- 模型/供应商只显示投影 id；没有本地化模型目录名或工作树新鲜度/自动过期提示；页头不汇总创建中/恢复中或检查错误。
- 未实现拖拽排序、视图配置（归档可见性之外）、新建会话入口、主页内会话操作快捷键、Schedule 行时钟标记或工作区 Rename/Delete 主页自有对话框；第三方 `sessionPanelActivities` 分栏不会自动进入摘要。
