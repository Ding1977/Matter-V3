# @matter/ui-workspace-hub

## Summary

DSH 的中央“主页”客户端插件。它用项目栏、会话卡片列和可收起的会话面板展示主页：左栏按项目筛选，中栏按今天/昨天/更早排列会话卡片；卡片与工作区行通过 DSH 原生上下文菜单操作会话/工作区，左栏支持会话搜索、添加工作区与归档可见性视图选项；会话卡片是横向“状态 / 内容 / 操作”三列、纵向“标题 / 模型 / 内容时间线”三行的 3×3 网格：左列显示 StateDot 会话状态、官方 Timeline 开始/暂停/完成图标、Forge 工作树与变更请求原生图标，中列分别显示标题+项目、模型+指标 slot、Timeline 进度/当前任务/阻塞/活动/最近报告，右列显示原生 `...` 菜单与快捷 Pin/Archive ghost 按钮、原生相对时间、展开时间线侧栏按钮；悬停卡展示工作目录、时间、Forge 工作树/变更请求和状态。主面板 header 的右栏按钮打开第三栏，汇总选中会话的计划、用量、活动和 DSH 工作树；第三栏来自共享组件 `@matter/ui-right-rail`，关闭时不占宽度。入口仍叫“主页”，不替换 DSH 原有的左侧栏。

## Use this package

包是普通 DSH bundle：`cordis.patch.yml` 插入一个无 Host 行为的插件行，`dsh.client` 让同一行加载浏览器入口。入口注册在 `sidebar.panellist`，页面注册到 `main` 的 `workspace-hub` key。默认快捷键保持两修饰键：desktop macOS/Windows 为 `Mod+Shift+H`（⇧⌘H / Ctrl+Shift+H），desktop Linux 与 web macOS/Windows 为 `Mod+Shift+L`，因为 DSH 把 `primary+H` 列为浏览器/Linux 保留组合；web Linux 没有默认值，因为浏览器快捷键白名单不接受该两修饰组合。快捷键由 `ctx.shortcuts.register` 注册，可在快捷键设置中重绑；命令 `resolve` 在模态层以及 terminal 区域返回 `pass`，覆盖 desktop 优先路径不检查 regions/modals 的情况。

会话与工作区操作通过 DSH 公开上下文菜单契约接入：会话卡片/工作区行分别绑定 `session` / `workspace` 目标，`renderFactorySlot('contextMenu.button')` 提供原生 `...` 按钮；菜单项（Pin/Unpin、Rename、Mark read/unread、Fork、Copy Session ID、Open in、Archive/Unarchive，以及工作区的 Rename/Delete/Archive all sessions/Show file location）由已挂载的 `ui-workspace` 与 `ui-open-in-app` 贡献，对话框与 Toast 由 `shell.overlay` 承载。左栏搜索按钮展开输入框，本地按标题、工作区名/路径、Session ID 匹配，并 250ms 防抖调用 `ctx.sessions.search` 获取内容命中；本地命中优先、合并后受 `sessions.searchResultLimit`（当前 20）限制，内容搜索失败保留本地结果，Escape 清空并恢复卡片列表。左栏 `+` 渲染 `directory.browser` Factory（自动选择 native/browse 目录流程），`ctx.workspaces.create({ path })` 后调用 `uiWorkspace.startSession` 打开空白会话；创建失败在左栏显示可重试/关闭的 `role=alert` 提示。点击会话标题或搜索结果调用 `uiWorkspace.openSession`；“刷新”重新读取会话列表、补齐投影、重建变更请求流并重查当前仍展开的面板工作树。

左栏滑杆按钮打开视图选项菜单，切换归档可见性：隐藏已归档（默认）、显示全部、仅已归档；选择存于 `localStorage` 的 `matter.home.archived.v1`。归档会话仍列出但灰化、虚线边框、标题与展开按钮禁用；搜索遵循当前过滤，归档搜索结果不可打开但提供“取消归档”。悬停 800ms 后显示本页悬停卡（完整标题、`~` 缩略工作目录、用 `time.ago` 模板的相对时间、工作树分支与基线、前三条变更请求/状态/检查、状态行与归档标记）。卡片悬停/聚焦（粗指针始终显示）出现 Pin/Unpin 与 Archive/Unarchive 快捷按钮：Pin 调 `uiWorkspace.pinSession/unpinSession`；Archive 调 `uiWorkspace.archiveSession`，运行中拒绝时打开主页自有的停止并归档确认对话框并再次以 `stopActivity: true` 归档；Unarchive 调 `uiWorkspace.unarchiveSession`。权限由 `useSessionAccess` 过滤，直接操作失败显示页面 `role=alert` 提示。

选中带 `timeline` 投影会话时，共享右栏在「会话面板」之外提供只读「时间线」标签；点击卡片右下角展开按钮会选中会话并直接打开该标签（无 Timeline 投影的会话退回会话面板）。面板按官方 `dsh-timeline` 几何对齐：头部/内层 Tabs（任务树、报告计数，排除 `no-activity`）、树导航（单选/多树选择与前后切换）、按状态着色的进度概览（官方播放/暂停/完成图标、分段条、大号百分比、完成项/已用时间）、带层级连线的任务树（状态 Tag、优先级、备注、小进度条、叶片 check/圆点）、任务详情（返回图标、状态 Tag、进度/权重/完成单位指标卡、描述/备注/详情、可折叠变更历史、讨论与回复）、报告卡片（按 level 色彩/左侧边条、级别/区间/摘要/来源/工具调用）与报告详情（进展/待确认/可执行事项/可折叠下级报告/讨论）、会话全部讨论、加载/空/错误态。面板不提供暂停/继续、优先级修改、讨论发送或导入/导出/删除；这些仍留在官方会话右栏。右栏打开且活动标签为时间线时，主页通过 `sessions.retain` 订阅选中会话的 `timeline` 投影面并在切换/收起/卸载时释放。页面没有新建/删除工作区管理、拖拽排序或 Timeline 编辑操作。

## Layout and design reuse

- 页面使用 DSH 颜色、字体、圆角、焦点环与图标 sprite：颜色经 `--dsw-alias-*`，字体经 `--dsw-font-*` 等主题令牌，没有字面颜色值。
- 会话状态用 DSH `StateDot` 的几何、语义色和运行中 loader，作为状态列标题行的原生状态图标（带可读标签与 tooltip，不占可见状态文字宽度）。官方 Timeline 的 `play-outline`、`pause-outline`、`check-outline` 图标按树状态显示在状态列模型行（active 为暂停/警告色，done 为完成/成功色，其余为开始/成功色）。统计 pill 沿用 DSH `StatsPills` 的紧凑几何：gauge 图标配“N 轮 N 步”，database 图标配总 token 与缓存命中；缓存读取/写入明细保留在右栏“运行统计”，不再占卡片宽度。图标引用主题发布的 `dsw-icon-*` symbol，而不是写死 SVG 路径。
- 会话卡是 3×3 网格（`.cardGrid`）：横向三列为状态 / 内容 / 操作，纵向三行为标题 / 模型 / 内容时间线。状态列依次为会话 StateDot、Timeline 开始/暂停/完成图标、Forge 分支与变更请求原生图标（`branch-outline` + 生命周期 glyph，open/draft/unknown 用弱化色，merged/closed 用状态色，保留检查结果填充）；内容列依次为标题 + 置顶/归档标签 + 项目名称、模型 + `workspaceHub.session.card.metrics` slot、Timeline 分段进度/百分比/当前任务/阻塞/活动徽标与“最近报告”行；操作列依次为快捷 Pin/Archive ghost 槽位 + 原生 `...` 菜单、原生紧凑相对时间（`3小时` 等，由 `time.minutes/hours/days/months/years` 格式，悬停卡使用 `time.ago`）、展开时间线侧栏按钮。工作树/变更请求只在状态列出现，不在标题行重复。快捷 Pin/Archive 使用固定预留槽位，按 DOM 顺序位于 `...` 左侧，通过可见性在悬停/聚焦时出现，不改变标题行宽度；粗指针设备常驻显示且命中区至少 36px。`≤800` 隐藏不再移除模型或活动徽标；`≤640` 收窄状态列与列间距，标题、模型/指标和 Timeline 内容自然换行，390px 下无横向滚动。
- 插件不能直接 import 其它 Client 包，因此从已安装的 DSH 源码复制了 `StateDot`、`StatsPills` 的相关 CSS 结构，类名都由本包的 CSS module 隔离。右侧栏 chrome、tab/焦点/展开收起状态由共享的 `@matter/ui-right-rail` 提供；它同样是按官方右侧栏行为复制的 Matter 组件，不是对官方右栏的引用。改动后需要按 DSH 新版样式重新核对。
- 页面通过三个真实 slot 组织会话卡片：main 声明 `workspaceHub.session.card`（list）；该卡片入口声明 `workspaceHub.session.card.metrics`（list）。默认入口 id 是 `base` 和 `official-stats`。会话卡片本体、指标条目都来自 slot，不是平行注册表；指标条目位于网格“模型”行的内容单元格并参与换行。`model.ts` 的 `measureTimeline` 为分组与叶片任务都写入度量，供卡片与 Timeline 任务树各自显示进度。
- DSH list slot 会给每个条目加 `div[data-slot-item]` 包装；会话列表因此用 `div role="list"` 和卡片 `div role="listitem"`，不把插槽条目放进 `<ul>/<li>`（否则真实的 `<ul>` 直接子元素是 `<div>`）。会话内活动与变更请求仍是不经 slot 的普通 `<ul>`。
- 左栏按项目筛选；中栏按本地时间分组，组内沿用置顶与更新时间顺序。工作区行默认显示会话数字，指针移到数字上（或键盘聚焦）时数字让位给幽灵 `...` 菜单按钮，点击 `...` 打开原生工作区菜单；粗指针下数字与菜单同时显示。状态筛选标签内联显示全页口径计数（运行中、等你处理、有阻塞任务、变更请求需处理），不再单独渲染重复的统计行；工作树总数/已检查进度及条件性的变更/缺失/开放/草稿/待检查数量并入标题下的范围副标题。主面板 header 的操作区为快捷键提示、刷新、`RightRailToggle`（28px 图标按钮，规则与官方右栏展开按钮一致）；右栏打开时该按钮隐藏，由 tab strip 末端的收起按钮控制。
- 主页主区、共享右栏 body 的滚动显隐与 `useGhostScrollbar` 契约归 [`@matter/ui-right-rail` README](../ui-right-rail/README.md)；主页横向项目条与只读 Timeline 复用该 hook 与同一套幽灵滚动条样式，滚动或焦点进入时显示主题 thumb。
- macOS 桌面端（`html[data-platform='darwin']`）参考 Forge 代码评审页的避让契约：当应用侧栏折叠、frame 发布 `--dsh-frame-leading-clearance` 时，项目栏顶部按 `min(--dsh-frame-top-clearance, --dsh-frame-leading-clearance)` 避让窗口左上角的红绿灯与系统/外壳控制条，并同步 sticky 顶部偏移；页面既有 `--hub-page-top` 计入避让差值，窄屏单列时同样生效；应用侧栏展开或 Web 环境不产生额外偏移。

## Understand the implementation

- Client 状态来自 DSH 已提供的 root hooks：会话列表、工作区列表和会话状态；`useContextMenu` 提供右键/Shift+F10/ContextMenu 绑定，`renderFactorySlot` 渲染官方共享菜单按钮与目录选择 Factory。`runtime.ts` 包装 `ctx.sessions.search`、`ctx.workspaces.create`、`ctx.uiWorkspace.startSession/openSession/pinSession/unpinSession/archiveSession/unarchiveSession` 等 Host/Client 服务调用；`archiveSession` 把 `WorkspaceArchiveError`/`workspace/session-active` 折叠为带 `activity` 的拒绝结果。`getHomePath` 读取 `remote.$host.home` 用于 `~` 缩写。完整会话投影通过 `ctx.sessions.refreshProjections` 按会话显式读取，列表行不保留会话、不打开历史。
- 菜单目标携带 `sessionId` 与存储标题（空白会话不挂菜单；标题为空时传空串，不用本地化的“未命名”）；卡片根通过 `getTriggerProps` 获得键盘焦点与右键处理，动作条点击不冒泡到卡片。归档可见性在 `buildHomeModel` 的 `archivedFilter` 判定：默认排除归档；show 保留并标记 `archived`；only 只保留归档且丢弃空工作区分组；归档会话不进入置顶排序。卡片悬停计时器只在指针非 touch 时启动，离开/卸载清理；悬停卡用 `--dsw-alias-hovercard-*` 深色 token 与本地绝对定位。快捷按钮权限来自 `useSessionAccess`（缺失时全部隐藏）；停止并归档对话框用 `role=alertdialog`，确认期间禁用按钮，Escape/取消关闭。
- `timeline.ts` 的 `normalizeTimelineView` 逐条容错读取 `timeline` 投影（树/任务/报告/注释）；`model.ts` 同时保存摘要与完整 `timelineView`。`TimelinePanel.tsx` 只渲染只读视图，状态（内层标签、选中树、折叠、详情）保存在组件内并通过右栏 `keepMounted` 保留；切换标签/树清空详情。右栏 `followTimeline` 通过 `runtime.ts` 订阅选中会话的 projection face，released on cleanup。卡片展开按钮在会话有 `timelineView` 时直接打开 `timeline` 标签，否则退回 `overview`。`@matter/ui-right-rail` 导出 `useGhostScrollbar` 供主页、右栏与 Timeline 共用滚动期间显隐逻辑。
- 为什么复用公开 DSH 菜单/服务并只保留只读 Timeline，见 [Agent Note：主页复用 DSH 原生能力与只读 Timeline 边界](../../../.agents/notes/implemented/architecture/2026-12-18-home-workspace-hub-native-integration.md)。
- 全日志步数、累计用量和模型选择来自 `sessionStats`、`tokenUsage`、`modelSelection`；Timeline 来自可选的 `timeline` 投影。没有 Timeline 时不会显示假进度，也不显示时间线标签。
- 缓存命中按 DSH `stats-format`/`token-format` 的口径从 `tokenUsage` 计算：`cacheReadTokens ÷ (uncachedInputTokens + cacheReadTokens + cacheWriteTokens)`，复用官方“不把部分命中四舍五入为 100%”的算法。没有 prompt token 时不显示命中。若提供方未上报缓存桶，上游 `tokenUsage` 会把缺失桶记为 0，因此 0% 不能证明提供方明确报告了未命中。卡片默认指标只展示轮/步和总量+命中率；右栏运行统计仍展示完整输入/输出/未缓存/缓存读写分项。
- 会话面板的摘要从后台任务 Client 名册、`agentTeam` 与 `subagentCatalog`/`subagentTiming` 投影派生；`jobs` 只对可见会话调用 `watchRows`，并在 effect 清理时释放。可选服务缺失时隐藏对应块；未安装的第三方会话面板分栏不会被自动识别。
- 工作树列表来自 Forge 已有的列表级工作树与变更请求投影；变更请求状态经 `remote.forgePanel.changeRequestStates` 按 URL 合并。**选中带工作树的会话且右栏打开时**，才通过 `sessions.retain` + `forgePanel.follow` 读该会话的 Forge 面板状态，展示缺失、恢复/创建阶段、相对起点的分支范围和文件/行数；收起面板、换选择或卸载时 abort 并 release，重新打开时恢复。
- “刷新”按键期间显示“刷新中…”并给 `aria-busy`，进行中忽略重复点击；`runtime.refreshList()` 拒绝时，页头数据提示区显示 `role="alert"` 的“刷新失败”和“重试”，重试中清除旧错误，成功后恢复普通按钮。正在读取完整数据的逐会话提示仍由投影状态另列。
- 空态区分：没有工作区且没有会话显示“还没有工作区”；有工作区但没有会话显示“暂无会话”；项目/筛选下无匹配显示“没有符合条件的会话”并可清除筛选。相对时间的“刚刚”由 `time.justNow` 字典键提供，不写死在 helper。

## Known Limitations and Deferred Work

- 共享右栏复用了官方右侧栏的 tab strip 外观、token、键盘和开合规则，但官方 `RightbarRoot` 在当前主面板不是 conversation（`activePanelId !== null`）时固定隐藏，无法在主页期间直接挂载官方的文件/终端/文档标签内容。此处展示的是主页选中会话的会话面板，不是官方右侧栏内容的替代，也没有调用官方 `sidebarRight` 的标签控制器。右栏容器本身由 `@matter/ui-right-rail` 文档说明。
- 会话/工作区菜单依赖标准 DSH Web profile 的 `ui-workspace` 与 `ui-open-in-app`；缺少贡献者时目标不注册菜单按钮，右键不弹结构化菜单。工作区 Rename/Delete 的对话框由侧栏 `WorkspaceBrowser` 本地渲染而非 `shell.overlay`，侧栏未挂载时不能显示该对话框。
- 原生归档 Toast 的“显示已归档会话”仍只切换侧栏浏览器的过滤，不改变主页的 `matter.home.archived.v1` 选项；主页的开始/恢复归档通过自己的视图选项与搜索结果 Unarchive 完成。
- 悬停卡是本页卡片内绝对定位预览（`pointer-events: none`），不使用官方 portal/HoverCard；只响应鼠标悬停（触屏不打开），不提供复制标题/路径的激活动作，极端滚动/窄容器边缘可能被面板裁剪。
- 快捷按钮只覆盖 Pin/Unpin 与 Archive/Unarchive；重命名、Fork、Copy Session ID、Open in 与完整会话操作仍通过原生 `...`/右键菜单。运行中的 Archive 确认对话框由主页自建，文案/几何与官方近似但非官方组件；官方菜单的停止并归档仍可替代使用。
- 搜索内容命中来自 Host 的 literal 分词索引，不做模糊检索或事件级深链；本地元数据遵循主页当前归档过滤，归档结果只提供 Unarchive；不提供快捷键默认绑定（原生 `session.search` 仍指向侧栏搜索）。
- 添加工作区成功后沿用原生导航打开空白会话并离开主页；没有“只添加不打开会话”的选项。目录流程与创建报错均由主页左栏展示，不写入新工作区管理视图。
- 不替换现有侧栏工作区浏览器，完整工作区 CRUD 仍在左侧栏完成。
- 工作树总数和变更请求状态首屏即可统计；检查结果只对用户选中过的行出现，页头显示“已检查 x/y”。打开页面即为全部冷工作树做检查需要 Forge 的跨会话只读摘要契约，本包没有做。没有页头新鲜度或自动过期提示。
- `local` 是 Forge 的 `branch` 范围，相对起点包含已提交与未提交/未跟踪改动；不从 git status 推导 dirty，也不显示未提交范围。工作树详情只展示文件数、增删行数与起点，不单独统计未跟踪或未列出文件。
- 模型/供应商显示投影中的 id，未接入目录的本地化显示名；页头不汇总创建中/恢复中或检查失败，页内也不显示“状态可能已过期”。
- 统计 pill 当前是静态读数；官方组件的点击弹层、Tooltip when clipped、每秒动态刷新等没有复制。缓存命中只在有 prompt token 时显示。
- 只读 Timeline 面板对齐了官方 `dsh-timeline` 的头部/tabs/树导航/概览/任务树/任务详情/报告卡片与详情/讨论几何和 token，但仍使用主页自己的 `workspaceHub` 词典与 token-only CSS，不读取 Timeline 设置（进度小数位固定 2 位、分段开启；报告按 level 着色并简化为按时间倒序的卡片列表，而非官方多列可缩放时间轴）；不提供暂停/继续、优先级、讨论回复、导入/导出/删除，交互操作仍回到官方会话右栏。未实现 Schedule 行时钟标记、拖拽排序、工作区 Rename/Delete 主页自有对话框或主页内会话操作快捷键（搜索、归档、切换已读等仍走侧栏命令）。视图选项只覆盖归档可见性（不复制原生 Workspace/Flat 分组与手动排序）。
- 新建会话入口仍不在本页（添加工作区只在创建空白会话时触发原生跳转）。
- overlay 仅使被覆盖的主区 inert/aria-hidden，不做整个应用 shell 的模态焦点陷阱；没有遮罩或 Escape 关闭。普通 tab body 随右栏收起卸载；主页的 Forge follow 始终只在 `rail.open` 时存在。
