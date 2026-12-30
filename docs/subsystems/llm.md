# 统一模型网关

## 职责

`@matter/llm-gateway` 是独立的 Node 进程，把多家标准供应商与三家私有 Agent 上游聚合成一个 OpenAI/Anthropic 兼容的模型网关：目录、数据面、治理面与用量/费用都在进程内，不加载 DSH、不写 `~/.dsh`。它不负责 DSH 侧的模型开关与凭据管理。部署见 [`cookbook/deploy-llm-gateway.md`](../cookbook/deploy-llm-gateway.md)，包契约见 [`packages/llm/llm-gateway/README.md`](../../packages/llm/llm-gateway/README.md)。

## 类型定义

| 类型 | 出处 |
|---|---|
| `CatalogModel`、`CatalogSource`、`providerKeyOf`、`modelKeyOf` | `@matter/llm-catalog-kit` |
| `PriceBook`、`PriceWindow`、`Promotion`、`PriceQuote`、`quotePrice` | `@matter/llm-pricing` |
| `CatalogStore`、`LlmCatalogBus` | `@matter/llm-catalog` |
| `BalanceAdapter`、`BalanceWindow`、`BalanceFetchResult` | `@matter/llm-balance` |
| `AgentUpstream`、`AgentRouteDescriptor`、`AgentDelta` | `@matter/llm-agent` |
| `GatewayConfig`、`GatewayModelEntry`、`ModelResolution` | `@matter/llm-gateway` |

键：`providerKeyOf(provider)` 与 `modelKeyOf(provider, model)` 是唯一拼接点；网关目录、价格与余额都复用它们。

## 语义

- **目录**：`createGatewayCatalogSources` 的 `liveSource` 读七家标准供应商的 live `/models`（`zai`/`minimax`/`deepseek` 失败回退静态种子，`openrouter`/`vercel` 不回退），`agentSource` 经 `AgentCatalogCache` 读三家私有路由；`GatewayCatalog` 内的 `LlmCatalogBus` 持久化到 `GatewayCatalogStore`，刷新失败保留上次快照并标 `stale`。
- **数据面**：`/v1/models` 用 `<provider>/<model>` 命名空间并双写 snake/camel 字段；`/v1/chat/completions` 与 `/v1/messages` 先校验虚拟 key，再 `GatewayCatalog.resolveModel`（裸 id 唯一命中、409 歧义、404 未知），按供应商类型走字节级 SSE 透传、Anthropic ↔ OpenAI 转换，或 `AgentUpstream.stream()` 转 OpenAI SSE。
- **治理面**：`/admin/*` 只回环并受 adminKey 与 Origin 约束，覆盖 key、供应商、模型、目录刷新、概览、用量与余额；`PATCH /admin/models` 传 `models` 数组时整组批量写 overlay（一次落盘、全有或全无），已移除供应商的残留目录行在加载时清理。
- **密钥与用量**：虚拟 key 始终强制；每次调用追加到 `gateway-usage-YYYY-MM-DD.jsonl`（30 天、固定失败码、不含密钥与消息）。
- **计价**：`PriceCatalog` 读 `gateway.json` 的 `pricing`（价格册与手动 FX），`quote()` 用 `quotePrice`，`costOf()` 只对 `per_million_tokens` 生成整数 micros；缺价不计 0。
- **余额**：`BalanceAggregator` 用 `@matter/llm-balance` 的七家适配器，每 provider 超时与失败隔离，结果缓存 60 秒；三家私有路由没有适配器，返回 `no_adapter`。
- **凭据**：`CredentialResolver` 依次读环境变量、`$dataDir/credentials.json`（0600）、配置的 macOS Keychain 与本地 CLI 登录态（`resolveOpenCodeKey` / `resolveCommandCodeKey`）。
- **消费方**：`@matter/ui-gateway` 把同源 `/matter/gateway/*` 白名单代理到 `/admin/*`；`plugins/oc-model-gateway` 用虚拟 key 拉 `GET /v1/models` 注册 OpenCode provider；DSH profile 的 `llm-pi-ai` 模型块由投影脚本从 `/v1/models` 写入。

## 生成的 Cordis API

无。网关不是 Cordis 插件：进程入口是 `src/cli.ts`，库入口是 `createGateway`；它不发布也不消费 `ctx.llm*` service。

## 已知限制

- 只监听回环地址，没有多租户授权，不防本机可读 0600 数据目录的进程。
- 价格只在启动时从 `gateway.json` 读取，没有上游价格源与自动刷新；改价需重启。
- 目录、密钥与用量是 JSON 快照与追加日志，适合小状态，不是高写入存储。
- 七家余额适配器的默认端点可配置，供应商页面改版会使其失效。
- `pnpm run project:llm-gateway-dsh` 要求 profile 同时含 `matter-gateway models` 与 `trae-agent` 两个生成标记块，缺任一标记时投影失败。
