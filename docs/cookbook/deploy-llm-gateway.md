# 部署统一模型网关

## 你会得到

本机 `127.0.0.1:4320` 上常驻的 `@matter/llm-gateway` 进程：`/v1/models`、`/v1/chat/completions`（OpenAI 兼容、标准供应商字节透传、MiniMax 协议转换、Qoder/Trae/WorkBuddy 适配）、虚拟 key 与模型白名单、`/admin/*` 治理接口（含费用估算汇总与 `/admin/balance` 余额聚合）、按天 JSONL 用量日志。网关数据只写 `~/.matter-llm-gateway/`（`gateway.json`、`gateway-keys.json`、`gateway-catalog.json`、`gateway-usage-*.jsonl`，文件 0600、目录 0700），不写 `~/.dsh`，不接管 DSH 进程或配置。

## 前置条件

- 仓库已 `pnpm install`，本机有 Node 24+（`command -v node`）。
- 已知上游凭据来源：`apiKeyEnv` 环境变量、macOS Keychain、或 0600 的 `~/.matter-llm-gateway/credentials.json`；Qoder/Trae 读本地登录态（`configDir` / `home` / `stateDbPath` 可配），WorkBuddy 用 `CODEBUDDY_API_KEY` / `WORKBUDDY_API_KEY`。
- 没有凭据也能启动：缺失的供应商在 `/healthz` 标 `credential: "missing"`，调用返回 503 `not_configured`。

## 步骤

1. 生成默认配置（**不要**把真 key 写进 `gateway.json`；配置校验会拒绝明文 `apiKey` 字段）：

   ```sh
   mkdir -p ~/.matter-llm-gateway && chmod 700 ~/.matter-llm-gateway
   node packages/llm/llm-gateway/src/cli.ts --config "$HOME/.matter-llm-gateway/gateway.json" --port 4320
   ```

   首次前台运行会立即加载配置；若文件不存在需先复制模板 `cp packages/llm/llm-gateway/gateway.json.example ~/.matter-llm-gateway/gateway.json && chmod 600 ~/.matter-llm-gateway/gateway.json`。需要自定义本地登录态路径或厂商端点时编辑 `providers.<name>.baseURL` / `configDir` / `home` / `stateDbPath` / `cacheDir`。`Ctrl-C` 优雅退出。

   可选的费用估算在 `gateway.json` 的 `pricing` 段配置（`version: 1`、`books` 为 `@matter/llm-pricing` 的 `PriceBook` 列表、可选手动 `fx` 汇率 `{from:"USD", to:"CNY", rate, asOf, source:"manual"}`）；每本按 `provider`/`model` 精确匹配，单价是每百万 token，支持峰谷 `windows` 与 `promotions`。单价表由人工维护，示例数字不是权威价目；未配置价目、缺 token 或币种不是 CNY/USD（且无可用 FX）时不写 `cost`，汇总计入 `unpriced`，不会按 0 计算。修改 `pricing` 后重启网关生效。

2. 注入凭据（任选其一，不要把值写进 plist/apiKey 字段）：

   ```sh
   # 方式 A：当前登录会话 + launchctl setenv（重启后需重做，适合临时验证）
   launchctl setenv OPENCODE_GO_API_KEY '...'
   launchctl setenv DEEPSEEK_API_KEY '...'

   # 方式 B：Keychain（在 providers.<name>.keychain 配 {service, account}）
   security add-generic-password -s matter-llm-gateway -a DEEPSEEK_API_KEY -w

   # 方式 C：0600 的凭据文件（仅本机，不建议长期使用）
   install -m 600 /dev/null ~/.matter-llm-gateway/credentials.json
   # 写入 {"version":1,"keys":{"DEEPSEEK_API_KEY":"..."}}
   ```

3. 安装 launchd LaunchAgent 并启动（模板 `scripts/launchd/com.matter.llm-gateway.plist` 由脚本替换路径）：

   ```sh
   scripts/llm-gateway.sh install
   scripts/llm-gateway.sh status
   ```

   状态应显示 `state = running` 且 `/healthz` 返回 `"ok":true`；日志在 `~/Library/Logs/matter-llm-gateway.log`（stdout）与 `matter-llm-gateway.error.log`（stderr），均不含密钥明文。

4. 签发第一把虚拟 key（key 明文只在签发响应出现一次；`allow` 必须显式给出，`["*"]` 全通、`["deepseek/*"]` 按供应商、`[]` 全禁）：

   ```sh
   launchctl setenv MATTER_GATEWAY_ADMIN_KEY '...'   # 可选但推荐；未设置时管理接口仅允许回环本机请求
   curl -sS -X POST http://127.0.0.1:4320/admin/keys \
     -H 'Content-Type: application/json' \
     -d '{"agent":"opencode","label":"desktop","allow":["*"]}'
   ```

   记下返回的 `key`（`vk-…`）。校验模型目录与鉴权：

   ```sh
   curl -sS http://127.0.0.1:4320/v1/models -H "Authorization: Bearer $MATTER_GATEWAY_KEY"
   ```

   期望返回 `{"object":"list","data":[…]}`；无 key 或错 key 返回 401；白名单外的模型不在清单里，直接调用返回 403 `model_not_allowed`。

5. 接入 OpenCode：在 `~/.config/opencode/opencode.json` 的 `plugins` 增加本地插件项（不要在配置里写 key）：

   ```jsonc
   {
     "plugins": [
       {
         "package": "/Users/dylan/projects/matter-v3/plugins/oc-model-gateway",
         "options": { "baseUrl": "http://127.0.0.1:4320", "apiKeyEnv": "MATTER_GATEWAY_KEY", "providerId": "matter-gateway" }
       }
     ]
   }
   ```

   启动 OpenCode 前导出 `MATTER_GATEWAY_KEY`（例如 `launchctl setenv MATTER_GATEWAY_KEY 'vk-…'` 后重启 OpenCode）。不需要预先声明 `providers.matter-gateway` 壳，插件会动态注册。使用 OpenCode Console 时，还需把 `matter-gateway` 加入工作区 Providers 策略的 `provider.use` 允许列表（只加这一条；Console 策略优先于用户配置），然后重启 OpenCode。生效后模型选择器出现 `matter-gateway` 分组，`opencode models | grep -c '^matter-gateway/'` 应返回 200+；若没有出现，按插件 README 的「排障：provider 未出现在模型列表」处理。回滚时把 `matter-gateway` 从该允许列表删掉并重启 OpenCode。

6. 检查用量日志与管理接口：

   ```sh
   curl -sS 'http://127.0.0.1:4320/admin/usage?days=7'
   curl -sS 'http://127.0.0.1:4320/admin/overview?days=7'
   curl -sS http://127.0.0.1:4320/admin/balance
   curl -sS http://127.0.0.1:4320/admin/providers
   ```

   用量文件位于 `~/.matter-llm-gateway/gateway-usage-YYYY-MM-DD.jsonl`（30 天保留），只记 `kid/agent/provider/model/stream/status/code/detail/ms/firstByteMs/inTok/outTok`，有匹配价目的调用另有 `cost: { currency, amountMicros }`（micros 为 1/1,000,000 币种单位）；不含 key、Authorization 或消息内容。`/admin/usage` 的 `totals` 与 `byProvider`/`byModel`/`byAgent` 带 `costCny`/`costUsd`（micros）与 `unpriced`（无有效 cost 的行数）；`/admin/overview` 另带 `cost` 与 `balance`。

   `/admin/balance` 返回 `{checkedAt, providers:[…]}`：`deepseek`、`opencode-go`、`commandcode`、`zai`、`minimax` 走 `@matter/llm-balance` 适配器（环境变量/`credentials.json`/Keychain/本地登录态取钥，不打印），其余 provider 标 `available:false` 与 `reason:"no_adapter"`；单家失败/超时不阻塞其它家，整份结果缓存 60 秒，不写 JSONL。

## 验证

- `lsof -nP -iTCP:4320 -sTCP:LISTEN` 只显示单个 `node` 进程监听 `127.0.0.1:4320`（不监听通配地址）。
- `scripts/llm-gateway.sh health` 返回 `"ok":true`，`keys.active` 随签发/吊销变化；`/healthz` 不含任何密钥。
- `kill -9` 网关进程后 launchd 自动拉起；`scripts/llm-gateway.sh stop` 后进程退出且端口释放；重新 `start` 后已签发 key、overlay（hidden/blocked/alias）与供应商开关保持不变。
- 真实只读冒烟（凭据就绪才跑，未就绪自动跳过）：`pnpm run smoke:llm-gateway -- --live`。
- 回滚：`scripts/llm-gateway.sh uninstall` 移除 LaunchAgent 并停止进程（不删 `~/.matter-llm-gateway/`）；从 OpenCode `plugins` 删掉 `oc-model-gateway` 项并重启即恢复原状。移除网关不改变 DSH 的 `llm-pi-ai`/`llm-agent-host` 配置，DSH 直连不受影响。

## 失败与恢复

- `/healthz` 正常但某个 provider `credential: "missing"` → 按第 2 步用 `apiKeyEnv`/Keychain/`credentials.json` 提供凭据并重启服务；未配置的 provider 调用返回 503 `not_configured`。
- `/healthz` 显示 `stale: true` 或 `lastError` → 查看 `matter-llm-gateway.error.log`；刷新失败保留上次目录快照（`zai`/`minimax`/`deepseek` 的 live 列表失败时回退内置静态目录并标 `stale`），修复上游或凭据后调用 `POST /admin/catalog/refresh` 或重启。
- `/admin/balance` 某家 `available:false` 且 `reason` 为 `auth`/`network`/`timeout`/`upstream-changed` → 按 `error` 与 `matter-llm-gateway.error.log` 检查该家凭据或上游可达性；`no_adapter` 表示该 provider 暂无余额适配器（如 `volcengine` 与三家私有路由）。结果会缓存 60 秒，修复后等待缓存过期再查。
- `/admin/usage` 的 `unpriced` 偏高 → 检查 `gateway.json` 的 `pricing.books` 是否覆盖对应 `provider`/`model`、调用是否上报了 token、`fx` 是否过期或缺失；这是缺价提示，不是错误。- 401 `invalid_key` → 检查环境变量中的 `vk-` key 是否已吊销或拼错；所有权不在时用 `/admin/keys` 重新签发。
- 403 `model_not_allowed` → 检查 key 的 `allow` 白名单或模型是否被 `/admin/models` 标为 `blocked`。
- 404 `unknown_model` / 409 `ambiguous_model` → 用 `<provider>/<model>` 命名空间形式；provider 被停用时同样按未知模型处理。
- `opencode models` 无 `matter-gateway/*` 而插件已加载 → `opencode debug config` 查看 Console 集成文档的 `provider.use` 策略；需把 `matter-gateway` 加入 Console 工作区 Providers 允许列表（或按插件 README 的 B/C 方式）后重启，补 provider 壳或用户级 `policies` allow 不能覆盖 Console 策略。
- 端口占用 → `lsof -nP -iTCP:4320 -sTCP:LISTEN` 找到占用进程，或改 `gateway.json` 的 `port` 与脚本的 `MATTER_GATEWAY_PORT`。
- 回滚 → `scripts/llm-gateway.sh uninstall`，并从 OpenCode `plugins` 移除 `oc-model-gateway` 后重启 OpenCode；网关数据目录可保留或手工删除，DSH 直连配置不受影响。

## 二期：让 DSH 走网关（影子阶段）

本阶段只做只读影子对比与切换方案，不改 `~/.dsh/profiles/*/cordis.patch.yml`、`~/.dsh/llm-*.json`、DSH 进程或任何 DSH 设置；真正切换要老板明确点头后由后续任务执行，下文标「切换任务」的步骤在本阶段未执行、未验证。

### 影子对比（只读）

`scripts/llm-gateway-dsh-shadow.ts`（`pnpm run shadow:llm-gateway-dsh`）读取网关 `GET /v1/models` 与 DSH profile 的 `llm-pi-ai.providers.<provider>.models`，只读 YAML，不解析整个 Cordis 语义。虚拟 key 来自 `MATTER_GATEWAY_KEY` 或 `--key-from <文件>`（纯文本，或 `gateway-keys.json` 自动取第一条未吊销 key），只放进 `Authorization` 头，不打印、不写文件；默认 dry-run 只打印摘要，摘要不含任何 key/secret，`--json` 输出完整报告。

1. 确认网关健康（期望 `"ok":true`）：`scripts/llm-gateway.sh health`。
2. 对 profile 运行影子对比（已实测）：

   ```sh
   pnpm run shadow:llm-gateway-dsh -- --profile desktop --key-from "$HOME/.matter-llm-gateway/gateway-keys.json"
   pnpm run shadow:llm-gateway-dsh -- --profile web --key-from "$HOME/.matter-llm-gateway/gateway-keys.json"
   pnpm run shadow:llm-gateway-dsh -- --profile staging --key-from "$HOME/.matter-llm-gateway/gateway-keys.json"
   ```

   也可用 `MATTER_GATEWAY_KEY=... pnpm run shadow:llm-gateway-dsh -- --profile desktop` 或 `--patch <cordis.patch.yml>`。需要机器可读完整列表时用 `pnpm exec tsx scripts/llm-gateway-dsh-shadow.ts --profile desktop --key-from "$HOME/.matter-llm-gateway/gateway-keys.json" --json`；直接重定向 `pnpm run` 的 stdout 会混入 pnpm 脚本横幅，不是纯 JSON。

3. 核对摘要：映射表（DSH `llm-pi-ai.providers` → 网关同名 provider）、每家 `网关有/DSH 无`（切换后可新增）、`DSH 有/网关无`（切换后会丢）、同名 `contextWindow`/`maxTokens`/`input`/`reasoningEfforts` 差异与总计。报告只反映所用虚拟 key 的 `allow` 白名单内且 `/v1/models` 可见的模型（已排除 provider 停用、`hidden`、`blocked`、`gone`）；换 key 或网关目录刷新后数字会变化，切换前要重新跑。

本机实测快照（2026-12-24，网关 258 模型 / 9 家；经未吊销的 `allow: ["*"]` key 读取）：

| profile | DSH llm-pi-ai 模型 | 共有 | 网关有/DSH 无（可新增） | DSH 有/网关无（会丢） | 同名不同 limit/能力 |
|---|---:|---:|---:|---:|---:|
| desktop | 30（4 家） | 29 | 229 | 1 | 16 |
| web | 32（4 家） | 31 | 227 | 1 | 18 |
| staging | 29（4 家） | 28 | 230 | 1 | 15 |
| acp | 28（4 家） | 27 | 231 | 1 | 15 |

desktop 分 provider：commandcode DSH 10 / 网关 104 / 共有 10 / 网关有DSH无 94 / DSH有网关无 0 / 同名差异 0；minimax 3 / 4 / 3 / 1 / 0 / 0；opencode-go 15 / 34 / 14 / 20 / 1 / 14；zai 2 / 3 / 2 / 1 / 0 / 2。网关独有 provider（DSH `llm-pi-ai` 无，切换后可新增）：deepseek（4）、qoder-agent（16）、trae-agent（25）、volcengine（20）、workbuddy-agent（48）；DSH 独有 provider：无。新增示例：`opencode-go/beam-contributor`、`commandcode/amazon/ergo-1.0`、`minimax/MiniMax-M3`、`zai/glm-5.3`、`deepseek/deepseek-chat`、`qoder-agent/dfmodel`、`trae-agent/deepseek-v4.1-flash-1214`、`volcengine/ark-code-latest`、`workbuddy-agent/balanced-model`；会丢示例：`opencode-go/subq-savant-1.4-free`（三个 profile 均只有这 1 个）。同名差异主要是 `opencode-go` 模型在 DSH 里未显式声明 `contextWindow`/`maxTokens`（走 route 默认 `defaultContextWindow: 1000000`、`defaultMaxTokens: 128000`），网关给出逐模型值（如 `opencode-go/deepseek-v4.1-flash` `contextWindow=1000000`、`maxTokens=384000`）；以及 `zai/glm-5.3-flash`、`zai/glm-5.4` 的 `reasoningEfforts` 网关多 `medium: medium`。web 的 opencode-go 为 17 模型（比 desktop 多 2、比 staging 多 3），逐项以实时报告为准。

### 模型 id 兼容性（只读源码结论）

结论：`matter-gateway` 路由下直接使用网关 `/v1/models` 的 `<provider>/<model>` 作为 DSH `llm-pi-ai.providers.matter-gateway.models[].id` 合法，包括模型本身带 `/` 的两段形式（如 `commandcode/deepseek/deepseek-v4.1-flash`；DSH 配置里 `provider` 是 `matter-gateway`、`model` 是 `commandcode/deepseek/deepseek-v4.1-flash`，显示层组合为 `matter-gateway/commandcode/deepseek/deepseek-v4.1-flash`）。

- DSH 0.4.0-alpha.1 `@deepseek-ai/dsh-llm-pi-ai` 的 `src/config.ts` 模型 schema 为 `id: z.string().required()`，无正则或斜杠限制；`src/catalog.ts` 只拒绝空 id 与重复 id，模型 id 原样写入 `Model.id` 并交给 pi-ai 请求体（`PiAiModelProfile.id` 的契约即 "Model id sent to the provider and accepted by GenerateOptions.model"）。
- DSH 的 `agent-default-model` 与 `subagent-model-selection-settings` 以 `{provider, model}` 两个字段存取，内部路由键用 `provider\0model`，不把 `model` 按 `/` 拆分；现有 profile 的 `commandcode` 已有 `deepseek/deepseek-v4.1-flash` 在跑。
- 网关 `resolveModel()` 按第一个 `/` 切出 provider，其余整串作为上游 model（`commandcode` + `deepseek/deepseek-v4.1-flash`），与上述两段 slash 兼容。
- 因此不需要改成 `gw-<provider>-<model>`；若后续 UI/会话存储真的对多段 slash 出问题，再在网关侧加 alias/overlay 或只改展示名，不能只改 DSH 侧 id（会让网关 404）。本结论基于只读源码，切换任务仍要用一次真实请求验收。

### 目标形态（切换任务执行，本阶段未改）

- `llm-pi-ai.providers` 只保留 1 个 `matter-gateway` provider，模型列表由投影器从网关 `/v1/models` 生成（示例中只列代表性条目）：

  ```yaml
  - id: llm-pi-ai
    name: "@deepseek-ai/dsh-llm-pi-ai"
    config:
      providers:
        matter-gateway:
          displayName: Matter Gateway
          api: openai-completions
          baseURL: http://127.0.0.1:4320/v1
          apiKeyEnv: MATTER_GATEWAY_KEY
          defaultContextWindow: 1000000
          defaultMaxTokens: 128000
          defaultInput: [text]
          models:
            - id: qoder-agent/dfmodel
              name: Qoder/dfmodel
              contextWindow: 1000000
              input: [text, image]
            - id: opencode-go/deepseek-v4.1-flash
              name: OpenCode Go/DeepSeek V4.1 Flash
              contextWindow: 1000000
              maxTokens: 384000
              input: [text]
            - id: commandcode/deepseek/deepseek-v4.1-flash
              name: Command Code/DeepSeek V4.1 Flash
              contextWindow: 1000000
              input: [text, image]
  ```

- `llm-agent-host`：改 `mode: shadow`（观察但不注册私有适配器，`qoder-agent`/`trae-agent`/`workbuddy-agent` 不再直连）或整行 `disabled: true`；推荐先 `mode: shadow`，但无论哪种，`AgentCatalogSource` 都不再收录私有路由，目录改由网关提供。
- `llm-controller-host`：停用或改造，必须使其不再调用 `writeOfficialModels` 写 `llm-pi-ai.providers`；否则启动、刷新目录和设置变更都会把网关 provider 覆盖回 4 家真实上游并可能用 `llm-provider-profile.json` 恢复旧 profile。接受停用后设置页「账户与用量」暂时不可用，后续由投影器/网关 `/admin/overview`、`/admin/usage` 补。
- `agent-default-model`：以切换时 profile 当前值为准（2026-12-24 实测 desktop/web 为 `provider: trae-agent, model: deepseek-v4.1-flash-1214`，staging 为 `provider: commandcode, model: deepseek/deepseek-v4.1-flash, reasoningEffort: high`；早期审计里的 `qoder-agent/dfmodel` 已不是当前值），改为 `provider: matter-gateway` + 对应网关 id（如 `trae-agent/deepseek-v4.1-flash-1214`、`commandcode/deepseek/deepseek-v4.1-flash` 或 `qoder-agent/dfmodel`），保留原 `reasoningEffort`。
- `subagent-model-selection-settings`：当前 `allowedModels: [{provider: deepseek-account, model: deepseek-flash}]`；若改网关则换成 `provider: matter-gateway` + 网关 id（当前网关 DeepSeek 为 `deepseek/deepseek-chat`、`deepseek/deepseek-reasoner`、`deepseek/deepseek-v4-flash`、`deepseek/deepseek-v4-pro`，没有 `deepseek-flash`，需先拍板对应哪一个）；若老板决定 `deepseek-account` 保留直连，则这条是明确保留的例外，必须记录，不能静默遗留。
- `deepseek-account` 官方路由：不在 `llm-pi-ai.providers`，凭据是 `.credentials.yaml` 的 `deepseek-account-platform/*`；单独决策：保留直连（DSH 仍可直连官方 DeepSeek，验收时算显式例外，网关不含该账号凭据）或迁移网关（停用官方路由，改走网关 `deepseek/*`，需确认模型映射）。本阶段只列决策，不实施。
- 凭据：`cordis.patch.yml` 只出现 `apiKeyEnv: MATTER_GATEWAY_KEY`，虚拟 key 通过 DSH credentials 的 `refs.MATTER_GATEWAY_KEY`（`~/.dsh/.credentials.yaml`，0600）或启动环境/`~/.dsh/.env` 提供，不写配置明文；旧四家的 `apiKeyEnv`（`OPENCODE_GO_API_KEY`、`COMMAND_CODE_API_KEY`、`ZAI_CODING_CN_API_KEY`、`MINIMAX_TOKEN_PLAN_CN_API_KEY`）从 `llm-pi-ai` 移除，`.credentials.yaml` 原值可留到验收后再清理。切换用单独签发 `agent: "dsh"` 的虚拟 key，这样网关 JSONL 能按 agent 识别 DSH。

### 模型目录投影器最小设计（只设计，不实现）

- 权威源：网关 `GET /v1/models`（用 `agent: "dsh"` 的专用虚拟 key 读取，反映该 key 白名单与可见性：排除停用 provider、`hidden`、`blocked`、`gone`）。
- 生成者：优先做成 DSH 内插件或改造 `llm-controller-host` 为唯一投影写者，通过 DSH `settings` 服务写 `llm-pi-ai.providers.matter-gateway.models` 并 `emit("llm/adapters-updated")` 触发选择器/适配器重载；外部脚本只在 DSH profile 进程停止时改 `cordis.patch.yml`（先备份，改完重启 DSH），避免与运行中的 DSH/settings 抢写。
- 字段映射：`id = gateway.id`；`name = name ?? display_name ?? id`；`contextWindow = contextWindow ?? context_window`；`maxTokens = maxTokens ?? max_tokens`；`input = input`；`reasoningEfforts = reasoningEfforts ?? reasoning_efforts`（`off: null` 保留）。省略空值，按 id 稳定排序，写前与当前 `models` 做 hash/深比较，无变化不写也不触发 reload。注意 DSH 模型级 `maxTokens` 同时会成为该模型的请求默认输出上限（`dsh-llm-pi-ai` 契约）；若不想改变现有请求行为，可只由 route 的 `defaultMaxTokens`/`defaultContextWindow` 兜底，是否投影逐模型 `maxTokens` 需拍板。
- 刷新频率：网关目录默认 15 分钟刷新；投影器默认 5 分钟轮询，加 hash 变化才写。首次切换与模型增删后手动触发一次确认。失败时保留上一次成功清单并告警，不写空列表。
- `hidden`/`blocked`：以 `/v1/models` 为唯一可见口径，两者都不进 DSH `models`（选择器不可见）；`hidden` 在网关仍可按裸 id 路由但不被投影；`blocked` 在网关返回 403 `model_not_allowed`，手工写进 DSH 也会被拒。
- 重载：宿主内写 settings 后 `emit("llm/adapters-updated")`；若外部改 `cordis.patch.yml`，composition patch 不热读，必须重启对应 DSH profile 进程。投影器是 `matter-gateway.models` 唯一写者，`writeOfficialModels` 必须已停用/改造。

### 回滚

- 切换前备份（切换任务执行，当前未执行）：每个要切的 profile 复制 `cordis.patch.yml` 到同目录 `cordis.patch.yml.bak-gateway-<YYYYMMDD-HHMMSS>`（保留 0600/原权限），复制 `~/.dsh/llm-provider-profile.json` 到 `llm-provider-profile.json.bak-gateway-<YYYYMMDD-HHMMSS>`（不存在则记录；可选同时快照 `llm-catalog.json`/`llm-accounting.json`/`llm-ledger.json` 供取证）。不备份 `.credentials.yaml`，不把任何 key 复制进仓库。
- 回滚步骤：先停止该 profile 的 DSH 进程/桌面 App（避免运行中的 settings 再写），用备份覆盖 `cordis.patch.yml` 与 `llm-provider-profile.json`，重启 DSH，确认模型选择器恢复原 4 家与私有 agent 路由，并跑一次直连对话；网关可继续给 OpenCode 使用。若切换后 DSH 通过 settings 服务又写过配置，恢复前必须确保进程已停，恢复后检查文件没有再次被镜像回写。
- 网关停掉时 DSH 会怎样：DSH 的 `models` 是 `cordis.patch.yml` 静态配置，选择器仍会列出 `matter-gateway` 模型，但每次对话都连不到 `127.0.0.1:4320`（连接拒绝/超时，DSH 报请求失败），不会自动回退直连旧上游；网关 JSONL 不会产生记录。恢复网关用 `scripts/llm-gateway.sh start`；若网关长时间不可用，按上面回滚步骤恢复直连。若 `deepseek-account` 决定保留直连，它在网关停掉时仍可用，属于已知例外。

### 风险

- **双路径/双写**：`llm-agent-host` 仍 live 或旧 4 家仍留在 `llm-pi-ai.providers` 时，同一模型可直连也可走网关，用量重复或漏记；切换必须同时停用旧 4 家 + 私有直连。`deepseek-account` 官方路由是第二个口子，必须明确保留或迁移。
- **镜像回写覆盖**：`llm-controller/host.ts` 在启动、手动刷新、设置变更时写 `llm-pi-ai.providers`；不先停用/改造就会把 `matter-gateway` 改回真实上游，或全关时从 `llm-provider-profile.json` 恢复旧 profile。
- **私有路由协议能力**：Qoder/Trae/WorkBuddy 经网关 `openai-completions` 后，思考档位、工具调用、图片、usage 字段都要经网关转换；Trae 的 SOLO task 渲染、WorkBuddy 产品名改写（避免 11128）必须在网关侧保留；MiniMax 一期转换尚未把 `reasoning_effort` 映射到 Anthropic thinking 预算；`zai` 网关比 DSH 多 `medium` 档，投影后选择器会多出档位，需实测上游是否接受。
- **目录分叉**：没有投影器时 DSH 静态 `models` 与网关 `/v1/models` 会漂移（看不见却能调、看得见却 403/404）；投影需处理 key 白名单、隐藏/阻断、模型增删与写冲突。
- **密钥暴露**：虚拟 key 只在 DSH credentials/env 里，不能写进 `cordis.patch.yml`/文档/日志；网关日志只记 `kid`/`agent`，错误信息不得回显 key；影子脚本只从 env/`--key-from` 读入 `Authorization` 头。旧厂商真钥集中在网关侧，DSH 侧不再配置。
- **回滚/可用性**：网关是本地单进程，挂掉即 DSH 模型请求全部失败（无自动回退）；备份必须覆盖 `cordis.patch.yml` 与 `llm-provider-profile.json`，切换前做一次恢复演练。

### 验收标准（切换任务）

1. DSH 模型选择器出现 `Matter Gateway`（`matter-gateway`）分组与按投影器生成的网关模型（如 `opencode-go/deepseek-v4.1-flash`、`commandcode/deepseek/deepseek-v4.1-flash`、`qoder-agent/dfmodel`），旧 4 家直连与私有直连分组消失（保留 `deepseek-account` 时按拍板记录例外）。
2. 通过 DSH 发一次真实对话（建议选一个标准供应商模型，再用一个私有路由模型覆盖工具/思考/图片中的至少一项）成功返回；流式正常。
3. 网关当日 `gateway-usage-YYYY-MM-DD.jsonl` 出现对应记录：`agent: "dsh"`（来自专用 key）、`provider`/`model` 正确、`code: "ok"`、`status: 200`、token 数非零；`/admin/usage?days=1` 的 `byAgent` 有 `dsh`。
4. DSH 不再直连上游：`cordis.patch.yml` 的 `llm-pi-ai.providers` 只有 `matter-gateway`，`llm-agent-host` 为 shadow/disabled，`writeOfficialModels` 不会运行；发请求期间只有到 `127.0.0.1:4320` 的出站流量，旧厂商直连无新用量。
5. 回滚演练：用切换前备份恢复并重启后，原 4 家/私有路由重新出现且直连对话成功。

### 切换任务要做的事与待拍板

- 待办：① 签发/选定 `agent: "dsh"` 的虚拟 key（`allow` 明确范围），把 `MATTER_GATEWAY_KEY` 放进 DSH credentials/env；② 停止目标 profile 进程，备份 `cordis.patch.yml` 与 `llm-provider-profile.json`；③ 把 `llm-pi-ai.providers` 改为仅 `matter-gateway` 并用投影器生成初始 models；④ `llm-agent-host` 改 `mode: shadow` 或 `disabled: true`；⑤ `llm-controller-host` 停用/改造，去掉 `writeOfficialModels`；⑥ 改 `agent-default-model` 与 `subagent-model-selection-settings`；⑦ 实现并接入目录投影器（重载、hidden/blocked、失败保留旧清单）；⑧ 回归标准与私有路由的思考/工具/图片/usage 能力；⑨ 先 staging 或 web 试点，再按老板窗口切 desktop；⑩ 验收与回滚演练、更新文档/Agent Note。
- 待拍板：① `deepseek-account` 官方路由保留直连还是迁移网关；若改 `subagent-model-selection-settings`，`deepseek-flash` 对应网关哪个 DeepSeek 模型；② 各 profile 的 `agent-default-model` 选哪个网关模型（当前 desktop/web 与 staging 默认不同，见上）；③ 是否允许投影器写模型级 `maxTokens`（会改变 DSH 请求默认输出上限）还是只设 route 默认值；④ 投影器做成 DSH 插件还是外部脚本（后者需停 DSH 写 patch 并重启）、刷新周期多长；⑤ 停用 `llm-controller-host` 后「账户与用量」暂时不可用是否接受，还是同任务改造为读网关 `/admin/overview`/`/admin/usage`；⑥ 切换顺序与重启 DSH 的窗口（本任务按要求未重启任何 DSH 进程）；⑦ 私有路由哪些协议能力必须验收通过，以及是否保留旧 `.credentials.yaml` 厂商凭据直到回滚窗口结束。

## 延伸

- 设计决策与拍板：[统一模型网关一期 Agent Note](../../.agents/notes/implemented/feature/2026-12-24-unified-model-gateway-phase1.md)。
- 包契约：[`@matter/llm-gateway`](../../packages/llm/llm-gateway/README.md)；OpenCode 插件：[`@matter/oc-model-gateway`](../../plugins/oc-model-gateway/README.md)。
