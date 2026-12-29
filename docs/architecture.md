# 架构地图

> 全仓**有序地图**；改代码前先读。下钻 `subsystems/`、包 README、Agent Notes。

## 1. 组成

- `packages/llm/`：模型/价格/账目/余额/Agent/网关；`packages/storage/`：词表/块/存储；`packages/pm/`：项目/工单；`packages/kb/`：文档/引用/索引；`packages/identity/`：身份/授权/团队。
- `packages/interaction/`：评论/事件/presence；`packages/agent/`：Agent Channel/Worker/MCP；`packages/integration/`：GitHub 同步/PR；`packages/api/`：控制器/独立服务/HTTP；`packages/client/`：缓存/DSH 面板；`packages/test-support/`：LLM e2e。
- `plugins/`：插件（第 5 节）；`apps/web/`、`design/client-ui/`：演示/设计稿；`contracts/`、`compat/`、`data/`、`native/`：契约/快照；`scripts/`、`default-workspace/`：门禁/依赖查询（非运行）。

## 2. 核心包

依赖方向（下→上）：

- 基座：`@matter/vocab`、`@matter/storage`、`@matter/storage-sqlite`、`@matter/blocks`、`@matter/authorize`、`@matter/presence`、`@matter/client-data`。
- 身份：`@matter/identity`、`@matter/team`、`@matter/auth-host`。
- 业务域：`@matter/events`、`@matter/comment`、`@matter/references`、`@matter/document`、`@matter/issue`、`@matter/project`、`@matter/saved-view`、`@matter/repo-docs`、`@matter/sync-github`。
- Agent：`@matter/agent-channel`、`@matter/agent-channel-worker`、`@matter/tool-issue`、`@matter/tool-project`、`@matter/mcp`。
- LLM：`@matter/llm-catalog-kit`、`@matter/llm-pricing`、`@matter/llm-serving`、`@matter/llm-balance`、`@matter/llm-catalog`、`@matter/llm-ledger`、`@matter/llm-price-upstream`、`@matter/llm-price-modelsdev`、`@matter/llm-accounting`、`@matter/llm-agent`、`@matter/llm-agent-qoder`、`@matter/llm-agent-trae`、`@matter/llm-agent-workbuddy`、`@matter/llm-agent-host`、`@matter/llm-gateway`。
- API：`@matter/matter-http-client`、`@matter/llm-controller`、`@matter/llm-accounting-controller`、各域 `@matter/*-controller`、`@matter/matter-server`。
- 客户端：`@matter/ui-matter`、`@matter/ui-llm`、`@matter/ui-agent-channel`、`@matter/ui-appearance`、`@matter/ui-gateway`、`@matter/ui-right-rail`、`@matter/ui-workspace-hub`。

## 3. 主循环

**存储/PM**：`MatterDb.transaction` 同事务写业务表/`activity`/`outbox`/索引；Remote 或 `/api/<ns>/<method>` 读写；见 [`pm.md`](subsystems/pm.md)。

**KB**：`@matter/document`/`@matter/issue` 写刷新 `@matter/references` 边；`@matter/repo-docs` 对账 `docs/`/`.agents/notes/` 指针行保 `DOC-N`；`@matter/references-controller` 投影；见 [`repo-docs.md`](subsystems/repo-docs.md)。

**实时**：comment 写评论/通知；`@matter/events` 出事件批/时间线；`@matter/realtime-controller` Remote/SSE/MCP `matter_watch`；见 [`realtime.md`](subsystems/realtime.md)。

**身份**：`@matter/auth-host` 鉴 PAT/Cookie/OIDC 为 `matter-member`；`@matter/authorize` 以 `decideRequest` 判定；见 [`identity.md`](subsystems/identity.md)、[`teams.md`](subsystems/teams.md)。

**Agent 通道**：写消息/Handoff/`outbox`；worker `inbox`→`accept`→`heartbeat`→`complete`/`fail`；`ChannelScheduler` 管租约/重试；见 [`agent-channel.md`](subsystems/agent-channel.md)。

**集成**：`@matter/sync-github` 出站投影哈希、`pollInbound` 冲突/导入；PR→`external_link(kind='pr')`；见 [`github-sync.md`](subsystems/github-sync.md)。

**LLM 目录**：`CatalogSource.snapshot`→`LlmCatalogBus.sync`→merge/diff→`CatalogStore`→`listModels`/`directory`；Agent/未管理路由由 `AgentCatalogSource`/`RuntimeCatalogSource` 供 `registry`/`live`；见 [`llm.md`](subsystems/llm.md)。

**LLM 账目**：`PriceSource.fetch`→`refreshPrices`→`PriceBook`→`getQuote`→`recordUsage`→`LedgerRepository`→控制器→视图；见 [`llm.md`](subsystems/llm.md)。

**LLM 网关**：`@matter/llm-gateway` 聚合目录/Key、服务 `/v1/*`/`/admin/*`；见 [`llm.md`](subsystems/llm.md)。

## 4. Seam

| 能力 | Service Definition | Provider | Consumer |
|---|---|---|---|
| 存储 | `MatterDb` | `@matter/storage-sqlite` | 域/控制器 |
| 授权 | `decideRequest` | `@matter/authorize` | auth-host/server/MCP/SSE |
| 认证 | `AuthenticationProvider` | `@matter/auth-host` | DSH |
| 上游目录 | `CatalogSource` | `AgentCatalogSource`/`RuntimeCatalogSource` | `LlmCatalogBus` |
| Agent 上游 | `AgentUpstream`/`AgentAdapter` | `@matter/llm-agent-qoder`/`@matter/llm-agent-trae`/`@matter/llm-agent-workbuddy` | `@matter/llm-gateway`/`ctx.llmAgent` |
| 价格/余额 | `PriceSource`/`BalanceAdapter` | `@matter/llm-price-upstream`/`@matter/llm-price-modelsdev`/`@matter/llm-balance` | `LlmAccounting`/`llm-gateway` |
| LLM 存储 | `CatalogStore`/`AccountingStore` | Memory/Json | 目录/账务 |
| 事件流 | `createEventStream` | `@matter/events` | `@matter/realtime-controller`/`@matter/mcp`/`@matter/client-data` |
| 仓库正文 | `DocumentContentReader` | `createRepoReader` | `@matter/references-controller` |
| Worker 通道 | `WorkerChannelClient` | `@matter/agent-channel`/`RemoteWorkerChannelClient` | `@matter/agent-channel-worker` |
| 控制器后端 | `*Backend` | 本地/`RemoteBackend` | `/host` |
| 客户端数据 | `MatterTransport` | `@matter/client-data` | `@matter/ui-*` |

## 5. Matter 应用与插件

**Matter 客户端**（`@matter/ui-matter`，DSH bundle）：中央面板 `matter-issues`/`matter-projects`/`matter-docs`/`matter-members`/`matter-teams`、`sidebar.panellist`/`sidebar.rail.list`；壳层列表↔详情、`?issue=`/`?project=`/`?doc=`/`?team=` 深链；`MatterIssueSource` 走 Remote（`matter*`），缓存优先用 `matterData`（`@matter/client-data`），`matterEvents/follow` 驱动失效/重连；[README](../packages/client/ui-matter/README.md)。

**独立服务**（`@matter/matter-server`）：独占 SQLite；`/api/<ns>/<method>`、`/api/v1/events` SSE、`/mcp`、Agent/Worker/auth，无 DSH/LLM 依赖；控制器 `/host` 可 `remote` 经 `@matter/matter-http-client`；[`standalone-server.md`](subsystems/standalone-server.md)、[README](../packages/api/matter-server/README.md)。

**DSH/Orca 嵌入**：`@matter/ui-matter` 装入 DSH profile，在 DSH Desktop/Web 导航打开 Matter 面板；OpenCode 用 `oc-dsh-web`、Orca 用 `orca-matter-panel` 启动 DSH Web；`oc-matter` 直连 `matter-server`；Orca↔Matter 回写经桥接 Bot（[`orca-interop.md`](subsystems/orca-interop.md)）。

- **dsh-bots**（DSH 插件，Host+Client）：Bot Home、Worker 调度/唤醒、Matter 桥（SSE/受控写/Timeline）；`dsh_bots` 域、`dshBots` owner Remote；[`bots.md`](subsystems/bots.md)、[README](../plugins/dsh-bots/README.md)。
- **dsh-browser**（DSH Desktop Dev 插件）：右栏浏览器 + 可选 `browser_*` 工具；依赖 `desktopBrowserHost`/preload，RPC `/dsh-browser`；[README](../plugins/dsh-browser/README.md)。
- **dsh-calendar**（DSH 插件，Host+Client）：本地日程/只读本机日历提醒（macOS EventKit）；`dsh_calendar` 域、owner RPC `/dsh-calendar*`；无模型工具；[README](../plugins/dsh-calendar/README.md)。
- **dsh-code-explainer**（DSH 插件，Host+Client）：只读代码中文讲解；本地解析 + DSH LLM/网关/规则回退；owner Remote；[README](../plugins/dsh-code-explainer/README.md)。
- **dsh-mail**（DSH 插件，Host+Client）：本地邮件工作台（IMAP/SMTP、SQLite+blobs、草稿块树、审核/投递/AI）；seam `credentials`/`storageDomain`/`llm`、`/api/mail/*`、`mail_*` 工具、slots；[README](../plugins/dsh-mail/README.md)。
- **oc-dsh-web**（OpenCode 窗口插件，`@matter/matter-v3`）：启动 DSH Web（同步 profile 到 `profiles/web`），内置浏览器打开令牌 URL；[README](../plugins/oc-dsh-web/README.md)。
- **oc-matter**（OpenCode 插件）：RPC+桌面面板（工单/成员/令牌）；连 `matter-server` HTTP/SSE，PAT 限服务端；[README](../plugins/oc-matter/README.md)。
- **oc-model-gateway**（OpenCode 插件）：虚拟 key 读 `@matter/llm-gateway` 目录注册 `matter-gateway` provider；5 分钟刷新；key 仅内存；[README](../plugins/oc-model-gateway/README.md)。
- **orca-matter-panel**（Orca trusted-worker 插件）：启动 DSH Web，经 Orca CLI 在固定工作区打开/复用标签；`MATTER_TOKEN` 只入子进程，不直连数据；[README](../plugins/orca-matter-panel/README.md)。

## 6. 扩展点

- LLM：`CatalogSource`/`ProviderDescriptor`/`AgentUpstream`/`PriceSource`/`BalanceAdapter` 扩目录/供应商/Agent 上游/价格/余额。
- 业务域：storage 端口→storage-sqlite 迁移/仓储→域包/控制器/客户端；SQL 限 provider。
- 工具/权限：`contract.ts`/权限表由 MCP/DSH 投影；动作加 `@matter/vocab`/`@matter/authorize`。
- 客户端：`MatterIssueSource`/`@matter/client-data` 取数，注册公开槽位/locale；右栏复用 `@matter/ui-right-rail`。

## 7. 包地图

包清单/1-hop：`node default-workspace/dsh-deps.mjs impact <group/dir>`；见[依赖目录](dependency-catalog.md)、[模块图](module-graph.md)；下钻：[子系统索引](subsystems/README.md)、`packages/<group>/<pkg>/README.md`、`plugins/<name>/README.md`。

## 维护规则

- 改 `packages/`/`plugins/` 先读本页与包 README；LLM 改动跑 `pnpm run typecheck:llm`/`test:llm`。
- 类型进 `subsystems/`、理由进 Agent Notes；见[模块图](module-graph.md)/[依赖目录](dependency-catalog.md)。
- 只写当前状态；文档改动跑 `pnpm run check:docs`/`doc-sync`。
