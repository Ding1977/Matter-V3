# DSH 原生控件与功能迁移到主页 · 调研与能力迁移计划

状态：Phase 1/2/3 只读 Timeline 已实现（主页 0.5.0），交互式 Timeline 可经 `/timeline` 私有 RPC 接入但未纳入当前范围
日期：2026-12-18
运行时：DSH `0.3.0-rc.3`（安装包 `app.asar` 内 `@deepseek-ai/*` 源码）
目标：`@matter/ui-workspace-hub` 0.5.0（共享右栏由 `@matter/ui-right-rail` 提供）
范围：用户截图中 DSH 左侧栏的工作区浏览器头部控件、Workspace/Session 行、悬停卡片、Session 右键菜单，以及右侧栏 Timeline 面板；给出迁移可行性、落点与分阶段计划。Phase 1/2 与 Phase 3 只读 Timeline 已落地；交互式 Timeline 依赖实验性 `/timeline` RPC 与已打开会话，未接入当前只读面板。

## 1. 结论先行

1. **菜单与写操作大多可以迁移，而且不必复制业务逻辑。** Host/Client 的公开契约已经覆盖：`ctx.uiWorkspace`、`ctx.workspaces`、`ctx.sessions`、`ctx.uiSession.sessionStatus`、`ctx.contextMenus` 与 `useContextMenu`；`contextMenu.button`、`workspace.picker`、`directory.browser` 三个 root-scoped Component Factory。主页卡片只需把目标对象（`{ kind: 'session', value: { sessionId, displayTitle } }` 或 `workspace`）交给原生菜单，固定项、权限判断、重命名对话框、归档确认、复制反馈和 Open in 子菜单都由已挂载的 `ui-workspace` / `ui-open-in-app` 提供。
2. **外观、悬停卡和行尾装饰需要复制样式并补齐主页数据。** Matter 插件不能直接 import 其他 Client 包；官方行尾 Forge 图标、Schedule 时钟、悬停卡 Forge 段来自 `ui-workspace` 自己声明的 `sidebar.session.row.*` 子槽。按 DSH 的声明规则，只有声明该槽的入口能渲染它，主页不能直接 `renderSlot` 这些槽。可行路线是：在主页用 `--dsw-*` token 与 sprite 图标复刻 32px 行、悬停卡、行尾图标和悬停快捷按钮；数据从主页已经读取的 Forge、Schedule、状态投影补齐。
3. **Timeline 的完整面板不能原样挂进主页右栏。** 官方 Timeline 只注册为 `sidebarRightTabs` 的 `timeline` 页和 `sidebar.right.pane.tab` 内容，并且交互写入依赖插件私有 RPC 通道 `/timeline` 与 `timeline` 字典；同时官方 `RightbarRoot` 在 `activePanelId !== null` 时固定隐藏。可分两层做：先复制只读的「任务树 / 报告」视图（数据已有 `timeline` 投影）；交互式 Timeline（暂停/继续、优先级、讨论、导入/导出/删除任务树）需要上游提供可复用组件或 Client 服务，否则不迁、继续回到会话右栏。
4. **有三类东西不能直接搬进主页**：官方右侧栏的挂载点；`ui-workspace` 拥有的行级子槽；以及会切换主视图的导航动作（打开会话、新建会话、添加工作区后进入空白会话）。前两类需要复制或上游扩展共享 Factory；后一类调用公开服务即可，但结果仍是离开主页进入 Conversation。
5. **建议顺序**：P1 先接原生菜单、工作区选择/添加与搜索（直接用公开契约，成本最低、用户价值最高）；P2 补悬停卡、行尾 Forge/Schedule 标记、归档可见性与快捷按钮；P3 做只读 Timeline 标签页，交互式 Timeline 走上游契约或回到会话；拖拽排序与原生 `groupBy` 等待产品决定。

## 2. 约束与公开面

### 2.1 客户端扩展规则

- **不能直接 import 其他 Client 包**。官方 `primitives`、`ui-workspace`、`ui-conversation` 等 React 组件不可 import；可以复制小件 CSS/几何，调用主题 sprite 的 `dsw-icon-*` symbol。
- **槽声明即渲染授权**。`ui-workspace` 在 `sidebar.workspaces` 注册时声明了 `sidebar.workspaces.session.row.action`、`sidebar.session.row.leading/trailing/hover`、`sidebar.workspaces.directoryFlow`；其他入口不能渲染这些键。root-scoped **Component Factory**（`workspace.picker`、`directory.browser`、`contextMenu.button`）不走槽所有权，任何注册组件通过 `renderFactorySlot` 调用。
- **全局面板激活时官方右栏隐藏**。`RightbarRoot` 的可见条件是 `activePanelId === null`，所以主页内不能挂官方文件/终端/文档/Timeline 右栏标签（结论同[官方右侧栏调研](./2026-12-17-right-sidebar-research.md)）。
- **导航副作用**：`uiWorkspace.openSession` / `startSession` / `openWorkspace` 会替换主视图引用并 `selectPanel(null)`，即离开主页回到对应会话或空白会话；主页内只能把它们当“跳转动作”，不能内嵌 Conversation。
- **权限**：原生菜单项与 Factory 自己订阅权限；主页自己发起的写调用必须用 `useSessionAccess(sessionId, endpoint)` / `useWorkspaceAccess(workspaceId, endpoint)` / `useRemoteAccess(endpoint)` 隐藏无权限入口，并接受 Host 拒绝。Client 包不共享错误类身份，判断业务错误按 `name` 和 `rpcError.code`。

### 2.2 本次确认可用的公开契约

| 契约 | 提供者 | 用途 |
|---|---|---|
| `useContextMenu().getTriggerProps(target, handlers?, opener?)`、`ctx.contextMenus.open(target, point, options?)`、`ctx.contextMenus.opener/registeredKinds` | `ui-context-menu` | 给主页卡片/工作区行绑定右键、Shift+F10、ContextMenu 键和共享菜单浮层 |
| `renderFactorySlot('contextMenu.button', { target, label, size: 'row', opener })` | `ui-context-menu` | 原生行尾 `...` 按钮几何；目标类型无贡献者时自动隐藏 |
| `contextMenu` 目标 `session`、`workspace`、`sessionHeader` 的结构化贡献 | `ui-workspace`、`ui-open-in-app` | Pin/Unpin、Rename、Mark read/unread、Fork、Copy Session ID、Open in 应用子菜单、Archive/Unarchive；Workspace 的 Rename/Delete/Archive all sessions/Show file location |
| `renderFactorySlot('workspace.picker', input)` | `ui-workspace` | 列表选择已有 Workspace + “Add workspace…”（经 `workspace.picker.directoryFlow` 的适配目录选择流程） |
| `renderFactorySlot('directory.browser', owner)` | `dsh-host-directory-picker-auto` | 按 Host 启动广告自动选 native 或 browse 的目录选择流程；主页只提供 `open/busy/onPicked/onCancel/onError` |
| `ctx.uiWorkspace` | `ui-workspace` | `openSession`、`openWorkspace`、`startSession`、`connectWorkspace`、`forkSession`、`archiveSession(id,{stopActivity})`、`unarchiveSession`、`pinSession`、`unpinSession`、`archiveAllSessions`、`pickDirectory/listDirectory/createDirectory`、`whenAccess` |
| `ctx.workspaces`（`IWorkspaces`，以及 root hooks `useWorkspaces`） | `dsh-api-workspace-controller` | 快照 `items/archivedSessionIds/pinnedSessionIds/phase`；`create/initializeDefault/rename/delete/insertBefore/insertSessionBefore/archiveSession/unarchiveSession/archiveAllSessions/pinSession/unpinSession` |
| `ctx.sessions`（`ISessions`，以及 root hooks `useSessions`） | `dsh-api-session-controller` | `list`、`retain/using/binding`、`create/fork/search/refreshProjections/refresh`；会话列表快照含 `ids/byId/projectionsBySession`，summary 含 `cwd/title/displayTitle/blank/origin/projectionValues` |
| `ctx.uiSession.sessionStatus`（以及 root hook `useSessionStatus`） | `ui-session` / `ui-session-status` | 状态表 `getSnapshot/subscribe`、`readingReady`、`mark(sessionId, unread)`；读取态改动由 Host 共享 |
| `ctx.remote.schedule` 与 `remoteAccess.whenAccess('schedule/catalog')` | `dsh-schedule`、`ui-schedule` | 作为可选注入读取 Host 任务目录；用于 Schedule 时钟标记/悬停段（不在首期必需） |

## 3. 截图能力逐项盘点

| 截图/用户可见能力 | 原生实现与 owner | 主页当前状态 | 迁移判定 |
|---|---|---|---|
| 工作区头部搜索图标与展开搜索框 | `ui-workspace` `WorkspaceBrowser` 的本地元数据索引 + `ctx.sessions.search(query, signal)` 内容索引；250ms 防抖、20 条上限、中止旧请求 | 无搜索 | **可迁，需复制 UI，直接复用 `sessions.search` 与状态表数据**（P1） |
| 工作区视图选项（分组：Workspace / Workspace Tree / Flat；排序：Last updated / Manual；归档过滤：hide/show/only） | `ui-workspace` 私有 viewing store（`dsh.workspace.view.v5`）+ `tree.ts` 纯函数；PIN/ARCHIVE 归属 Host `workspaces.list` | 左栏项目筛选 + 中栏时间分组 + 状态筛选；始终排除 archived | **部分迁**：归档可见性与排序可复制；`groupBy` 与主页左栏/时间组职责重叠，需产品决定（P2） |
| 工作区头部 `+`（添加工作区） | `WorkspaceBrowser` 打开 `sidebar.workspaces.directoryFlow`；流程由 `dsh-host-directory-picker-auto` 的 native/browse factory 提供；选中后 `startSession` | 无 | **可迁，直接复用 Factory**（P1）：`directory.browser`（add-only）或 `workspace.picker`（含已有工作区列表） |
| Workspace 行悬停卡（名称、路径、创建时间）与右键菜单 | `Rows.tsx` 的 `HoverCard` + `workspace` 目标的 context menu（Rename/Delete/Archive all sessions/Show file location） | 左栏项目按钮仅带 path title | **部分直接复用**：菜单可直接用；悬停卡复制 UI。注意 Rename/Delete 对话框由侧栏 `WorkspaceDialogs` 渲染，不是 `shell.overlay`，侧栏未挂载时需验证/自备对话框 |
| Session 行 32px 布局、状态点与状态文字、相对时间、置顶标记、归档灰化、Marquee | `ui-workspace` `Rows.tsx`/`Rows.module.css`；状态值来自 `useSessionStatus` | 卡片式行；已有 StateDot/状态文字/时间/置顶标记，无归档态 | **样式/交互复制**（P2）；结构化数据已有 |
| Session 行尾 Forge 分支图标与变更请求状态图标 | Forge 注册 `sidebar.session.row.trailing`（`SessionRowForge.tsx`），读取 `forgeWorktree` / `forgeChangeRequests` + `remote.forgePanel.changeRequestStates` | 卡片下方有分支名徽标与“需处理”标签，无行尾图标 | **不能渲染原槽；复制图标几何 + 复用已有 Forge 数据**（P2） |
| Session 行尾 Schedule 时钟标记 | `ui-schedule` 注册 `sidebar.session.row.leading` + hover 段，共享 Host `schedule/catalog` | 无 | **可选，复制 UI + 可选注入 `remote.schedule`**（P3） |
| Session 悬停卡（完整标题、工作目录 `~` 缩写、相对时间、Forge 分支/基线/变更请求、状态行、归档标记、点击复制） | `Rows.tsx` `SessionHoverContent` + `SessionHoverForge`；800ms 首次延迟、卡片间即时切换、`HoverCard` 深色表面 token | 无 | **复制 UI 与几何；数据从现有 Forge/状态/目录补齐**（P2） |
| Session 行 hover 快捷按钮（Pin/Unpin、Archive/Unarchive） | `ui-workspace` 的 `sidebar.workspaces.session.row.action` slot（由侧栏入口拥有） | 无 | **不渲染原槽**：用公开 `uiWorkspace` 服务实现按钮，或用原生菜单承担写操作（P2） |
| Session 行 `...` 与右键菜单：置顶会话、重命名、标为未读、分叉会话、复制 Session ID、在应用中打开、归档会话 | 结构化贡献：`ui-workspace` 的 pin(100)/rename(200)/read-state(250)/fork(300)/id(450)/archive(600) + `ui-open-in-app` 的 openWith(500)；对话框/Toast 在 `shell.overlay` | 无（只读） | **直接复用（P1）**：`contextMenu.button` + `getTriggerProps`，不复制回调；菜单项、快捷键提示、权限与确认对话框自动获得 |
| Session 行拖拽排序（Workspace 内/Flat 的手动顺序） | 浏览器本地 account order + `workspaces.insertSessionBefore` 持久化 Workspace 账号顺序；PIN 数组由 Host 保存 | 无 | **需自建视图状态**；`insertSessionBefore` 可复用，但原生 per-account 手动顺序是 `ui-workspace` 私有 store，不能直接读写（P3） |
| 新会话、重命名/分叉/归档/未读快捷键 | `ui-workspace` 注册 `session.new/search/rename/fork/archive/toggleRead` 与 `workspace.add`，多数 resolve 目标为 `mainView` 或侧栏浏览器，且在 `activePanelId !== null` 时被阻止 | 只有 `workspace-hub.toggle` | **不能直接复用命令**：主页需注册自己的命令（或上游把命令目标扩展到当前面板选中会话），避免重复 ID/默认绑定冲突（P2） |
| 右侧栏 Timeline（任务树 + 报告 + 讨论 + 暂停/继续、优先级、导入/导出/删除） | `dsh-timeline`：只在 `sidebar.right.pane.tab` 挂载 `Panel`；投影 `timeline` 给 `view`（trees/tasks/reports/annotations/activeTreeId/error）；交互通过 `connection.rpc.call('/timeline','edit', …)` 与 `sessions.using` + prompt 发送 | 右栏仅有会话概览；显示当前活动的摘要与最近报告 | **只读可复制 UI**（P2/P3）；交互需上游或留在会话右栏（见 §5） |

## 4. 推荐落点与实现设计

### 4.1 主页继续是三栏 + 共享右栏

- 不替换 DSH 左侧栏，也不新建第二侧边栏。主页中央面板负责三栏：左项目/工作区栏、中会话内容、右共享 `RightRail`。
- 工作区头部三控件放在左项目栏头部；窄容器查询时随项目栏收起成顶部条（与现有主页响应式布局一致）。搜索激活后在中栏把当前分组/卡片替换为平铺结果列表，清空查询或 Escape 恢复原视图。
- 卡片保留主页自己的信息层级（timeline 进度、统计 pill、活动/worktree）；原生能力以行操作、悬停卡、菜单、搜索、右栏 Timeline 标签的形式叠加，不把主页退回成侧栏复制品。

### 4.2 P1：原生菜单、工作区选择/添加、搜索

#### 4.2.1 Session / Workspace 原生菜单

- `HomePage` 的 slot props 增加 `useContextMenu`（root 标准 hook）与 `renderFactorySlot`（所有注册组件都有）。`SessionCard` 的每个非 blank 会话：
  - 在外层行/卡片上 `getTriggerProps({ kind: 'session', value: { sessionId: session.id, displayTitle: session.storedTitle } }, handlers, opener)`，并暴露 `...` 按钮渲染 `renderFactorySlot('contextMenu.button', { target, label, size: 'row', opener })`。
  - 目标中的 `displayTitle` 用会话的存储标题（空标题时传空串，与官方 `SessionNodeItem` 一致），不要传本地化的“未命名/New Session”，否则重命名对话框预填会污染。
  - 动作条点击 `stopPropagation`，避免触发卡片的右栏展开；右键目标不改变当前选中/右栏状态。
- Workspace 行同样接 `kind: 'workspace'` 目标（`workspaceId`、`path`、`displayTitle`），原生菜单已带 Rename/Delete/Archive all sessions 与 Open in 目录项。
- 菜单项来自已加载的 Client 插件，因此运行条件要检查：
  - `ui-context-menu`、`ui-workspace` 正常在标准 profile；缺 `ui-workspace` 时目标无贡献者，`contextMenu.button` 自动不渲染，右键保留原生菜单。
  - `ui-open-in-app` 缺省时 Open in 项自然消失，无需主页判断。
  - `shell.overlay` 的 Session 重命名/归档确认/Toast 与菜单浮层始终由 frame 渲染。Workspace Rename/Delete 的对话框在 `WorkspaceBrowser` 内（侧栏仍挂载时可用）；若侧栏被卸载或要在主页独立呈现，P2 用 `ctx.workspaces.rename/delete` 与主页自己的 token-only Modal 兜底。
- 代价：`@matter/ui-workspace-hub` 需要运行在含 `ui-context-menu`、`ui-workspace` 的 DSH Web profile。无需把原生 React 组件 import 进来。

#### 4.2.2 搜索

- 本地元数据匹配复制官方口径：标题、工作区名/路径、Session id；大小写/宽度/变音折叠与排序可对等实现（或至少用现有 `TextSearchIndex` 思路；Matter 插件不能用官方 util？它可用纯逻辑复制小函数）。内容搜索直接调用 `runtime.searchSessions(query, signal) -> ctx.sessions.search`，结果为 `{ sessionId, snippet }`、上限 `sessions.searchResultLimit`（当前 20）与 `hasMore`。
- 交互：输入 250ms 防抖，每次新查询 abort 前一个请求；查询非空时中栏显示平铺结果（标题、工作区名、snippet、状态点，归档结果不可打开但可 Unarchive）；内容搜索失败保留元数据匹配，不额外弹错；结果数达到上限显示 `hasMore` 提示。空白查询恢复主页原分组。
- 键盘：搜索图标可展开/聚焦输入框，Escape 清空并收起；Enter 选首项可后续加。快捷键与原生 `session.search` 冲突：原生命令只负责展开侧栏搜索，主页新增独立命令（例如未绑定默认值的 `workspace-hub.search`）或待上游把 `session.search` 路由到当前可见搜索面。不要在默认键位上注册冲突命令。

#### 4.2.3 添加工作区

- 两种公开 Factory 都可用：
  - **与原生文件夹 `+` 等价（add-only）**：渲染 `renderFactorySlot('directory.browser', owner)`，`owner` 为 `{ open, busy, onPicked, onCancel, onError }`。`onPicked(path)` 调 `ctx.workspaces.create({ path })`，成功后按原生行为调 `uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false })`（离开主页进入空白会话）；或若产品要求留在主页，仅刷新左栏并选定新工作区。`onError` 用主页自己的 token-only 对话框显示并允许重试；Factory 在 native/browse 两后端间自动路由，无需主页读启动广告。
  - **要同时列出已有工作区**：渲染 `workspace.picker` Factory，传入 `open/anchorRef/selectedId/onPick/onClose`；它负责已有 Workspace 列表、搜索、Add workspace 与目录流程，只有目录已添加成功才回报 Workspace id。当前 Factory 不支持 `addOnly`；如果必须复刻侧栏文件夹 `+` 的“直接弹目录”交互，用上一项 `directory.browser`，或请上游补 `addOnly` 输入。
- `ctx.uiWorkspace.pickDirectory()` 只走 `remote.directoryPicker.pick`，在 browse 后端/远程部署不一定可用；不要把它当作跨后端唯一路径。

#### 4.2.4 原生动作与权限

- 原生菜单已经做了业务决策与确认（归档运行中会话的 stop-and-archive 列表、fork 的 migration-required 提示、复制 ID 的 Toast 等）。主页自己新增的快捷按钮/直接动作必须：
  - 用 `useSessionAccess(sessionId, 'workspace/pinSession' | 'workspace/unpinSession' | 'workspace/archiveSession' | 'workspace/unarchiveSession' | 'session/fork' | 'session/rename')` 或 `useWorkspaceAccess` 判断显隐；直接调用时仍以 Host 结果为准。
  - 判断错误按 `error.name === 'WorkspaceArchiveError'` / `SessionForkError` 与 `rpcError.code`；`workspace/session-active` 的 `details.activity` 用于 stop-and-archive 确认；不要解析 message。
  - 失败展示 `role=alert` 的页面提示或原生 `contextMenus.notify` 样式的 Toast；不要让按钮静默失效。

### 4.3 P2：卡片行、悬停卡与视图状态

- **行几何**：复制 `Rows.module.css` 的关键测量：32px 行高、16px leading 单元格 + 6px gap、8px 行内 padding、2px 行距、hover/selected 填充 `--dsw-alias-interactive-bg-hover`、Pin/Archive 24px 命中区（14px 图标）并保持紧凑占位、归档行灰化且不可打开、键盘 Enter/Space、hover/focus 动作出现规则。主页卡片已有较多信息，建议以“卡片外壳 + 行尾动作条”方式对齐，不强行把卡片压成 32px 单行。
- **Forge 行尾图标与悬停段**：复用主页已有 `forgeWorktree` / `forgeChangeRequests` + `remote.forgePanel.changeRequestStates` 数据，在时间后渲染分支图标（13px）与变更请求状态 glyph；悬停卡按官方顺序显示分支/基线（`基于 {base}`）与前 3 条变更请求、状态与检查文案、`另有 N 项`。如要完全等同官方 glyph，复制主题 sprite 对应 symbol 与状态色 token（不要写死颜色）。
- **悬停卡**：复刻 `HoverCard` 的 token 表面（`--dsw-alias-hovercard-*`）与内容布局：完整标题（可复制）、`~` 缩略的工作目录、`N 小时前` 相对时间、Forge 段、状态行（主状态 + 子智能体/未读/失败）、归档说明。数据缺口：`HomePage` 的 `SessionSummaryView` 需补 `cwd` 与 `projectionValues.workingDirectory` 的选择（与 `selectSessionDirectory` 同口径：`workingDirectory` 投影优先，其次 summary `cwd`），`WorkspaceSnapshotView` 需补 `createdAt`。悬停卡只在卡片/工作区行封闭区域内；打开菜单或拖拽时禁用。
- **归档可见性**：如果主页允许从菜单归档会话，需要同步让主页能看到/恢复归档会话，否则“归档成功”后会话消失且原生 Toast 的“显示已归档会话”只切换侧栏浏览器。建议新增主页自己的视图选项：`全部 / 仅会话 / 仅已归档`（key 例如 `matter.home.archived.v1`，不要复用 `dsh.workspace.view.v5`）。归档行灰化、不可打开；搜索中的归档结果给 Unarchive。
- **悬停快捷按钮**：Pin/Unpin 直接调用 `uiWorkspace.pinSession/unpinSession`；Archive/Unarchive 调用 `uiWorkspace.archiveSession/unarchiveSession`，运行中拒绝时在主页复制 stop-and-archive 确认（列出 `session-active` 的 activity 家族与名称，确认后 `archiveSession(id,{stopActivity:true})`）。若不想复制确认 UI，P2 先让 Archive 入口复用原生菜单，只做 Pin hover 按钮。
- **Schedule 标记（可选）**：`ctx.inject(['remote.schedule'], ...)` 后经 `remoteAccess.whenAccess('schedule/catalog', ...)` 订阅 `remote.schedule.catalog()` 与 `remote/schedule/changed` / `connection/reset`，按 Session id 过滤 `status === 'active' && target.kind !== 'new' && target.sessionId === id`；只在主状态空闲时渲染时钟标记，悬停卡显示最多 2 条及剩余数。未授权/服务缺失时完全不渲染。
- **拖拽排序**：需要主页自建拖拽状态和本地手动顺序 key；Host 持久化只提供 `workspaces.insertSessionBefore(workspaceId, sessionId, beforeSessionId)`（Workspace 账号顺序）。Sidebar 的 per-account 手动顺序在 `ui-workspace` 私有 store；不要尝试读写该 store。首期不做拖拽，或只做单卡片上移/下移按钮，等产品确认。

### 4.4 P2/P3：Timeline 只读面板与交互边界

#### 只读面板

- 在共享 RightRail 增加一个「时间线」标签（与「会话面板」并存；选定会话变化时重建内容，无 Timeline/未启用时不显示该标签）。内容复刻官方 `Panel` 的只读部分：
  - 头部「时间线 / 任务树与定时报告」；
  - 内层 Tabs：任务树 / 报告（含非 `no-activity` 报告计数）；
  - 任务树：官方 `measureAll` 加权测量、分组状态优先级（done→active→blocked→paused→pending）、分层展开、进度分段/百分比、任务详情（description/details/note/更新历史）、阻塞标识；
  - 报告：按级别列的调度/时间轴、报告列表与详情（summary 的 progress/uncertainties/userActions、覆盖区间、来源）；
  - 只读讨论/注释（`view.annotations` 按目标展示；如果需要 Markdown 渲染，复制官方紧凑 Markdown 行为或先按纯文本显示并明确差距）。
- 数据来源：`timeline` 投影（wire 值是完整 `viewSchema`：`trees`、`annotations`、`activeTreeId`、`reports`、`error`）。当前 `types.ts`/`model.ts` 的 `TimelineViewLike`/`TimelineReport`/`TimelineTask` 过于简化，需要扩展为完整字段并做防御性读取（任务 history/priority/details、report level/start/end/policy/children/range 等），不能直接把 raw 对象当可信类型。
- 新鲜度：`refreshProjections(sessionId)` 只给显式快照；为了随时间线实时更新，选中 Timeline 标签的会话时用 `sessions.retain(sessionId, { source: 'workspaceHub', signal })`（或 `using`）拿到 `binding.session.projections.faceOf('timeline')` 并订阅，关闭/切换/卸载时 `release()` + abort。注意这会保留该会话的 generation/history 连接，成本与现有 Forge follow 相同；如果接受手动刷新，可只读快照，但运行中的任务树会滞后。
- 设置：官方 Panel 通过 `ctx.configForms.get('timeline-experimental')` 读取 `progressDecimals/segmentedProgress/reportsEnabled/report cadence`；只读面板也应通过可选 `configForms` 注入读取同一配置，缺失时退回官方 `defaultReportCadence` 与 2 位小数/分段开启。不要在主页另存一份 Timeline 配置。
- 复制成本明确：官方 Timeline 面板约 2,000 行 TSX/TS + 354 行 CSS + 8 语言约 200 键/语言（主页只需 zh/en 子集，但必须用 `workspaceHub` 命名空间前缀，**不能注册 `timeline` 命名空间**，那会让官方 Timeline 插件注册冲突）；依赖的 `primitives`（Button/Tag/Tooltip/Menu/Modal/MarkdownText/icons）需复制最小几何或改用 token-only 原生元素；`d3-time` 的 `timeTicks` 可替换为小型本地刻度函数，避免为复制增加新依赖。预计是 P3 中最大块的工作，先做只读清单。

#### 交互式 Timeline（暂停/继续、优先级、讨论回复、导入/导出/删除）

- 官方 `dsh-timeline` 的 `Panel` 只注册到 `sidebar.right.pane.tab`，且其操作通过 `createTaskRequester` 调 `connection.rpc.call('/timeline','edit', payload)`、zod 校验的 `protocol.ts`/`records.ts`、`sessions.using` 后向会话 `prompt` 发送请求；这些没有以 Client 服务或 Slot Factory 公开。
- 三个选项：
  1. **推荐先不做**：主页 Timeline 只读，提供「在会话中打开」按钮调 `uiWorkspace.openSession(sessionId)`，由官方会话右栏承载完整 Timeline；或保留入口到原生 Timeline 标签（但主页激活时官方右栏隐藏，需先离开主页）。
  2. **上游扩展（长期干净）**：请 DSH 导出 root-scoped `timeline.panel` Component Factory（输入 `{ sessionId }`，内部注入 Timeline 自己的服务/投影/权限），或公开 Timeline Client 服务/动作 API；主页通过 `renderFactorySlot` 挂载，自动获得交互与样式，不复制协议和 prompt 文案。
  3. **复制私实现（不推荐）**：复制协议 schema、records、actions、locale 与 prompt 文本（约再增 600+ 行且随 DSH 版本漂移），还要保留 timeline RPC 通道正确性。只有上游确认短期不提供扩展且产品硬性要求主页内全交互时才评估。

## 5. 需要上游或产品决策的点

| 事项 | 当前限制 | 建议 |
|---|---|---|
| Timeline 交互面板复用 | 只有 `sidebar.right.pane.tab` 私有注册 + 内部 RPC | 上游导出 `timeline.panel` Factory 或 Client 服务；短期只读或跳转会话 |
| 行尾装饰/悬停 slot 复用 | `sidebar.session.row.*` 由 `sidebar.workspaces` 声明，主页不能渲染 | 上游把 Forge/Schedule 装饰改为 root-scoped Factory（如 `session.row.decorations(sessionId)`），或主页复制样式 + 读数据 |
| 快捷动作按钮 | 原生 Pin/Archive 按钮 slot 同样不可渲染 | 主页用公开服务实现或用菜单；或上游导出共享 `SessionRowActions` Factory |
| 原生命令目标 | `session.rename/fork/archive/toggleRead` 只针对 `mainView`，全局面板时被 blocked；`session.search` 只开侧栏搜索 | 主页注册独立命令；或上游支持“当前可见主页选中会话”命令目标 |
| Workspace Rename/Delete 对话框 | 由侧栏 `WorkspaceBrowser` 本地渲染而非 `shell.overlay` | 验证侧栏隐藏/卸载时的可用性；必要时主页自备对话框调用 `workspaces.rename/delete` |
| 归档过滤与 Toast 动作 | 原生归档 Toast 的“显示已归档会话”只改侧栏 store | 主页加自己的归档过滤，并在主页内实现等价入口；或上游把归档过滤状态外提共享 |
| 分组/排序模型 | 原生 `groupBy` 与主页左栏项目筛选/中栏时间组重叠；原生手动顺序为私有 store | 产品决定是否保留主页时间分组；首期只迁 archive filter/order，拖拽排序后置 |
| Add workspace 后的落地 | 原生流程创建后打开空白会话（离开主页）；`workspace.picker` 同时列出已有工作区 | 确认是“调用原生 `startSession` 离开主页”还是“仅添加并留在主页”；如仅添加需 `directory.browser` 或上游给 picker `addOnly` |

## 6. 分阶段实施与验收

### Phase 0：决策与冻结契约（调研后）

- 确认 §5 产品项：是否保留主页时间分组与现有状态筛选；是否需要归档视图；是否需要 Schedule 标记/拖拽排序；Timeline 只读/交互范围；Add workspace 后是否进入空白会话。
- 若选择上游扩展 Timeline/行装饰，立即发上游请求并暂缓对应复制实现，避免重复维护。
- 固定 DSH 版本基线 `0.3.0-rc.3`，记录公开契约清单，升级 DSH 时重测。

### Phase 1：原生菜单 + 工作区选择/添加 + 搜索（建议首期）

任务：

1. `runtime.ts` 增补 `searchSessions(query, signal)`（包装 `ctx.sessions.search`，错误转统一异常/结果）；`HomePage` props 补 `renderFactorySlot`、`useContextMenu`、`useWorkspaceAccess`、`useSessionAccess` 等标准 hook；`inject` 补 `workspaces`、`contextMenus`（确认 profile 有 `ui-workspace`；无需直接 inject `ui-open-in-app`）。
2. `SessionCard` 接 `contextMenu.button` + 右键/Shift+F10/ContextMenu 键；动作条 `stopPropagation`；`displayTitle` 用存储标题；空白会话不挂菜单；点击菜单打开不改变高度/选中/右栏。`SessionCardProps` 增加 `cardOwner` 所需信息（session 已有）和 `useContextMenu`/`renderFactorySlot` 的可选 fallback（SSR/单测无渲染器时不渲染按钮、不绑定 caption）。
3. Workspace 行接 `workspace` 目标右键菜单与 `...`；验证侧栏隐藏时 Rename/Delete 对话框；不满足则 Phase 2 自备对话框。
4. 左栏头部搜索图标 + 中栏搜索输入/结果列表：元数据匹配 + `sessions.search`（防抖 250ms、abort、20 上限、失败降级、归档结果不可打开+Unarchive）；Escape/清空恢复；新增主页搜索快捷键（默认不冲突）。
5. 左栏头部添加工作区：`directory.browser` Factory add-only，`workspaces.create`，错误/重试模态；或产品决定用 `workspace.picker` Factory（必须用 Factory 的目录流程，不直接调用 `pickDirectory` 作为跨后端方案）。
6. 字典键加入 `workspaceHub`；不注册 `timeline`/其他官方命名空间；不改 `dsh.workspace.view.v5` 键。

验收：

- 真实 DSH Web 页面中，主页卡片 `...` 与右键打开原生 Session 菜单，逐项验证 Pin/Unpin、Rename 对话框、Mark read/unread（状态点变化）、Fork（新会话出现、迁移不可用提示）、Copy Session ID（Toast）、Open in 子菜单（本机可用应用列表）、Archive 静默与运行中 stop-and-archive 确认、Unarchive。
- 菜单项在无权限/非 owner profile 下隐藏（Host 仍拒绝直接调用）；关闭/卸载相关插件时菜单按钮隐藏/降级，不报错。
- 搜索：本地+内容结果合并、防抖/abort、无结果/失败/归档恢复、控制 20 条上限；不产生横向溢出；SSR/单测 fallback。
- 添加工作区：native 与 browse 后端至少各验证一种（或说明环境受限），取消/出错/重试；创建后行为符合确认的落点。
- 现有 32 项测试全绿，补新增交互测试、typecheck、build、`verify-client-packages`/`verify-client-ui-i18n`/`verify-client-domain-graph` 等已有门禁；390/768/1024/1470 视口与浅/深色截图检查。

### Phase 2：行外观、悬停卡、归档视图与快捷动作

任务：

1. 卡片/行几何与 Forge 行尾图标、悬停卡（含目录 `~`、Forge 段、状态行、归档行）与数据类型补齐（`cwd`/`workingDirectory`、`workspace.createdAt`、完整状态与变更请求）；复制 token-only CSS，sprite 图标。
2. 归档可见性视图选项（hide/show/only）与主页本地 key；归档行不可打开，搜索结果可 Unarchive；必要时主页内 Toast/提示与原生菜单动作对齐。
3. 悬停 Pin/Unpin 直接服务；Archive 复用菜单或复制 stop-and-archive 确认；Schedule 标记/悬停作为可选开关以 `remote.schedule` 可选注入实现。
4. 视图排序（按更新时间/手动顺序）与可选拖拽：确认后实现；不使用 `ui-workspace` 私有 store。
5. 主页独立命令：如搜索/删除/归档/切换已读，目标为当前主页选中会话；不得与现有命令 ID/默认键冲突；模态/terminal resolve 语义沿用主页快捷键模式。

验收：

- 悬停卡 800ms 延迟/移入保持/动作区不误关；hover/键盘焦点/粗指针（触屏）动作可见性；点击复制标题/路径；浅/深色与 390px 无溢出。
- Forge 分支图标/CR 状态与真实 Forge profile 数据一致；Schedule 可选插件缺失时整个入口隐藏；归档过滤与主列表/总数/页头口径一致；Pin/Unpin/Archive 权限、错误与 Toast 通过真实页面验证。
- 所有新增/复制的 CSS 无字面颜色/字号（固定尺寸令牌允许）；token/类名检查与 `verify-css-selectors` 通过；不读取其他插件 DOM。

### Phase 3：Timeline 只读标签与（可选）交互/上游

任务：

1. 完整化 Timeline 投影类型与纯函数移植（measure、periods、status、defensive parse），增加 Timeline 标签页和只读任务树/报告/讨论；关注右栏多 tab、关闭卸载/keepMounted 与选中切换。
2. 数据新鲜度：选中 Timeline 标签时 retain 订阅 `timeline` 投影并正确释放；无 Timeline/错误态/加载态/缺配置 fallback 覆盖。
3. 若产品确认要交互：先走上游 `timeline.panel` Factory/Client 服务；否则只在只读面板提供“在会话中打开”跳转，不复制 `/timeline` RPC。
4. 如 Phase 2 的拖拽排序/上游共享行装饰被确认，也在本阶段落地或与上游同步。

验收：

- 复制 UI 与官方截图对照（390、1024、1470 与浅/深色）；任务树加权进度/状态/分段、报告数量与详情、讨论只读展示与官方数据一致；加载/空/错误/禁用报告状态正确。
- 右栏开合、切换会话、选中保留、overlay inert/焦点、keepMounted 行为沿用 `@matter/ui-right-rail` 已验证契约；retain 引用在切换/关闭/卸载后计数归零（可用 `retainInfo` 验证）。
- 若交互无法由上游提供，文档与 UI 明确限制并验证“在会话中打开”到官方 Timeline 的路径。

## 7. 风险与已知边界

- **版本漂移**：本计划基于 DSH `0.3.0-rc.3` 的安装包源码；`ui-workspace`/`ui-context-menu`/`dsh-timeline` 的公开面在升级时可能变化，尤其是 Factory 输入、上下文菜单贡献与 Timeline 投影字段。必须在真实 DSH 版本重跑验证。
- **复制 UI 的维护成本**：行/悬停卡/Forge 图标/Timeline 面板复制后不随官方 CSS/token 自动更新；需要把官方源码版本与核对日期记录在实现 docs/spec 中。Timeline 复制面最大，优先争取上游 Factory。
- **插件可选性**：`ui-open-in-app`、`dsh-timeline`、`ui-schedule`、`remote.forgePanel` 都是可选/实验性；主页必须按可用性隐藏依赖块，不能为了菜单头或时间线把可选服务放进必需 `inject`。`ui-workspace` 与 `ui-context-menu` 是标准 Web profile 依赖，但 Plan/SSR fallback 仍需可降级。
- **权限与 owner 差异**：Context menu 项和 Factory 内部已按 `remoteAccess` 过滤；主页自建直连动作必须同样检查权限并处理 Host 拒绝；非 owner/共享场景不显示 writing 项。
- **归档/ Fork 的跨面副作用**：原生菜单的 Toast“显示已归档会话”与 Fork 迁移提示“打开源会话”会调用 `ui-workspace` 自己的导航/视图状态；主页打开它们时会离开主页或只改变侧栏过滤，这是已知行为，需在 Phase 0/验收中确认是否接受，否则 Phase 2 用主页自有反馈并避免依赖原生 Toast 动作。
- **不会迁移的内容**：官方右侧栏的 files/terminal/browser/document 标签、官方右栏 dockkit（split/float/fullscreen/拖拽 tab）、管理型 Workspace CRUD 之外的文件浏览、原生侧栏树交互。主页右栏仍只有「会话面板」+（若做）「时间线」标签。
- **未在本文验证的性能/触屏细节**：搜索防抖/大列表、悬停卡在触屏（无 hover）、多窗口/远程部署、Windows/Linux native chooser 需在实现阶段实测，不在本文写成已通过。

## 8. Phase 1 实现记录（2026-12-18）

- `@matter/ui-workspace-hub` 升到 `0.2.0`，`inject` 增加 `contextMenus`、`workspaces`；`HomePage` 接收标准 props `useContextMenu` 与 `renderFactorySlot`（SSR/单测缺省时优雅降级）。
- 会话卡片：非 blank 会话根节点绑定原生 `session` 目标（`sessionId` + 存储标题 `storedTitle`，空标题传空串），`renderFactorySlot('contextMenu.button')` 渲染原生 `...` 按钮；动作条与展开按钮不触发卡片根右键。`HomeSession` 新增 `storedTitle`、`blank`、`workingDirectory`（`workingDirectory` 投影优先，回退 summary `cwd`）。
- 工作区行：真实 Workspace 绑定 `workspace` 目标（`workspaceId`/`path`/`displayTitle`）并提供共享 `...` 按钮；未分组桶不挂菜单。
- 左栏头部：搜索按钮展开输入框与结果；本地匹配新纯函数 `homeSearchEntries/searchHomeCandidates/mergeHomeSearchResults`（标题/工作区/路径/ID，空白排除，NFKC/小写/去变音），内容搜索经 `ctx.sessions.search` 250ms 防抖、AbortSignal 取消旧请求、`searchResultLimit` 上限；内容失败保留本地结果；Escape 清空并恢复卡片；Enter 打开首条。结果页与卡片列表互斥，不新增归档结果入口。
- 添加工作区按钮：渲染 `directory.browser` Factory（`open/busy/onPicked/onCancel/onError`），`ctx.workspaces.create({ path })` 成功后 `uiWorkspace.startSession(workspaceId, { clearPreviousDraft: false })` 打开空白会话；失败在左栏显示 `role=alert` 与重试/关闭。
- 测试：`packages/client/ui-workspace-hub/tests` 5 个文件 30 项通过（新增 `native-actions.interactive.spec.tsx`、模型搜索/合并与 runtime 桥接测试）；`typecheck`、`build`（`lib/client.js` 约 180 KB、2 stylesheet）、`verify-client-packages`、`verify-client-ui-i18n`、`verify-css-selectors`、`verify-locale-metadata`、`verify-client-domain-graph`、`verify-md-wrap`、`verify-md-links`、`git diff --check` 通过。
- 真实隔离 DSH `0.3.0-rc.3` Web 宿主（复制真实 sessions/storages/data，启用主页 + Timeline + Forge bundle）与 headless Chrome：主页正常打开（4 个工作区、36 个卡片）；普通卡片根 `tabIndex=0`，空白“新会话”卡片无菜单/无 tabIndex；主页卡片的 `...` 按钮与卡片根右键都打开原生 Session 菜单（置顶会话、重命名、标为未读、分叉会话、复制 Session ID、在应用中打开、归档会话），点击重命名打开预填存储标题的“重命名会话”对话框并可取消；工作区 `...` 打开原生 Workspace 菜单（重命名、在 Finder 中显示、归档所有会话、删除工作区）；左栏搜索按钮展开输入，输入“右侧栏”显示本地结果（状态/标题/工作区），Escape 收起并恢复 36 张卡片与筛选条；添加工作区按钮渲染在主页左栏头部；headless 环境未点开真实 OS 目录选择器（native/browse Factory 流程由单测覆盖）。
- 未做：归档可见性视图与恢复入口、悬停卡、行尾 Forge/Schedule 图标与悬停快捷按钮、工作区 Rename/Delete 主页自有对话框、主页独立快捷键、Timeline 面板。均保留在 Phase 2/3。

## 9. Phase 2 实现记录（2026-12-18）

- `@matter/ui-workspace-hub` 升到 `0.3.0`。
- 归档可见性：视图选项菜单（滑杆按钮，`role=menu` + `menuitemradio`）切换隐藏已归档/显示全部/仅已归档，持久化键 `matter.home.archived.v1`；`buildHomeModel` 增加 `archivedFilter`，归档会话标记 `archived` 且不参与置顶排序；归档卡片灰化/虚线边框、标题与展开按钮禁用；`only` 过滤空工作区分组；搜索跟随过滤，归档搜索结果禁用打开并提供 Unarchive（`useSessionAccess` 判定）。
- 悬停卡与 Forge 行尾标记：卡片时间后显示工作树分支图标与最高优先级变更请求的生命周期 glyph（复制官方 SVG 几何，token 着色，检查结果填色）；指针悬停 800ms 打开本页卡片内绝对定位悬停卡（`--dsw-alias-hovercard-*`，`pointer-events:none`），显示完整标题、`~` 缩略工作目录（`runtime.getHomePath` 读 `remote.$host.home`）、相对时间、工作树分支/基线、前三条变更请求状态/检查、状态行与归档标记；离开/卸载清理计时器。
- 快捷动作：卡片 hover/focus（粗指针常显）出现 Pin/Unpin 与 Archive/Unarchive 按钮；`useSessionAccess` 过滤权限；`runtime.ts` 新增 `pinSession/unpinSession/archiveSession/unarchiveSession`，其中 `archiveSession` 把 `WorkspaceArchiveError` / `workspace/session-active` 折叠为带 `activity` 的拒绝结果；运行中归档打开主页 `role=alertdialog` 停止并归档确认，确认后以 `{stopActivity:true}` 重试，Escape/取消关闭、进行中禁用；所有直接操作失败在页头下以 `role=alert` 提示并可关闭。
- 修复：`useSessionAccess` 是 keyed React hook，卡片的两次调用改为无条件按固定顺序调用后再按 blank/archived 组合布尔结果，避免归档状态变化导致 hook 数量变化（真实页面发现并复测）。
- 测试：主页 35 项 + RightRail 11 项全部通过（新增归档过滤模型测试、归档视图菜单/搜索 Unarchive/快捷 Pin+停止并归档/悬停卡+Forge 行尾测试）；`typecheck`、`build`（约 218 KB、2 stylesheet）、client/CSS/i18n/locale/docs 门禁与 `git diff --check` 通过。
- 真实隔离 DSH `0.3.0-rc.3` Web 宿主 + headless Chrome：主页 36 张默认卡片；`...`/右键与工作区菜单仍正常；快捷动作按钮（62 个）与 Forge 行尾标记（13 个）出现；点击 Pin 后出现“已置顶”与“取消置顶”；视图菜单三项选中态与 aria-checked 正常，切换“显示全部”出现归档卡片（标题/展开 disabled、`data-archived`），切回“隐藏已归档”卡片数减少且 localStorage 为 default；真实 PointerEvent 悬停工作树卡片 800ms 后出现 `role=tooltip` 悬停卡，内容含 `~/Projects/Matter-V3/.agents/worktrees/dsh-724596fc-1c68`、`工作树 · 基于 refs/heads/main` 与状态空闲；控制台无崩溃。运行中停止并归档确认与搜索 Unarchive 的真实点击未注入，由交互单测覆盖。
- 未做：Schedule 行时钟标记、拖拽/手动排序、工作区 Rename/Delete 主页自有对话框、主页独立快捷键、Timeline 面板；仍保留在 Phase 3/上游评估。

## 10. Phase 3 只读 Timeline 实现记录（2026-12-18）

- `@matter/ui-workspace-hub` 升到 `0.4.0`。
- 右栏新增「时间线」标签（`TIMELINE_TAB_ID = "timeline"`；`keepMounted: true`，按选中会话 key 重置状态；仅当当前会话存在 `timeline` 投影值时显示）；「会话面板」保留为默认标签与卡片展开入口。
- `timeline.ts` 增加防御性读取 `normalizeTimelineView`：逐条丢弃非法 tree/task/report/annotation，保留完整任务字段（description/details/priority/history/mode/remaining）、树 description/createdAt、报告 level/start/end/policy/children/source/toolCount/covered/workMs/ranges/summary、annotations target/text/reply/control；`model.ts` 的 `HomeSession` 新增 `timelineView` 并供概览摘要与右栏面板共用。
- `TimelinePanel.tsx` + `TimelinePanel.module.css` 按官方 `dsh-timeline` 几何对齐的只读视图：头部/内层 Tabs（任务树、报告计数，排除 `no-activity`）、树导航（选择器 + 前后按钮/序号）、状态着色进度概览（官方播放/暂停/完成图标、8px 分段条、大号百分比、完成/已用时间）、带树形连线与 done check/状态点的任务行（状态 Tag、优先级、备注、40px 小进度条+各自百分比）、任务详情（图标返回+状态 Tag、进度/权重/完成单位指标卡、描述/备注/详情、折叠历史、讨论与回复）、报告卡片（按 level 着色/左侧边条、级别/区间/摘要/来源/工具调用）与报告详情（进展/待确认/可执行事项/折叠下级报告/讨论）、会话全部讨论、加载/空/错误态；只读，不提供暂停/继续、优先级修改、讨论发送、导入/导出/删除。
- `model.ts` 的 `measureTimeline` 为叶片任务也写入度量，供任务树叶片显示各自进度；首页概览完成数按 leaf 任务统计，与官方 `leaves` 口径一致。
- 卡片展开按钮直接打开 `timeline` 标签（无 `timelineView` 时退回 `overview`）；`HomePage.tsx` 的会话卡采用 3×3 网格（见 `.agents/specs/2026-12-18-session-card-layout.md` §10）。
- 新鲜度：`runtime.ts` 增加可选 `followTimeline(sessionId, listener)`：`sessions.retain`（source `workspaceHub`, AbortSignal）等待 ready 后读 `session.projections.faceOf("timeline")`，订阅并 initial emit，清理时 abort + unsubscribe + `release()`；`HomePage` 仅在右栏打开且 activity tab 为 `timeline`、有选中会话时启动。
- 测试：新增 `tests/timeline.interactive.spec.tsx`（normalize 容错、任务树进度/折叠/详情/讨论、报告 Tab/详情/键盘、空/加载态）与 `apply.spec.ts` 的 `followTimeline` retain/release 桥接测试；主页测试 40 项 + RightRail 11 项（共 51 项）全部通过；`typecheck`、`build`（约 286 KB、3 stylesheet）、client/CSS/i18n/locale/docs 门禁与 `git diff --check` 通过。
- 真实隔离 DSH `0.3.0-rc.3` Web 宿主 + headless Chrome：选中带 Timeline 的会话展开右栏，tab strip 出现「会话面板」「时间线」；点击「时间线」渲染面板，内层「任务树 / 报告 55」、进度 100%、任务树 100.00%、4/4 任务与最近报告详情正常；切到「报告」显示 55 张报告卡片，点击首张进入报告详情（级别、区间、来源、工具调用、覆盖节点、进展、返回按钮），无崩溃；该会话投影自带的 `Timeline summary timed out` 错误在面板内显示为错误提示。
- 未做：交互式 Timeline（暂停/继续、优先级、讨论回复、导入/导出/删除）仍只在官方会话右栏；技术支持上可通过 client 注入 `connection` 调用 `/timeline` 的 `edit` RPC + `sessions.using`，但属实验包私有协议且要求会话已打开，当前只读面板未接入；未实现 Timeline 设置读取（进度小数位固定 2 位/分段开启；报告使用按 level 着色的倒序卡片列表，未复刻官方 Schedule 多列缩放时间轴）；Schedule 时钟、拖拽排序、主页独立快捷键、工作区 Rename/Delete 对话框仍未做。

## 11. 调研来源索引

- 工作区浏览器、行、视图选项与菜单：`@deepseek-ai/dsh-client-ui-workspace`（`src/client/index.ts`、`rows/WorkspaceBrowser.tsx`、`rows/Rows.tsx`、`session-actions/*`、`contract/slots.ts`、`tree.ts`、`stores.ts`、`shortcuts.ts`、README）。
- 上下文菜单与 Factory：`@deepseek-ai/dsh-client-ui-context-menu`（`src/client/index.ts`、README）。
- 工作区/会话控制器：`@deepseek-ai/dsh-api-workspace-controller`、`@deepseek-ai/dsh-api-session-controller`（`src/client/service.ts`、`contract/sessions.ts`、`sessions/directories.ts`、README）。
- 会话状态与 UI 适配：`@deepseek-ai/dsh-client-ui-session`、`@deepseek-ai/dsh-client-ui-session-status`、`@deepseek-ai/dsh-client-ui-primitives`（`StateDot`/图标/菜单/HoverCard 几何）、`@deepseek-ai/dsh-util-text-search`。
- Open in app：`@deepseek-ai/dsh-client-ui-open-in-app`（`context-menus.tsx`、`session-open-with.ts`、`controller.ts`）、`@deepseek-ai/dsh-host-open-in-app`（`shared.ts`、README）。
- 目录选择与 Factory：`@deepseek-ai/dsh-host-directory-picker-auto`（`src/client/*`、README）、`@deepseek-ai/dsh-client-ui-directory-picker-browse` / `-native`。
- Forge 行贡献：`@deepseek-ai/dsh-experimental-client-ui-forge`（`SessionRowForge.tsx`、`SessionHoverForge.tsx`、`SessionList.module.css`）。
- Schedule 行标记：`@deepseek-ai/dsh-client-ui-schedule`（`SessionScheduleMark.tsx`、`SessionScheduleHover.tsx`、`session-schedule-state.ts`、`src/client/index.ts`）、`@deepseek-ai/dsh-schedule`。
- Timeline：`@deepseek-ai/dsh-timeline`（`src/client/Panel.tsx`、`TaskTree.tsx`、`Schedule.tsx`、`Details.tsx`、`Progress.tsx`、`store.ts`、`actions.ts`、`timeline.css`、`locales.ts`、`src/projection.ts`、`src/protocol.ts`、`src/records.ts`、`src/tasks.ts`、`src/periods.ts`、`src/policy.ts`、README）。
- 右侧栏限制与 Matter 主页基线：工作树内 `.agents/specs/2026-12-17-right-sidebar-research.md`、`2026-12-17-matter-right-rail-design.md`、`2026-12-17-workspace-hub.md`。
