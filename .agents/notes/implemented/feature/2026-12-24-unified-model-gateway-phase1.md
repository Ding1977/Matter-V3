# Agent Note: 统一模型网关一期

Status: implemented

## Problem

多个客户端（OpenCode、脚本、未来的 DSH）各自持有真供应商密钥并各自拼接模型目录，缺少一个本机统一入口：没有 OpenAI 兼容的 `/v1/models` 与流式 `/v1/chat/completions`，没有虚拟 key 与按 key 的模型白名单，没有按天的调用/失败/延迟/用量记录，也没有供应商与模型启停的治理接口。Matter 的 LLM 域已有目录、价格、账本、余额与设置面，但 `matter-server` 的隔离门禁禁止它导入 `packages/llm/*` 或 DSH 包，DSH 的 `llm-controller` 又与宿主设置、凭据 seam 和镜像回写绑定，不能直接充当独立网关。三家私有 upstream（Qoder/Trae/WorkBuddy）需要复用既有 `AgentUpstream` 适配器，MiniMax 走上游 Anthropic Messages 协议而非 OpenAI，DeepSeek 在 Matter 尚无 managed provider 声明。

## Decision

- **独立进程与包位置。** 新增 `packages/llm/llm-gateway`（`@matter/llm-gateway`），默认绑定 `127.0.0.1:4320`，只允许回环地址（拒绝通配与非回环）；入口为 `src/cli.ts` 与 `createGateway(options)`。它不进入 `matter-server`，不修改 `matter-server` 及隔离门禁。
- **老板拍板 ①–④一期边界。** DSH 一期不改走网关（保持 `llm-pi-ai` + `llm-agent-host` + `llm-controller` 直连）；`desktop`/`web` 的二期切换见 [DSH 走网关](2026-12-24-dsh-on-gateway.md)，`staging`/`acp` 保持直连；网关是网关侧唯一权威源，数据只写 `~/.matter-llm-gateway/`（`gateway.json`、`gateway-keys.json`、`gateway-catalog.json` 0600 原子写，目录 0700；按天 `gateway-usage-YYYY-MM-DD.jsonl`），不写 `~/.dsh`；一期不带账本/费用面板，只保留 JSONL 基础用量日志与 `/admin/usage` 聚合，不接 `llm-ledger`/`llm-accounting`/`llm-balance`/`ui-llm`；MiniMax 一期做协议转换。
- **目录聚合。** 复用 `LlmCatalogBus` 与独立 0600 JSON store，接入 9 家 provider：opencode-go、commandcode 读实时列表；zai、minimax、deepseek 读 live 列表，失败时回退内置静态种子，并可由 `gateway.json` 的 `models` 覆盖；openrouter 读 live `/models`（见 [OpenRouter 替换火山引擎](2026-12-25-openrouter-provider.md)）；qoder-agent、trae-agent、workbuddy-agent 经 `AgentUpstream.listModels` 与 `AgentCatalogCache`（5 分钟 TTL）。启动、定时（默认 15 分钟，可设为 0 关闭）、手动 `/admin/catalog/refresh` 刷新；失败保留上次快照并在 provider 上标 `lastError`/`stale`。`/v1/models` 输出 `<provider>/<model>` 命名空间 id、snake/camel 双写字段与可选 `input`/`cost`。
- **路由与治理同口径。** 路由解析先匹配启用的 `<provider>/<model>`，再按整串裸 id 唯一命中；多家命中 409 `ambiguous_model`，未知 404 `unknown_model`，停用 provider 视同未知。`hidden` 只从 `/v1/models` 隐藏（仍可调用），`blocked` 拒绝调用（403 `model_not_allowed`）；overlay 持久化在 `gateway-catalog.json`。`/admin/providers`、`/admin/models`、`/admin/keys`、`/admin/catalog/refresh`、`/admin/overview`、`/admin/usage` 管理接口仅回环、校验同源 Origin，配置 admin key 时要求 Bearer 或 `x-admin-key`。
- **虚拟 key 安全缺省。** `gateway-keys.json` 0600 原子写；`auth: "required"` 始终强制，从未签发 key 时也不引导放行；`allow` 必须在签发时显式给出（`*`、`provider/*`、精确 id、`[]` 全禁）；明文只在签发响应出现一次，列表只回 `keyHint`；吊销软删并立即 401。
- **数据面。** 标准 OpenAI 兼容供应商把裸 model 与白名单字段转发到 `<baseURL>/chat/completions`，SSE 按原始字节透传并用只读 usage tap 抽取 token；非流式 JSON、上游 4xx/5xx 状态与 JSON 体透传；客户端断开通过 `res.on("close")` abort 上游并记 `client_aborted`；opencode-go 自动补 `x-opencode-session`。MiniMax 做 OpenAI ↔ Anthropic Messages 请求、非流式响应与 SSE 事件转换（system/messages/tools/tool_choice/stop/base64 图片/工具调用/usage），`reasoning_effort` 一期不映射到 Anthropic thinking 预算；上游 401/403 归一 502 `upstream_auth_failed`。私有路由经 `AgentUpstream.stream()` 把 `AgentDelta` 转为 OpenAI SSE 或 `chat.completion`（text、thinking→`reasoning_content`、tool_calls、usage、finish_reason、`[DONE]`），请求侧支持 tools、effort、data URL 图片与工具结果；远程图片 URL 变占位文本。
- **失败码与用量。** 归一为固定枚举（`ok`、`invalid_key`、`model_not_allowed`、`model_not_routed`、`ambiguous_model`、`not_configured`、`upstream_unreachable`、`upstream_auth_failed`、`rate_limited`、`upstream_error`、`client_aborted`、`other`）。每次聊天调用（含鉴权失败）追加一行 `t/kid/agent/provider/model/stream/status/code/detail?/ms/firstByteMs/inTok/outTok`，保留 30 天，写入永不抛，不记虚拟 key、Authorization 或消息内容。
- **凭据。** 标准/WorkBuddy 解析顺序为 `apiKeyEnv` 环境变量 → 0600 的 `$dataDir/credentials.json` → 配置的 macOS Keychain 引用 → 本地登录态（opencode-go 的 OpenCode DB、commandcode 的 `auth.json`/`authFile`）；Qoder/Trae 通过适配器读可配置的本地登录态路径。启动预检不崩，缺凭据只标 `missing`/`invalid`，调用返回 503 `not_configured`；`gateway.json` 拒绝明文 `apiKey`，日志与错误统一脱敏。
- **OpenCode 插件。** 新增 `plugins/oc-model-gateway`（`@matter/oc-model-gateway`）：`Plugin.define` + `ctx.provider.transform` 拉 `/v1/models`，以 `@opencode/ai/providers/openai-compatible` 注册 `matter-gateway` provider，5 分钟刷新并 `ctx.provider.reload()`；失败保留缓存清单；虚拟 key 仅从环境变量（默认 `MATTER_GATEWAY_KEY`）或 options 读入内存，不落盘不写日志；已有同名 provider 壳时更新而非重复添加。
- **部署与冒烟。** `scripts/launchd/com.matter.llm-gateway.plist` 模板、`scripts/llm-gateway.sh`（install/uninstall/start/stop/restart/status/health/logs）、`docs/cookbook/deploy-llm-gateway.md`；`scripts/llm-gateway-smoke.ts` 提供离线冒烟与 `--live` 只读真实冒烟（凭据就绪才跑）。测试覆盖配置、keys/白名单、用量聚合、目录聚合与失败保留、标准透传、私有路由、MiniMax 转换、治理接口、CLI 与插件。

## Alternatives considered

- **把网关做进 `matter-server`。** 隔离门禁禁止 `matter-server` 导入 `packages/llm/*` 与 DSH 包，且其生命周期/数据目录/远程边界与本机模型网关不同，放弃。
- **一期就让 DSH 改走网关。** 需要同步停用/改造 `llm-agent-host`、`llm-controller` 的镜像回写、`deepseek-account` 官方路由与默认模型配置，带来双路径和回归风险；按老板拍板一期保持 DSH 直连，二期再统一。
- **沿用 forge 的「未签发 key 时放行 / allow 缺省全通」。** 统一网关面向多客户端与未来切换，安全缺省改为始终强制鉴权与签发必须显式 `allow`；`bootstrap-open` 不保留。
- **直接复用 DSH 的 settings/credentials 服务与 `~/.dsh/llm-*.json`。** 网关不应依赖 Cordis 宿主，也不应双写 DSH 的目录/账本；改用自有数据目录与凭据解析，并只读本地登录态。
- **MiniMax 一期仅列目录、调用返回 501。** 老板拍板一期做协议转换，避免「目录有、调用必失败」的静默断层。
- **一期就接 ledger/accounting/balance 与费用面板。** 涉及价格源、汇率、峰谷、余额刷新与 `ui-llm` 视图，超出「统一接入」范围；按拍板放二期。
- **按行重排后再转发 SSE。** 会吞掉空行导致严格 SSE 解析器收不到 `finish_reason`；改为原始字节透传，只做旁路 usage 抽取。
- **把真实密钥写进 `gateway.json` 或 launchd plist。** 凭证只走环境变量/Keychain/0600 凭据文件或本地登录态，配置与 plist 只保存引用。

## Consequences

- 一期存在 DSH 直连与网关并行的过渡态：两边各自维护目录/用量，不共享文件、不双写；二期 `desktop`/`web` 已切到网关并停用直连（见 [DSH 走网关](2026-12-24-dsh-on-gateway.md)），`staging`/`acp` 仍保持直连。
- 网关依赖 `@matter/llm-agent` 及其 `@deepseek-ai/dsh-llm`/`dsh-attachment` 运行时作为普通库依赖（不启动 Cordis 宿主）；若 DSH 0.4 升级影响私有适配器，需要同步其版本。
- MiniMax 思考档位未映射；私有路由图片仅支持 data URL；zai/minimax/deepseek 的 live 失败回退目录来自静态种子，上游变化需改代码或配置覆盖。
- 网关只绑回环、无多租户授权，也不防本机恶意进程读取 0600 数据目录；管理员接口另设 adminKey/Origin 校验作为纵深防护。
- 私有订阅协议的漂移风险沿用既有适配器的失败表与诊断；网关侧通过 `/healthz`、`/admin/providers` 的凭据/目录 `stale` 状态暴露问题，不静默丢路由。
- 默认 smoke 离线可跑；真实只读 smoke 只在凭据就绪且显式 `--live` 时对每个就绪 provider 发一次极小流式请求，不强制、不落盘密钥。
