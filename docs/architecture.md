# 架构地图

> 全仓**有序地图**；改代码前先读。细节→`subsystems/`、包 README、Agent Notes。

## 1. 组成

| 目录 | 作用 |
|---|---|
| `packages/llm/` | 模型目录/价格/账目/余额/Agent/网关 |
| `packages/storage/` | 词表/块树/存储端口 |
| `packages/pm/` | 项目/工单/保存视图 |
| `packages/kb/` | 文档/引用/仓库索引 |
| `packages/identity/` | 身份/授权/认证/团队 |
| `packages/interaction/` | 评论/通知/事件/presence |
| `packages/agent/` | Agent Channel/Worker/MCP/工具契约 |
| `packages/integration/` | GitHub 同步/PR 快照 |
| `packages/api/` | Remote 控制器/独立服务/HTTP 客户端 |
| `packages/client/` | 缓存/DSH 面板 |
| `packages/test-support/` | LLM 端到端测试 |
| `plugins/` | 独立插件（非 pnpm workspace）：`dsh-bots`、`dsh-browser`、`dsh-calendar`、`dsh-code-explainer`、`dsh-mail`、`oc-dsh-web`、`oc-matter`、`oc-model-gateway`、`orca-matter-panel` |
| `apps/web/`、`design/client-ui/` | LLM 演示页/UI 设计稿 |
| `contracts/`、`compat/`、`data/`、`native/` | 契约/快照/元数据/样例 |
| `scripts/`、`default-workspace/` | 门禁/生成器；DSH 依赖查询（非运行时） |

## 2. 核心包

按依赖方向分层（底层→上层；精确边见[依赖目录](dependency-catalog.md)、[模块图](module-graph.md)，单包契约见 README）：

- 基座：`@matter/vocab`、`@matter/storage`、`@matter/storage-sqlite`、`@matter/blocks`、`@matter/authorize`、`@matter/presence`、`@matter/client-data`。
- 身份：`@matter/identity`、`@matter/team`、`@matter/auth-host`。
- 业务域：`@matter/events`、`@matter/comment`、`@matter/references`、`@matter/document`、`@matter/issue`、`@matter/project`、`@matter/saved-view`、`@matter/repo-docs`、`@matter/sync-github`。
- Agent：`@matter/agent-channel`、`@matter/agent-channel-worker`、`@matter/tool-issue`、`@matter/tool-project`、`@matter/mcp`。
- LLM：`@matter/llm-catalog-kit`、`@matter/llm-pricing`、`@matter/llm-serving`、`@matter/llm-balance`、`@matter/llm-catalog`、`@matter/llm-ledger`、`@matter/llm-price-upstream`、`@matter/llm-price-modelsdev`、`@matter/llm-accounting`、`@matter/llm-agent`、`@matter/llm-agent-qoder`、`@matter/llm-agent-trae`、`@matter/llm-agent-workbuddy`、`@matter/llm-agent-host`、`@matter/llm-gateway`。
- API：`@matter/matter-http-client`、`@matter/llm-controller`、`@matter/llm-accounting-controller` 及各域 `@matter/*-controller`、`@matter/matter-server`。
- 客户端：`@matter/ui-matter`、`@matter/ui-llm`、`@matter/ui-agent-channel`、`@matter/ui-appearance`、`@matter/ui-gateway`、`@matter/ui-right-rail`、`@matter/ui-workspace-hub`。

## 3. 主循环

**存储/PM**：`MatterDb.transaction` 同事务写业务表/`activity`/`outbox`/搜索/幂等；经 `matterProjects`/`matterIssues`/`matterDocuments` 或 `/api/<ns>/<method>` 读写；见 [`pm.md`](subsystems/pm.md)。

**KB**：`@matter/document`/`@matter/issue` 写刷新 `@matter/references` 边；`@matter/repo-docs` 对账 `docs/`/`.agents/notes/` 指针行保 `DOC-N`；`@matter/references-controller` 读盘投影；见 [`repo-docs.md`](subsystems/repo-docs.md)。

**实时**：`@matter/comment` 事务写评论/通知；`@matter/events` 由 `outbox` 出事件批/时间线；`@matter/realtime-controller` 经 Remote/SSE 与 MCP `matter_watch` 投递；`@matter/client-data` 缓存；见 [`realtime.md`](subsystems/realtime.md)。

**身份**：`@matter/auth-host` 把 PAT/Cookie/OIDC 鉴为 `matter-member`；`@matter/authorize` 以 `decideRequest` 定端点/可见性；见 [`identity.md`](subsystems/identity.md)、[`teams.md`](subsystems/teams.md)。

**Agent 通道**：事务写消息/Handoff/`outbox`；worker `inbox`→`accept`→`heartbeat`→`complete`/`fail`；`ChannelScheduler` 管租约/重试；Worker RPC 只认 `channel.work` PAT；见 [`agent-channel.md`](subsystems/agent-channel.md)。

**集成**：`@matter/sync-github` 出站按投影哈希写、`pollInbound` 记冲突/导入；PR 快照→`external_link(kind='pr')`；见 [`github-sync.md`](subsystems/github-sync.md)。

**LLM 目录**：`CatalogSource.snapshot`→`LlmCatalogBus.sync`→merge/diff→`CatalogStore`→`listModels`/`directory`；Agent/未管理路由由 `AgentCatalogSource`/`RuntimeCatalogSource` 供 `registry`/`live`；见 [`llm.md`](subsystems/llm.md)。

**LLM 账目**：`PriceSource.fetch`→`refreshPrices`→`PriceBook`→`getQuote`→`recordUsage` 固化成本→`LedgerRepository`→控制器→视图；共用 `LlmEventBus`；见 [`llm.md`](subsystems/llm.md)。

**LLM 网关**：`@matter/llm-gateway` 聚合目录、强制 Key、提供 `/v1/*`、`/admin/*`；`@matter/ui-gateway` 经 `/matter/gateway/*` 代理；见 [`llm.md`](subsystems/llm.md)。

**服务/客户端**：`@matter/matter-server` 独占 SQLite，提供 HTTP/SSE/MCP/Agent/auth；`/host` 本地/远程可切；`ui-*` 经 `@matter/client-data`；见 [`standalone-server.md`](subsystems/standalone-server.md)。

**Bots/Orca**：`@matter/dsh-bots` 桥接 Bot Home/Matter；Orca 桥接经 Bot/MCP/Agent Channel；`orca-matter-panel` 启动 DSH Web；见 [`bots.md`](subsystems/bots.md)、[`orca-interop.md`](subsystems/orca-interop.md)。

## 4. Seam

| 能力 | Service Definition | Provider | Consumer |
|---|---|---|---|
| 存储 | `MatterDb` | `@matter/storage-sqlite` | 域/控制器 |
| 授权 | `decideRequest` | `@matter/authorize` | auth-host/server/MCP/SSE |
| 认证 | `AuthenticationProvider` | `@matter/auth-host` | DSH |
| 上游目录 | `CatalogSource` | `AgentCatalogSource`/`RuntimeCatalogSource` | `LlmCatalogBus` |
| Agent 上游 | `AgentUpstream`/`AgentAdapter` | `@matter/llm-agent-qoder`/`@matter/llm-agent-trae`/`@matter/llm-agent-workbuddy` | `@matter/llm-gateway`/`ctx.llmAgent` |
| 价格/余额 | `PriceSource`/`BalanceAdapter` | `@matter/llm-price-upstream`/`@matter/llm-price-modelsdev`/`@matter/llm-balance` | `LlmAccounting`/`llm-gateway` |
| 目录/账目存储 | `CatalogStore`/`AccountingStore`/`LedgerRepository` | Memory/Json | 目录/账务 |
| 事件流 | `createEventStream` | `@matter/events` | `@matter/realtime-controller`/`@matter/mcp`/`@matter/client-data` |
| 仓库正文 | `DocumentContentReader` | `createRepoReader` | `@matter/references-controller` |
| Worker 通道 | `WorkerChannelClient` | `@matter/agent-channel`/`RemoteWorkerChannelClient` | `@matter/agent-channel-worker` |
| 控制器后端 | `*Backend` | 本地/`RemoteBackend` | `/host` |
| 客户端数据 | `MatterTransport` | `@matter/client-data` | `@matter/ui-*` |
| 设置面 | `ModelsSectionSource` | `@matter/ui-llm` host | `@matter/ui-llm` |
| GitHub | `GitHubClient` | `createGhCliClient` | `@matter/sync-github` |

## 5. 扩展点

- 上游目录：`CatalogSource` 注册到 `LlmCatalogBus`。
- 订阅供应商：`ProviderDescriptor` 加入 `providers.ts`；host 只遍历 registry。
- Agent 上游：`AgentUpstream`/`AgentRouteDescriptor`，复用 `@matter/llm-agent`。
- 价格/余额源：`PriceSource`/`UpstreamPriceAdapter`/`BalanceAdapter`。
- 业务域：`@matter/storage` 端口→`@matter/storage-sqlite` 迁移/仓储→域包→控制器→客户端；SQL 限 provider。
- 工具/权限：`contract.ts`/权限表由 MCP/DSH 投影；动作加 `@matter/vocab`/`@matter/authorize`。
- 客户端页面：`MatterIssueSource`/`@matter/client-data` 取数，注册公开槽位/locale；右栏用 `@matter/ui-right-rail`。
- 插件：`plugins/` 独立 DSH/OpenCode/Orca 包，README 管配置/边界。

## 6. 包地图

包清单/1-hop 依赖查 `node default-workspace/dsh-deps.mjs impact <group/dir>`，不手写第二份；生成物：[依赖目录](dependency-catalog.md)、[模块图](module-graph.md)。下钻：[子系统索引](subsystems/README.md)、`packages/<group>/<pkg>/README.md`、`plugins/<name>/README.md`。

## 维护规则

- 改 `packages/` 先读本页与包 README；LLM 改动跑 `pnpm run typecheck:llm`/`test:llm`。
- 类型进 `subsystems/`、理由进 Agent Notes；契约/鉴权同步。
- 不手写生成清单；依赖见[模块图](module-graph.md)、[依赖目录](dependency-catalog.md)。
- 只写当前状态，不写标注/历史/理由。
- 文档改动跑 `pnpm run check:docs`/`doc-sync`，守一行与预算。
