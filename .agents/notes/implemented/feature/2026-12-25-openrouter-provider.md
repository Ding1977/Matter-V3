# Agent Note: OpenRouter 替换火山引擎供应商

Status: implemented

## Problem

统一模型网关最初接入 9 家 provider，其中 `volcengine` 依赖内置静态目录、没有余额适配器，本机也没有可用凭据；静态条目需要手工维护且会与上游模型变化漂移。OpenRouter 的 `/models` 是 live 列表，直接提供上下文、输出上限、输入模态、推理参数与每 token 美元价格，适合作为标准供应商接入。

## Decision

- **provider 集合。** `OPENAI_PROVIDER_IDS` 在原 `volcengine` 位置改为 `openrouter`，以保持管理面板的分组顺序；`PROVIDER_LABELS` 为 `OpenRouter`，默认配置指向 `https://openrouter.ai/api/v1`，凭据环境变量为 `OPENROUTER_API_KEY`。删除 `VOLCENGINE_SEEDS`、`SEEDS.volcengine` 与 `DEFAULT_API.volcengine`；不新增 OpenRouter 静态种子，目录只读 live `/models`，刷新失败不回退静态快照。
- **OpenRouter 目录解析。** `parseOpenRouterModels` 保留上游 `id` 原值（例如 `anthropic/claude-sonnet-5.5`）；`context_length` 映到 `contextWindow`，`top_provider.max_completion_tokens` 映到 `maxTokens`，`architecture.input_modalities` 只保留已知模态且缺省为 `["text"]`，`supported_parameters` 含 `reasoning` 或 `include_reasoning` 时给出默认思考档位，`pricing.prompt`/`pricing.completion` 的每 token 美元价格乘 `1e6` 得到每百万 token 美元；缺失或不可解析的字段保持省略而不是填 0；模型按 id 排序，显示名取 `name`，缺失回退 `id`。
- **静态源退场。** 删除 `volcengine` 后没有静态目录 provider，因此删除 `staticSource` 与 `staticProviders`，网关只注册 `liveSource` 与 `agentSource`；`staticSnapshot` 与 `staticModelsFor` 保留，继续供 `zai`/`minimax`/`deepseek` 的 live 失败回退使用。
- **命名空间与 overlay。** `resolveModel` 继续以第一个 `/` 切分 provider 前缀：`openrouter/anthropic/claude-sonnet-5.5` 解析为 `provider=openrouter`、`model=anthropic/claude-sonnet-5.5`、`upstreamModel` 为上游原值。overlay 的存储键由 `modelKeyOf` 编码，模型 id 中的斜杠被编码进单个键段，hidden/blocked 读写与重启持久化正常。
- **余额。** 不新增 OpenRouter 余额适配器，`/admin/balance` 中 `openrouter` 行保持 `available: false`、`reason: "no_adapter"`，与删除前的 `volcengine` 一致。
- **本机配置迁移。** 新代码拒绝未知 provider，因此 `~/.matter-llm-gateway/gateway.json` 必须移除 `providers.volcengine` 并加入 `providers.openrouter`，`gateway-catalog.json` 丢弃 `volcengine` 的目录状态、模型行与 overlay；本机不预写 `OPENROUTER_API_KEY`，由 owner 提供后写入 `credentials.json` 或 launchd 环境变量。

## Alternatives considered

- **保留 `volcengine` 同时追加 `openrouter`。** 会破坏 9 家 provider 集合与面板分组顺序；老板要求移除无静态价值的火山引擎，放弃。
- **为 OpenRouter 内置静态种子作为 live 失败回退。** OpenRouter `/models` 字段齐全且更新频繁，手写 300+ 模型表会立即漂移；live 失败时保留上次快照并标 `stale` 已能暴露问题，放弃静态种子。
- **保留空 `staticProviders` 与 `staticSource`。** 没有 provider 由静态源拥有，保留只会让 catalog sources 多一个永不匹配的来源并扩大同步面；直接删除，保留仍被 fallback 使用的 snapshot/seed helper。
- **用 `lastIndexOf("/")` 切分 provider 前缀。** 会把 `openrouter/anthropic/claude-sonnet-5.5` 误拆成 provider 带模型路径的片段；provider id 本身不含斜杠，第一个 `/` 才是 provider 边界，保持不变。
- **为 OpenRouter 增加余额适配器。** OpenRouter 没有稳定公开的余额端点，本次只要求目录与数据面接入；余额行明确标 `no_adapter`，需要时再按适配器契约补充。

## Consequences

- provider 总数保持 9 家；引用 `volcengine` 的旧配置在启动校验时快速失败，旧目录中的 `volcengine` 行不会出现在 `/v1/models`、`/admin/providers` 或 `/admin/balance`。
- 缺少 OpenRouter 凭据时目录刷新失败并保留上次快照（首次为空），不会生成静态模型；补齐 `OPENROUTER_API_KEY` 后刷新即可出现 live 目录。
- OpenRouter 模型以完整命名空间 `openrouter/<upstream-id>` 暴露（例如 `openrouter/anthropic/claude-sonnet-5.5`），模型 id 自带斜杠是常态而非异常。
- 初始网关决策见 [统一模型网关一期](2026-12-24-unified-model-gateway-phase1.md)；本次决策取代其中 `volcengine` 静态目录的供应商安排。
