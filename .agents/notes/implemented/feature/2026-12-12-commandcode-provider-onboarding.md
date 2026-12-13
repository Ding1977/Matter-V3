# Agent Note: Command Code provider onboarding

Status: implemented

## Problem

DSH 的 Models 设置面原先只托管 OpenCode Go。Command Code 的 Provider API 同时提供公开模型列表、认证的客户端模型列表和 credits 余额，但三个来源的字段与凭据方式都不同：公开列表只有 `id`、`name`、`context_length` 和 `supported_endpoints`；推理档位、输入模态、输出上限和参考价只出现在认证的 `?view=client` 列表；API key 可能来自 DSH 凭据引用、环境变量或 Command Code CLI 的 `~/.commandcode/auth.json`。

没有接入时，Command Code 模型既不能出现在模型目录，也不能在选择器里显示思考深度；手工写 settings 还会绕开目录、余额和模型能力投影。

## Decision

- `@matter/llm-controller/host` 把 `commandcode` 作为第二个托管 provider，与 `opencode-go` 共用目录、账目和设置投影链路。
- 目录源读取 `GET /provider/v1/models`，并在有凭据时合并 `?view=client` 的 `reasoningEfforts`、`inputModalities`、`maxOutputTokens`、`pricing` 和展示字段。认证列表失败时整轮同步失败，保留上一轮目录，不用贫化事实覆盖富目录。
- 托管路由固定 `api: openai-completions` 和 `baseURL: https://api.commandcode.ai/provider/v1`，只保留 `supported_endpoints` 含 `/chat/completions` 的模型；路由模型条目写入 `contextWindow`、`input`、`reasoningEfforts` 和 `maxTokens`，让选择器显示图像与思考深度能力。
- 凭据顺序为 DSH 凭据引用 `COMMAND_CODE_API_KEY`、环境变量 `COMMAND_CODE_API_KEY`/`COMMANDCODE_API_KEY`、`~/.commandcode/auth.json`。从 auth 文件读到的 key 通过 `ctx.credentials.set` 写入凭据引用；host 不修改 `process.env`。
- 账户使用 `credits` 计费形态；余额读取月度 credits 与 5h/周窗口。Command Code 没有可用的日历史曲线，账户页只显示余额窗口。
- 设置写入按 provider 串行并携带 `describe` 的 revision；同步失败不能把空目录当成用户关闭 provider，因此空启用集只有在 provider 被禁用或目录确实有模型时才移除路由。

## Alternatives considered

- **再开一条 `anthropic-messages` 路由服务 `/messages`-only Claude 模型**：需要第二张供应商卡和共享账户，超出本次接入范围；当前先排除并在 README 记录。
- **抓取网站价格页生成价格册**：页面是 HTML 且 CommandCode 的公开 pricing API 返回 404；client listing 只有每模型参考价，拒绝猜测计划价。
- **把 auth.json 的 key 写到 `process.env` 让 pi-ai 路由解析**：进程全局、不可反转、会固定旧 key；改为写入凭据服务。

## Consequences

- 12 个仅支持 `/messages` 的模型不在当前路由；需要时另开 Anthropic 路由。
- 认证 client listing 暂时失败时目录保留上一轮富事实，provider 卡显示 source error；模型页不降级参考价/推理档位。
- Command Code 的上游没有日粒度接口：`/v1/usage/summary` 只返回计费周期聚合，`daily` 恒为空。账户页改用本机账本 `llm-ledger.json` 的日 rollup 画柱状图与热力图，并标注来源；本机 `llm-usage-history.json` 记录窗口比例，本地采样区渲染其全局最高值。
- host 的 provider 列表由 `providers.ts` 的 `ProviderDescriptor` registry 组装；新增 provider 需要新建 descriptor 并加入 registry，host 本身不再写 provider 特判。
