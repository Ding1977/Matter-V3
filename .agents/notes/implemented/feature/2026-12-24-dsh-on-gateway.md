# Agent Note: DSH 走统一模型网关（desktop + web）

Status: implemented

## Problem

一期网关已提供统一的 `/v1/models` 与 `/v1/chat/completions`，但 DSH 的 `desktop` 与 `web` 仍直连四家标准供应商与 Qoder/Trae/WorkBuddy 私有 upstream，存在直连与网关双路径，模型目录和用量也不统一。老板拍板二期先切 `desktop` + `web`，不改 `agent-default-model`，`deepseek-account` 保持直连，`staging`/`acp` 不动。

## Decision

- `desktop` 与 `web` 的 `llm-pi-ai.providers` 只保留 `matter-gateway` 与最小 `trae-agent` 两个路由。`matter-gateway` 使用 `openai-completions`、`http://127.0.0.1:4320/v1`、`apiKeyEnv: MATTER_GATEWAY_KEY`，`models` 由投影器从网关 `/v1/models` 写入，`id` 为网关的 `<provider>/<model>` 命名空间 id。
- 保留最小 `trae-agent`（`baseURL` 指向网关，仅含裸 id `deepseek-v4.1-flash-1214` 的 1 个模型）是因为 `agent-default-model` 保持 `provider: trae-agent, model: deepseek-v4.1-flash-1214` 未改；网关按唯一裸 id 将它解析到 `trae-agent/deepseek-v4.1-flash-1214`，请求仍经网关。
- `llm-agent-host` 与 `llm-controller-host` 均以 `disabled: true` 停用。前者消除私有直连双路径；后者停止 `writeOfficialModels` 对 `llm-pi-ai.providers` 的回写，避免覆盖网关 provider。设置页的「模型」用官方 `ui-settings-models`；三个 profile 都不再挂 `@matter/ui-llm` 的 `ui-settings-models-dsh`。
- `agent-default-model` 与 `subagent-model-selection-settings` 不改；`subagent-model-selection-settings` 仍为 `deepseek-account` / `deepseek-flash`，`deepseek-account` 的官方路由和 `.credentials.yaml` 记录保留直连，不进入网关。
- 单独签发 `agent: "dsh"` 的虚拟 key（`label: dsh-gateway`、`allow: ["*"]`），写入 `~/.dsh/.credentials.yaml` 的 `refs.MATTER_GATEWAY_KEY`（0600）并执行 `launchctl setenv MATTER_GATEWAY_KEY <vk>`；`cordis.patch.yml` 只写 `apiKeyEnv`。DSH 的 `apiKeyEnv` 经 credentials seam 解析，`open` 与 `dsh web` 进程无需额外传 key 到环境。
- 新增外部投影器 `scripts/llm-gateway-dsh-project.ts`（`pnpm run project:llm-gateway-dsh`）：只改写 `cordis.patch.yml` 中的两处标记块（`matter-gateway.models` 与 `trae-agent` 默认模型），块外字节不变；`--check` 只读，不一致退出 1；写前备份 `cordis.patch.yml.bak-gateway-<ts>`。字段映射 `id`、`name`、`contextWindow`、`maxTokens`、`input`、`reasoningEfforts`；`input` 过滤网关的 `file`，只保留 DSH schema 接受的 `text`/`image`。不自建 DSH 插件，不自动挂定时任务。
- 影子脚本 `scripts/llm-gateway-dsh-shadow.ts` 将 `matter-gateway` 聚合 provider 按模型 id 第一个 `/` 拆回网关 provider，并合并 `trae-agent` 的裸模型；desktop/web 比较结果为 258 个模型、258 共有、`DSH 有/网关无` 0、同名差异 0。切换时用 `dsh web` 新建会话发一条真实消息，网关 JSONL 出现 `agent: "dsh"`、`provider: "trae-agent"`、`model: "deepseek-v4.1-flash-1214"`、`status: 200`、`code: "ok"` 的记录；桌面重启后 `matter` 控制器仍经 `192.168.3.153:3211` remote 访问，`matter.sqlite` 仅由 matter-server 打开。

## Alternatives considered

- **把 `agent-default-model` 改为 `matter-gateway` 的网关注入 id**：这样可去掉最小 `trae-agent` 路由，但老板明确要求不动默认模型；保留指向网关的最小 `trae-agent` 不改默认模型且不丢失网关计量。
- **把 `deepseek-account` 一并迁移到网关**：`subagent-model-selection-settings` 使用的 `deepseek-flash` 在网关没有对应 id，且老板拍板保留 `deepseek-account` 直连；`staging`/`acp` 同样保留。
- **把 `llm-controller-host` 改造为只读、不写 `llm-pi-ai`**：需要修改 `@matter/llm-controller` 的写入路径；先停用以最小改动消除回写风险，接受「账户与用量」页缺数据，后续再单独改造。
- **做成 DSH 插件或自动写入**：插件需要与宿主 settings 写入互斥；外部脚本配合 `--check` 与停 DSH 后写入更可控，`cordis.patch.yml` 不热读，改后重启即可。
- **把 `staging`/`acp` 一起切换**：老板仅同意 desktop + web，`staging`/`acp` 保持原直连与 `llm-agent-host`/`llm-controller-host`。

## Consequences

- `desktop`/`web` 的模型选择器出现 `matter-gateway` 分组（258 个模型）和 `trae-agent`（仅 `deepseek-v4.1-flash-1214`）；旧四家直连 provider 消失；`deepseek-account` 作为直连例外保留。
- `llm-controller-host` 停用后，`llm-catalog.json`、`llm-provider-profile.json`、`llm-usage-*.json` 不再由它刷新；设置页的「模型」是官方页，只读写 DSH 自己的 `llm-pi-ai` 设置与凭据，用量、余额与账务查询改用网关 `/admin/usage`、`/admin/overview`、`/admin/balance`（DSH「模型网关」页）。
- 投影结果是静态 `cordis.patch.yml`；网关模型增删后需手动重跑投影器并重启 DSH，`--check` 可做只读巡检。网关是本地单进程，停止时 DSH 请求失败且不回退直连；`deepseek-account` 直连可用。
- `oc-dsh-web` 的桌面→Web 同步会在启动时把 `desktop/cordis.patch.yml` 写到 `web`，两个 profile 当前投影一致；`web` 的个性化 `ui-appearance.theme` 也会跟随桌面同步。
- 回滚使用切换前备份 `~/.dsh/profiles/{desktop,web}/cordis.patch.yml.bak-gateway-20261224-072248` 与 `~/.dsh/llm-provider-profile.json.bak-gateway-20261224-072248`（停 DSH 后覆盖并重启）；`staging`/`acp` 不受影响。
