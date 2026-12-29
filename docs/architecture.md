# 架构地图

> 本仓**有序地图**，改代码前先读。类型→[subsystems/](subsystems/README.md)，单包契约→包/插件 README，理由→Agent Notes。

## 1. 状态图例

**现役** 在跑、被挂载或被现役依赖；**退役** 已退出运行；**开发中/待接** 未见运行接入；**非产品** 设计稿、演示、样例与工具。

## 2. 现役组成

- **独立服务**：`@matter/matter-server`（`packages/api/matter-server`），独占 SQLite，提供 HTTP/SSE/MCP/Agent/auth。
- **DSH 客户端**：profile 挂载 `ui-matter`、`client-data`、`ui-appearance`、`ui-workspace-hub`（依赖 `ui-right-rail`）、`ui-gateway`；web 另挂 `ui-agent-channel`。
- **插件**：DSH `dsh-bots`/`dsh-calendar`/`dsh-mail`；OpenCode `oc-dsh-web`/`oc-model-gateway`；Orca dev `orca-matter-panel`。
- **外部依赖**：模型访问经独立运行的 matter gateway（`127.0.0.1:4320`，非本仓现役代码）；DSH/OpenCode/Pi 用 `matter-gateway` provider。

## 3. 现役核心包与依赖方向

自底向上（精确边见[依赖目录](dependency-catalog.md)）：

1. 基座：`@matter/vocab`、`@matter/blocks`、`@matter/storage`、`@matter/storage-sqlite`。
2. 身份：`@matter/authorize`、`@matter/identity`、`@matter/team`、`@matter/auth-host`。
3. 业务：`@matter/events`、`@matter/comment`、`@matter/references`、`@matter/document`、`@matter/issue`、`@matter/project`、`@matter/saved-view`、`@matter/repo-docs`。
4. Agent：`@matter/agent-channel`、`@matter/tool-issue`、`@matter/mcp`。
5. API：`@matter/matter-http-client`、9 个 `@matter/*-controller`（project/issue/document/identity/team/comment/realtime/references/agent-channel）、`@matter/matter-server`。
6. 客户端：`@matter/client-data` → `@matter/ui-matter`；`@matter/ui-right-rail` → `@matter/ui-workspace-hub`；`@matter/ui-appearance`、`@matter/ui-gateway`、`@matter/ui-agent-channel`。

## 4. 各域主循环

- **PM**：`MatterDb.transaction` 同事务写业务表/`activity`/`outbox`/索引；经 Remote 或 `/api/*` 读写；见 [`pm.md`](subsystems/pm.md)。
- **KB**：文档/工单写刷新 `@matter/references`；`@matter/repo-docs` 对账 `docs/`、`.agents/notes/` 保 `DOC-N`；`references-controller` 读盘投影；见 [`repo-docs.md`](subsystems/repo-docs.md)。
- **实时**：`@matter/comment` 写评论/通知；`@matter/events` 从 outbox 出事件；`realtime-controller` 提供 Remote 流、SSE `/api/v1/events`、MCP `matter_watch`；见 [`realtime.md`](subsystems/realtime.md)。
- **身份**：`@matter/auth-host` 鉴 PAT/Cookie/OIDC；`@matter/authorize` 的 `decideRequest` 按角色 × scope × 资源角色判定；见 [`identity.md`](subsystems/identity.md)、[`teams.md`](subsystems/teams.md)。
- **Agent 通道**：消息/Handoff/outbox 同事务；Worker 经 `/api/v1/agent-worker`（`channel.work` PAT）`inbox`→`accept`→`heartbeat`→`complete`/`fail`；见 [`agent-channel.md`](subsystems/agent-channel.md)。
- **独立服务与客户端**：`@matter/matter-server` 提供 HTTP/SSE/MCP/Agent/auth；`@matter/ui-matter` 经 DSH Remote 与 `@matter/client-data` 读写，`matterEvents/follow` 驱动失效；见 [`standalone-server.md`](subsystems/standalone-server.md)、[ui-matter](../packages/client/ui-matter/README.md)。

## 5. Seam

| 能力 | Service Definition | Provider | Consumer |
|---|---|---|---|
| 存储 | `MatterDb` | `@matter/storage-sqlite` | 域/控制器 |
| 认证与授权 | `AuthenticationProvider`/`decideRequest` | `@matter/auth-host`/`@matter/authorize` | DSH/matter-server/MCP/SSE |
| 事件流 | `createEventStream` | `@matter/events` | realtime-controller/mcp |
| 仓库正文 | `DocumentContentReader` | `createRepoReader` | references-controller |
| 客户端数据 | `MatterTransport`/`matterData` | `@matter/client-data` | `@matter/ui-matter` |

## 6. 扩展点

- 业务域：`@matter/storage` 加端口、`@matter/storage-sqlite` 加迁移/仓储，再写域包/控制器/客户端；SQL 只在 provider。
- 权限与工具：`@matter/vocab` 加动作、`@matter/authorize` 加端点映射；MCP 工具表在 `@matter/mcp`，issue 契约在 `@matter/tool-issue`。
- 客户端与插件：页面经 `MatterIssueSource`；DSH 插件用 `cordis.patch.yml` + `dsh.client`，OpenCode 注册 provider/窗口，Orca 用 `orca-plugin.json`。

## 7. 各接入面

- **DSH 插件**：[`dsh-bots`](../plugins/dsh-bots/README.md) Bot 会话层（Home、Worker 调度、BotWake、Matter 写桥与 Timeline；见 [`bots.md`](subsystems/bots.md)）；[`dsh-calendar`](../plugins/dsh-calendar/README.md) 本地日程与只读本机日历/提醒，无模型工具；[`dsh-mail`](../plugins/dsh-mail/README.md) 本地邮件（IMAP/SMTP、SQLite+blobs、草稿/审核、16 个 `mail_*` 工具）。
- **OpenCode 插件**：[`oc-dsh-web`](../plugins/oc-dsh-web/README.md)（`@matter/matter-v3`）启动 DSH Web、白名单同步 profile 并打开内置浏览器；[`oc-model-gateway`](../plugins/oc-model-gateway/README.md) 从外部 gateway `/v1/models` 注册 `matter-gateway` provider。
- **Orca 插件**：[`orca-matter-panel`](../plugins/orca-matter-panel/README.md)（`local.matter-v3`）启动 DSH Web，经 Orca CLI 在固定工作区打开/复用标签；不直连数据、不持有业务 PAT；见 [`orca-interop.md`](subsystems/orca-interop.md)。
- **Matter 客户端（DSH profile）**：`ui-matter` 五中央面板；`client-data` 缓存 `matterData`；`ui-appearance` 主题与标签标题；`ui-gateway` 网关管理面板与 `/matter/gateway/*` 代理（外部网关）；`ui-agent-channel`（web）Agent Channel 面板（HTTP+MCP+SSE）；`ui-workspace-hub` 工作区主页与 `ui-right-rail` 共享右栏。

## 8. 退役清单

- **LLM 域（整个 `packages/llm/*`，15 包）**：`llm-accounting`、`llm-agent`、`llm-agent-host`、`llm-agent-qoder`、`llm-agent-trae`、`llm-agent-workbuddy`、`llm-balance`、`llm-catalog`、`llm-catalog-kit`、`llm-gateway`、`llm-ledger`、`llm-price-modelsdev`、`llm-price-upstream`、`llm-pricing`、`llm-serving`；已退役，不属现役地图。
- **连带退役**：`@matter/ui-llm`、`@matter/llm-controller`、`@matter/llm-accounting-controller`、`@matter/llm-e2e`（均无 profile 挂载）；[`subsystems/llm.md`](subsystems/llm.md) 为退役参考。
- **未接线（待确认）**：`@matter/presence`、`@matter/sync-github`、`@matter/tool-project`、`@matter/agent-channel-worker`。

## 9. 非产品与工具

- 演示/设计稿：`apps/web`（LLM 模型设置演示页）、`design/client-ui`（静态 UI 设计稿）。
- 样例与门禁快照：`contracts/`、`compat/`、`data/`、`native/`。
- 非运行时工具：`scripts/`、`default-workspace/`（DSH 依赖图查询）。

## 10. 开发中/待接

- [`dsh-browser`](../plugins/dsh-browser/README.md)：DSH Desktop 右栏本地 Chromium 浏览器与 `browser_*` 工具（需开发版 BrowserHost）；未挂载。
- [`dsh-code-explainer`](../plugins/dsh-code-explainer/README.md)：只读中文代码讲解，本地解析与模型/规则回退；未挂载。
- [`oc-matter`](../plugins/oc-matter/README.md)：OpenCode 工单/成员/令牌面板，经 `matter-server` HTTP/SSE 取数；未启用。

## 11. 下钻索引

[子系统索引](subsystems/README.md)；包契约 `packages/<group>/<pkg>/README.md`，插件契约 `plugins/<name>/README.md`；生成物[依赖目录](dependency-catalog.md)、[模块图](module-graph.md)（勿手改；1-hop 用 `node default-workspace/dsh-deps.mjs impact <group/dir>`）。

## 维护规则

- 改 `packages/`/`plugins/` 前读本页与目标 README；状态分类变化同变更更新本页。
- 类型进 `docs/subsystems/`，理由进 Agent Notes；生成物不手改。
- 只写当前状态；文档改动跑 `pnpm run check:docs` 与 `pnpm run doc-sync`。
