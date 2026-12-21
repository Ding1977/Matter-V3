# Agent Note: Matter 独立数据服务与 DSH 远程后端

Status: implemented

## Problem

Matter 的业务数据与读写接口绑在 DSH 宿主进程里：每个客户端要么在本地挂载 `@matter/storage-sqlite/host` 与控制器各自打开本地 SQLite，要么只能使用运行后端的那台 DSH Web 页面。业务域与五个 Service 本身已是传输无关的纯逻辑，但对外入口只有 DSH Cordis 插件（typert Remote、`auth-host`、webserver SSE），客户端和 Agent（DSH、OpenCode）无法共用 mini 上的同一份数据，服务端也无法在不依赖 DSH 和 LLM 的前提下常驻。

## Decision

新增独立数据服务 `@matter/matter-server`：纯 Node 24 进程，唯一打开 mini 上的 `matter.sqlite`，不导入 DSH 或 LLM 包。它复用现有五个控制器 Service、`@matter/storage-sqlite`、`@matter/identity` / `@matter/authorize` 与 `@matter/mcp` 工具面，提供：

- `POST /api/<namespace>/<method>` JSON 信封（`{ ok: true, value }` / `{ ok: false, error }`），方法集合镜像控制器 `@Remote` 声明，参数名按方法形参；每个端点用泛型 `object<T>` schema 与 DTO 编译期对齐并在进入领域函数前校验；状态码 401 未认证、400 非法 JSON、404/405/413 传输错误，其余通过鉴权后的领域/越权/参数失败返回 HTTP 200 信封。
- 复用 `createSseHandler` 提供 `GET /api/v1/events?since=N`。
- `@matter/mcp/mcp-http` 的 `createMcpHttpHandler` 提供 `POST /mcp`（Streamable HTTP 的 JSON 响应路径，单条 JSON-RPC、通知 202、Bearer PAT 现验并返回 401 / `-32001`），工具面仍复用原 `@matter/mcp`。
- Bearer PAT 每次请求 `verifyPersonalToken` → `resolvePrincipal` → 共享端点动作映射 `decide`；actor 只从令牌 principal 构造，成员种类不参与授权。
- 离线 `admin` 子命令（bootstrap、member add、token issue/revoke）与数据库旁 `.server-lock`（pid 存活时拒绝第二实例与在线管理写入）；`--host` 拒绝通配地址。

DSH 侧各控制器在 `service.ts` 定义 `*Backend` 端口（`AsyncBackend<Pick<Service, keyof Service>>`），Remote 服务只依赖端口；`host.ts` 默认本地模式行为不变，`remote: { url, tokenEnv? }` 时不开 `matterDb`、构造 `remote-backend.ts` 的 HTTP 适配器经 `@matter/matter-http-client` 转发，`@matter/ui-matter` 浏览器代码不改。实时远程模式由 `RealtimeRemoteBackend` 消费上游 SSE，宿主 SSE 路由用 `createRemoteSseProxy` 原样转发调用方 Authorization/Cookie。领域失败到稳定错误码的映射抽到各控制器 `errors.ts`，DSH Remote 与独立服务共用；端点-动作映射从 `auth-host/policy.ts` 迁入 `@matter/authorize` 的 `endpoints.ts`，两端共用。`StorageError`、`PrincipalError`、`EventError` 改为 Matter 自有携带 `code` 的 `Error` 子类，去掉 `@deepseek-ai/dsh-error` 运行时依赖。`verify-matter-standalone-isolation` 门禁遍历 `matter-server` 运行时 import 图，禁止到达 `@deepseek-ai/*`、`packages/llm/*`，并禁止服务自身直接导入白名单外的包。

## Alternatives considered

- **只把 DSH Web 当作唯一答案，不新增服务。** 放弃。DSH Web 宿主可承载 Matter，但服务契约仍是 DSH 的 Remote 协议；客户端要脱离 DSH 或让 OC 直接当 Agent 客户端时仍无处可接。
- **让 `ui-matter` 在桌面渲染器直接跨机 fetch mini。** 放弃。渲染器 origin 与 mini 不同源，受 CSP/Origin 栅栏约束，还会把 PAT 暴露在浏览器侧；控制器远程后端让 SPA 仍调本机同源 Remote，令牌留在 DSH 宿主进程。
- **用 OpenCode 插件承载 Matter 后端。** 放弃。OpenCode 是 Bun 编译的可执行文件，Matter 的 SQLite provider 依赖 Node 24 `node:sqlite`，而且认证、HTTP 与实时都要另写一套；独立 Node 服务作为唯一后端，OC 与 DSH 都只当客户端。
- **继续让核心错误继承 `HarnessError`。** 放弃。`@matter/storage`、`@matter/identity` 与 `@matter/events` 的运行时会因此拉入 `@deepseek-ai/dsh-error`，独立服务无法做到零 DSH 依赖；自有 Error 子类保留 `code` 契约。
- **把权限映射与错误映射复制一份到 matter-server。** 放弃。两份表会漂移；映射分别归 `@matter/authorize` 与控制器 `errors.ts`，DSH 适配与独立服务共用。
- **MCP 只保留 stdio / 共享 SQLite 文件。** 放弃。跨机 Agent 需要网络入口，HTTP MCP 复用同一工具面与 PAT；网络共享 SQLite 文件会有锁冲突与双写损坏风险。

## Consequences

- 一个数据库只能有一个 `matter-server` 写者；DSH profile 切到远程模式时必须移除本地 Matter 存储、`auth-host` 与依赖 `matterDb` 的工具行，否则同一库出现双写风险。
- DSH 远程模式的全部面板请求使用 profile 配置的同一个 PAT 身份；本机 DSH 多用户不映射到 Matter 多令牌，需要不同权限时让客户端分别直连服务。
- 独立服务首期只支持 PAT、单工作区、可信局域网明文 HTTP；没有浏览器登录流、TLS、多实例或在线管理通道。
- `@matter/matter-server` 是 Node 运行时包，新增/改控制器端点时必须同时更新 `routes.ts` 或确认 SSE 例外；端点穷尽性测试与授权映射测试会读取控制器 `@Remote` 源码校验覆盖。
- 控制器包的 `./service`、`./errors`（以及实时 `./sse`、引用 `./caller`）子路径与 `remote: { url, tokenEnv }` 配置成为对外契约，文档归各包 README 与 `docs/subsystems/standalone-server.md`。
