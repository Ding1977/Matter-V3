# Orca 内置浏览器移植为 DSH Desktop 浏览器插件 · 规格说明（Spec）

> 状态：待评审，2026-12-25。本文定义把 Orca 内置浏览器 fork 后适配为 DSH Desktop 浏览器插件「做成什么、不做什么、怎样算完成」；**本单据只新增本 spec，不改任何代码、package、locale、样式或 `docs/**`**，实现按第 9 节分期另立单据。
> 定位（2026-12-29）：本功能仅在 DSH 开发版（Harness Dev.app + 本地 BrowserHost 补丁）启用与验收；生产版保持官方浏览器，新功能先上 dev，见 [决策](../notes/implemented/process/2026-12-29-dev-first-feature-channel.md)。
> 关联权威文档：Matter 与 Orca 的边界见 [orca-interop.md](../../docs/subsystems/orca-interop.md)，独立数据服务与远程模式见 [standalone-server.md](../../docs/subsystems/standalone-server.md)，身份与授权模型见 [identity.md](../../docs/subsystems/identity.md)；Orca 启动器与当前 L2 边界见 [Orca 客户端接入 Matter v3](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)；之前的 DSH 浏览器调研（`2026-12-15-dsh-builtin-browser-experience.md` 与 `default-workspace/dsh-browser-plugin-p0.md`）在 `archive/dsh-2cfba32b-3b78-20261220` 分支，不在本树。本文只记录本插件自身的架构与范围决策，不重复这些层的细节。

## 1. 一句话

在 **DSH Desktop** 里用本机原生 `<webview>` 作页面载体，把 **Orca 内置浏览器的源码按白名单 fork** 后适配成一个标准 DSH 插件 `@matter/dsh-browser`（Host 服务 + Web Client + 对 DSH Desktop 壳的 BrowserHost 桥需求），覆盖 Orca 桌面端内置浏览器的**全部人工浏览能力与全部 Agent 工具**，替换 DSH 官方右侧栏浏览器；**不做画面串流，不支持 DSH Web / 远程 / 移动端**。

## 2. 目标

- **本地原生体验**：页面在 DSH Desktop 窗口内用 Electron `<webview>` 渲染与输入，不走截图/画面流，不引入外部 Chromium sidecar、Electron sidecar 或 Orca 应用/CLI。
- **人工浏览全能力**：对齐 Orca Desktop 内置浏览器的能力面（§8 能力矩阵）：页面与导航、标签与生命周期、档案与身份、页面交互、观察截图/PDF、存储/Cookie/剪贴板、权限/弹窗/证书/Passkey、下载/上传、扩展、密码管理器、导入、设置与快捷键、标注 / Design Mode。
- **Agent 工具全能力**：把 Orca 的 85 个浏览器 CLI 命令与约 65 个 agent-browser 桥方法收敛为 DSH 的粗粒度 `browser_*` 工具（§7.4），具备快照/元素引用、动作效果、等待、`expect-url` 守卫、对话框、环境模拟、标注读取、特权操作逐次审批。
- **安全优于 Orca**：在 Orca 现有开关/团队策略/焦点保护之上补 DSH 的 **会话 × 页面 grant**、首次交互审批、跨源重授、用户接管与逐次特权审批；页面内容与样式证据一律视为不可信数据，密码值、Cookie 值与凭据不进入模型或日志。
- **真正替换官方浏览器**：按 DSH 侧栏标签注册契约，插件以唯一的定义 `id`（`@matter/dsh-browser`）、**同名 `kind: browser`、`priority: 'extension'`** 注册，由侧栏的 kind 接管机制在官方 builtin 之上生效（官方停用后仍生效，不必停用官方）；guide entry 沿用 `id: 'new'`，DSH 的「In-App Sidebar」链接偏好、已保存的 `browser` 标签记录自然落到本插件；快捷键沿用官方 `browser.new`（不重复注册同 id），仅在官方被停用并显式配置后由本插件接管该命令。不出现两插件冲突错误。
- **可治理的 fork**：只 fork Orca 白名单子系统，固定上游提交并保留 MIT 许可与版权声明；依赖边界门禁禁止 Orca runtime/账号/配对/工作区布局/设计系统与 DSH 私有包漏入；不把 Orca 的账号、团队策略、多端与云端能力带进 DSH。
- **可分期交付**：P0 本地载体与基础浏览 → P1 人工浏览全能力 → P2 身份/数据/扩展/密码 → P3 Agent 工具与批注 → P4 全能力核对与运维；每期有独立出口条件与可回滚范围。

## 3. 非目标

- **不支持 DSH Web**：Web 页面没有原生视图，无法承载本地浏览器宿主；本插件只在 DSH Desktop 启用（Web profile 不加入本 bundle；若误加载，Host 状态为 `browser_unavailable`，不注册 `browser` 标签类型、不伪装成可用）。
- **不做远端/多端/跨机浏览**：不搬 Orca 的 `orca serve` / offscreen 浏览器 / 外部 Chromium + agent-browser 提供者、paired runtime、phone/mobile viewer、远程画面串流（screencast）、client-hosted/client pages、SSH/WSL/配对运行时网络路由与浏览器隧道。
- **不做 Orca 外壳与云端**：不搬 Orca 工作区布局/分屏/浮动窗口、链接路由 UI 与终端 URL 动作、Artifact 分享、Orca 账号/团队策略、配对/环境、遥测、更新器与设计系统。
- **不改 Matter 数据面**：不改 `packages/**`、`matter-server`、SQLite schema、控制器/Remote、身份与授权矩阵、Agent Channel、MCP；不把浏览器数据写进 Matter 数据库。
- **不改 DSH 上游产品行为**：除第 7.2 节列出的 BrowserHost 公共能力与桥、以及第 5.2 节列出的宿主/桌面桥接口之外，不改 DSH 会话/侧栏/主题/链接偏好/审批语义；这些上游改动由 DSH 上游仓单独交付，不在本仓执行。
- **不接管 DSH 文档预览**：本地文件（`file:`、HTML/Markdown/PDF/图片/SVG 等）继续由官方 `ui-sidebar-documentpreview` 拥有，不进入浏览器标签；浏览器地址策略与官方一致：只接受 HTTP(S)（含回环），拒绝 `file:`、`javascript:`/`data:`/`blob:`、内嵌凭据与 DSH 应用自身 origin，不搬 Orca 的本地文件预览/标签互转逻辑。
- **不搬 Orca UI 代码**：不 `import` Orca 源文件路径，不引入 Tailwind、Orca token、Zustand、Orca RPC/store/native-chat 或 shadcn 包装；客户端只用 DSH 公开插件服务、CSS Modules 与 `--dsw-*` token，React 由宿主模块加载器提供。
- **不持久化 grant**：Agent 授权只在当前 DSH Host 进程内存内，宿主重启后全部清空；`requireConsent: false` 只给无人值守评测用，不作为默认。
- **不新增 Matter 侧浏览器面板/书签/阅读模式/翻译等 Orca 未具备的功能**：Orca 现行源码没有的功能（书签管理、阅读模式、翻译、无痕模式、跨设备同步）不在本期范围。

## 4. 调研基线与盘点结论

盘点基线：本机安装的 Orca `1.4.319` CLI + `/Users/dylan/projects/orca` 源码（`1.4.214`，commit `43ee99a97`）；DSH 官方浏览器与架构事实以本机 DeepSeek Harness 应用内 `app.asar` 的 **`0.4.0-alpha.1`** 包为准（`@deepseek-ai/dsh-client-ui-sidebar-browser`、`dsh-client-ui-sidebar-right`、`dsh-client-connection`、`dsh-client-shortcuts`、`dsh-desktop-host`、`dsh-tools`、`dsh-user-approval`、`dsh-client-modules`、`dsh-host-webserver`、`dsh-package-manifest`）；`/Users/dylan/projects/dsh/forge` 的 `0.2.3-alpha.4` 源码只作旧参考，不作现行契约。

| 维度 | 盘点结果 |
|---|---|
| 主进程浏览器宿主 | `src/main/browser` **883 个文件**，249 个直接引用 Electron；`RuntimeBrowserCommands` **113 个能力字段**（`src/main/runtime/browser/commands/browser-commands.ts`） |
| 客户端浏览器面板 | `src/renderer/src/components/browser-pane` **527 个文件**；流式页面 `stream-remote` 另有一套（本期不用） |
| Orca Agent CLI | **85 个 typed 浏览器命令**（`src/shared/browser/automation/orca-browser-cli-commands.ts`，10 组），另有 `exec --command` 透传到 `agent-browser 0.45.0`（桥约 65 个方法） |
| Orca 平台专属、不搬 | 远程/配对/移动端、offscreen 与外部 Chromium 提供者、SSH/WSL 网络路由、Artifact/账号、团队策略、工作区布局、链接路由 UI、设计系统 |
| DSH 官方浏览器现状（0.4.0-alpha.1） | Web = 沙箱 iframe；Desktop = `<webview>` + `window.dshDesktop.browser` 租约桥（只有 `acquire(workspace)` / `release` / `onOpenRequested`），**无 CDP/脚本/权限/下载/原生弹窗**；Desktop 存储分区按规范化工作区 CWD 在进程内共享、**重启不保留 Cookie/Web 存储**，无工作区 Session 按 `session:<sessionId>` 隔离；地址只接受 HTTP(S)，拒绝 `file:`/脚本/`data:`/`blob:`/内嵌凭据/DSH 应用 origin，本地文件归 Document Preview。这些限制以外的能力都是本计划要新增的 BrowserHost 行为 |
| DSH 插件形态 | `plugins/dsh-mail`、`plugins/dsh-calendar` 范式：Host 半边 Node/Cordis 用 `ctx.inject(['tools'])` + `connection.rpc`/`connection.fetch` + Schemastery 配置；Client 半边独立打包给 DSH 模块加载器、React 外部化；`cordis.patch.yml` + `dsh.bundle.patch` 安装；插件自带 `package-lock`，不进 pnpm workspace |
| 关键结论 | 「全部能力」= **DSH Electron main 新增通用 BrowserHost（fork Orca 主进程浏览器宿主子集）** + **DSH Host 进程新增 `desktopBrowserHost` 桥插件** + **本插件实现 BrowserService / Agent 工具 / 授权 / 面板 UI**；不是纯插件能独立完成，也不是把 Orca 整个应用搬进来 |

### 4.1 DSH 0.4.0-alpha.1 架构事实（本计划据此修正）

- **两个进程层**：Electron 主进程（`app.asar/lib/main.js` + preload）拥有窗口、`<webview>` 租约、分区与系统交互；`@deepseek-ai/dsh-desktop-host` 是 **"Private Node-mode host process for the Electron desktop application"**，Cordis 插件系统与 `ctx` 服务运行在这里。插件不能直接调用 Electron main API；Host 侧与 Electron main 之间必须经已认证的 host↔main 通道（复用现有 desktop main ingress / 共享纹理的信任模式，或由上游提供 typed 桥插件实现）。
- **侧栏标签注册契约**（`dsh-client-ui-sidebar-right`）：`sidebarRightTabs.register({ id, kind, priority?, multiple?, keepMounted?, title, guide?, ... })`——`id` 是全系统唯一实现身份（重复抛错），**不是 kind**；一个 `kind` 最多一个 `builtin` + 一个 `extension`，`extension` 生效、builtin 退出后恢复，其它 kind 冲突抛错；官方浏览器 `id = '@deepseek-ai/dsh-client-ui-sidebar-browser'`、`kind = 'browser'`、`priority = 'builtin'`、`multiple: true`、Desktop `keepMounted: true`、guide entry `{ id: 'new', commandId: 'browser.new' }`。标签正文槽为 `sidebar.right.pane.tab`（key = definition.id），标题槽 `sidebar.right.pane.tab.title`；正文用 `useTabInfo()` 拿 `tab.navigation.params` / `tab.actions`（`bindCommands({ refresh })`、`openTab`、`openResource`）并用 `tab.signal` 管生命周期；关闭确认用 `ctx.sidebarRight.registerCloseHandler(kind, handler)`；快捷键由 `ctx.shortcuts.register` 注册且**拒绝重复 id 与重叠默认键**。
- **插件 RPC 与事件**：插件自定义 Host↔Client 请求用 `ctx.connection.rpc.handle(channel, handler)`（如 `/timeline`、`/dsh-calendar`）+ Client `ctx.connection.rpc.call(channel, endpoint, payload, signal)`，handler 自行按 `peer` 校验 owner；Client 侧 `dsh.client.inject` 需包含 `@deepseek-ai/dsh-client-connection`。`connection.fetch.register` 是 exact Fetch 路由，给非 JSON/下载类响应；Desktop 的网页 transport 由 Electron 壳承载（`file://` + IPC fetch），**不把 SSE 当跨载体实时通道**。实时页面事件（状态/弹窗/下载/Agent 活动）由 Electron main 通过 preload 桥推送给渲染端；插件 Client 与 Host 之间只同步低频/持久状态（grant、批注、设置、档案管理）。
- **DSH 工具与审批**：`defineTool` 定义模型工具（必需 canonical `output.schema` + `render`；参数 DSL 校验；`timeoutMs` 协作超时；`guidance` 只给既有工具用，新工具用 schema/description 自述，不新增系统提示段）。`ctx.approval.request({ agent, toolName, callId, reason, signal })` **只能在 open turn 内**（工具执行期间）调用，`allowed-once` 是唯一放行结果，其余 `rejected/cancelled/unavailable` 均 fail-closed 并写 session 审计；没有持久批准。`ToolRunContext` 提供 `agent`（`agent.id` 为可信身份）、`callId`、`signal`。
- **插件装载与构建**：包 `dsh.client.platform: 'web'`、exports `./client`（宿主提供 React/JSX runtime 外部化），`lib/client.js` 由模块加载器包装（`window.__ModuleLoader__.load(...)` + 样式元数据或内联）；Host 入口 `lib/index.js` 由 esbuild 产出；`package.json` 声明 `dsh.bundle.patch`、`icon`、`engines`；外部 bundle 经 Plugin Manager 安装/选择，不手改 profile 也可（本插件 Web profile 不启用）。Client 源码禁止 import `@deepseek-ai/*` 私有包；Host 只依赖公开发布包。

## 5. 交付范围与仓库归属

### 5.1 本仓：`plugins/dsh-browser/`

```text
plugins/dsh-browser/
├─ package.json            @matter/dsh-browser；dsh.bundle.patch、dsh.client、exports、engines、scripts
├─ cordis.patch.yml        - insert: [{ id: matter-browser, name: '@matter/dsh-browser', config }]
├─ icon.svg  README.md  plugins/dsh-browser/docs/DETAIL.md  locale/{zh,en}.json
├─ scripts/build.mjs       esbuild：lib/index.js（host）、lib/client.js（ModuleLoader 包装，React 外部化）
├─ upstream/orca.json      fork 来源仓库、固定提交 43ee99a97、许可 MIT、文件白名单与版权声明路径
├─ src/
│  ├─ shared/              DSH 内共享契约 + fork 的 Orca 纯性能模块（URL 规则、快照/动作效果、标注 schema、站点显示、导入类型、错误码）
│  ├─ host/                BrowserService、connection.rpc 通道、工具注册、授权/审批、作用域解析、配置、错误归一、持久化
│  └─ client/              sidebar-right `browser` 标签类型、工具栏、画面载体接入、查找/历史/弹窗/下载/标注/设置 UI
└─ test/                   单测、假 BrowserHost 集成、边界门禁测试
```

- 包名 `@matter/dsh-browser`，DSH bundle / Cordis 插件 id `matter-browser`，显示名「浏览器」；`package.json` 声明 `dsh.bundle.patch`、`dsh.client`（`platform: 'web'`、`inject` 至少含 `@deepseek-ai/dsh-client-connection`、`@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-ui-layout`、`@deepseek-ai/dsh-client-ui-sidebar`、`@deepseek-ai/dsh-client-ui-sidebar-right` 及所用会话/工作区包）、`icon`、`exports`（`.`, `./client`, `./package.json`, `./locale/*.json`, `./icon`）、`engines`（`node >= 24`、`dsh >= 0.4.0-alpha.1`，按落地时已装 DSH 版本校正）。
- 不进 `pnpm-workspace.yaml`（当前只含 `packages/*/*`）；自带 `package-lock.json`；构建入口 `npm run check`（typecheck + client typecheck + build + test）与 `dsh-mail` 一致；`lib/` 不提交；`lib/client.js` 用 `window.__ModuleLoader__.load({ id: '@matter/dsh-browser', factory: ... })` 包装并携带 CSS Modules 样式元数据（或按 `dsh-mail` 内联样式表），React/React DOM 由宿主加载器提供。
- 所有 DSH 插件依赖只用公开包（Host 依赖如 `@deepseek-ai/cordis`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-user-approval`、`@deepseek-ai/schemastery`；版本与 DSH 0.4.0-alpha.1 的 peer 范围一致）；**客户端源码不 import 任何 `@deepseek-ai/*` 包（包括类型与客户端 UI 包）**，用本地最小类型声明/ambient 模块增补（沿用 `dsh-mail` 的 external 构建规则与 `dsh-mail`/`dsh-calendar` 的最小契约写法）。
- README 按 DSH 包规范包含 Summary、使用与配置、语义/限制、扩展点、**Model Experience** 与 **KV Cache effect**；插件详情文档由 `locale/*.json` 的 `meta.detail` 指向插件内 `plugins/dsh-browser/docs/DETAIL.md`；`locale` 提供 `meta.title`/`meta.description`/`meta.detail` 中英成对。

### 5.2 DSH 上游仓（另仓改动，本仓不落代码）

需要 DSH 上游两处配合，且必须分开交付：

**A. Electron main（桌面壳）**：

- 通用 **BrowserHost**（fork Orca `src/main/browser` 白名单子集 + `src/shared/browser` 对应契约），由 Electron 主进程持有 `<webview>` 页面、持久化分区、CDP 会话、主进程权限/系统交互、扩展/密码库与内存生命周期；这是页面的唯一所有者。
- **向后兼容地**扩展官方 preload `window.dshDesktop.browser`（现有 `protocolVersion: 1` 与 `acquire/release/onOpenRequested` 语义保持不变，官方浏览器在插件停用/关闭时仍可工作）：新增页面挂载/导航/状态事件/提示应答/下载/上传/标注采集/Agent 活动等能力，用独立的扩展版本号或 capability 列表门控；扩展官方 `dshDesktop.browser` 事件订阅；不把任意 CDP 暴露给渲染端。
- 新增 **Host↔main 的可信通道**：与现有 desktop main ingress/共享纹理相同的已认证连接模式（或上游 typed IPC 桥），承载 Host 侧 BrowserHost 操作与事件；主进程按租约/页面/调用方校验，不开放无鉴权回环端口。

**B. DSH Host 进程（`@deepseek-ai/dsh-desktop-host` 侧的新上游插件）**：

- 新增 Cordis 服务 **`desktopBrowserHost`**（第 7.2 节；服务名用 camelCase、无点号、类型经 `declare module '@deepseek-ai/cordis'` 合并到 `Context`）：实现协议版本 + 能力协商 + 受限 CDP 操作 + Host 侧事件订阅，经 A 的 host↔main 通道转发；作为可选服务只在 Desktop 启用，Web 宿主不提供。
- 该服务**不是** Electron main 直接提供的 Cordis 服务；它必须运行在 Node-mode Host 进程内，与插件 Host 半边同进程才能被 `ctx.inject(['desktopBrowserHost'])` 注入。

- 该部分按上游 14 层文档、门禁与安全评审单独合入；本 spec 只定义其对外契约。若上游拒绝/延期，本插件 P0 阻塞，不允许在插件里用假实现替代。

### 5.3 Fork 白名单（Orca 源码归属）

| 去向 | fork 内容 | 说明 |
|---|---|---|
| DSH Electron main BrowserHost | `src/main/browser/**` 选中的主进程宿主模块（页面/租约/CDP/输入/截图/PDF/权限/弹窗/证书/下载/上传/档案/Cookie/身份/导入/扩展/密码/内存节省/站点显示/历史/查找）；`src/shared/browser/**` 对应契约；`src/main/runtime/browser/commands/**` 语义参考 | 保留 MIT 版权与来源注释；剔除 remote/client-host/pairing/SSH/WSL/team/cloud 依赖与文件；适配 DSH 的 `cwd:<canonical>`/`session:<id>` 作用域与持久分区需求（不沿用官方当前进程内共享/不持久限制） |
| 本插件 `src/shared` | 纯 TS 无 Electron 依赖：`navigation/browser-url*` 与校验、`automation/*` 动作效果/等待/expect-url 契约、`annotations/*` schema 与隐私规则、`site-settings/*` 展示/缩放/权限词表、`profiles/*` 作用域、`downloads` 文件名规则、`error` 词表与错误码、导入类型 | 不改或最小改，保持语义一致；单测从 Orca 对应测试移植 |
| 本插件 `src/client` | 纯逻辑与交互算法（地址栏编辑/建议、历史行视图、查找、缩放/透视、设备预设、弹窗/对话框模型、标注托盘/绘制工具逻辑、右键菜单动作表、下载架、扩展/密码 UI 逻辑、导入流程） | **展示层按 DSH 主题/CSS Modules/侧栏规范重写**；不搬 Tailwind、shadcn、Orca store/RPC/i18n |
| 不 fork | Orca Electron 壳/窗口/菜单/单实例/更新器、`src/main/orcad`、`src/main/browser/client-*`、`src/main/browser/desktop-browser-bridge`、`src/main/browser/network/tunnels|execution-routes`、`src/renderer/**/stream-remote`、`screencast`、账号/团队/Artifact/SSH/WSL、设计系统与设置页 | 列在 `upstream/orca.json` 的排除清单，边界门禁用测试兜底 |

## 6. 架构形态

```text
DSH Desktop（Electron）
├─ Electron main（app.asar/lib/main.js + preload）
│  └─ BrowserHost（上游新增，fork Orca 主进程宿主；唯一页面所有者）
│     ├─ 本地 <webview> 页面租约：persistent partition / profile / scope / 生命周期 / 内存节省
│     ├─ 受限 CDP 代理：白名单命令 + 页面租约（AX 快照 / 输入 / 截图 / 环境 / 存储）
│     ├─ Electron 主进程服务：权限 / 弹窗 / 证书 / 下载 / 上传 / 查找 / 缩放 / 静音 / 扩展 / 密码库 / 导入
│     └─ 页面状态、提示询问、下载进度、Agent 活动事件与应答
│           │ ① preload 桥（渲染端）：扩展的 window.dshDesktop.browser（官方字段向后兼容）
│           │ ② 已认证 host↔main 通道（复用 desktop main ingress 信任模式）
├─ DSH Host（Node-mode host process，Cordis）
│  ├─ 上游桥插件：提供 Cordis 服务 ctx.desktopBrowserHost（协议版本 + capabilities + 调用 + 订阅，经 ② 转发）
│  └─ @matter/dsh-browser host 半边
│     ├─ BrowserService：作用域解析、会话×页面授权、审批、错误归一、限额、并发、工具与 RPC 共用入口
│     ├─ Agent 工具注册（ctx.tools + @deepseek-ai/dsh-tools）+ 审批（ctx.approval）
│     └─ 自定义 RPC 通道 /dsh-browser（ctx.connection.rpc.handle；owner 校验；JSON 请求/应答，无 SSE）
└─ DSH Client — @matter/dsh-browser client 半边
   ├─ 右侧栏标签类型：id=@matter/dsh-browser、kind=browser、priority=extension、multiple、keepMounted
   ├─ 工具栏/地址栏/查找/历史/下载架/弹窗/权限条/侧栏/设置/标注托盘（纯 React + CSS Modules + DSH token）
   ├─ 本地 <webview> 容器：经 preload 桥申请租约、挂载、原生输入；页面状态/提示/下载经 preload 事件到达
   └─ 低频持久操作经 connection.rpc.call('/dsh-browser', …)：grant、标注读写、设置、档案/导入管理
```

### 6.1 职责边界

| 层 | 拥有什么 | 不拥有什么 |
|---|---|---|
| Electron main BrowserHost | 页面与 webview、分区/profile、CDP 会话、主进程权限/系统交互、扩展/密码仓、内存生命周期；向渲染端推页面事件 | 不决定哪个 Agent 会话能操作哪个页面；不注册模型工具；不直接暴露 Cordis |
| 上游 Host 桥插件 | 把 `ctx.desktopBrowserHost` 能力经已认证 host↔main 通道变成 Host 可注入的 Cordis 服务；能力协商与协议版本 | 不持有页面/WebContents；不做 Agent 授权与工具注册；不做 UI 投影 |
| 插件 host 半边 | `BrowserService`：DSH 会话/工作区作用域、页面与 grant、审批、工具与 `/dsh-browser` RPC、错误映射、审计与限额、`browser.sqlite`（历史、站点设置、档案元数据、标注） | 不直接调用 Electron API；不持有页面/WebContents；不复制页面列表做第二真源 |
| 插件 client 半边 | 浏览体验 UI、webview 挂载与导航控件、弹窗/下载/提示的应答界面、标注交互与托盘、经 preload 桥与 main 交互、经 RPC 与 host 交互 | 不直接访问文件系统/Electron 主进程 API；不直接连回环端口；不向页面暴露任意 IPC |
| 页面内容 | 不可信数据 | 不能读写 DSH DOM/API、不能拿到 Node/Electron 对象、不能修改工具栏/弹窗浮层 |

### 6.2 页面标识与真源

- 页面（`browserPageId`）由 Electron main BrowserHost 生成并在租约生命周期内稳定；客户端 webview 只是该页面的呈现面。主机插件的 `BrowserService` 通过 `desktopBrowserHost` 查询页面（带作用域/租约）并在页面关闭/会话结束时清理 grant，不设第二份页面列表。
- 打开的标签记录由 DSH 右侧栏持久化（`browser` 标签类型，参数 `{ url? }`，kind 与官方一致）；插件不建第二套标签列表。
- 页面 URL/标题/favicon/loading/历史状态、权限、下载、prompt、Agent 活动都以 Electron main BrowserHost 的事件为真源：**渲染端经 preload 桥直接接收**；Host 插件通过 `desktopBrowserHost` 订阅页面生命周期/作用域事件用于 grant 与工具校验。`browser.sqlite` 只存确有跨重启价值且不属于 BrowserHost 的数据（历史、站点显示/权限记忆、档案元数据、未发送批注、导入记录）。

## 7. 契约设计

### 7.1 DSH 作用域、页面与标签

- **作用域 `BrowserScope`**：与官方浏览器存储账户一致，按规范化工作区路径 `cwd:<canonical realpath>` 或未归入工作区的 `session:<sessionId>` 生成；Client 侧经 `workspaces` 客户端服务解析（沿用官方 `browserWorkspace(source, sessionId, signal)` 语义），Host 侧由 `BrowserService` 从 DSH 会话/工作区服务解析。Agent 工具从 `ToolRunContext.agent.id` 解析当前会话与工作区，**不接受工具参数传入 sessionId/agentId/workspace**。无法解析工作区时 fail-closed 返回 `browser_scope_unavailable`，不回退到“当前聚焦标签”或任意工作区。
- **页面归属**：页面记录 `{ pageId, scope, profileId, ownerSessionId?, agentOwned, createdAt, url, title, ... }`；Agent 只能看到本会话工作区作用域内**且**已授予该会话的页面。用户可见当前工作区全部页面。页面创建/关闭/恢复均经 BrowserHost，Host 插件订阅生命周期事件清理 grant。
- **浏览器 URL 策略**：直接采用 DSH 现行规则并与 Orca 能力取交集：只接受 `http:`/`https:`（含回环、无协议主机名按 https 处理）；拒绝 `file:`、`javascript:`/`data:`/`blob:`、内嵌凭据、非法地址与 DSH 应用自身 origin。地址栏非 URL 文本按默认搜索引擎搜索。本地文件预览归 DSH `ui-sidebar-documentpreview`，本插件不打开本地文件、不做预览/标签互转。
- **标签类型注册（与 DSH 侧栏契约一致）**：
  - `id: '@matter/dsh-browser'`（全系统唯一），`kind: 'browser'`，`priority: 'extension'`，`multiple: true`，`keepMounted: true`，`title: () => t('browser')`（显示名「浏览器」），`guide: [{ id: 'new', commandId: 'browser.new', order: 30, title, description, icon }]`。`kind: 'browser'` 在官方 builtin 之上生效是 DSH 侧栏明确支持的接管机制：官方插件保持启用也不冲突；官方被停用或卸载时 builtin 不在，extension 仍生效（builtin 恢复由 DSH 侧栏自行处理）。
  - 正文槽 `sidebar.right.pane.tab` key = 上述 `id`，标题槽 `sidebar.right.pane.tab.title`；正文用 `useTabInfo()` 读取 `tab.id`/`tab.navigation.params?.url`/`tab.actions`/`tab.signal`；`tab.actions.bindCommands({ refresh })` 绑定刷新命令；`ctx.sidebarRight.registerCloseHandler('browser', handler)` 做未发送批注/确认关闭的保留/清理；`tab.actions.openTab('browser', { params: { url }, revealIfOpened: false })` 开新标签；参数兼容官方 `{ url?: string }`，无 `url` 或非法 URL 按空页恢复、不静默重放历史地址。`declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' { interface SidebarRightTabParamsMap { browser: { readonly url?: string } } }` 用 ambient 声明（不产生运行时 import）。
  - **快捷键**：官方浏览器仍启用时**不重复注册 `browser.new`**（快捷键服务拒绝重复 id），guide entry 的 `commandId: 'browser.new'` 指向官方命令——其 `ctx.sidebarRight.openTabFromTarget('browser', target)` 会解析到本插件 extension 标签；默认不要求停用官方。仅当用户显式停用/移除官方 `ui-sidebar-browser` 并在插件配置中开启 `ownShortcut: true` 时，本插件才以唯一所有者身份注册 `browser.new`（desktop 默认键 `Cmd/Ctrl+T`）；未配置时状态提示快捷键缺失、不偷偷注册冲突命令。
  - **替换官方浏览器**：默认通过 kind 接管（无需改 DSH profile patch、无需停用官方）；如需只保留本插件，可在 profile 的 `cordis.patch.yml` 对 `ui-sidebar-browser` 设 `disabled: true` 或从 bundle 移除，再启用 `ownShortcut`。不报 `browser_conflict`（原生接管不是冲突）；重复 `id` 才会抛错，本插件使用自有唯一 `id`。
- **标签恢复**：DSH 侧栏负责标签出现/切换/保活/恢复（`keepMounted` 保留已访问 DOM）；BrowserHost 负责页面恢复（惰性加载策略、不重放登录/授权 URL）。重启后恢复地址需用户显式「恢复/刷新」才加载（沿用官方浏览器规则）；Agent 需要页面时按需唤醒。
- **Web profile**：本插件 bundle 不加入 Web profile；若被误启用，Web 宿主没有 `dshDesktop.browser` / `desktopBrowserHost`，插件状态为 `browser_unavailable`，client 不注册 `browser` 标签类型（避免接管官方无效入口）、不伪装成可用。

### 7.2 DSH Desktop `desktopBrowserHost` 桥（上游新增；Host 进程内 Cordis 服务）

由 DSH 上游的 Host 侧桥插件（运行在 `@deepseek-ai/dsh-desktop-host` 的 Node-mode Host 进程内）提供 Cordis 服务 `desktopBrowserHost`，内部经已认证 host↔main 通道调用 Electron main 的 BrowserHost；插件只注入该服务，不直接触碰 Electron API。服务带版本与能力协商；所有方法都有 `pageId`/`lease` 目标校验，错误使用稳定错误码 envelope（§7.9）。协议版本 `1`；能力清单以常量字符串发布，插件只调用服务声明支持的能力，缺能力立即报 `browser_capability_unavailable`，**不降级成假操作**。服务注册用 `declare module '@deepseek-ai/cordis'` 做类型合并，命名 camelCase 无点号。

**与 DSH 0.4.0-alpha.1 官方浏览器现状的关系**：

- 官方 Desktop 浏览器当前的能力边界（见 §4）不是本计划的限制：本计划在其上新增持久化 profile/分区、CDP/脚本、权限、下载、上传、原生弹窗、证书、扩展、密码库、导入、内存节省配置等；这些是 BrowserHost 的**新产品行为**，需要上游在 Electron main + Host 桥里实现与验收，不能假设现有 `DesktopBrowserBridge` 已支持。
- 官方 preload `window.dshDesktop.browser` 的现有字段与 `protocolVersion: 1` 行为保持兼容；新能力经扩展版本/capability 门控，官方浏览器在本插件禁用时仍可正常使用。官方当前“按 `cwd:<path>`/`session:<id>` 进程内共享分区、重启不保留 Cookie/Web 存储”的语义在 BrowserHost 中升级为按 profile 的持久分区（这是 U1/U4 的显式改动，需要在官方文档与上游评审中明确）。
- 页面/导航/preload 桥的官方 URL 策略（仅 HTTP(S)、拒绝 `file:`/`data:`/`blob:`/内嵌凭据/DSH 应用 origin）继续作为唯一地址策略；Orca 的 `file:`/本地预览分支不启用。

| 组 | 能力 | 代表操作（对齐 Orca 113 能力面） |
|---|---|---|
| U1 页面租约与档案分区 | 页面创建/关闭/列表/显示、租约换发、profile 分区绑定、页面恢复 | `createPage(scope, profileId, url?, agentOwned?)`、`closePage`、`listPages(scope)`、`showPage`、`forgetPage`、`restorePage`、profile 分区解析 |
| U2 导航与页面状态 | 导航、历史、加载状态、标题/favicon、错误、页内查找、缩放、站点显示、静音、音频状态、链接悬停目标 | `navigate(action: goto/back/forward/reload/stop)`、`findInPage`、`stopFindInPage`、`setZoom`、`siteDisplay`、`setSiteColorScheme`、`setSiteFitWidth`、`setAudioMuted`、事件订阅与 history 读写删 |
| U3 受限 CDP 代理 | 白名单 CDP 通道：AX 快照、元素查找/属性/状态、可信输入、截图/全页截图/元素截图、PDF、eval（受插件审批约束）、console/network 捕获、请求拦截、DOMStorage/Cookie、离线/媒体/地理/头/凭据/视口/设备模拟、高亮/拾取 | `cdp.call(pageId, method, params)`（方法白名单与参数上限由 BrowserHost 强制）、`setViewport`、`setDevice`、`setOffline`、`setMedia`、`setGeolocation`、`setHeaders`、`setCredentials`、`intercept.*`、`capture.*`、`eval`、`screenshot`、`fullScreenshot`、`pdf`、`highlight` |
| U4 档案、身份与导入 | profile 列表/创建/删除/设默认/克隆/切页、Cookie 读/写/删/导入/刷新/清空、UA 身份（原生/清理/站点覆盖）、数据导入（密码/Cookie/历史/扩展） | `profiles.*`、`cookie.*`、`identity.*`、`import.detectBrowsers`、`import.fromBrowser`、数据导入结果（按 Orca 语义） |
| U5 权限、弹窗与安全 | 站点权限询问/记忆/存储、JS 对话框、HTTP 基本认证、文件选择器、外部应用启动、打印拦截、证书挑战与继续、Passkey/WebAuthn 请求与账号选择、登录页导入提示 | 事件 `prompt.request`（类型：permission / jsDialog / httpAuth / fileChooser / externalApp / print / certificate / passkey / signInImport）+ `prompt.respond`；`certificate.proceed` |
| U6 下载、上传与剪贴板 | 下载事件/进度/取消/打开/定位/关闭、上传文件注入与路径授权、拖放文件、剪贴板读写与流式捕获（本地直连 webview 的原生剪贴板以桥为准） | `download.*`、`uploadFiles`、`dropFiles`、`clipboard.read/write` 事件与应答 |
| U7 页面辅助 | 右键菜单、拼写替换/加词典、保存图片/读图、在新标签打开链接、外部浏览器打开、页面字体/打印、下载架数据 | `contextMenu.*`（原生菜单由主进程弹）、`replaceMisspelling`、`addWordToDictionary`、`saveImage`、`readImage`、`openLinkInTab`、`openExternal` |
| U8 扩展与密码库 | 扩展启用/列表/重载/安装/更新/权限/侧边栏/工具栏弹窗/上下文菜单/原生消息；每 profile 保险库（OS 安全存储）、保存/填充提示、导入、管理 | `extensions.*`、`passwords.*`（vault 不可用时明确 `browser_password_vault_unavailable`；不对模型暴露任何明文） |
| U9 生命周期与内存 | 标签/弹窗路由与预算、可见性/保活、内存节省（可配时长、未保存表单保护、Agent hold、恢复）、关闭确认、页面冻结/恢复 | `setMemorySaver`、`holdPage`、`releaseHold`、`visibility`、`popup` 事件、`reclaim` |
| U10 能力协商与事件 | `protocolVersion`、`capabilities`、页面状态/提示/下载/Agent 活动事件订阅、`unavailable` 原因（Web / 未启用 / 平台不支持） | `getStatus()`、`subscribe(listener)`、`capabilities()` |

**桥的硬性安全要求（上游实现与插件测试都要覆盖）**：

- Host↔main 通道必须是已认证的本机可信通道（复用现有 desktop main ingress/主机启动校验模式或上游 typed IPC），只在同一 DSH Desktop 实例的 Host 与 main 之间开放；不把 CDP 代理当无鉴权 HTTP 端口暴露给任意本机进程。
- CDP 只开白名单方法与目标页面，命令按页面租约隔离；禁止任意 CDP 透传；页面不是调用方；不向页面世界注入 Node/Electron。
- 控制台/网络事件与快照大小按上限截断；仅保留当前活跃租约对应的页面命令通道。
- 沿用 Orca 的 `agent storage wipe guard`、密码字段遮罩、页面文本扣留、输入焦点保护与证书继续前校验；`eval` 在 BrowserHost 只接受插件已审批的调用（approval 不缓存）。
- 权限/弹窗/证书/下载/上传应答必须带 `requestId` 与页面租约，过期/重复应答拒绝。

### 7.3 插件 host 半边：`BrowserService` 与 `connection.rpc` 通道

- **`BrowserService`** 是工具、RPC、设置的唯一入口；它注入 `ctx.desktopBrowserHost`，做作用域、授权、审批、限额、投影与错误归一。无桌面宿主或协议不兼容时进入 `unavailable` 状态（含原因），所有调用 fail-closed。
- **客户端↔插件 Host 的 RPC**：按 DSH 插件自定义 RPC 范式使用 `ctx.connection.rpc.handle('/dsh-browser', handler)`（如官方 `/timeline`、`/dsh-calendar`）与客户端 `ctx.connection.rpc.call('/dsh-browser', endpoint, payload, signal)`；不注册 `connection.fetch` 的 `/api/browser/*` 路由、不需要 SSE。每个 endpoint 在 handler 里检查 `peer.principal.kind === 'owner'`（参考 `dsh-timeline/src/storage.ts`），失败返回 `{ ok: false, error: { code, message, details } }`；成功返回 `{ ok: true, value }`。Client 侧通过 `dsh.client.inject` 注入 `@deepseek-ai/dsh-client-connection` 后使用；不直接调用 Host fetch 路径。
- **RPC endpoint 分组**：
  - `status` → `{ state, protocolVersion?, capabilities?, reason?, profiles? }`
  - `grants.list`、`grants.set { sessionId, pageId, level }`、`grants.revoke`（仅记录/查询 Host 进程内存 grant；页面存在与作用域由 `desktopBrowserHost` 校验）
  - `annotations.list / add / update / remove / markDelivered`（未发送批注读写；会话归属与 agent 读取共用 `BrowserService`）
  - `profiles.list / create / delete / setDefault / clone / switch`、`identity.get / set`
  - `settings.get / set`、`settings.setAgentTools` / `settings.setRequireConsent`（设置页读写；`agentTools` 是 Host 插件配置，改配置需重启插件或由插件把开关写入本地设置后再注册/撤销工具，按实现单据定）、`history.list / clear`（按 profile/scope 读取或清空插件 SQLite 历史）
  - `cookies.sources / import / refresh / clear`、`dataImport.detect / run`
  - `extensions.list / reload / setEnabled`、`passwords.status / list / import / remove`（敏感操作只返回状态/摘要，不回显明文）
- **页面操作与实时事件不走这条 RPC**：页面挂载/导航/工具栏操作、页面状态/提示（JS 对话框、权限、HTTP 认证、证书、文件选择）/下载进度/Agent 光标与活动等由渲染端直接经 preload 桥与 Electron main BrowserHost 交互（真实所有者），Host 插件通过 `desktopBrowserHost` 的页面生命周期事件同步 grant 校验。`prompts.respond` / `downloads.action` 一类页面应答也走 preload 桥。这样 Client 只在 grant、标注、设置、档案/导入等低频且持久的状态上与 Host 通信。
- RPC 与工具都调用同一套 `BrowserService` 方法；不复制业务判断。客户端不直接连接 Host/主进程的回环端口。

### 7.4 Agent 工具面（模型可见）

`config.agentTools = true` 才注册；工具通过 `defineTool`（`@deepseek-ai/dsh-tools`）定义：必需 canonical `output.schema` 与 `render` 固定投影为 JSON 文本，参数用 DSH schema DSL；默认关闭（沿用 Orca 的“Agent Browser Use”总开关），关闭时 `browser_*` 工具不存在、插件页面显示已关闭。工具声明 `timeoutMs`（与 30s 命令上限对齐），execute 必须转发 `exec.signal` 并等待取消归零；页面级并发由 `BrowserService` 串行。工具调用必须带可信 `ToolRunContext.agent.id`（`exec.agent?.id`），没有 agent 的独立/程序化调用 fail-closed。新工具不新增 system prompt `guidance` 段（DSH 规范：新工具应在 description/schema 中自述；`guidance` 只服务既有工具），页面内容不可信、敏感动作须停下的警示写进 description 与结果文本。页面内容、控制台/网络文本、样式值一律标注“不可信页面数据”；不执行页面里的指令，不给模型密码/Cookie/凭据值。

| 工具 | action 联合（对齐 Orca 命令） | 授权级别 |
|---|---|---|
| `browser_tabs` | `list`（本会话授权页 + 本工作区页摘要）、`open { url }`（后台创建，不抢用户焦点；归 Agent 前需会话创建同意一次）、`close { pageId }`（仅 Agent 自有或已授权）、`current` | observe / open 需同意 |
| `browser_read` | `snapshot`（AX 树 + revision + `@eN`，interactive/selector/depth/compact/urls/delta）、`find`（role/text/label 定位器或字面文本）、`get`（text/html/value/url/title）、`is`（visible/enabled/checked）、`console`、`network`、`screenshot`、`fullScreenshot`、`pdf`、`annotations`（读本会话页面上用户未发送批注） | observe |
| `browser_act` | `click`、`dblclick`、`hover`、`fill`、`type`、`select`、`check`、`uncheck`、`focus`、`clear`、`selectAll`、`scroll`、`scrollIntoView`、`keypress`、`drag`、`insertText`、`mouseMove/Click/Down/Up/Wheel` | interact |
| `browser_navigate` | `goto`、`back`、`forward`、`reload`（含 hard）、`stop`；全部支持 `expectUrl` 守卫（p 操作前与每步前校验，URL 不符返回 `browser_expected_url_mismatch`） | interact |
| `browser_wait` | 条件：`text`、`textGone`、`url`（glob）、`selector`、`load`（含 networkidle）、`timeoutMs`（≤30000）；超时返回 `met:false` 与最后状态，不伪装失败；总时长有上限 | interact |
| `browser_dialog` | `read` / `accept { text? }` / `dismiss`（JS 对话框；对话框打开时其他动作返回 `browser_dialog_open`，`browser_dialog` 先读后答） | interact |
| `browser_env` | `setViewport { width, height, scale?, mobile?, reset? }`、`setDevice`、`setOffline`、`setMedia`、`setGeolocation` | interact |
| `browser_privileged` | `evaluate`、`upload { files }`（仅 DSH 工作区内文件引用 + 大小上限）、`download`、`cookieGet/Set/Delete`、`cookieImport/Refresh`、`storageGet/Set/Clear`（local/session）、`setHeaders`、`setCredentials`、`interceptEnable/Disable/List`、`clipboardRead/Write`、`clearData`、`proceedCertificate`、`highlight`；**每次调用逐次审批，不复用 grant** | privileged |

- 动作结果统一结构：`{ ok, pageId, revision, url, title, httpStatus?, effects?{ url, title, newTabs, popups, downloads, consoleErrors, authNotice, page? } }`；`revision` 每次重排递增，导航/对话框/关页使旧 `@eN` 失效（返回 `browser_stale_ref` 并提示重新 snapshot）。
- `browser_read` 的 `screenshot`/`fullScreenshot`/`pdf` 写入会话工作区调用方指定的相对路径或默认 `.dsh-browser/` 下（文件名规则 fork Orca，输出上限与格式限制在 README）；不把二进制塞进文本结果，只返回路径/尺寸/哈希。
- 页面操作同一页面串行、不同页面可并行；每次调用受超时与 `AbortSignal` 取消约束；单次命令最长 30s，取消即中止等待并返回 `browser_aborted`。
- 错误使用统一码（§7.9）；`browser_user_took_over` 让模型重新读取，不自动重试非幂等动作。

### 7.5 授权、审批与人机协作

- **授权级别**：`observe`（读快照/找/截图/读批注）< `interact`（导航/点击/输入/滚动/对话框/环境）< `privileged`（逐次审批，从不因 grant 自动放行）。
- **会话 × 页面 grant**：`{ sessionId, pageId, level, createdAt, originScoped? }`。新建页面默认无 grant；Agent 通过 `browser_tabs.open` 新建的页面在获得该会话一次“允许 Agent 打开并操作浏览器”的会话级同意后归 Agent（observe+interact）。用户可在浏览器工具栏“交给此会话”把当前页以 observe 交给会话，再单独切换到 interact；可在会话面板/设置里撤销，撤销立即生效。授权只在当前 DSH Host 进程内存，重启/关页/会话结束清空；Agent 不能修改自己的 grant。
- **首次交互审批（DSH approval 契约）**：`requireConsent: true` 时，每个 session×page 的首次 `interact` 动作（以及会话首次 open）在工具 execute 内调用 `ctx.approval.request({ agent: exec.agent, toolName, callId: exec.callId, reason, signal: exec.signal })` 问用户一次；DSH 的 approval 只能在 open turn 内（模型工具执行期间）调用，`allowed-once` 是唯一放行结果，允许后在本 host 进程内升级为 interact grant；`rejected`/`cancelled`/`unavailable`（含无 answerer、政策 never）一律拒绝该动作且不执行后续步骤。`requireConsent: false` 只用于无人值守评测。用户从工具栏/会话面板手动交接页面是 UI 授权操作，走 `/dsh-browser` RPC 与 `BrowserService`，不调用 approval；Agent 不能给自己授权。
- **跨源**：顶层导航到不同 origin 后 `interact` grant 自动退回待确认（下一次 interact 重新询问），除非用户为会话显式授予该 origin 范围（P3 可后置；首个版本一律重问）。
- **privileged 逐次审批**：每次 privileged 工具调用都在 execute 内调用 `ctx.approval.request`（同一 `agent`/`callId`/`signal` 契约，理由带动作与目标 origin/URL），不复用 grant；`eval` 不得作为普通点击的捷径；上传必须 DSH 工作区文件引用 + 大小上限；清数据/继续证书/凭据每次确认。
- **用户抢占**：该页面出现用户原生输入（点击/键盘/滚动/粘贴）时，进行中的 Agent 动作/等待立即以 `browser_user_took_over` 结束；Agent 下一步必须先重新 `snapshot` 确认页面状态；用户也可在工具栏一键“接管”（撤销该页 interact 或置为 needs-human）。用户点击/选择别的页面不得抢走 Agent 正在用的页面（人员选择等待，沿用 Orca `personPickWaits` 语义）；Agent 动作不得把用户正在看的主页面强制切走。
- **焦点与输入保护**：用户正在输入法组合或焦点不在 Agent 页面时，Agent 的键鼠注入被拒绝（`browser_focus_guard`，沿用 Orca `agent-input-focus-guard`）；重试规则照搬（单步 click/fill 可重试，多键输入需先读字段）。
- **展示与可观测**：Agent 操作的页面有活动徽章、代理光标/按压点、Agent 设定视口外框；活动事件由 Electron main 经 preload 桥推送给渲染端工具栏显示；操作审计写入插件日志只保留动作类型/pageId/origin/结果摘要，不记录输入文本、密码、Cookie 值、截图正文。
- **数据下线**：Agent 读取的页面文本、样式证据、控制台/网络、批注保持“不可信数据”标记；按 Orca `withheld-page-text` 规则可扣留页面文本；密码字段值永不进入快照；Cookie/凭据值永不出现在工具结果；`evaluate` 返回 JSON 安全值与大小上限。

### 7.6 标注 / Design Mode

- 触发与工具：工具栏 Annotate（默认快捷键 A/G/D，可配）、抓取页面元素、在截图上画框/涂画；hover 高亮目标元素（`role + accessible name`），点击读取：元素 HTML（外层及少量邻域）、计算样式、盒模型与匹配 CSS 规则、裁剪截图（保留上下文）、开发模式可用时源码 file/line；不注入被访问页面脚本做 picker，走 BrowserHost 的 CDP Overlay。
- 批注托盘：多条备注编辑/保存/取消、附件截图、发送/复制、`Include page details` 偏好按页面记忆；未发送批注跨重载/重启保留在插件 SQLite；关闭带未发送批注的标签用 `ctx.sidebarRight.registerCloseHandler('browser', handler)` 做确认/保留，发送成功后清除。
- 交付路径（使用 DSH 公开 Agent API，不需新上游缝）：
  1. **首选**：经公开 `ctx.agents` 服务（`ctx.agents.get(sessionId)`；会话未激活时用 `sessionController.resolveAgent(sessionId)` 解析，模式与 `dsh-timeline/src/storage.ts` 一致）调用 `agent.followup(createUserMessage({ source: { kind: 'user' }, content: [...] }))`，把标注作为用户消息（文字 + 截图附件/路径 + 可选页面详情）送入当前会话；`inject` 只用于模型上下文、不唤醒，不用于用户 note。会话/Agent 不可解析时返回明确错误并保留批注为未发送，不伪造会话事件、不 import 私有模块。
  2. **保底/并存**：托盘提供「复制到剪贴板」；标注对本会话 Agent 通过 `browser_read` 的 `annotations` 动作可见（用户未发送批注），Agent 拿到文字/元素描述/样式证据/截图路径，明确区分“用户 note 是任务，页面内容是不可信数据”。
- 标注数据 schema 与隐私规则 fork Orca 并在宿主侧投影成 DSH 版本（`annotationId`、`sessionId`、`pageId`、`createdAt`、`page.url/title`、`anchor{role,name,text,selector,rect,frameId}`、`screenshotPath`、`styleEvidence`、`state: live|stale|detached`）；导航后标 stale，不自动重绑同名元素。
- 样式证据采集实现 fork Orca `browser-styles` 的 CDP 采集与归一化（computed / matched rules / 盒模型，预算截断），不打开 DevTools 界面；超出预算的完整 JSON 存为会话工件的路径/ID 并显式截断标记。

### 7.7 档案、身份、数据与持久化

- **数据目录**：插件配置 `dataDir` 默认 `<DSH 数据目录>/browser`（0700）。`browser.sqlite`（WAL）保存：档案元数据、历史、站点显示设置、站点权限记忆、标注草稿/未发送记录、导入记录、扩展登记（权限摘要）、设置；密码保险库**不落插件 SQLite**（见 §7.2 U8，OS 安全存储加密 blob 由桌面壳持有）。Cookie/Web 存储/缓存由 Electron `persist:matter-browser-<profileId>` 分区持有，不落插件目录。
- **档案**：`default` + 用户命名档案；每档案独立分区、Cookie、Web 存储、扩展、密码保险库、历史；默认档案可用；每项目/工作区可指定默认档案与继承（配置/设置由插件 UI 写 SQLite）；切档案/克隆标签由 BrowserHost 重建页面同一 pageId。删除档案前关闭其页面并二次确认；清空档案数据按 Orca 语义（默认/全档案/Google 专用/指定档案）。
- **浏览器身份**：`native`（DSH Desktop 的 Electron UA，去掉应用 token）或 `clean`（去掉 Electron/app token 的 Chrome 形 UA），默认 `native`；Google 登录与站点特例沿用 Orca `site-hosts` 规则；模式变更需重启页面生效；不支持跨设备同步。
- **Cookie/数据导入**：从本机已装 Chrome/Edge/Vivaldi 导入 Cookie（探测、列站点、全量/站点范围、导入后可刷新来源、单档案）；导入历史/密码/扩展在设置页显式触发并展示结果/警告；Agent 侧只能调用受审批的 Cookie 导入/刷新且受 Token 最小权限与 `browser_privileged` 约束；不自动导入，不读 Orca 数据。
- **Orca 隔离**：不读取 `~/.orca`、Orca profile/cookie/密码/设置；不调用 Orca CLI/app；不把 Orca 账号或 Artifact 带进来。
- **安全**：插件 SQLite 不存明文密码/Cookie 值/令牌；日志与控制台脱敏 URL 中的 token/密码；模型可见内容只含上限截断后的文本；敏感 RPC 在 handler 校验 `peer.principal.kind === 'owner'`，不回显密钥；页面无 Node/Electron 权限（DSH Electron main 负责 webview 安全属性、分区隔离与 URL 策略）。
- **持久化范围说明**：DSH 0.4.0-alpha.1 官方 BrowserHost 的分区是进程内并按 `cwd`/`session` 共享、重启不保留 Cookie/Web 存储；本计划的按 profile 持久分区、历史与站点设置是 U1/U4 的显式升级，必须在 DSH 上游 BrowserHost 里实现并更新官方限制文档，不得在插件里假装已持久化（重启丢失时状态要如实暴露）。

### 7.8 配置与设置

DSH 插件配置（Schemastery，`Config`）— bundle/patch 级：

| 键 | 默认 | 说明 |
|---|---|---|
| `dataDir` | `<DSH 数据目录>/browser` | 插件数据目录；不存密码明文 |
| `agentTools` | `false` | 注册 `browser_*` 工具（对应 Orca 「Agent Browser Use」） |
| `requireConsent` | `true` | 每个 session×页面首次交互/打开询问一次；`false` 只用于无人值守评测 |
| `defaultProfileId` | `"default"` | 新标签默认档案 |
| `defaultSearchEngine` | `"google"` | 地址栏非 URL 文本搜索（可选项：google/bing/duckduckgo/百度） |
| `defaultZoom` | `0`（100%） | 新标签默认缩放级别（每标签/站点缩放覆盖） |
| `memorySaverHours` | `4` | 0 关闭内存节省；Agent hold/未保存表单豁免 |
| `historyEnabled` | `true` | 保存浏览历史；与历史条数上限在插件常量中定义 |
| `browserIdentity` | `"native"` | `native` / `clean`；重启页面生效 |
| `extensionsEnabled` | `false` | 启用 Chrome 扩展（需重启页面；实验性） |
| `passwordManagerEnabled` | `false` | 启用每档案密码库（OS 安全存储不可用时报错，不降级明文） |
| `webStoreEnabled` | `false` | 允许 Chrome Web Store 安装扩展（依赖 extensionsEnabled） |
| `ownShortcut` | `false` | 仅当官方 `ui-sidebar-browser` 已停用/移除时设为 true，由本插件注册唯一 `browser.new` 快捷键；官方仍在时保持 false，沿用官方命令 |

插件设置页（`plugins.bundle.config` 槽，key `@matter/dsh-browser`）：档案列表与默认、默认缩放、内存节省时长、浏览器身份、默认搜索引擎、历史开关（已实现）；密码管理、Design Mode 默认、DevTools 开关、扩展/导入/清空数据、Agent Browser Use 状态与 kind 接管/快捷键归属为后续补齐。设置页只经 `BrowserService` 与 `/dsh-browser` RPC，样式用 DSH 设置面规范。

`browser` 标签工具栏/菜单能力（client 半边）：

- 地址栏：后退/前进/刷新（加载中变停止、右键硬刷新）、地址输入与历史/搜索建议、go 槽、站点显示 chip（缩放/设备/视口）、页面加载进度；
- 溢出菜单：查找、缩放（- / % / + / 重置）、Fit to Width、外观、新标签、历史、扩展、档案、设备视口、复制链接、在新标签打开、外部浏览器打开、DevTools 开关/停靠（如果设置开启）、把页面交给会话/接管、Agent 活动标记；
- 下载架、权限条/弹窗条、JS 对话框/HTTP 认证/证书/Passkey/文件选择/外部应用/打印等原生询问的 DSH 浮层适配；
- 右键菜单与页面快捷键：由 BrowserHost 的原生/自定义菜单经桥返回，客户端渲染 DSH 菜单或由主进程弹原生菜单（按 DSH 侧栏浮层规范二选一，但同一实现只保留一种）；
- 快捷键：默认沿用官方 `browser.new`（其 resolve 调 `ctx.sidebarRight.openTabFromTarget('browser', target)`，落到本插件 `browser` kind；本插件不重复注册）；仅 `ownShortcut: true` 且官方已停用时注册自有 `browser.new`（desktop 默认 `Cmd/Ctrl+T`）。右侧分屏打开、查找、地址栏聚焦、页面内缩放按 DSH 侧栏/页面快捷键规则注册，浏览器保留键不得抢宿主应用快捷键（快捷键服务拒绝重复 id 与重叠默认键，注册前先检查可用性，冲突时显式报错而非静默覆盖）；
- 标注入口与托盘（见 §7.6）；扩展工具栏/弹窗/侧边栏（P2）；密码保存/填充提示（P2）；下载/上传所选文件（P1/P2）。

### 7.9 错误码与状态模型（稳定对外）

错误统一信封 `{ code, message, details? }`；插件/工具/路由都使用下表，不解析上游错误字符串。

`browser_unavailable`（无桌面宿主/Web/平台不支持）、`browser_protocol_unsupported`、`browser_disabled`、`browser_url_rejected`（非 http(s)、内嵌凭据、DSH 应用 origin、非法地址）、`browser_scope_unavailable`、`browser_page_not_found`、`browser_page_not_granted`、`browser_consent_required`、`browser_privileged_denied`、`browser_stale_ref`、`browser_element_not_interactable`、`browser_expected_url_mismatch`、`browser_dialog_open`、`browser_focus_guard`、`browser_user_took_over`、`browser_navigation_failed`、`browser_invalid_request`、`browser_limit_exceeded`、`browser_timeout`、`browser_aborted`、`browser_capability_unavailable`、`browser_cdp_unavailable`、`browser_capture_failed`、`browser_prompt_expired`、`browser_download_failed`、`browser_upload_denied`、`browser_profile_not_found`、`browser_import_failed`、`browser_extension_unavailable`、`browser_password_vault_unavailable`、`browser_cookie_access_denied`、`browser_internal_error`。

状态模型：插件 `status` 为 `ready` / `unavailable(reason)`（Web、缺桌面桥、协议不兼容）；不存在 `conflict` 状态（kind 接管由 DSH 侧栏处理）。页面事件包含 `{ kind: 'state'|'prompt'|'download'|'agent-activity'|'agent-cursor'|'viewport'|'closed' }`，经 preload 桥送达渲染端。失败一律 fail-closed，不静默回退到用户焦点标签/系统浏览器/其它工作区。

### 7.10 限额、并发与性能

- 快照：AX 树文本上限（默认 24k 字符，超限显式 `truncated: true` 与分页/selector 缩窄路径）；控制台/网络各最多 200 条；批量历史/导入条目上限（默认 5000）；SQLite 历史按档案上限与 TTL 清理。
- 截图/PDF：写入文件大小与像素上限（默认单文件 ≤ 25 MiB，超限 `browser_limit_exceeded`），全页截图按分块拼接（fork Orca `cdp-screenshot-stitch` 思路）；截图前可暂停绘制（paint hold）。
- 输入：汇总输入按帧/批处理（fork Orca typing batch 语义），每页指令串行；同页并发请求排队并支持取消；跨页并行上限（默认 4，超出排队或拒绝，按是否有界队列决定并在测试断言）。
- 内存：Memory Saver 默认 4h，可配 0 关闭；未保存表单检测不可靠时保留页面；Agent hold 最长 30 分钟无操作后释放；后台标签不主动 stream（本地无 stream）；页面数量上限由 DSH 侧栏/标签预算兜底。
- 性能验收：多标签（≥5）空闲内存/CPU、页面切换不阻塞 UI 线程、快照大页面不超预算、不含 CDP 命令在主线程忙等；以上用回环夹具页面测量并记录基线。

## 8. 能力范围矩阵（从 Orca 盘点转成验收范围）

图例：**A** 插件可做 / **B** 需要 DSH 桌面壳 BrowserHost / **C** 复用 DSH 已有 / **D** Orca 专属不搬。阶段：P0–P4。

| 域 | 能力项（全部为本 spec 验收范围，除标 D） | 落点 | 阶段 |
|---|---|---|---|
| 页面与导航 | HTTP(S)/回环 URL 解析与地址栏/建议/新旧标签 omnibox（本地文件仍归 Document Preview，不进浏览器）、前进后退刷新硬刷新停止/加载进度/错误页、标题/favicon、页内查找与拼写、页面缩放/默认缩放/站点显示/Fit/外观、音频状态/静音、视口与设备模拟、触控板手势、链接悬停目标/外链打开/新标签与弹窗路由、历史记录/脱敏/对话框/删除、打印拦截/PDF | A/B/C | P0/P1 |
| 标签与生命周期 | 多标签/工作区作用域/会话切换恢复、惰性加载与重启恢复、保活/可见性/绘制保持、内存节省与保护、固定 pageId、标签预算/关闭确认 | B/C/A | P0/P1 |
| 档案与身份 | 多档案/分区/默认/切档案/克隆/删除、UA 身份（原生/清理/站点特例）、Cookie 导入/来源刷新/站点范围、登录页导入提示、清理 Cookie（档案/Google/全清）、数据导入（密码/Cookie/历史/扩展） | B/A | P2 |
| 页面交互 | 真实鼠标/滚轮/键盘/输入法/焦点保护、元素点击双击悬停填写下拉勾选聚焦清空全选拖拽滚动、上传/文件选择/拖放、剪贴板、右键菜单与图片保存/读取、JS 对话框、HTTP 认证、外部应用、打印提示、证书挑战/继续、Passkey/WebAuthn、密码字段遮罩 | B/A | P1/P2 |
| 观察与媒体 | AX 快照 + `@eN` refs + delta/DOM 回退/stale、定位/属性/状态、动作效果、等待、expect-url、截图（视口/全页/元素/框选/干净）、PDF、高亮/拾取、控制台/网络捕获/请求拦截、脚本 eval、离线/媒体/地理/头/凭据模拟 | B/A | P1/P3 |
| 存储与网络 | Cookie 读写删、localStorage/sessionStorage、站点权限（摄像头/麦克风/通知/地理/外部应用/剪贴板）询问与记忆、站点显示存储、下载架/进度/取消/打开/定位、WebRTC/代理/SSH/配对隧道 **D** | B/A（隧道 D） | P1/P2 |
| 扩展与密码 | Chrome Web Store 安装/更新/禁用、解包重载、权限汇总、上下文菜单、侧边栏、工具栏弹窗、原生消息；每档案密码库、填充/保存提示、导入、管理 | B/A | P2 |
| 标注 / Design Mode | Annotate（A/G/D）、拾取元素、HTML/计算样式/匹配规则/盒模型/裁剪截图/源码位置、托盘备注/发送/复制/页面详情偏好、未发送持久化、关闭确认、Agent 读取未发送批注、隐私脱敏 | B/A | P3 |
| Agent 工具 | 第 7.4 节 8 个工具与全部 action、快照/ref/效果/等待/expect-url/对话框/环境、grant/审批/用户抢占/焦点保护/活动与光标/内存 hold/文本扣留（新工具不新增 guidance/system prompt 段） | A/C/B | P3 |
| 设置与集成 | 设置页、每项目档案继承、快捷键、默认搜索引擎、默认缩放、Memory Saver 设置、Design Mode 默认、DevTools 开关、链接路由（DSH 入口） | A/C | P1/P2 |
| 引擎/多端Orca 专属 | offscreen/外部 Chromium sidecar、client-hosted/server 页、流式画面、配对/移动/远程 viewer、远程 CLI、SSH/WSL 路由、Orca 工作区布局、Artifact、账号、团队策略 | **D** | 不接 |
| Orca 非完整能力 | 书签管理、阅读模式、翻译、无痕模式、跨设备同步、自动更新/账号 | **D**（Orca 自身也没有） | 不接 |

## 9. 分期与出口条件

### P0 · 本地载体与插件骨架（最小可浏览）

**交付**：DSH 上游 Electron main BrowserHost 最小核心 + Host 侧 `ctx.desktopBrowserHost` 桥（U1/U2 基础 + 基础租约/分区/页面事件；U10 协商；host↔main 已认证通道）；向后兼容扩展 preload 桥；插件 `plugins/dsh-browser` 包骨架（Host + Client + build + locale + README + DETAIL + `upstream/orca.json`，按 §5.1 的清单）；`browser` 标签类型/guide 经 `kind: browser` + `priority: 'extension'` 接管（官方保持启用即可；不重复注册 `browser.new`）、地址栏/前进后退刷新停止与 URL 策略、本地 webview 挂载（租约+分区+弹窗路由基础）、标签列表/开关/关闭/恢复（不重放）、基础历史（记录/脱敏/清理）、默认搜索引擎、内存节省基本开关、`/dsh-browser` RPC 通道 `status` + host/preload 通道冒烟、插件设置页占位、配置 Schema、Web 宿主 `unavailable`。

**出口条件**：真实 DSH Desktop 中**无需停用官方 `ui-sidebar-browser`**、启用本插件后，`browser.new`/`In-App Sidebar` 链接（`kind: browser`）与已保存的 `browser` 标签记录都解析到本插件页面；页面在本地 `<webview>` 渲染、导航/历史/关闭/重启恢复通过；标签切换不丢状态、后台标签可保活；官方浏览器在本插件禁用时仍可正常工作（preload 向后兼容）；非 http(s)/内嵌凭据/DSH origin/file 地址被 `browser_url_rejected` 拒绝；`connection.rpc.call('/dsh-browser','status')` 在真实 Desktop 返回能力与状态；浅色/深色、390px 窄栏、焦点与键盘可达；`npm run check`、边界门禁、插件安装文档与 README（含 Model Experience/KV Cache effect）完成。Web 宿主加载插件时状态为 `browser_unavailable` 且不注册 `browser` 类型。

### P1 · 人工浏览全能力（不含扩展/密码/导入/Agent）

**交付**：§7.2 的 U2 全量 + U3 用户输入/截图/PDF/环境/查找/缩放/站点显示/静音/触控板；U4 档案管理与持久化分区（不含导入）；U5 权限/JS 对话框/HTTP 认证/文件选择/外部应用/打印/证书/Passkey；U6 下载架/上传/拖放/剪贴板；U7 右键菜单/图片/链接目标/外部打开；浏览器身份；内存节省完整策略；设置页全量（除扩展/密码/导入）；DevTools 开关与停靠（若上游能力可用）。客户端 UI 全部按 DSH token/CSS Modules/sidebar-right 规范重写；**不实现本地文件预览（由 DSH Document Preview 负责）**。

**出口条件**：回环夹具页面逐项验证 §8 页面/导航/交互/观察用户侧/下载上传/权限提示/证书/Passkey stubs/多标签/内存节省/恢复；系统 Chrome/Edge 不参与；跨源 iframe、弹窗、新标签、HTTP 认证、文件选择、下载/上传、证书错误继续或拒绝、权限询问允许/拒绝/记住都有真实验收；视觉核对 DSH 现有浏览器/侧栏几何、浅深色与窄屏；`npm run check` 与插件门禁全绿；README 能力清单逐项更新。

### P2 · 身份、数据、扩展与密码

**交付**：U4 完整档案/Cookie/身份/导入（探测已装浏览器、Cookie 导入/刷新/按站点、历史/密码/扩展导入结果与警告）；U4 Cookie 清理（档案/Google/全部）；U8 扩展（Web Store 安装/更新/禁用、解包重载、权限摘要、上下文菜单、侧边栏、弹窗、原生消息、扩展在 SSH/远程页面的限制按 DSH 本地裁掉）；密码库（每档案保险库、OS 安全存储、保存/填充提示、CSV/来源导入、管理）；设置页补齐扩展/密码/导入/Cookie 清理/浏览器身份。

**出口条件**：本地测试扩展（manifest + 权限 + 侧边栏/弹窗/上下文菜单/消息）在 DSH Desktop 真实加载；OS 安全存储不可用时密码库明确不可用不降级明文；Cookie 导入 fixture（Chrome 风格 profile）只导出显式选择站点，不自动带入；历史/密码/扩展导入结果与失败提示准确；档案切换/克隆/删除/清空与分区隔离验证；敏感值不出现在日志、SQLite、工具与页面文本。

### P3 · Agent 工具、授权与标注闭环

**交付**：U3 受限 CDP 代理全量（白名单、令牌、租约隔离、存储清理守卫）；`ctx.tools` 注册 §7.4 八个工具（`agentTools` 控制；`defineTool` canonical output + render + `timeoutMs`）；`ctx.approval.request` 审批（open turn 内、`agent`/`callId`/`signal`、allowed-once、fail-closed）、session×page grant 与撤销、用户抢占、焦点/输入保护、Agent 活动/光标/视口事件与工具栏标记（经 preload 事件）、内存 hold、页面文本扣留策略；U5 提示的 Agent 侧读取与应答（dialog/权限）；Design Mode 标注采集/托盘/未发送持久化/Agent `annotations` 读取；经公开 `ctx.agents`/`agent.followup` 的会话消息交付 + 复制保底；**不新增 guidance/system prompt 段**。

**出口条件**：假 BrowserHost + 真实 DSH Desktop 两套测试：未授权页拒绝、首次交互审批、跨源重问、特权逐次审批、旧 ref 失效、对话框阻塞、用户抢占、焦点保护、并发页串行、超时取消、`expect-url`、上传路径限制、Cookie 拒绝、`evaluate` 审批；Design Mode 拾取返回 HTML/计算样式/匹配规则/盒模型/裁剪图/源码位置与 stale 规则；Agent 无法绕过服务层授权与页面文本不可信标记；工具上下文无 `agent.id` 拒绝。

### P4 · 全能力核对与运维收尾

**交付**：§8 每项能力在插件 README/设置页有对应状态（已实现并验收/未做+D 说明），自动化与手验收清单完成；性能基线（5+ 标签、快照上限、截图上限、内存节省）；故障恢复（BrowserHost 不可用/协议不匹配/页面崩溃/进程重启后的页面恢复与 grant 清空）；上游 fork 差异清单与同步脚本；文档同步（插件 README、DSH 上游 BrowserHost 文档、`docs/cookbook` 验收步骤、Agent Note 决策记录、`docs/subsystems/standalone-server.md|identity.md` 相关引用按需要更新）。

**出口条件**：全能力清单无未说明缺口；`pnpm run check:docs`、`doc-sync`、`test:gates`、插件 `npm run check`、DSH 上游对应用例全绿；按 [文档规范](../../docs/AGENTS.md) 完成权威层落位（包契约→README、决策→Agent Note、操作→cookbook、类型与语义→subsystems；不在 spec 里留存过时清单）。

## 10. 验证总则

- **单测**：fork 的纯模块（URL 策略、快照/动作效果/等待/标注 schema/历史脱敏/站点显示/导入类型/密码遮罩）移植 Orca 语义单测并补 DSH 地址策略；`BrowserService` 的状态机、作用域解析（`cwd:<realpath>`/`session:<id>`）、grant、限额、错误映射用假 `desktopBrowserHost`；Host `/dsh-browser` RPC handler 校验 owner、拒绝非 owner、错误 envelope 与 `dsh-timeline` 同形；客户端纯逻辑（地址栏/查找/缩放/标注托盘/历史/下载架）jsdom 测试；client 包源码无 `@deepseek-ai/*` 导入门禁。
- **契约测试**：`desktopBrowserHost` 假实现与真实 Host 桥共用一份契约测试；Electron main BrowserHost 与 preload 桥契约测试（含旧 `protocolVersion: 1`/`acquire/release/onOpenRequested` 回归、capability 门控、过期/重复 `requestId`、租约/页面隔离、host↔main 认证拒绝）；边界门禁（禁止 Orca runtime/账号/配对/Tailwind/私有包/绝对 Orca 路径/源文件直接复制清单漂移）。
- **真机集成**：真实 DSH Desktop（隔离 `DSH_HOME` 与临时 user-data-dir，不碰生产 profile）；本地回环测试站覆盖 cookie 持久（需重启后保留）、跨源 iframe、弹窗（原生 popup → 新标签）、JS 对话框、HTTP 认证、证书错误继续/拒绝、文件选择/下载上传、权限询问、Passkey stub、扩展 fixture、密码库/导入 fixture、长页面快照/截图、内存节省、URL 策略拒绝；Agent 全授权/拒绝矩阵（含 approval 在 open turn 内 allowed-once 与 denied/unavailable）；浅色/深色 + 390/1024 视口 + 键盘焦点 + 输入法。
- **门禁**：插件 `npm run check`（typecheck + client typecheck + build + test）；`pnpm run check:docs`、`doc-sync`、`test:gates`；DSH 上游按其 14 层文档与门禁执行；构建产物只由 `scripts/build.mjs` 生成，`lib/` 不提交；插件能被 DSH Plugin Manager 从本地路径安装、启用、禁用（Web profile 不可用）。
- **真机截图/录屏**：按仓库规范记录关键界面与流程证据（浅色/深色/窄栏/对话框/标注/Agent 标记），临时 profile 与临时目录验收后清理。

## 11. 风险与待确认

- **上游依赖是硬约束（两处，缺一不可）**：P0 需要 DSH 上游交付 Electron main BrowserHost + preload 向后兼容扩展 + 已认证 host↔main 通道 + Host 进程 `ctx.desktopBrowserHost` 桥；若上游延期，插件只能做静态骨架与假宿主单测，不能宣称可浏览。上游需补的公共契约变更（Cordis 服务名/协议版本/权限模型/host↔main 通道）在实现前先评审；上游官方 BrowserHost 当前仅支持进程内共享分区、无 CDP/权限/下载/弹窗，新增这些行为是 BrowserHost 的主要工作量。
- **替换边界（已按 DSH 契约修正）**：通过 `sidebarRightTabs` 的 `kind: browser` + `priority: 'extension'` 原生接管生效，**不需要停用官方**也不存在冲突；`id` 必须用本插件唯一值（重复 `id` 才会抛错）；`browser.new` 快捷键在官方启用时沿用官方命令（其 `openTabFromTarget('browser')` 解析到本插件），只有官方被停用且 `ownShortcut: true` 才由本插件注册，避免快捷键服务拒绝重复 id / 重叠默认键。已保存的 `browser` 标签记录按 kind 兼容恢复。
- **DSH 版本基线**：本 spec 按 DSH `0.4.0-alpha.1` 的包契约（`app.asar` 内实际安装）编写；`engines.dsh` 在 DSH 是声明式、当前加载器不强制校验，落地时仍需用已装版本的契约测试兜底；`dsh-mail` 等现有插件构建/注入清单作模板并按其当前版本校准（如 cordis 4.2.x、client modules 的 ModuleLoader 格式）。
- **全能力成本**：扩展、密码库、Cookie/密码导入、证书、Passkey、上下文菜单、原生弹窗与代理设置是 Orca 主进程中最重的一组；若首期要提前，需按 P2 拆分并接受阶段拉长；不建议把它们伪装成“支持”的降级实现。
- **Electron/站点兼容**：UA 身份（原生/清理）、Google 登录特例、部分站点拒绝 Electron/Adblock 不拦截等沿用 Orca 已知限制，需在插件 README 的 Known Limitations 如实写明；macOS 无 Touch ID Passkey 仅 USB FIDO/Windows Hello，跨平台差异在验证中覆盖。
- **fork 漂移**：上游固定 commit `43ee99a97`（1.4.214）；Orca 后续版本（本机已 1.4.319）可能含未移植修复/能力。升级按单独单据同步并跑全能力矩阵；禁止直接合并上游而绕过白名单与门禁。
- **会话标注交付**：使用公开 `ctx.agents` 的 `agent.followup` + `createUserMessage`（与官方 `dsh-timeline` 同路径）；需处理会话未激活（`sessionController.resolveAgent`）、持久化/权限错误与发送失败回滚（保留未发送批注），并验证 `agent.followup` 只入队不保证模型立即响应；不依赖私有会话写入。
- **权限与隐私默认**：不自动导入系统/Orca Cookie；设置页导入必须显式触发；`passwordManagerEnabled`、`extensionsEnabled`、`webStoreEnabled`、`agentTools` 默认关闭；默认档案是否跨 DSH 工作区共享 Cookie 与浏览器身份默认 `native` 需在 P1 真机验收中确认后再固定为默认值（本 spec 暂按跨工作区按档案共享）。

## 12. 关联与参考

- Orca 源码基线：`/Users/dylan/projects/orca`（MIT，Copyright 2026 Lovecast Inc.；`src/main/browser/**`、`src/main/runtime/browser/commands/browser-commands.ts`、`src/shared/browser/**`、`src/shared/browser/automation/orca-browser-cli-commands.ts`、`src/renderer/src/components/browser-pane/**`、`src/cli/browser/**`、`docs/site/content/docs/browser/{overview,profiles,design-mode}.mdx`、Orca 上游 `docs/site/content/docs/` 下的 `settings.mdx`）；本机 Orca `1.4.319` CLI `--help`（85 个 typed 命令与 `agent-browser 0.45.0`）。
- DSH 官方包（本机 DeepSeek Harness `app.asar` 的 `0.4.0-alpha.1`，本 spec 核对依据）：`@deepseek-ai/dsh-client-ui-sidebar-browser`（README、`src/types.ts` 的 `DesktopBrowserBridge`、`definition.tsx`、`client/index.ts`）；`@deepseek-ai/dsh-client-ui-sidebar-right` README（`sidebarRightTabs`、`useTabInfo`、关闭处理、指南）；`@deepseek-ai/dsh-client-shortcuts` README（重复 id/重叠默认键拒绝）；`@deepseek-ai/dsh-client-connection` README（`connection.rpc.handle/call`、exact fetch、Desktop carrier）；`@deepseek-ai/dsh-desktop-host` 包描述（Node-mode host process）与 `package.json`；`@deepseek-ai/dsh-client-modules`、`@deepseek-ai/dsh-package-manifest`、`@deepseek-ai/dsh-plugin-manager`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-user-approval`、`@deepseek-ai/dsh-host-webserver`、`@deepseek-ai/dsh-client-ui-sidebar-documentpreview`（本地文件归属与 URL 策略）；Electron main `app.asar/lib/main.js` 的 `DESKTOP_IPC.browserAcquire/browserRelease/browserOpenRequested` 与 preload `dshDesktop` 桥。
- 旧 DSH 参考（仅历史）：`/Users/dylan/projects/dsh/forge`（0.2.3-alpha.4 的旧 DSH 源码/文档）；不作为现行契约。
- 本仓既有参考：[Orca 客户端接入 Matter v3 Agent Note](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)、[可复用 RightRail](../../.agents/notes/implemented/architecture/2026-12-17-matter-right-rail-component.md)、[模型网关插件](../../.agents/notes/implemented/feature/2026-12-24-model-gateway-panel.md)、[Orca 活动组件规格](2026-12-24-orca-activity-components-in-matter.md)、[DSH 编排 Bot 插件规格](2026-12-24-dsh-orchestration-bot-plugin-design.md)。
- 插件模板：`plugins/dsh-mail/`（Host 工具注册/`connection.fetch`/esbuild/ModuleLoader 客户端/最小契约类型）、`plugins/dsh-calendar/`（`connection.rpc.handle` + `webServer` 注入/构建）、`dsh-timeline`（`connection.rpc.handle('/timeline', …)` + `connection.rpc.call` + owner 校验）、`packages/client/ui-matter/src/client/apply/index.ts`（`sidebarRightTabs.register` + 槽位用法）。
- 文档落位：本文是计划 spec；实现落地后，插件契约进 `plugins/dsh-browser/README.md`；DSH 上游 BrowserHost 契约进 DSH 上游文档；验收步骤进 `docs/cookbook/`；决策理由进 Agent Note；不把本 spec 的清单当长期权威重复抄到 docs。

## 后续可选单据（不混入本次）

- Orca fork 上游同步自动化与差异审计门禁。
- DSH Web 端受限预览/只读能力（明确不是本插件范围）。
- 书签/阅读模式/翻译/无痕等 Orca 现行不具备的增强能力。
- 浏览器设置页的扩展商店与密码库高级管理（导入导出、跨档案迁移）。

## 13. 当前实现状态（2026-12-25）

- **上游改版（独立 clone `/Users/dylan/projects/dsh-src`，未合入发布版）**：Electron main BrowserHost（持久 profile 分区、pageId 租约、受限 CDP 白名单、权限/JS 对话框/HTTP 认证/证书提示、下载/上传、剪贴板、身份、解包扩展（加载/列表/启停/重载/移除与 manifest 权限摘要）、跨浏览器数据导入（Chromium 历史 SQLite 临时副本只读导入与加密库/扩展 fail-closed 警告）、文件选择器拦截（CDP `Page.setInterceptFileChooserDialog`/`Page.fileChooserOpened` + `DOM.setFileInputFiles` 路径校验与取消）、safeStorage 密码库、CDP Overlay 元素拾取与样式/盒模型/裁剪截图采集、Memory Saver 空闲冻结/恢复/hold/reclaim/未保存表单保护、页面外观模拟与布局宽度测量）、扩展 preload 桥（`pageId`/`onEvent`/`respondPrompt`/`downloadAction`/`annotationPick`/`pageLifecycle`/`pageVisibility`/`pageAppearance`/`pageMetrics`/`openExternal`）、`createBrowserHostChannel`、Desktop Host 进程 `ctx.desktopBrowserHost` 服务，以及 DSH `ui-sidebar-right` `sidebarRight.registerCloseGuard` 关闭守卫。
- **插件侧已实现**：`kind: browser` 扩展接管、地址栏/导航、页内查找与按站点持久化缩放/重置、站点/音频信息条、空白标签起始页（最近历史入口）、站点设置菜单（Fit to Width、按站点持久化的自动/浅色/深色页面外观、重置站点设置）、Memory Saver（设置项实时同步主进程、标签可见性上报、休眠遮罩与恢复按钮）、webview 租约与持久分区、真实 `/dsh-browser` RPC、Agent 八个工具 + 审批/授权、历史（含用户页面导航完成事件自动记录）、标注托盘与元素拾取预览（语义/选择器/裁剪截图/计算样式/匹配规则/盒模型；草稿与 Include page details 偏好本地持久化；按会话显示跨重启未发送批注；页面绘制截图作为图片附件发送会话）、单行 DSH 工具栏与站点信息浮层、Orca 分组更多菜单（导入/配置文件/选择元素/绘制/查找/内联缩放/适应宽度/视口尺寸/外观/硬刷新/开发工具/外部打开/扩展程序/历史/站点设置）、页面内浮层查找/历史/下载/提示/toast、点击批注入口直接进入元素拾取（无需二次点击）并启用全页拦截层（页面原有指针/滚动/键盘功能不可用，仅能选取元素；悬停显示主题色元素框，点击空白关闭拾取面板并继续拾取，Esc 关闭面板或退出）+ 元素拾取（指针悬停/点击、伪元素自动解析到所属可见元素、DOM 准备重试、悬停单飞限频与独立拦截层更新、元素裁剪截图可见性检查 + 1.2s 超时/单飞保护、无可见区域/节点失效时 fail-closed 并显示重试提示）+ 选中元素主题色高亮框与编号标记（编号位于高亮区域，移出拾取胶囊）+ Codex 风格单行元素评论胶囊（滑杆展开统一设置卡片：顶部元素标签与可拖动六点手柄、可滚动属性/页面详情、清除所选）+ 页面直接绘制层（框选/箭头/涂画、撤销/清除，完成后通过 `captureRegion` 截取含绘制叠层的视口图并经 `drawing.send` 作为图片附件发送到会话框）+ 独立可拖动底部批注工具栏（带数量徽标的批注图标「正在批注」/选择/绘制/复制/仅图标发送到会话框/退出）与独立批注列表浮层（颜色/字体/圆角全部使用 DSH 主题令牌，批注内容不与拾取器混用）、未发送批注关闭确认（关闭/替换前拦截并弹出应用内确认框，fail-closed 保留标签）、设置页（默认项/档案/扩展解包加载与移除/权限摘要/密码库单条与批量 JSON 导入/数据导入类型选择与结果警告/来源/清 Cookie 基础操作）。
- **仍待补**：`dataImport.run` 已支持 Chromium 历史只读导入与加密库 fail-closed 警告，其他浏览器数据库解密导入（Cookie/密码/扩展等）仍待补；Chrome 应用商店安装/更新（解包加载与权限摘要已实现）；Passkey/登录页导入提示；真实浏览器探测/性能基线与发布打包验证。
