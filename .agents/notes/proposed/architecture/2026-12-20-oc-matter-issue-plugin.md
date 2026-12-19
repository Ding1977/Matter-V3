# Agent Note: OpenCode Matter 工单插件设计

Status: proposed

## Problem

Matter 的业务数据与读写接口已经独立为 [`@matter/matter-server`](../../../../docs/subsystems/standalone-server.md)，OpenCode 侧目前只有 `POST /mcp` 的远程 MCP 接入（见[部署指南](../../../../docs/cookbook/deploy-matter-server.md)）：Agent 有六个 `matter_*` 工具可调用，人却没有工单界面。DSH 客户端的 [`@matter/ui-matter`](../../../../packages/client/ui-matter/README.md) 已有完整的工单、项目与文档工作台；现在要在 OpenCode 里补一个平移这些能力的工单插件，后端保持独立不改，只设计前端与接口，界面与交互严格使用 OpenCode 的设计令牌与规范。

约束来自 OpenCode 桌面插件的形态（见官方 `Building plugins`、`GUI`、`Server`、`RPC` 文档）：GUI 插件是 `gui/plugin.toml` 加源码文件夹，界面只能由 `@opencode/ui` 的声明式 `ui.*` 节点与语义令牌组成，不能注入 CSS，也没有富文本块编辑节点；渲染器与独立服务不同源，独立服务每次请求都用 Bearer 个人访问令牌鉴权，令牌不应进入桌面界面；桌面插件的单次 HTTP 能力也读不了持续流式的 SSE。需要回答：主载体选哪种、界面接入哪些 OpenCode 席位、令牌与事件流走什么通道、哪些 DSH 能力能平移哪些要改写、怎样分期。

本笔记拥有 OpenCode 客户端插件的形态、席位与连接方式；DSH 前端的布局与几何仍归[前端总体规划](2026-12-14-client-ui-master-plan.md)与[中央面板迁移](2026-12-18-matter-central-panel-migration.md)，独立服务边界归[独立数据服务与 DSH 远程后端](../../implemented/architecture/2026-12-20-matter-standalone-data-service.md)，工单详情块边界归[工单生命周期与详情块插件](2026-12-15-issue-lifecycle-and-detail-plugins.md)。本笔记不取代上述任何一篇。

## Decision

### D0 · 形态与范围

主载体定为 OpenCode Desktop 的 GUI 插件，插件包内带服务端部分（server part）：桌面界面只通过本机 RPC 访问插件服务端部分，再由它用现有 HTTP 与 SSE 访问 `@matter/matter-server`。独立服务不改，令牌留在 OpenCode 服务端进程，桌面渲染器不跨源。

一期只做**工单闭环**：工单列表与看板、工单详情（标题/属性/Markdown 正文/关联文档/引用）、新建工单、关单门禁与冲突/错误状态，以及打开面板的入口与连接设置页。项目与文档面板在 P2 接入同一插件；交付物、成员、评论、活动、富文本编辑器、会话关联入口与推送式实时留到后续阶段。一期不做 TUI 插件。

### D1 · 插件包与连接通道

新插件包放 `plugins/oc-matter/`，结构如下：

```text
plugins/oc-matter/
├── package.json          exports: "." 服务端部分、"./rpc"、"./gui-experimental" → gui/plugin.toml
├── src/                  服务端部分：index.ts、rpc.ts、gateway.ts、client.ts、events.ts、config.ts、errors.ts
├── gui-src/              桌面半 TypeScript 源码：controller、视图、domain、数据端口与 init
├── gui/                  桌面插件文件夹：plugin.toml、构建出的 init.js、icons、locales
├── scripts/build-gui.mjs esbuild 打包 gui/init.js（@opencode/* 外置）
└── test/                 服务端、控制器、打包冒烟与真实 matter-server 集成测试
```

- `package.json` 的 `.` 导出服务端部分（`@opencode/plugin` 的 `Plugin.define({ id: "matter", setup })`）；`./rpc` 导出 `Rpc.define` 契约；`./gui-experimental` 指向 `gui/plugin.toml`。桌面插件文件夹只被宿主读取 `plugin.toml`、源码、`json/html/css/wgsl` 与 `icons/**/*.svg`；桌面半源码放在 `gui-src/`，由 esbuild 打成单个 `gui/init.js`（`@opencode/*` 外置），因此宿主的 `gui/` 目录只含入口、图标与词典。
- 服务端部分只依赖 `@opencode/plugin`，在内部用 fetch 实现与 `@matter/matter-http-client` 同协议的客户端（相同信封、超时与 Bearer 行为，无 Node 专用依赖；OpenCode 服务端是 Bun，不能引入 `node:sqlite`）。`gui/plugin.toml` 使用 `id = "matter"`、`name = "Matter"`、`contract = "1.22"`、`entry = "init.js"`；一期能力只声明 `server-rpc`；`[[stores]]` 登记 `views`、`prefs`、`recent`、`eventsCursor`。P3 引入独立窗口时再增加 `windows`。
- 连接配置沿用 DSH 远程模式的形状：`opencode.json(c)` 的插件 options 接受 `{ url?, tokenEnv? }`，`url` 缺省读 `MATTER_URL`，`tokenEnv` 缺省读 `MATTER_TOKEN`；每次调用读取当前环境变量，令牌不写配置、不进 `Store`、不进日志、不出现在任何 RPC 返回值里。设置页只展示接入状态与环境变量名。未配置、连不上、令牌无效分别返回稳定错误码 `matter/not-configured`、`matter/unreachable`、`matter/unauthorized`，界面显示引导页、断线横幅或设置入口。
- 服务端部分用 `@matter/matter-http-client` 调 `POST /api/<命名空间>/<方法>`，保留后端信封 `{ ok, value }` / `{ ok: false, error: { code, message, details? } }` 与领域错误码；只做转发与传输错误翻译，业务校验以后端 `schemas.ts` 为唯一边界。
- 实时不靠桌面插件读 SSE：服务端部分以单例消费 `GET /api/v1/events?since=N`，按游标断线退避重连，并维护有界环形缓存；RPC `matterEvents/poll({ since, limit })` 返回 `{ events, next, reset }`（与 MCP `matter_watch` 同语义）。`reset` 表示游标过期，界面必须全量重读。桌面界面在面板可见时每 1.5 秒轮询，写操作后本地失效；不依赖 RPC 事件推送。若后续验证 `Server.OnEvent` 能收到插件 RPC 事件，可替换为推送，接口形状不变。
- RPC 契约按后端命名空间拆成 `matterIssues`、`matterProjects`、`matterDocuments`、`matterReferences`，方法名与参数镜像对应端点（`get({ issueId })`、`create({ request })`、`update({ request })` 等）；另有 `matterEvents/poll` 与 `matterSystem/status`、`matterSystem/test`。输入输出使用宽松 schema 加 TypeScript 类型描述；若团队要求 RPC 层严格校验，阶段 0 应把后端 schema 抽成共享包，不复制第二份。
- 对话里的 Agent 工具面继续由 `matter-server` 的 `/mcp` 提供六个 `matter_*` 工具，不在插件里重写；服务端部分后续可选通过 `ctx.mcp.transform` 自动注册远程 MCP，减少手工配置。

### D2 · OpenCode 席位与入口

| 阶段 | 席位 | 用途 |
|---|---|---|
| P0/P1 | `AddPanel("issues")` | 会话侧栏的「工单」面板：`launcher: true`，配 `mobile` 标签；一期面板直接呈现工单工作台，P2 再加入项目/文档的域切换 |
| P0/P1 | `AddMenuItem("session.panel")` | 会话侧栏的「工单」入口行 |
| P0/P1 | `AddCommand` | `/matter` 打开面板，`/matter issue ISS-12` 直开详情，`/matter new` 新建工单，按宿主 `bind` 约定声明默认快捷键 |
| P0/P1 | `AddDialog` / `AddPopover` | 新建工单、关联文档、关单理由、连接设置；筛选、显示与属性选择 |
| P0/P1 | `AddSettingsPage` | 连接状态、测试按钮、令牌环境变量名、默认视图与刷新间隔 |
| P3 | `AddComposerPill`、`AddMentionProvider`、`AddLinkHandler` | 当前会话关联工单胶囊；`@` 提及本地工单缓存并插入 `matter://issue/<id>`；路由 `matter://issue|project|doc` 链接 |
| P3 | `AddMcpTool` | `open_issue`、`create_issue` 两个客户端 MCP 工具，让代理打开或创建工单并定位到面板 |
| P3 | `AddWindow`、`AddSlot("sidebar.section")`、`AddSlot("home.main")` | 独立工作台辅助窗口、左侧系统侧栏的 Matter 入口与连接状态、首页最近工单卡片 |
| P4 | `Contracts.Register` | 暴露 `matter.detailBlocks` 注册表，对应 DSH 的 `registerDetailBlock` |

每个 `Add*` 贡献都随插件生命周期自动回收。DSH 的 `ui-matter` 继续保留给 DSH；两套宿主不共用 React 组件与样式，只共用数据契约的命名与控制器 DTO。

### D3 · 界面与交互

一个 `issues` 面板内用 `ui.tabs` 的下划线样式切换「工单 / 项目 / 文档」；页头放连接状态、刷新与新建，工单域的工具条放搜索框、筛选、显示与列表/看板切换。宽面板用 `ui.splitPane` 做「列表 | 详情」，窄面板按 `PanelProps.width` 改成单栏下钻，不做视口假设。

#### D3.1 · 设计令牌与规范来源（严格）

界面与交互只认 OpenCode 的令牌与规范，唯一来源是 OpenCode GUI 插件 API 参考（contract 1.22）与宿主原生能力；DSH 的样式与几何不进入本插件。

| 范围 | 唯一来源与规则 |
|---|---|
| 颜色与语义令牌 | API 参考的 Semantic tokens：背景 `bg-base` / `bg-weak` / `bg-strong`，表面 `surface-1…4` / `surface-hover` / `surface-press` / `surface-selected` / `surface-inverse`，文字 `text-strong` / `text-base` / `text-weak` / `text-weaker` / `text-muted` / `text-faint` / `text-chrome` / `text-on-accent` / `text-interactive`，图标 `icon-strong` / `icon-base` / `icon-weak` / `icon-weaker`，边框 `border-weak` / `border-base` / `border-strong` / `border-focus`，强调 `accent` / `accent-hover` / `accent-subtle`，状态 `status-success` / `status-warning` / `status-danger` / `status-info` 及其 `-bg` / `-strong`，头像 `avatar-orange…avatar-purple` / `avatar-text` / `avatar-ring`，Markdown `markdown-*`。不用 `ui.hex`、不写颜色字面量、不建插件自己的颜色映射表 |
| 控件与几何 | 只用 `@opencode/ui` 原生节点与外层服务：`ui.button` / `ui.iconButton` / `ui.select` / `ui.field` / `ui.tabs` / `ui.segmented` / `ui.badge` / `ui.pill` / `ui.collapsible` / `ui.progressBar` / `ui.checkbox` / `ui.switch` / `ui.dialogHeader` / `ui.tooltip` / `ui.splitPane` 等。尺寸、内边距、圆角、阴影用控件自带属性（`size`、`variant`、`elevation`）或 API 参考明示的数值（`ui.text` 默认 13、`ui.markdown` 三档 12/18、13/20、14/22、`ui.table` 紧凑 26 / 常规 32、`ui.dialogHeader` 标题 15）；宿主控件没有的布局才用 `ui.row` / `ui.col` / `ui.frame` 的间距与边框属性，并取相邻内置面板（Review、Goal、文件树）的实测常量，在本插件注明来源 |
| 主题与浅深色 | 完全跟随宿主 `Theme` 与配色方案；不注册 `AddTheme`、不调用 `Theme.SetScheme`、不判断浅深色另配颜色。`view.dark` 只在确需分支语义时读取，配色本身仍用令牌 |
| 图标 | 优先用宿主 `IconName` 图标集；宿主没有的特殊图标放 `gui/icons/*.svg`，单色、使用 `currentColor`、由宿主按当前主题着色；不引入图标库，不自绘带颜色的图标 |
| 浮层、反馈与动效 | 模态用 `Dialog.Open` / `Dialog.Close` + `ui.dialogHeader`，确认与提示用 `Dialog.ConfirmAsync` / `AlertAsync` / `PromptAsync`，菜单用 `Menu.OpenAsync` / `ui.select`，轻量层用 `Popover.Open` / `Toggle`，消息用 `Toast` 服务，悬停说明用 `help` / `ui.tooltip`；动效用宿主 `hoverTransition`、`enter` / `exit`、`layout` 与 `view.reducedMotion`，加载用 `ui.loader` / `ui.shimmer`；不自绘浮层、不写定位与焦点陷阱、不创造自有动效曲线 |
| 键盘、焦点与无障碍 | 全局动作走 `AddCommand` 的 `bind` / `slash` / `follows` / `enabled`，面板内按键走 `ui.frame` 的 `keys` / `onKey`，键盘导航用宿主 `focusGroup` / `focusReturn` / `autofocus`；图标按钮给 `label`，语义容器用 `role`（如 `status` / `alert`），焦点环由宿主绘制，不隐藏操作 |
| 语言、数字与日期 | 所有可见文案走 `I18n.T` 与 `gui/locales/zh-CN.json` / `en.json`（`{{name}}` 占位与复数键）；数字、日期、相对时间、列表连接用 `I18n.Number` / `I18n.Date` / `I18n.RelativeTime` / `I18n.RelativeDay` / `I18n.List`，方向遵循 `I18n.Direction`，不手写格式 |
| 状态与持久化 | 界面状态与偏好用 `Store.Value` / `Store.SessionValue`，重绘用 `ctx.CreateSignal()` 配 `view.Memo`；不用 localStorage，不写 cookie |

禁止清单：不注入样式表或 CSS Modules；不使用 DSH 的 `--dsw-*` / `--dsh-*` 令牌、DSH 的 44/32 行高、28 字段行高、112 字段列宽、`clamp(...)` 内缩或 480/360/380/900 断点；不引入组件库；不读取宿主私有的 `--rune-*` 或内部 renderable 结构；不硬编码平台判断或自写键盘事件去绕开 `bind`；不自行实现浮动定位与关闭逻辑。

#### 交互与页面

- **工单列表**：`ui.virtualList` 自绘行（分组头可折叠；行内含优先级、状态图标、等宽 `ISS-<n>`、截断标题、标签 `ui.badge`、负责人首字母头像 `avatar-*`、截止日期、类型）；行高按宿主 `ui.table` 的紧凑 26 / 常规 32 对齐（直接能用的地方优先 `ui.table` 的 `compact`），hover 用 `surface-hover`，选中 `surface-selected`，状态与优先级着色只用 `status-*`、`icon-*`、`text-*` 令牌。分组、排序、筛选、密度、显示列与保存的视图 tabs 全部存 `Store.Value`。
- **看板**：按状态分五列，已完结的取消/重复放「已关闭」组；卡片是 `surface-1` 底加 `border-weak` 发丝边与宿主 `elevation`；用 `ui.dragItem` / `ui.dropZone` 跨列拖改状态，落点提示用 `border-focus` / `accent-subtle` 等宿主令牌，调 `setStatus` 带 `baseRev`，失败回滚并提示，冲突保留界面内容并提供重新加载。
- **工单详情**：标题就地编辑；属性行用 `ui.select` 或 `Menu.OpenAsync`，保存带 `baseRev`；正文阅读用 `ui.markdown`，编辑用 `ui.field multiline` 写 Markdown 源并在编辑/预览间切换，停 800ms 或失焦自动保存，走 `matterIssues/updateContent` 的 `md` 通道并带 `baseContentRev`；关联文档用角色胶囊加选择弹层（交付物角色不可在工单侧移除）；引用与关联块读 `matterReferences/issueReferences`；GitHub 外链走 `System.OpenExternal`；切到完成状态时检查是否存在 `deliverable` 链接或已填无交付物理由，缺失就弹关单门禁对话框。
- **不复刻 BlockNote**：GUI 契约没有富文本块节点，一期正文是 Markdown 源加预览，`ui.markdown` 负责渲染（代码高亮与 Mermaid 由宿主提供）；服务端 md 通道已把正文解析成块树，所以正文真相与 DSH 完全共用。块级富文本编辑与表格/callout 的可视化编辑是已知落差，需要时后续用 `ui.embed` 挂回 `BlockBodyEditor`。
- **项目与文档（P2）**：项目列表/看板/时间轴、详情五块（进度、里程碑、项目概览、进展更新、属性与归档恢复）与新建弹窗；文档用 `ui.tree`（或 `ui.panelSidebar`）展示树，正文优先用 `documentReferences` 的只读投影转成 Markdown 渲染，回退 `getDocumentForEditor` 的 Markdown，正文下方列四组关系，新建文档/文件夹用弹窗，Markdown 编辑走 `updateContent`。DSH 的详情自定义视图与块重排简化为「显示」popover 加 `Store.Value`。
- **布局与响应式**：面板 `placement === "mobile"` 时走 `PanelSpec.mobile` 注册的标签视图；宽面板用 `ui.splitPane`（分隔条与 `onResize` 由宿主提供），窄面板按 `PanelProps.width` 切单栏下钻；窗口窄屏判定用宿主 `Layout.Narrow()`，不写视口媒体查询、不复用 DSH 的容器查询档位。放不下时折行或收拢，不隐藏主要操作。
- **状态与反馈**：加载用 `ui.shimmer` 或 `ui.loader`，空态与错误态分离，错误用 `role=alert` 加 `ui.button` 重试；冲突码保留用户输入并给重新加载，`remote-access/denied` 显示只读说明，未配置/401/断线显示连接设置引导或使用 `status-warning-bg` / `status-danger-bg` 的横幅；操作结果用 `Toast.Success` / `Toast.Error`，不用自造提示条样式；创建用 `System.RandomId()` 生成 `requestId` 保证幂等。

### D4 · 数据契约与后端缺口

桌面界面只依赖 `MatterSource` 端口，不直接调 `Server` 或 `fetch`。端口方法与 DSH 的 [`MatterIssueSource`](../../../../packages/client/ui-matter/src/client/contract/index.ts) 对齐并补全项目、文档、引用与事件：工单的 `listIssues / getIssue / getIssueForEditor / createIssue / updateIssue / updateIssueContent / setIssueStatus / setIssueAssignees / linkDocument / unlinkDocument / getIssueReferences`，项目、文档同名族，以及 `pollEvents(since)`。实现有 `RpcMatterSource`（`Server.RpcAsync` 解包信封）；离线测试用内存替身，独立 `FixtureMatterSource` 在需要离线演示时再引入。DTO 沿用控制器包的 `dto.ts` 类型；插件不依赖 workspace 包，界面枚举当前在 `gui-src/types.ts` 镜像 `@matter/vocab`，后续用生成脚本消除镜像。

缓存分域列表缓存与按 id 的详情缓存，版本号配合 `ctx.CreateSignal()` 驱动 `view.Memo` 重绘；事件失效规则是 `reset` 清空全量并重读，按 `entityKind` 失效对应列表与实体，同一事务的批量事件只失效一次，未知 `type` 忽略。写操作带回 `rev` 或 `contentRev`，`issue/conflict`、`project/conflict`、`project-milestone/conflict`、`project-update/conflict`、`document/conflict` 不动服务端数据并提示重载。

独立服务当前没有一期需要用到的成员目录、评论/通知/活动、搜索、分页与交付物/成员聚合端点；界面对此如实呈现：负责人显示 member id 或首字母，搜索与筛选在客户端对工单列表做，列表用虚拟滚动承载全量。这些缺口补端点归后端规划，后续阶段再接。

### D5 · 分期与出口

| 阶段 | 内容 | 出口判据 |
|---|---|---|
| **P0 地基** | 插件包与服务端部分、RPC 契约、SSE 消费与游标、面板骨架与设置页、`MatterSource`、缓存与事件失效 | 插件能被 `opencode-desktop --plugin-dir` 加载；面板能打开；未配置、断线与 401 各有明确界面；真实 `matter-server` 上 `matterSystem/test` 成功 |
| **P1 工单闭环** | 列表（分组/排序/筛选/搜索/多视图）、看板（含拖动）、详情（属性/Markdown 正文/关联文档/引用/关单门禁）、新建工单 | 完成一轮新建—查看—编辑—关联文档—关单操作；视图偏好在重开应用后保留；冲突能恢复；浅深色、宽窄面板、中英文正常；界面与交互走查只使用 OpenCode 语义令牌与原生控件（无 `ui.hex`、无自建样式、无 DSH 令牌或几何） |
| **P2 项目与文档** | 项目列表/看板/时间轴、项目详情五块、新建项目；文档树、阅读、引用关系、新建与 Markdown 编辑 | 与 DSH 功能对齐的项目与文档主路径可用 |
| **P3 OpenCode 融合** | 会话关联胶囊、`@` 提及、`matter://` 链接、客户端 MCP 工具、事件推送（若可行）、会话评审/时间线详情块、独立窗口与首页入口 | 会话与工单能互跳；`home.main` 与侧栏入口可用；窄屏与触控可用 |
| **P4 收口** | 交付物与成员视图（待后端端点）、评论与活动、详情块注册表、TUI 轻入口（可选） | 文档与门禁齐备，真实安装包验收 |

验证以实际可执行的东西为准：插件用 `opencode-desktop --plugin-dir plugins/oc-matter/gui` 加载，用真实 `matter-server`（离线 `admin bootstrap` 初始化临时库，或按部署指南连 mini）联调；数据端口与纯函数用单测；P1 出口判据按真实桌面端人工验收。文档门禁沿用本仓已有脚本（`verify-agent-note-format`、`verify-agent-note-classification`、`verify-md-wrap`）。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 桌面界面直连 `matter-server` | 渲染器与独立服务不同源，会受跨源限制；个人访问令牌会暴露在桌面插件侧；桌面插件的 HTTP 能力读不了持续 SSE。与独立服务提案里否决「DSH 渲染器跨机 fetch mini」同理 |
| 只保留 `/mcp` 工具面，不做图形工作台 | Agent 有工具可用，但人仍没有列表、看板与详情编辑；工单是给人推进工作的界面 |
| 以 TUI 插件为主载体 | 终端无法呈现看板、详情属性编辑与文档阅读的完整图形形态；TUI 只适合做后续轻量入口 |
| 在 OpenCode 里复刻 BlockNote 富文本编辑器 | GUI 契约没有富文本/块拖拽节点；用 `ui.embed` 自建站点要承担隔离页面与双份样式/主题的维护，一期不划算；Markdown 源加 `ui.markdown` 预览与 OpenCode 的 Markdown 优先一致 |
| 把 Matter 后端塞进插件服务端部分 | 已有独立 Node 服务与单写者约束，OpenCode 服务端是 Bun 且无 `node:sqlite`；插件只做转发，不复制存储与领域 |
| RPC 层逐方法复制后端的校验 schema | 会与后端 `schemas.ts` 形成两份会漂移的字段清单；校验留在后端唯一边界，需要严格 RPC 时抽共享包 |
| 用 localStorage、自建 CSS 或独立 Web 页 | OpenCode 契约已提供 `Store.Value`、语义令牌与原生控件；另起一套会脱离主题、语言、无障碍与窄屏能力 |
| 把 DSH 的 `--dsw-*` 令牌、CSS Module 与几何常量移植到 OC 版本 | 两套设计系统混用会破坏 OpenCode 的一致性，且 OC 插件不能注入样式表、渲染层也没有 DSH 的 CSS 变量；界面必须以 OC 原生控件与语义令牌重新表达 |
| 一期同时做项目与文档 | 范围过大，三域一起上屏会把更多写入路径与后端缺口混进首轮验收；工单闭环先跑通再扩展 |

## Consequences

正向：

- 不修改独立服务，OpenCode 就有完整的工单工作台；令牌留在 OpenCode 服务端进程，桌面渲染器不跨源。
- 数据契约沿用 DSH 的 `MatterIssueSource` 与控制器 DTO，后端端点演进时只需对齐 RPC 转发，不重写业务规则。
- 界面由 OpenCode 原生控件与语义令牌组成，主题、语言、焦点、无障碍与窄屏跟随宿主，不需要自建主题或组件库。
- 界面与交互只依赖 OpenCode 一套设计系统：颜色、字号、间距、浮层、动效、键盘与无障碍都来自宿主契约，不会出现第二套令牌或与 DSH 样式打架。
- 事件游标语义与 MCP 的 `matter_watch` 一致，`reset` 代表游标过期时全量重读，不会把丢事件误当成没有变更。

代价与风险：

- 依赖实验性的 OpenCode GUI 契约 `1.22`；控件属性、图标名称或面板接口在次版本间变化时需要跟随升级；新增令牌有 1.0 回退令牌，插件只用当前契约文档列出的令牌与节点。
- 严格遵循 OpenCode 规范意味着不做 DSH 界面的像素级复刻：行高、字段布局、内缩与断点都以宿主控件和内置面板为准，视觉结果与 DSH 版有意不同。
- 一期没有块级富文本编辑，表格、callout 等高级块在正文中只能预览；需要时靠后续 `ui.embed` 回补。
- 实时是面板可见时的 1.5 秒游标轮询，不是推送；多窗口共享服务端部分的环形缓存，各窗口各自维护游标。
- 桌面插件文件夹只能读取自身目录内的源码与静态资源，本地模块必须放在 `gui/`；没有 Node 模块可用。
- 连接配置依赖环境变量注入令牌；从图形界面启动 OpenCode 时需要像 DSH 一样通过 `launchctl setenv` 一类方式提供变量，设置页只能展示变量名与测试结果。
- 独立服务尚缺成员目录、评论/活动、搜索、分页与交付物/成员聚合端点；一期只能如实显示 member id、本地过滤与全量虚拟列表。会话关联只存本机插件 Store，不跨设备共享。

验证要求：

- P0 验证插件加载、面板可打开、连接设置与错误引导。
- P1 在真实 `matter-server` 上完成「新建工单—列表/看板—编辑属性与正文—关联文档—切到完成触发关单门禁」的人工验收，并覆盖冲突、断线、401、未配置四种负例。
- 数据端口、缓存失效与纯函数（过滤、分组、排序、Markdown 投影、错误翻译）有单测；窄面板、浅深色、中英文分别验收。
- 设计规范走查：全部颜色为语义令牌、无 `ui.hex` 或字面色值；无自有样式注入、组件库、主题覆盖或 DSH 几何常量；浮层、快捷键、焦点、加载与动效均由宿主原生能力承担；图标与字体遵循宿主资源。
- 改动涉及的文档门禁（`verify-agent-note-format`、`verify-agent-note-classification`、`verify-md-wrap`）通过；`git diff --check` 无空白错误。
