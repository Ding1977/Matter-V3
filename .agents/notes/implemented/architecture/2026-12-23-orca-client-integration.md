# Agent Note: Orca 客户端接入 Matter v3

Status: implemented

## Problem

Matter v3 的桌面入口是 DSH Web 里的 `@matter/ui-matter` 应用，数据层由 `@matter/matter-server` 或本机 DSH 的同一个 SQLite 库提供。Orca 是带内置浏览器、工作区与终端的桌面外壳；需要让用户在 Orca 中直接进入完整 Matter v3 应用，同时不复制工单 UI、不把业务 PAT 扩散到插件沙箱、不合并 Orca 与 Matter 的进程、存储或调度，并给 Orca→Matter 的反向创建与状态巡检规定唯一入口。

## Decision

Matter ↔ Orca 的耦合收敛在 L2：Orca 是外壳与启动器，通过内置浏览器打开完整的 DSH Web + Matter v3 应用；Matter 仍由 DSH Web 内的 Matter 面板按既有身份与授权访问数据。两侧的包、进程、存储与频道调度保持独立。

### 插件契约

`plugins/orca-matter-panel` 是 Orca 的标准启动器插件（形态 A：catalog/Git 安装身份 `ding1977.matter-v3`，本地目录为 `local.matter-v3`；`trusted-worker`，capabilities `workspace:read`、`settings:own`、`storage:own`、`secrets:own`，订阅 `workspace.changed`）。右侧栏活动栏的启动器/状态页、命令「打开 Matter v3」与状态栏项在触发时解析目标工作区（默认当前聚焦工作区，或设置中的固定选择器；不回退无关工作区）、启动或复用一份 DSH Web，并用 Orca CLI 在目标工作区打开/复用一次性登录地址。插件不直读/写 `matter.sqlite`、不调用 Matter HTTP API、不持有业务 PAT、不复制工单 UI；完整配置、权限、令牌来源与限制见[插件 README](../../../../plugins/orca-matter-panel/README.md)，操作步骤见[在 Orca 中接入 Matter v3](../../../../docs/cookbook/orca-matter-v3.md)。

- **令牌最小化**：worker 按 `secrets:own` 的 `MATTER_TOKEN` → 设置 `tokenFile`（0600 文件）→ macOS `/bin/launchctl getenv MATTER_TOKEN`（可选回退）解析 Matter token，只放进 DSH Web 子进程环境；worker 环境变量不参与。登录地址只保存在 worker 内存并传给 Orca CLI；状态保存在插件 `storage:own`（key `dsh-web`）只记录 `pid`/`port`/`startedAt`；面板返回值、错误与日志经 `redactSecrets` 脱敏。令牌与 URL 不写入日志、状态、面板、返回值和仓库。
- **不共进程**：插件管理自己的 DSH Web（`bin.js web --no-open --port 0`，随机端口），不与 OpenCode Desktop 的 `oc-dsh-web` 共享 DSH Web 或登录令牌，不读取、不附着、不结束外部 DSH Web 实例（包括外部固定端口 63564）。Orca 被强制结束后的残留进程由下一次启动按状态文件与 `ps` 命令行校验清理。
- **权限批准**：`trusted-worker` 与 `workspace:read`、`settings:own`、`storage:own`、`secrets:own` 需要主人确认权限项与指纹后批准，自动化不得自行批准；`orca plugin check` 在非沙箱中渲染面板场景，只对受信代码运行。profile 同步默认关闭（`syncProfile: false`），显式开启才写 `$DSH_HOME/profiles/web` 并保留 `.bak-matter-v3` 占位跳过。
- **本地门禁**：`pnpm run check:orca-plugin` 依次执行 `orca plugin types .`、`pnpm exec tsc -p .`、`orca plugin validate/test/check . --json`。插件不在 workspace 包列表与 GitHub CI build 过滤器内；GitHub CI 没有 Orca CLI，不运行该命令，门禁在本机运行。

### 安全闭环与最小权限 PAT 分面

- **业务 PAT**：工作区角色矩阵先限定上限，非空 scope 只收窄到 `AUTHORIZATION_ACTIONS` 子集；空 scope 继承角色全权。`matter-server` 的 `/api/*`、MCP 工具、SSE 与 Remote 都调用 `@matter/authorize` 的 `decideRequest({ role, scopes, action })`；scope 拒绝保持 `remote-access/denied` 且 `details.reason` 为 `scope`（MCP 工具错误返回对应原因）。viewer 角色只读，写动作按角色拒绝（`reason: deny`）。
- **`channel.work` 能力 PAT**：只用于 Worker 控制面 `/api/v1/agent-worker`，不授予任何业务动作，不能调用 `/api/*` 业务端点、MCP 业务工具或业务读面。
- **撤权立即生效**：每个请求重新 `verifyPersonalToken` → `resolvePrincipal`，在线或离线撤销后下一次请求立即 401 `identity/unauthorized`，不依赖连接存活或进程重启；库中只存令牌 `sha256` 哈希，明文只在签发响应出现一次。
- **CORS**：`MATTER_ALLOWED_ORIGINS` 解析为 `allowedOrigins`（精确来源列表，或显式 `*`），由 `@matter/mcp/http` 的 `createMatterHttpHandler` 应用于 `POST /mcp`、`/channels`、`/matter/auth/*`、Agent 读模型/事件流与 `OPTIONS`；未列入来源的 `OPTIONS` 返回 403 `cors/forbidden` 且不带 `access-control-allow-origin`。`/api/*` JSON 端点由 `matter-server` 自身处理，不返回 CORS 头，浏览器跨源依赖同源或部署代理；CORS 不是认证替代，每个请求仍验 Bearer PAT 或同源 Matter Cookie（写需 CSRF）。
- **验收**：临时 loopback `matter-server`（临时数据库、34871 端口，避开生产 3211 与 DSH Web 63564，结束后清理）验证 viewer 不可写、scope 收窄拒绝、`channel.work` 业务拒绝、在线撤权立即失效、CORS 白名单与令牌不落盘/不进日志/不入仓库。

### L2 边界与不做项

- 不改 Orca 核心、不 fork Orca、不合并 Orca 与 Matter 的存储、不收缩 Matter 的频道调度；不做 L3 深嵌（不在 Orca 内嵌 Matter 数据 UI、不共享进程/数据库、不做双向实时状态合并）。
- 插件只做启动器与状态页；需要 Matter 数据的扩展另做 `worker-panel` 并持最小权限 PAT 经 Matter HTTP 代理访问，不把 PAT 放进沙箱面板、插件清单或本插件。
- 桥接 Bot 由 linmo 以正式职责担任（不是临时兼任）。
- Orca→Matter 的反向创建入口放在桥接 Bot 的 MCP 工具里（一句话建工单 / 发频道 request），不做独立命令或技能。
- 状态巡检暂不做 automation，靠人工看。

## Alternatives considered

- **L3 深嵌或插件直连 Matter API**：会修改 Orca 核心，或把业务 PAT 与身份判定扩散到 Orca 插件沙箱，同时复制工单 UI 与数据授权；放弃。
- **与 OpenCode Desktop 的 `oc-dsh-web` 共用 DSH Web 或固定端口**：外部 DSH Web 的一次性登录令牌只在其自身进程内，Orca 侧无法取得；共用需要新增跨应用登录机制，超出 L2；放弃。
- **L1 只用系统浏览器打开链接**：失去 Orca 内置浏览器标签页复用、工作区上下文与启动器状态页；放弃。
- **在 Orca 插件里另做反向创建命令/技能或自动巡检 automation**：与桥接 Bot 的 MCP 工具职责重复；自动化巡检无人值守时还需要额外的审批与告警链路。反向创建保留为桥接 Bot MCP 工具，巡检保持人工；放弃独立命令/技能与 automation。

## Consequences

- 用户从 Orca 的「Matter v3」面板、命令或状态栏项进入完整 DSH Web + Matter 应用；首次启用需要主人批准 `trusted-worker` 与四项 capability 指纹，并在面板保存 `MATTER_TOKEN` 到 `secrets:own`、提供 0600 令牌文件，或使用 macOS launchctl 回退。
- 插件与 OpenCode 的 `oc-dsh-web` 各自管理一份 DSH Web，端口与登录令牌互不复用；外部 63564 实例不受影响。
- 业务 PAT 分面与 `allowedOrigins` 同时服务 DSH 远程模式、OpenCode MCP、Agent Channel 与 Orca 场景；凭证只存哈希，撤销立即生效。
- 本机门禁 `pnpm run check:orca-plugin` 依赖 Orca Desktop/CLI，GitHub CI 不运行；发布身份与 catalog 见[插件 README](../../../../plugins/orca-matter-panel/README.md)，真实加载、截图与界面验收仍需主人批准或在隔离 dev profile 冒烟。
- 反向创建继续走桥接 Bot 的 MCP 工具（linmo 正式职责），状态巡检保持人工；关联键、字段归属、状态映射、幂等与审批分工见 [Orca 与 Matter 关联与回写契约](2026-12-23-orca-matter-linkback-contract.md)。
