# 独立数据服务

## 职责

`@matter/matter-server` 把 Matter 的业务数据与读写接口从 DSH 宿主中独立出来：一个 Node 进程独占一个 SQLite 文件，对外提供 HTTP JSON API、SSE 事件流和 MCP 入口，鉴权只依赖 Matter 个人访问令牌（PAT）。服务端不加载 DSH、不加载任何 LLM 包，也没有模型路由或会话存储。

DSH 桌面 App、OpenCode 与 Orca 都是客户端：DSH 的会话、模型与配置仍在本机，控制器 `/host` 在 `remote: { url, tokenEnv }` 配置下不开本地数据库，只保留同名 Remote 命名空间并转发到本服务；OC 通过 `/mcp` 读取同一份数据。Orca 经[启动器插件](../../plugins/orca-matter-panel/README.md)启动本机 DSH Web 并在内置浏览器打开 Matter 面板，插件不直连本服务、不持有业务 PAT，边界见 [Orca 客户端接入 Agent Note](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)；跨系统关联与回写契约见 [Orca 互通](orca-interop.md)。`@matter/ui-matter` 浏览器代码不变，仍经本机 DSH Remote 调命名空间。

## 类型定义

| 类型 | 所属包 | 含义 |
|---|---|---|
| `Envelope<T>` / `ErrorBody` | `@matter/matter-server` | `{ ok: true, value }` 或 `{ ok: false, error: { code, message, details? } }` |
| `MatterResult<T>` / `MatterRemoteError` / `MatterHttpClient` | `@matter/matter-http-client` | 服务端信封、域名错误与 HTTP 客户端；`AsyncBackend<T>` 把同步后端接口转成可返回 Promise 的端口 |
| `ProjectBackend`、`IssueBackend`、`DocumentBackend`、`ReferencesBackend`、`RealtimeBackend` | 五个控制器包 | Remote 服务依赖的后端端口；本地 Service 与远程 HTTP 适配器都实现它 |
| `ProjectFailure`、`IssueFailure`、`DocumentFailure` | 三个控制器包的 `errors.ts` | 领域失败到稳定 `code` / `message` / `details` 的映射，DSH Remote 与独立服务共用 |
| `actionOfEndpoint`、`mappedEndpoints`、`allowedEndpoints` | `@matter/authorize` | 端点 → 授权动作映射的唯一真源；`@matter/auth-host` 只重导出 |
| `createMcpHttpHandler` | `@matter/mcp/http` | `POST /mcp` 等 HTTP 组合的处理函数，复用现有工具面；`allowedOrigins` 只放行显式来源（见 [MCP 工具面](mcp.md)） |
| `MatterServerOptions` | `@matter/matter-server` | `host`（默认 `127.0.0.1`，拒绝通配）、`port`（默认 3211）、`dbFile`、`workspaceId`（默认 `default`）、可选 `allowedOrigins`、可选 `oidc`、可选 `repos`（`{ repoId, root }[]`）、可选 `repoDocs`（`intervalMs` / `initialDelayMs` / 日志注入）与可选 `channelMaintenance`（`enabled` / `intervalMs` / `webhooks` 调参 / `onError`） |

## 语义

- **HTTP JSON API**：`POST /api/<namespace>/<method>`，方法集合镜像各控制器包的 `@Remote` 声明（`matterEvents/follow` 由 SSE 承担）。请求体是 `{ "args": { ... } }`，参数名即控制器方法形参名；响应统一使用 `Envelope`。未知字段与类型错误在进入领域函数前由各端点声明并校验的 schema 拒绝，返回 `http/invalid-request`。
- **状态码**：缺少/无效/撤销令牌返回 `401`（`identity/unauthorized`）；请求体不是合法 JSON 返回 `400`；未知端点 `404`；错误 HTTP 方法 `405`；超大请求体 `413`；通过鉴权后的领域失败、越权与参数校验失败返回 HTTP `200`，由信封的 `error.code` 区分（如 `project/conflict`、`remote-access/denied`、`http/invalid-request`）。
- **鉴权**：每个请求 `verifyPersonalToken` → `resolvePrincipal` → `decideRequest({ role, scopes, action })`；actor 只从令牌 principal 构造，成员种类不参与授权，令牌撤销下一次请求即失效。非空令牌 scope 收窄到其列出的授权动作（`channel.work` 等能力 scope 不授予业务动作）；拒绝原因在信封 `details.reason` 区分 `deny` / `scope`。业务 PAT 与 `channel.work` 能力 PAT 的词表与分面见[身份与权限](identity.md)。`matterDocuments` 端点的可见性按解析出的角色与 scope 现判。
- **事件流**：复用 `GET /api/v1/events?since=N` 的 SSE 帧形状与 `reset` 语义；接受 Bearer PAT，每条事件前重读角色与 scope，并按事件实体所在的 `teamId` 做团队可见性过滤（`entityTeamVisible`）以及私有文档的角色 / `document.viewPrivate` 授权过滤（`@matter/realtime-controller/visibility` 的 `eventVisible`）；已认证但角色或 scope 不允许 `resource.view` 返回 403 `forbidden`。远程模式下 DSH 宿主的 `matterEvents/follow` 消费本服务的 SSE，其 `/api/v1/events` 路由用 `createRemoteSseProxy` 原样转发调用方的 Authorization/Cookie，上游仍是唯一鉴权方。
- **Agent Channel 与 Worker 单一服务**：同一个 `matter-server` 进程与同一个 SQLite 库挂载 `matterChannels/*`（35 个成员/人控端点，经 `matter-server` 路由与 `@matter/agent-channel-controller/service`）、`GET /api/v1/agent-channels*` 读模型（详情含 `workers` 在线状态）、`GET /api/v1/agent-channels/events` SSE、`POST /api/v1/agent-worker`（`channel.work` 专用：inbox/accept/heartbeat/complete/fail/approval/registerWorker/heartbeatWorker/readMessages）、匿名 `POST /api/v1/agent-register`（一次性注册码兑换）、`GET /channels` 参考面板，以及 `@matter/auth-host` 的 `/matter/auth/*` 登录/改密/限流/cookie 路由（可选 `oidc` 配置提供 `/matter/auth/oidc/*`）。`createMatterHttpHandler` 的 CORS 只允许显式 `allowedOrigins`；CLI 从 `MATTER_ALLOWED_ORIGINS` 解析为精确来源列表（或显式 `*`），未配置时不放行任何跨域来源。CORS 头与 `OPTIONS` 预检只作用于 MCP HTTP 组合拥有的 `/mcp`、`/channels`、`/matter/auth/*` 与 Agent 路由；`/api/*` 业务 JSON 路由由本服务自己的处理函数响应，不发送 CORS 头。细节与失败码见 [MCP 工具面](mcp.md)。CLI 另从 `MATTER_OIDC_*` 环境读取 OIDC 配置，无 issuer 时关闭 OIDC。
- **Agent Channel 维护循环**：进程在单写者锁内默认运行 `ChannelScheduler`（默认每 1 秒 `recoverExpired` / `releaseDue`，回收过期租约并放出到期重试）与 `ChannelWebhookDispatcher`（扫描订阅、签名投递、失败退避、自动停用与探针、leader 租约）。`channelMaintenance.enabled: false` 时两者都不启动，由另一个进程负责同一数据库的维护；`intervalMs`、`webhooks`（`intervalMs` / `timeoutMs` / `maxAttempts` / `retryBaseMs` / `retryMaxMs` / `allowedHosts`）与 `onError` 覆盖默认值。`close()` 先中止两个循环并等待在途 tick 结束，再停 repo-docs 循环并关闭数据库。
- **统一判定**：`matter-server` 的 `/api/*`、`matterChannels/*`、`/api/v1/agent-worker`、MCP handler、SSE 与事件流都用 `@matter/authorize` 的 `decideRequest`（角色 × 非空 scope 收窄）再叠加频道参与者/资源成员规则；`channel.work` 仅作为 Worker 控制面能力 scope，不进入业务动作矩阵。
- **MCP**：`POST /mcp` 实现 MCP Streamable HTTP 的 JSON 响应路径，支持 `initialize`、`tools/list`、`tools/call`、`resources/list`、`resources/read`；Bearer PAT 或同源 Matter Cookie（写需 CSRF）在 HTTP 层现验，缺失或无效返回 `401`；通知返回 `202`；解析错误 `-32700`、非法请求 `-32600`。工具目录与权限表仍来自 `@matter/mcp`；`matter_doc` / `matter_project` / `matter_issue` 读面按团队与私有文档授权过滤，`matter_channel` 的 `get` 返回频道 Worker 状态，`matter_watch` 使用同一事件可见性谓词。
- **仓库文档读盘**：配置了 `repos`（即 CLI 的 `--repo-root` / `--repo-id`）时，`matterReferences/documentReferences` 与锚点解析通过 `createRepoReader(repoRoots)` 按 `repoId → 检出根目录` 读取当前正文；未配置 repo 或文件读不到时仓库文档视图降级为 `contentStatus: "source-unavailable"`。
- **仓库文档内置同步**：`--repo-root <绝对路径>` 与 `--repo-id <id>` 必须成对出现，缺一个、根不是绝对路径或 id 为空都在参数解析阶段报错；未给时不启用。启用后 HTTP 监听完成即安排首轮 tick（默认延迟 1.5 秒，等 HTTP 先可用），之后每 5 分钟按序 tick；同一时刻只跑一轮（进行中的 tick 跳过下一轮，手动触发返回 `409 sync_in_progress`），定时器 `unref()`，`close()` 停 loop 并等待在途 tick。每轮对每个 repo 调 `syncRepoDocs({ db, workspaceId, repoId, root, actor: { kind: "service", actorId: "repo-docs", workspaceId }, renames, now })`；tick 前读 `git -C <root> rev-parse HEAD`，与内存中的上次 head 不同时用 `git diff -M --name-status <prev> <head>` 解析 rename 对，首次无上次 head 时传 `undefined`，git 不可用或非仓库时记 warn 并继续无 renames 同步；lastHead 只在内存，不写库。每轮输出一行 `repo-docs: <repoId> <n> candidates created=… updated=… moved=… removed=… unchanged=…`（不含 key 与正文）。首轮副作用是建仓库指针行（无 `md`/无 blocks）、写 `document/created` 活动与 outbox 事件（actor `repo-docs`）、FTS 只索引标题（body 为空），并用候选 md 写派生边；次轮内容不变时不产生新写入。
- **手动同步端点**：`POST /api/v1/repo-docs/sync` 是控制面分支（与 Agent 路由同级，不进 `@Remote`、`ENDPOINT_ACTIONS` 或端点 parity 校验）。使用 Bearer PAT 认证：无/无效令牌 `401 identity/unauthorized`；仅 `admin` 与 `owner` 可调，其余角色 `403 forbidden`；未配置 repo 时 `404 repo_docs_not_enabled`；已有 tick 在途时 `409 sync_in_progress`；成功返回 HTTP 200 信封 `{ "ok": true, "value": RepoSyncReport }`。
- **进程与数据**：`--host` 必须是具体本机地址并拒绝通配符，`--port` 默认 3211，`--db` 默认 `~/.dsh-matter-v3/data/matter.sqlite`，`--workspace` 默认 `default`。启动时在数据库旁写 `.server-lock`（内容为 pid），同一库第二个服务实例与在线时的离线 `admin` 命令都会被拒绝；关闭数据库后释放锁。`GET /healthz` 返回 `{ "ok": true }`。
- **离线管理**：`admin bootstrap` 创建首个 owner 并附着到目标 workspace、签发令牌；`admin member add`、`admin token issue`、`admin token revoke` 分别管理成员与 PAT。令牌明文只在签发输出出现一次，库中只存哈希。在线身份管理由 `matterIdentity/*` 端点提供（组织资料、成员目录与详情、邀请、角色、账号启停、密码修改 / 重置、个人令牌 / 会话、资源授权、外部身份绑定），团队管理由 `matterTeams/*` 端点提供，端点穷尽性测试覆盖。
- **schema 与组织**：数据库布局版本 v33（v27 团队 / `resource_grant` / project v3 / saved_view；v28 `agent_channel_worker`；v29 `agent_registration_code`；v30 `session_link`；v31 `document.labels_json`；v32 `entity_relation` 与文档状态/可见性/平铺路径迁移；v33 `document.repo_modified_at`）。首期一台服务实例 = 一个组织，`--workspace` 是实例级默认组织；组织资料经 `matterIdentity/getWorkspace` 读取、`updateWorkspace` 修改（`workspace.settings`，owner / admin）。
- **DSH 控制器远程模式**：`ProjectRemoteService`、`IssueRemoteService`、`DocumentRemoteService`、`ReferencesRemoteService`、`RealtimeRemoteService` 的 Service 参数改为对应 `*Backend` 端口；`host.ts` 在 `remote: { url, tokenEnv? }` 下用 `@matter/matter-http-client` 和 `remote-backend.ts` 构造适配器，不读取 `matterDb`。`references-controller` 的本地 `Config.repoRoots` 可注入 `repoId → 检出绝对路径`，有值时用 `createRepoReader` 读仓库文档正文；未配置或读不到时仓库文档视图降级为 `source-unavailable`。本地模式行为与配置不变。错误基础类（`StorageError`、`PrincipalError`、`EventError`）是 Matter 自有 `Error` 子类，携带 `code`，不再依赖 `@deepseek-ai/dsh-error`。
- **隔离门禁**：`verify-matter-standalone-isolation` 从 `packages/api/matter-server/src` 遍历运行时 import 图（忽略 `import type`/`export type`），禁止到达 `@deepseek-ai/*`、`packages/llm/*`，并禁止服务自身直接导入白名单之外的包。

## 生成的 Cordis API

无。独立服务不是 Cordis 插件；控制器的 `/host` 仍由既有 typert 生成区暴露同名 Remote 命名空间。远程模式不改变生成契约，只替换后端端口实现。

## 已知限制

- 单组织：`--workspace` 与令牌成员解析固定在同一 workspace；多组织路由与跨组织切换后置。
- 浏览器登录路由 `/matter/auth/*` 已在本进程挂载（cookie/CSRF/限流/OIDC/CORS）；`/api/v1/agent-worker` 仍只接受 Bearer PAT `channel.work`，cookie 会话拒绝；`/api/v1/agent-register` 以一次性注册码为凭证匿名可调用。
- DSH 远程模式的全部请求使用 profile 配置的同一个 PAT 身份，不区分本机 DSH 不同调用者；需要多人多角色时各自直连服务或按客户端分别签发令牌。
- 服务监听具体地址的 HTTP，HTTPS / TLS 终止、Tailscale 域名与证书由部署方（反向代理/Tailscale Serve）负责；Cookie 的 `Secure` 取决于请求 socket/安全上下文。
- MCP HTTP 不提供服务端推送、session 恢复或批量请求；`GET /mcp` 被拒绝。
- 离线 `admin` 命令要求服务未运行；常规成员、令牌、组织与 Agent 入职走在线 `matterIdentity/*` / `matterTeams/*` / `matterChannels/*`，离线命令保留为停服应急与 bootstrap。
- 历史兼容：`scripts/agent-channel/host.ts` 与独立 `agent-channel` 数据库仍作为旧的独立运行器保留，它同样运行两个维护循环；统一部署以 `matter-server` 单进程单库为准。
- `/api/*` JSON 端点不返回 CORS 头，浏览器跨源调用需要同源反向代理或 DSH Remote（同源页面）；`MATTER_ALLOWED_ORIGINS` 只覆盖 MCP HTTP 组合的路由与预检。
- Orca 启动器插件不是本服务的直连客户端：它通过 DSH Web 内的 Matter 面板访问数据，不持有业务 PAT；其插件检查依赖本机 Orca CLI，GitHub CI 不运行。
