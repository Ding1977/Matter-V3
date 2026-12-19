# Matter 独立数据服务 · 规格说明（Spec）

> 状态：已实现，2026-12-20。本文定义把 Matter 后端从 DSH 宿主中分离出去之后“做成什么、不做什么、怎样算完成”。
> 包形态与目录在落地后进各包 README；类型定义进 `docs/subsystems/`；决策理由进 Agent Note；操作步骤进 `docs/cookbook/`。本文不重复这些层的细节。

## 1. 一句话

在 mini 上常驻一个**独立的 Matter 数据服务**：只有它打开 `matter.sqlite`，只提供数据存储与业务读写接口，不带 LLM，不依赖 DSH。DSH 与 OpenCode（以及以后任何客户端）都只是客户端——DSH 桌面 App 保留原生本机体验，只让 Matter 面板连到 mini；OC 通过 MCP 读同一份数据；Agent 能力由各自的客户端自己提供，服务端不参与。

## 2. 目标

- **唯一后端**：Matter 的业务数据只存在 mini，且只有一个服务进程持有数据库；所有读写都经该服务的接口完成。
- **前后端解耦**：服务端不加载 DSH、不加载任何 LLM 包、不需要模型或会话配置；客户端可以是 DSH、OC、脚本，换客户端不改服务端。
- **DSH 原生不分离**：DSH 的会话、模型、配置、工作区仍在各台机器的本机运行；只有 Matter 面板的数据源指向 mini。
- **Agent 共用一份数据**：DSH 里的 Agent 与 OC 里的 Agent 通过同一个 MCP 入口读写 mini；权限由 Matter 个人访问令牌（PAT）与角色决定。

## 3. 范围

### 3.1 本次必须做

- 新建独立服务进程 `@matter/matter-server`：Node 24，纯 Node HTTP，不依赖 Cordis/DSH/LLM。
- 复用现有 Matter 能力：`@matter/storage-sqlite`（唯一数据库实现）、`@matter/{project,issue,document,references}-controller` 的传输无关 Service 与 DTO、`@matter/identity` 的 PAT/账号/成员原语、`@matter/authorize` 的角色矩阵、`@matter/events` 的游标与事件帧、`realtime-controller` 的 SSE 帧形状、`@matter/mcp` 的工具面。
- 对外接口：
  - HTTP JSON API：`POST /api/<namespace>/<method>`，方法集合逐个镜像现有各控制器包的 `@Remote` 声明；请求/响应信封见 §5.1。
  - 事件流：现有 SSE 路径 `GET /api/v1/events?since=N`，保持帧形状与 `reset` 语义。
  - MCP：同一服务提供 `POST /mcp`（JSON-RPC 2.0 over HTTP，MCP Streamable HTTP 的 JSON 响应路径），工具与资源集合复用 `@matter/mcp`，不新造第二套工具表。
  - 健康检查：`GET /healthz` 返回服务存活，不返回业务数据；供守护脚本探活。
- 鉴权：所有业务路由与 `/mcp` 只认 `Authorization: Bearer <PAT>`；每次请求现验令牌、现解析 principal、现按「端点 → 授权动作」判定；令牌撤销下一次请求立即失效。
- 离线管理命令：在服务端 CLI 提供 `admin` 子命令（建 owner/成员、签发与撤销 PAT），用于首次引导与日常发令牌；写数据库前要求服务已停止或持有同一把数据库锁，见 §6.3。
- DSH 客户端：在各控制器包抽出「后端端口」——本地实现继续包现有 Service；新增远程实现（HTTP 客户端）调用 mini。DSH profile 配成远程模式后，本机宿主只注册同名的 Remote 命名空间并转发到 mini，**不再加载 `@matter/storage-sqlite/host`，不打开本地数据库**；`@matter/ui-matter` 浏览器代码保持走本机同源 Remote，不做跨机直连。
- 退场：从实际部署（mini 与 Air 的 DSH profile）里移除 Matter 的存储、控制器、认证、实时 host 插件，避免双写。
- 验证与门禁：权限矩阵测试、端点穷尽性测试、后端本地/远程一致性测试、服务端依赖门禁（禁止 DSH 与 LLM 依赖）、单写者门禁。

### 3.2 本次明确不做

- 服务端不做任何 LLM 能力：不发模型请求、不存会话/账目、不依赖 `packages/llm/*` 与 `@deepseek-ai/*` 运行时包。
- 不改 DSH 桌面端本体，不做桌面端「远程宿主」功能；DSH 只增加 Matter 的远程后端适配。
- 不做浏览器登录页、邀请页、会话 Cookie 登录流；首期客户端认证只靠 PAT（未来若要网页登录另立单据）。
- 不更换存储引擎，不新增或修改数据库 schema 迁移（继续用现有 SQLite 与迁移版本）。
- 不做公开互联网部署、TLS 终止、反向代理支持、多实例高可用、跨机离线缓存或数据同步；首期只面向可信局域网内的单实例服务。
- 不改多工作区语义：仍按启动参数与令牌所在 workspace 解析，默认 `default`。
- 不做 MCP 服务端主动推送、订阅通知与断线续传；`POST /mcp` 只处理请求/响应。
- 不重构 Matter 业务规则、DTO 字段或权限矩阵；它们原样复用。

## 4. 架构形态

```text
mini（唯一数据机器 · 纯 Node 进程，无 LLM）
  @matter/matter-server
    ├─ @matter/storage-sqlite ── matter.sqlite（唯一写者）
    ├─ 五个传输无关 Service + DTO（业务规则）
    ├─ @matter/identity（PAT/成员）+ @matter/authorize（角色矩阵）
    ├─ HTTP JSON API（/api/...）+ SSE（/api/v1/events）
    └─ MCP（/mcp，工具面复用 @matter/mcp）
              ▲                              ▲
              │ HTTP + Bearer PAT            │ MCP + Bearer PAT
Air 的 DSH 桌面 App                       OC / Rune（以及 DSH 里的 Agent）
  ├─ 原生会话/模型/配置留在本机             └─ 只借它的 Agent 能力
  └─ Matter 面板：ui-matter 不改
        └─ 本机 DSH Remote → 控制器适配层的远程后端 → mini
```

- 唯一真源是 mini 上的 `matter.sqlite` 与唯一一个 `matter-server` 进程。任何客户端、DSH 插件或脚本都不得直接打开这个文件。
- DSH 侧的控制器包在远程模式下只承担 DSH 自己的 Remote 契约与转发，不承载 Matter 业务逻辑，也不碰数据库。
- OC 与 DSH 的 Agent 只通过 MCP 入口与 mini 交互；模型选择、对话与工具执行留在客户端。

## 5. 契约设计

### 5.1 HTTP JSON API

- 路由形如 `POST /api/matterProjects/create`，命名空间与方法名与现有控制器的 `@Remote` 声明一致，不另起一套 REST 资源名。
- 请求体固定为 `{ "args": { "<参数名>": <值> } }`；参数名就是现有控制器方法的形参名（多数为 `request`，也有 `issueId`、`projectId`、`documentId` 等）。
- 响应体沿用客户端已有的 `RemoteResult` 形状：成功是 `{ "ok": true, "value": <DTO 或 void> }`；业务或权限失败是 `{ "ok": false, "error": { "code": "...", "message": "...", "details": { ... } } }`。
- 状态码：缺少/无效令牌返回 `401`；未知路径或方法返回 `404`；请求体无法解析返回 `400`；其余通过鉴权后的结果统一返回 `200`，用信封的 `error.code` 区分领域错误、越权与参数错误，沿用现有错误码（如 `project/conflict`、`remote-access/denied`、`http/invalid-request`），客户端按 `code` 路由。
- 服务端在调用 Service 之前必须完成参数校验：每个端点声明自己的请求 schema，并与现有请求类型做编译期对齐；校验失败不进入领域函数，不产生任何写入。校验层只存在于服务端这一处。
- 鉴权与授权：每个请求先 `verifyPersonalToken` 得到令牌，再 `resolvePrincipal` 得到成员与角色，再用「端点 → 授权动作」映射调 `decide`。映射表的唯一真源从 `packages/identity/auth-host/src/policy.ts` 迁到 Matter 自有的非 DSH 包（`@matter/authorize`），DSH 的 `auth-host` 与独立服务都引用它，不再保留第二份；端点穷尽性测试继续读取各控制器的 `@Remote` 声明。
- 参数中的 actor 永远从令牌 principal 构造，不信任客户端传入的任何身份字段；成员种类（human/agent）不参与授权。

### 5.2 事件流

- 复用现有 `createSseHandler` 与帧形状：`seq / type / entityKind / entityId / rev? / actorId? / at / fieldsJson? / ids? / invalidate?`，reset 帧为 `seq: 0`、`type: "reset"`、`reset: true`。
- 鉴权接受 `Authorization: Bearer <PAT>`；每条事件前重新解析角色，撤权后下一条起停止投递；未认证返回 401 且不返回 reset 帧。
- 游标由调用方持有；保留期丢事件必须返回 reset，不得沉默。轮询间隔沿用现有默认值。

### 5.3 MCP

- `POST /mcp` 接受 `Authorization: Bearer <PAT>` 与 JSON-RPC 2.0 请求；支持的方法与 `@matter/mcp` 现状相同：`initialize`、`tools/list`、`tools/call`、`resources/list`、`resources/read`，以及现有 JSON-RPC 通知的空响应语义。
- 工具与资源目录不复制：直接复用 `tools()` 与 handler 逻辑。为此把 `@matter/mcp` 的认证从「进程启动时读一次令牌」改成「每次调用从当前请求取令牌并校验」；现有 stdio 入口继续可用。
- 权限行为与 HTTP API 一致：越权与参数错以 `tools/call` 的 `{ isError: true }` 结果返回，不让传输层断开；令牌撤销下一次调用立即 `unauthorized`。
- 不实现服务端推送与 session 恢复；`GET /mcp` 不支持并明确拒绝。

### 5.4 服务进程与配置

- 启动参数：`--host <具体本机 IP>`（默认 `127.0.0.1`，拒绝 `0.0.0.0`/`::` 通配地址）、`--port <端口>`（默认 `3211`）、`--db <SQLite 文件绝对路径>`（默认 `<home>/data/matter.sqlite`，home 由启动环境决定，不依赖 `DSH_HOME` 语义）、`--workspace <id>`（默认 `default`）。
- 就绪后在日志输出一行可解析的监听地址；不打印令牌明文。收到 SIGTERM/SIGINT 时停止接受连接、等待在途请求结束、关闭数据库后退出。
- 启动失败的情况要明确报错退出：端口被占用、数据库无法打开或迁移失败、`--host` 不是本机具体地址。进程不自动打开浏览器、不需要网络出站。

### 5.5 DSH 适配层（客户端）

- 在各控制器包抽出后端端口：Remote 服务类不再直接依赖 `MatterDb` 或具体 Service 实现，而是依赖同形的后端接口。两种实现：
  - 本地实现：现有 `XxxService`（直接操作 `MatterDb`），保持今天的行为；
  - 远程实现：新增共享的 `@matter/matter-http-client`，按 §5.1 的请求/响应信封调用 mini；`matterEvents/follow` 与 SSE 路由在远程模式下读取 mini 的事件流并保持帧与游标语义。
- DSH host 插件配置增加后端选择：默认 `local`（行为不变）；`remote` 模式给 `url` 与 `tokenEnv`（令牌经环境/DSH 凭据引用读取，不写进 profile 明文、不进日志）。远程模式下不注入 `matterDb`、不挂载 `@matter/storage-sqlite/host`，也不启动任何本地数据库路径。
- `@matter/ui-matter` 的浏览器代码与三个面板不改：它仍通过本机 DSH 的 `ctx.remote` 调同名命名空间，由适配层决定数据来自本地还是 mini。
- 现有 `@matter/auth-host` 的 DSH 策略与路由保留给本地模式过渡；远程模式下不参与 Matter 请求，最终随旧部署退场。

## 6. 数据、部署与迁移

### 6.1 目录与数据

- 首期建议使用独立运行目录（例如 `~/.dsh-matter-v3/`）：`data/matter.sqlite` 由 `matter-server` 独占打开；不再让 DSH 的默认 home 持有业务库。
- 数据迁移不改变 schema：用现有 SQLite 文件复制或停服务后的文件移动完成；切换前做一次备份，保留原文件直到验收通过。
- 管理员、成员、角色与 PAT 继续存在同一数据库的现有表中，令牌哈希与角色矩阵规则不变；切换后旧令牌如仍有效可继续用，也可按需重发。

### 6.2 切换顺序（避免双写）

1. 实现服务与测试，用现有数据库的副本在 mini 上启动验证；
2. 停止 mini 与 Air 上已加载 Matter 存储/控制器插件的 DSH 宿主（或先移除 profile 中对应行再重启）；
3. 确认没有进程还打开目标 `matter.sqlite`（`lsof` 核对），做备份并放置到服务目录；
4. 启动 `matter-server`，确认只有这一个进程打开数据库；
5. DSH profile 改为远程后端配置并重启，逐面板验收；
6. OC 配置远程 MCP 地址与只读/读写令牌，验证同一批数据；
7. 验收后排期删除旧的 Matter DSH host 插件条目与文档引用。

### 6.3 离线管理命令

- `matter-server admin ... --db <文件>` 操作与主服务相同的数据库，用于首次建 owner/workspace/成员与签发、撤销 PAT；命令输出明文令牌只显示一次，库里只存哈希。
- 管理写操作默认要求主服务未运行（检测同一数据库的锁/服务标记并拒绝）；若服务在运行，提示先停服务或在未来版本另做受保护的在线管理通道，不在首期开放第二个并发写者。

## 7. 技术栈与命令

- Node 24、TypeScript（仓库既有 `NodeNext`/strict 配置）、pnpm workspace、vitest；HTTP 只用 `node:http`，SQLite 只用既有 `@matter/storage-sqlite`；不引入 Web 框架与新的数据库驱动。
- 服务端包依赖白名单：`@matter/*` 的业务/存储/身份/授权/事件/MCP 包与 Node 内建模块；新增第三方依赖需评审。

| 目的 | 命令 |
|---|---|
| 构建新服务包 | `pnpm --filter @matter/matter-server build` |
| 类型检查 | `pnpm run typecheck:packages` 与 `pnpm run typecheck` |
| 全包测试 | `pnpm run test:llm` |
| 定向测试 | `pnpm exec vitest run packages/api/matter-server packages/agent/mcp packages/identity/authorize` |
| 文档门禁 | `pnpm run check:docs` 与 `pnpm run doc-sync` |
| 开发启动 | `pnpm exec tsx packages/api/matter-server/src/cli.ts --host 192.168.3.153 --port 3211 --db ~/.dsh-matter-v3/data/matter.sqlite --workspace default` |
| 构建后启动 | `node --experimental-transform-types packages/api/matter-server/lib/cli.js --host 192.168.3.153 --port 3211 --db ~/.dsh-matter-v3/data/matter.sqlite` |
| 离线签发令牌 | `pnpm exec tsx packages/api/matter-server/src/cli.ts admin token issue --db ~/.dsh-matter-v3/data/matter.sqlite --workspace default --login <login>` |

## 8. 项目结构

```text
.agents/specs/2026-12-20-matter-standalone-data-service.md   本文
packages/api/matter-server/              新增：独立数据服务（唯一新运行时包）
  src/cli.ts                             启动参数、生命周期、离线 admin 子命令
  src/server.ts                          node:http 服务与路由装配
  src/routes.ts                          HTTP JSON 端点与信封
  src/auth.ts                            Bearer PAT → principal
  src/mcp.ts                             POST /mcp JSON-RPC 端点
  src/errors.ts                          错误体与 HTTP 状态映射
  src/admin.ts                           离线管理命令实现
  tests/                                 vitest 单元与集成测试
packages/api/matter-http-client/         新增：远程后端共享 HTTP 客户端（DSH 适配层用）
packages/api/{project,issue,document,references,realtime}-controller/
  src/service.ts                         现有传输无关 Service；抽出后端端口
  src/host.ts                            按 local/remote 配置装配后端；remote 不打开数据库
packages/identity/authorize/             迁入端点-动作映射唯一真源
packages/identity/auth-host/             引用共享映射；保留本地模式 DSH 路由
packages/agent/mcp/                      工具面复用；改为按请求令牌 + 可挂 HTTP 传输
packages/client/ui-matter/               不改（仍经本机 DSH Remote）
docs/subsystems/、docs/cookbook/、包 README   落地时同步更新
```

- 独立服务放在 `packages/api/matter-server`：仓库 workspace 是 `packages/*/*`，且现有单写者门禁允许 `packages/api/` 挂载 `@matter/storage-sqlite`；不新开 `apps/` 运行时结构。
- 服务进程内只创建一个 `openMatterDb` 句柄并由各 Service 共享；MCP 与 HTTP 共用同一句柄，绝不二次打开数据库。

## 9. 代码风格

```ts ignore-check
// packages/api/matter-server/src/routes.ts（风格示意，不是最终类型）
const outcome = await runEndpoint({
  principal,
  endpoint: "matterIssues/create",
  args: parseArgs<CreateIssueRequest>("matterIssues/create", body.args), // 失败 → http/invalid-request，不进入 Service
  invoke: (actor, request) => issueService.create({ actor }, request),
})
return sendEnvelope(res, outcome) // { ok: true, value } | { ok: false, error }
```

- 路由只做四件事：解析参数并校验、把 principal 映射成 `ActorContext`、调用现有 Service、把结果或领域错误包成信封；不写业务规则、不直接拼 SQL、不确定权限。
- 身份只从令牌得出；`ActorContext` 的 workspace 来自请求令牌解析结果或服务配置，不取客户端字段。
- Service/后端接口的错误原样透传 code 与 details，不在 HTTP 层改写成第二套错误词表。
- 命名沿用仓库现有风格：文件小写短横线、导出类型与类用 PascalCase、函数 camelCase、无默认导出杂项；每个对外模块头写职责与限制的 JSDoc。
- 客户端/服务端共享的请求与 DTO 类型从既有控制器包导出，不在服务包里复制一份字段声明。

## 10. 测试策略

- 框架：vitest，测试与被测包同仓 `packages/**/tests/*.spec.ts`；使用现有 `packages/test-support` 的数据库/临时目录辅助工具，每个测试建独立临时 SQLite 文件，不共享全局数据库。
- 单元与集成：在 `127.0.0.1:0` 启动真实 `node:http` 服务，用真实 PAT（member、viewer 等角色）走完整 HTTP 与 MCP 流程；覆盖读取、写入、冲突、参数校验失败、未认证 401、越权拒绝、撤销令牌后下一次调用失败。
- 端点穷尽性：测试读取各控制器源码的 `@Remote` 声明，断言 HTTP 路由表与「端点 → 授权动作」映射完整覆盖、无多余端点；新增控制器方法若未接上独立服务即失败。
- 后端一致性：同一套 Service 行为测试分别跑本地后端与远程 HTTP 后端（DSH 适配层经临时服务对接），断言两条路径的 DTO、错误码与版本冲突结果一致；事件流断言帧形状、`seq` 推进、`reset` 行为一致。
- MCP：验证 `initialize`/`tools/list`/`tools/call`/`resources/read`、viewer 写入返回 `isError: true`、令牌撤销立即生效、未知方法与坏行不中断服务。
- 门禁：新增依赖门禁断言 `matter-server` 的依赖闭包不含 `@deepseek-ai/*` 与 `packages/llm/*`；沿用单写者门禁并核对 `matter-server` 是唯一可打开数据库的运行时入口；权限映射迁移后保留原穷尽性测试。
- 手工验收（真实两机）：按 §11 成功标准在 mini 与 Air 上逐条验证，并在落地时写成 `docs/cookbook/` 的带编号步骤。

## 11. 成功标准

1. mini 上单独启动 `matter-server`（不启动 DSH、不配置任何模型环境变量）后监听指定 IP 与端口，日志给出就绪信息；`GET /healthz` 返回存活。
2. `lsof` 显示目标 `matter.sqlite` 只有一个 `matter-server` 进程打开；停掉并重启服务后，之前写入的数据仍在。
3. 服务的依赖闭包中没有 `@deepseek-ai/*` 与 `packages/llm/*`（门禁可证明）；服务进程不发起 LLM 请求。
4. 用 member 的 PAT 经 HTTP 能读并新建工单、项目、文档；viewer 令牌写请求被拒且数据库无新增行；撤销令牌后下一次请求立即失败。
5. HTTP 路由表覆盖全部现有 `@Remote` 端点（穷尽性测试通过），请求/响应信封与错误码与本文一致。
6. SSE 事件流帧形状、游标推进与 reset 语义与现有实现一致；撤权后不再投递。
7. Air 上的 OC 配置 `http://<mini-ip>:3211/mcp` 与只读 PAT 后，其 Agent 调 `matter_issue` 能列出与 mini 相同的数据；viewer 调写工具得到工具错误而非连接崩溃。
8. Air 的 DSH 桌面 App 在远程后端配置下，Matter 工单、项目、文档三个面板正常显示并读写 mini 数据；Air 本机没有 Matter 的 SQLite 文件被打开或写入；停掉 mini 服务时面板明确报连接失败，不退回本地样例数据。
9. Air 的 DSH 会话、模型与工作区仍在本机正常使用，未因 Matter 远程模式改变。
10. `pnpm run typecheck:packages`、`pnpm run typecheck`、`pnpm run test:llm` 与文档门禁通过；落地变更包含更新后的子系统页、包 README、部署 cookbook 与决策 Agent Note。

## 12. 边界

- **始终做**：参数在服务端校验后才进入领域函数；权限由令牌 principal 与共享映射判定；任何改动后都跑类型检查、相关测试与文档门禁；保持只有一个进程写 `matter.sqlite`；令牌明文只在签发时输出一次，日志与仓库不出现令牌。
- **先请示**：数据库 schema 或迁移变更；给 `matter-server` 新增第三方依赖；改变 §5 的接口信封、错误码或 MCP 传输形状；把服务暴露到局域网之外或增加 TLS/代理；删除或改写现有领域行为。
- **绝不做**：服务端引入 LLM 或 DSH 依赖；客户端直接打开/挂载 SQLite 文件；两个进程同时写同一个数据库；复制权限映射、端点清单或业务规则造第二份真相；在配置、日志或提交里写明文 PAT；绕过校验把 `any`、断言或宽松类型带进服务端输入。

## 13. 待确认问题（已给默认值，评审时如不同意再改）

| 问题 | 默认取值 | 说明 |
|---|---|---|
| 新服务包位置 | `packages/api/matter-server` | 复用现有 workspace 与单写者门禁；若偏好独立 `apps/` 目录需同步改门禁与构建 |
| DSH 客户端接入方式 | 控制器适配层的远程后端 + `ui-matter` 不改 | 避免浏览器跨机直连、CORS/CSP 与把令牌放进渲染器；代价是写一份 HTTP 后端实现 |
| 令牌签发方式 | 离线 `admin` 子命令 | 首期不做登录页与 Cookie 流程；需要在线管理时另立单据 |
| 监听与端口 | `--host` 必填具体 IP，默认端口 3211 | 不提供通配地址；主机与端口由部署方选择 |
| 在线管理通道 | 首期不做 | 管理命令默认要求服务停止，防止第二写者 |
| DSH 旧 Matter 后端插件退场时机 | 远程模式验收通过后从部署 profile 移除 | 仓库内包可暂留为本地模式，文档与部署不再启用 |
