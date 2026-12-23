# 独立数据服务

## 职责

`@matter/matter-server` 把 Matter 的业务数据与读写接口从 DSH 宿主中独立出来：一个 Node 进程独占一个 SQLite 文件，对外提供 HTTP JSON API、SSE 事件流和 MCP 入口，鉴权只依赖 Matter 个人访问令牌（PAT）。服务端不加载 DSH、不加载任何 LLM 包，也没有模型路由或会话存储。

DSH 桌面 App 与 OpenCode 都是客户端：DSH 的会话、模型与配置仍在本机，控制器 `/host` 在 `remote: { url, tokenEnv }` 配置下不开本地数据库，只保留同名 Remote 命名空间并转发到本服务；OC 通过 `/mcp` 读取同一份数据。`@matter/ui-matter` 浏览器代码不变，仍经本机 DSH Remote 调命名空间。

## 类型定义

| 类型 | 所属包 | 含义 |
|---|---|---|
| `Envelope<T>` / `ErrorBody` | `@matter/matter-server` | `{ ok: true, value }` 或 `{ ok: false, error: { code, message, details? } }` |
| `MatterResult<T>` / `MatterRemoteError` / `MatterHttpClient` | `@matter/matter-http-client` | 服务端信封、域名错误与 HTTP 客户端；`AsyncBackend<T>` 把同步后端接口转成可返回 Promise 的端口 |
| `ProjectBackend`、`IssueBackend`、`DocumentBackend`、`ReferencesBackend`、`RealtimeBackend` | 五个控制器包 | Remote 服务依赖的后端端口；本地 Service 与远程 HTTP 适配器都实现它 |
| `ProjectFailure`、`IssueFailure`、`DocumentFailure` | 三个控制器包的 `errors.ts` | 领域失败到稳定 `code` / `message` / `details` 的映射，DSH Remote 与独立服务共用 |
| `actionOfEndpoint`、`mappedEndpoints`、`allowedEndpoints` | `@matter/authorize` | 端点 → 授权动作映射的唯一真源；`@matter/auth-host` 只重导出 |
| `createMcpHttpHandler` | `@matter/mcp/mcp-http` | `POST /mcp` 的 HTTP 传输处理函数，复用现有工具面 |

## 语义

- **HTTP JSON API**：`POST /api/<namespace>/<method>`，方法集合镜像各控制器包的 `@Remote` 声明（`matterEvents/follow` 由 SSE 承担）。请求体是 `{ "args": { ... } }`，参数名即控制器方法形参名；响应统一使用 `Envelope`。未知字段与类型错误在进入领域函数前由各端点声明并校验的 schema 拒绝，返回 `http/invalid-request`。
- **状态码**：缺少/无效/撤销令牌返回 `401`（`identity/unauthorized`）；请求体不是合法 JSON 返回 `400`；未知端点 `404`；错误 HTTP 方法 `405`；超大请求体 `413`；通过鉴权后的领域失败、越权与参数校验失败返回 HTTP `200`，由信封的 `error.code` 区分（如 `project/conflict`、`remote-access/denied`、`http/invalid-request`）。
- **鉴权**：每个请求 `verifyPersonalToken` → `resolvePrincipal` → `decide({ role, action })`；actor 只从令牌 principal 构造，成员种类不参与授权，令牌撤销下一次请求即失效。`matterDocuments` 端点的可见性按解析出的角色现判。
- **事件流**：复用 `GET /api/v1/events?since=N` 的 SSE 帧形状与 `reset` 语义；接受 Bearer PAT，每条事件前重读角色与 scope，并通过 `eventVisible` 叠加团队与私有文档授权过滤；已认证但角色或 scope 不允许 `resource.view` 返回 403 `forbidden`。远程模式下 DSH 宿主的 `matterEvents/follow` 消费本服务的 SSE，其 `/api/v1/events` 路由用 `createRemoteSseProxy` 原样转发调用方的 Authorization/Cookie，上游仍是唯一鉴权方。
- **MCP**：`POST /mcp` 由 `@matter/mcp/mcp-http` 的 `createMcpHttpHandler` 实现 MCP Streamable HTTP 的 JSON 响应路径，支持 `initialize`、`tools/list`、`tools/call`、`resources/list`、`resources/read`；Bearer PAT 在 HTTP 层现验，缺失或无效返回 `401` 与 JSON-RPC `-32001`；通知返回 `202`；解析错误 `-32700`、非法请求 `-32600`。工具目录与权限表仍来自 `@matter/mcp`；`@matter/mcp/http` 只提供 Matter HTTP 入口与频道 HTTP/SSE 路由。
- **进程与数据**：`--host` 必须是具体本机地址并拒绝通配符，`--port` 默认 3211，`--db` 默认 `~/.dsh-matter-v3/data/matter.sqlite`，`--workspace` 默认 `default`。启动时在数据库旁写 `.server-lock`（内容为 pid），同一库第二个服务实例与在线时的离线 `admin` 命令都会被拒绝；关闭数据库后释放锁。`GET /healthz` 返回 `{ "ok": true }`。
- **离线管理**：`admin bootstrap` 创建首个 owner 并附着到目标 workspace、签发令牌；`admin member add`、`admin token issue`、`admin token revoke` 分别管理成员与 PAT。令牌明文只在签发输出出现一次，库中只存哈希。
- **DSH 控制器远程模式**：`ProjectRemoteService`、`IssueRemoteService`、`DocumentRemoteService`、`ReferencesRemoteService`、`RealtimeRemoteService` 的 Service 参数改为对应 `*Backend` 端口；`host.ts` 在 `remote: { url, tokenEnv? }` 下用 `@matter/matter-http-client` 和 `remote-backend.ts` 构造适配器，不读取 `matterDb`。本地模式行为与配置不变。错误基础类（`StorageError`、`PrincipalError`、`EventError`）是 Matter 自有 `Error` 子类，携带 `code`，不再依赖 `@deepseek-ai/dsh-error`。
- **隔离门禁**：`verify-matter-standalone-isolation` 从 `packages/api/matter-server/src` 遍历运行时 import 图（忽略 `import type`/`export type`），禁止到达 `@deepseek-ai/*`、`packages/llm/*`，并禁止服务自身直接导入白名单之外的包。

## 生成的 Cordis API

无。独立服务不是 Cordis 插件；控制器的 `/host` 仍由既有 typert 生成区暴露同名 Remote 命名空间。远程模式不改变生成契约，只替换后端端口实现。

## 已知限制

- 单工作区：`--workspace` 与令牌成员解析固定在同一 workspace；没有多工作区路由。
- 客户端认证只支持 PAT；没有浏览器登录页、邀请页或 Cookie 登录流（DSH 本地模式仍用 `@matter/auth-host` 的既有路由）。
- DSH 远程模式的全部请求使用 profile 配置的同一个 PAT 身份，不区分本机 DSH 不同调用者；需要多人多角色时各自直连服务或按客户端分别签发令牌。
- 仅面向可信局域网明文 HTTP；不提供 TLS 终止、反向代理配置或多实例高可用。
- MCP HTTP 不提供服务端推送、session 恢复或批量请求；`GET /mcp` 被拒绝。
- 离线 `admin` 命令要求服务未运行；没有在线管理通道。
- `@matter/identity-controller`、`@matter/team-controller` 与 `@matter/agent-channel-controller` 的领域/Remote 契约已在本仓库提供，但把 `matterIdentity/*` / `matterTeams/*` / `matterChannels/*` 及 `/api/v1/agent-register`、`/api/v1/agent-worker`、`/matter/auth/*` 装配进独立 `matter-server` 路由属于后续服务装配切片；当前独立服务仍只镜像 project / issue / document / references 与实时 SSE。
