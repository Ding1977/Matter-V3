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

   启动 OpenCode 前导出 `MATTER_GATEWAY_KEY`（例如 `launchctl setenv MATTER_GATEWAY_KEY 'vk-…'` 后重启 OpenCode）。不需要预先声明 `providers.matter-gateway` 壳，插件会动态注册。使用 OpenCode Console 时，还需把 `matter-gateway` 加入工作区 Providers 策略的 provider 允许列表：Console 界面的 provider 选择器只有 333 家内置供应商、搜不到本地自定义 provider，实际做法是浏览器登录 Console 后在页面上下文 `PUT /console/api/policies/rules`（payload `{audience:{mode:"everyone"},rule:{id:"rule_…",kind:"provider-access",restriction:"only",workspace:true,providers:[…,"matter-gateway"]}}`；CLI 设备码 OAuth token 调会 403）；改完要 `opencode service restart` 才会重拉 Console 配置，且服务进程需要带上 `apiKeyEnv` 指向的环境变量。建议给 OpenCode 单独签一把 `agent: "opencode"` 的虚拟 key（`POST /admin/keys`），用 `MATTER_GATEWAY_KEY_OPENCODE` 并在插件选项里把 `apiKeyEnv` 指过去，这样网关 JSONL 里 `agent=opencode` 的用量不会和 DSH 的 `agent=dsh` 混在一起；本机把该 key 存 Keychain `matter-gateway-opencode`，由 `com.dylan.matter-token-env` 的 launchd 任务开机 `launchctl setenv`。

6. 检查用量日志与管理接口：

   ```sh
   curl -sS 'http://127.0.0.1:4320/admin/usage?days=7'
   curl -sS 'http://127.0.0.1:4320/admin/overview?days=7'
   curl -sS http://127.0.0.1:4320/admin/balance
   curl -sS http://127.0.0.1:4320/admin/providers
   ```

   用量文件位于 `~/.matter-llm-gateway/gateway-usage-YYYY-MM-DD.jsonl`（30 天保留），只记 `kid/agent/provider/model/stream/status/code/detail/ms/firstByteMs/inTok/outTok`，有匹配价目的调用另有 `cost: { currency, amountMicros }`（micros 为 1/1,000,000 币种单位）；不含 key、Authorization 或消息内容。`/admin/usage` 的 `totals` 与 `byProvider`/`byModel`/`byAgent` 带 `costCny`/`costUsd`（micros）与 `unpriced`（无有效 cost 的行数）；`/admin/overview` 另带 `cost` 与 `balance`。

   `/admin/balance` 返回 `{checkedAt, providers:[…]}`：`deepseek`、`opencode-go`、`commandcode`、`zai`、`minimax`、`openrouter` 走 `@matter/llm-balance` 适配器（环境变量/`credentials.json`/Keychain/本地登录态取钥，不打印；`openrouter` 读 `/api/v1/credits` 的 `total_credits`/`total_usage` 给出 USD 的总额/已用/剩余），其余 provider（三家私有路由）标 `available:false` 与 `reason:"no_adapter"`；单家失败/超时不阻塞其它家，整份结果缓存 60 秒，不写 JSONL。

## 验证

- `lsof -nP -iTCP:4320 -sTCP:LISTEN` 只显示单个 `node` 进程监听 `127.0.0.1:4320`（不监听通配地址）。
- `scripts/llm-gateway.sh health` 返回 `"ok":true`，`keys.active` 随签发/吊销变化；`/healthz` 不含任何密钥。
- `kill -9` 网关进程后 launchd 自动拉起；`scripts/llm-gateway.sh stop` 后进程退出且端口释放；重新 `start` 后已签发 key、overlay（hidden/blocked/alias）与供应商开关保持不变。
- 真实只读冒烟（凭据就绪才跑，未就绪自动跳过）：`pnpm run smoke:llm-gateway -- --live`。
- 回滚：`scripts/llm-gateway.sh uninstall` 移除 LaunchAgent 并停止进程（不删 `~/.matter-llm-gateway/`）；从 OpenCode `plugins` 删掉 `oc-model-gateway` 项并重启即恢复原状。移除网关不改变 DSH 的 `llm-pi-ai`/`llm-agent-host` 配置；`desktop`/`web` 已切到网关，停掉网关后需按「二期」回滚恢复直连，`staging`/`acp` 的直连不受影响。

## 失败与恢复

- `/healthz` 正常但某个 provider `credential: "missing"` → 按第 2 步用 `apiKeyEnv`/Keychain/`credentials.json` 提供凭据并重启服务；未配置的 provider 调用返回 503 `not_configured`。
- `/healthz` 显示 `stale: true` 或 `lastError` → 查看 `matter-llm-gateway.error.log`；刷新失败保留上次目录快照（`zai`/`minimax`/`deepseek` 的 live 列表失败时回退内置静态目录并标 `stale`），修复上游或凭据后调用 `POST /admin/catalog/refresh` 或重启。
- `/admin/balance` 某家 `available:false` 且 `reason` 为 `auth`/`network`/`timeout`/`upstream-changed` → 按 `error` 与 `matter-llm-gateway.error.log` 检查该家凭据或上游可达性；`no_adapter` 表示该 provider 暂无余额适配器（如三家私有路由）。结果会缓存 60 秒，修复后等待缓存过期再查。
- `/admin/usage` 的 `unpriced` 偏高 → 检查 `gateway.json` 的 `pricing.books` 是否覆盖对应 `provider`/`model`、调用是否上报了 token、`fx` 是否过期或缺失；这是缺价提示，不是错误。- 401 `invalid_key` → 检查环境变量中的 `vk-` key 是否已吊销或拼错；所有权不在时用 `/admin/keys` 重新签发。
- 403 `model_not_allowed` → 检查 key 的 `allow` 白名单或模型是否被 `/admin/models` 标为 `blocked`。
- 404 `unknown_model` / 409 `ambiguous_model` → 用 `<provider>/<model>` 命名空间形式；provider 被停用时同样按未知模型处理。
- `opencode models` 无 `matter-gateway/*` 而插件已加载 → `opencode debug config` 查看 Console 集成文档的 `provider.use` 策略；需把 `matter-gateway` 加入 Console 工作区 Providers 允许列表（或按插件 README 的 B/C 方式）后重启，补 provider 壳或用户级 `policies` allow 不能覆盖 Console 策略。
- 端口占用 → `lsof -nP -iTCP:4320 -sTCP:LISTEN` 找到占用进程，或改 `gateway.json` 的 `port` 与脚本的 `MATTER_GATEWAY_PORT`。
- 回滚 → `scripts/llm-gateway.sh uninstall`，并从 OpenCode `plugins` 移除 `oc-model-gateway` 后重启 OpenCode；网关数据目录可保留或手工删除。DSH 的 `desktop`/`web` 的 `llm-pi-ai` 仍指向网关，需按「二期」回滚恢复直连；`staging`/`acp` 不受影响。

## 二期：DSH 走网关（desktop + web）

`desktop` 与 `web` 两个 profile 的 `llm-pi-ai` 已切到网关；`staging` 与 `acp` 保持直连。

### 当前配置形态

- `desktop` 与 `web` 的 `cordis.patch.yml` 当前内容相同（`oc-dsh-web` 的桌面→Web 同步会把桌面配置写入 Web）；`llm-pi-ai.providers` 只保留两个路由：
  - `matter-gateway`：`displayName: Matter Gateway`、`api: openai-completions`、`baseURL: http://127.0.0.1:4320/v1`、`apiKeyEnv: MATTER_GATEWAY_KEY`；`models` 为投影器从网关 `/v1/models` 写入的 258 个模型（id 为网关命名空间 id，如 `trae-agent/deepseek-v4.1-flash-1214`、`commandcode/deepseek/deepseek-v4.1-flash`、`zai/glm-5.3`；`name` 取网关 `name`/`display_name`，`contextWindow`/`maxTokens`/`input`/`reasoningEfforts` 取网关值）；`defaultContextWindow: 1000000`、`defaultMaxTokens: 128000`、`defaultInput: [text]`。
  - `trae-agent`：最小 provider，只含 1 个模型 `deepseek-v4.1-flash-1214`（裸 id，`name` 取网关 `trae-agent/deepseek-v4.1-flash-1214` 的名称），`baseURL` 同样指向 `http://127.0.0.1:4320/v1`、`apiKeyEnv: MATTER_GATEWAY_KEY`。原因是 `agent-default-model` 保持 `provider: trae-agent, model: deepseek-v4.1-flash-1214` 未改；网关接受这个裸 id 并唯一路由到 `trae-agent`。
- `llm-agent-host` 与 `llm-controller-host` 均以 `- id: ...` + `disabled: true` 停用；前者避免 `qoder-agent`/`trae-agent`/`workbuddy-agent` 双路径，后者不再调用 `writeOfficialModels` 覆盖 `llm-pi-ai.providers`。设置页的「模型」用官方 `ui-settings-models`（`@deepseek-ai/dsh-client-ui-settings-models`），三个 profile 的 `cordis.patch.yml` 都不再挂 `@matter/ui-llm` 的 `ui-settings-models-dsh`。
- `agent-default-model` 与 `subagent-model-selection-settings` 未改；`subagent-model-selection-settings` 仍指向 `deepseek-account / deepseek-flash`，`deepseek-account` 保持直连、不进入 `llm-pi-ai.providers`。
- 停用 `llm-controller-host` 的代价：`llm-catalog.json`/`llm-provider-profile.json` 不再由它刷新，官方设置页的「模型」只读写 DSH 自己的 `llm-pi-ai` 设置与凭据（供应商、API 密钥、模型列表），不显示 Matter llm 域的价格、账目与余额；用量、余额与费用统一看 DSH 侧栏/面板的「模型网关」页（`@matter/ui-gateway`，读网关 `/admin/usage`、`/admin/overview`、`/admin/balance`）。官方页保存 `llm-pi-ai` 后，下一次运行投影器会重写两处标记块（`matter-gateway.models` 与 `trae-agent` 默认模型）。
- `MATTER_GATEWAY_KEY` 使用单独签发的 `agent: "dsh"` 虚拟 key（`label: dsh-gateway`，`allow: ["*"]`），只写进 `~/.dsh/.credentials.yaml` 的 `refs.MATTER_GATEWAY_KEY`（0600，DSH credentials 服务解析并监听）并执行 `launchctl setenv MATTER_GATEWAY_KEY <key>`（desktop 与 web 进程继承）；`cordis.patch.yml` 只写 `apiKeyEnv: MATTER_GATEWAY_KEY`，不写 key。旧四家的 `apiKeyEnv` 与 `.credentials.yaml` 原值保留，不写进 `cordis.patch.yml`。

### 目录投影器

`scripts/llm-gateway-dsh-project.ts`（`pnpm run project:llm-gateway-dsh`）从网关 `GET /v1/models` 读取当前可见模型（用 key 的 `allow` 白名单；排除停用、隐藏、阻断模型），只改写 `llm-pi-ai.providers` 中两处标记块：

- `# >>> matter-gateway models (generated) >>>` … `# <<< matter-gateway models (generated) <<<`：`matter-gateway.models` 完整列表。
- `# >>> matter-gateway trae-agent default model (generated) >>>` … `# <<< matter-gateway trae-agent default model (generated) <<<`：`trae-agent` 的唯一默认模型（`id` 为裸 `deepseek-v4.1-flash-1214`）。

标记块外的字节不变；字段映射：`id` 原样（`trae-agent` 用裸 id）、`name` 取 `name ?? display_name ?? id`、`contextWindow`/`maxTokens`/`input`/`reasoningEfforts` 取网关值；`input` 只保留 DSH 0.4 支持的 `text`/`image`（网关的 `file` 被过滤），模型按 id 排序。`--check` 只读，不一致退出 1，错误退出 2；写模式先在同目录生成 `cordis.patch.yml.bak-gateway-<YYYYMMDD-HHMMSS>`（保持 0600），内容相同时不写也不备份；key 来自 `MATTER_GATEWAY_KEY` 或 `--key-from`（纯文本、`gateway-keys.json` 优先 `agent: "dsh"` 的未吊销 key，或 `.credentials.yaml` 的 `refs.MATTER_GATEWAY_KEY`），不打印。

```sh
pnpm run project:llm-gateway-dsh -- --profile desktop --key-from "$HOME/.dsh/.credentials.yaml"
pnpm run project:llm-gateway-dsh -- --profile web --key-from "$HOME/.dsh/.credentials.yaml"
pnpm run project:llm-gateway-dsh -- --profile desktop --key-from "$HOME/.dsh/.credentials.yaml" --check
pnpm run project:llm-gateway-dsh -- --profile web --key-from "$HOME/.dsh/.credentials.yaml" --check
```

投影器是外部脚本，不写 DSH 插件；composition patch 不热读，改完 `cordis.patch.yml` 要重启对应 DSH profile。`--dump-config` 只输出配置、不校验；变更后应实际启动 `dsh --profile web --no-open --port 0`（或 `dsh web`），确认没有 `llm-pi-ai` 的 `ValidationError`。挂 launchd/定时任务时，写模式应在停止 DSH 或确认无 `settings` 写入冲突时执行；`--check` 可直接用于巡检与告警（退出码 1 表示已过期）。

### 复核与验证

```sh
MATTER_GATEWAY_KEY="$(launchctl getenv MATTER_GATEWAY_KEY)" \
  pnpm run shadow:llm-gateway-dsh -- --profile desktop --json
MATTER_GATEWAY_KEY="$(launchctl getenv MATTER_GATEWAY_KEY)" \
  pnpm run shadow:llm-gateway-dsh -- --profile web --json
```

`shadow` 会把 `matter-gateway` 的模型 id 按首个 `/` 拆回网关 provider 并合并 `trae-agent` 的裸模型，切换后 desktop/web 的 `totals` 是 `dshModels: 258`、`gatewayModels: 258`、`commonModels: 258`、`dshOnlyModels: 0`、`gatewayOnlyModels: 0`、`modelsWithDifferences: 0`。真实请求验证用最小 Web 会话（`dsh web` 的 `POST /api/session/create` + `POST /api/session/prompt`，不向已有会话发消息）完成后，`gateway-usage-YYYY-MM-DD.jsonl` 新增 `agent: "dsh"`、`provider: "trae-agent"`、`model: "deepseek-v4.1-flash-1214"`、`stream: true`、`status: 200`、`code: "ok"` 的行；本机桌面 app 重启后仍是运行中的进程，`matter.sqlite` 只由 matter-server 打开，`~/.dsh/llm-provider-profile.json` 与 `llm-catalog.json` 未被回写。

### 回滚二期切换

切换前的备份在 `~/.dsh/profiles/{desktop,web}/cordis.patch.yml.bak-gateway-20261224-072248` 与 `~/.dsh/llm-provider-profile.json.bak-gateway-20261224-072248`；之后投影器写入前的 `*.bak-gateway-<ts>` 是中间态，不要用来回滚。先停止桌面 app 与 `dsh web` 进程，然后：

```sh
cp -p ~/.dsh/profiles/desktop/cordis.patch.yml.bak-gateway-20261224-072248 ~/.dsh/profiles/desktop/cordis.patch.yml
cp -p ~/.dsh/profiles/web/cordis.patch.yml.bak-gateway-20261224-072248 ~/.dsh/profiles/web/cordis.patch.yml
cp -p ~/.dsh/llm-provider-profile.json.bak-gateway-20261224-072248 ~/.dsh/llm-provider-profile.json
open -a "DeepSeek Harness"
```

恢复后重新打开 `dsh web`（`oc-dsh-web` 会同步 desktop 的旧配置到 web），确认旧四家与 `llm-agent-host` 路由重新出现在模型选择器中，并跑一次直连对话。`MATTER_GATEWAY_KEY` 与 `refs.MATTER_GATEWAY_KEY` 可以保留（不影响旧直连）；`deepseek-account` 的直连记录未动。网关停掉时 DSH 仍会显示 `matter-gateway` 模型但请求会失败，不会自动回退直连；恢复网关用 `scripts/llm-gateway.sh start`，或按上面回滚。

## 管理面板（@matter/ui-gateway）

DSH 面板/侧栏的「模型网关」页由 `@matter/ui-gateway` 提供：Client 半边注册中央面板 `matter-gateway` 与 `sidebar.panellist` 入口（order 20），页面含「概览 / 供应商」「模型目录」「虚拟 Key」「用量与费用」四个标签；Host 半边在 DSH webserver 上注册同源 `/matter/gateway/*`（`auth: "required"`）管理代理，服务端转发到 `http://127.0.0.1:4320/admin/*`。浏览器不直连 4320，也不持有网关管理员密钥；代理白名单只含 overview/usage/balance/providers/models/keys/catalog refresh，不暴露 `/v1/*`，不转发浏览器 `Origin`/`Cookie`/`Authorization`，配置了 `MATTER_GATEWAY_ADMIN_KEY` 时在服务端追加 `Authorization: Bearer`，并对回传错误里的密钥与 `vk-*` 脱敏。「模型目录」按供应商分组，每行只显示名称与弱化 ID，隐藏/阻断合并为一个无文字的 DSH `Switch` 胶囊开关并附说明（开启同时写 `hidden:true, blocked:true`，从 `/v1/models` 隐藏并返回 403 `model_not_allowed`；关闭同时写 `false`；有效隐藏状态为 `hidden || blocked`），悬停显示摘要，点击名称打开 DSH `Modal` 详情弹窗（一个隐藏开关与一句说明、别名保存与只读参数），分组头开关与行级语义一致（checked 为全部隐藏，逐个 `PATCH /models {hidden, blocked}`，不调用 `PATCH /providers`）。

### 接上 DSH profile

1. 构建并确认包存在：`pnpm --filter @matter/ui-gateway build` 与 `pnpm --filter @matter/ui-gateway typecheck`。
2. 在 `desktop`、`web` 两个 profile 的 `cordis.patch.yml` 末尾追加（不要改既有插件项）：

   ```yaml
   - insert:
       - id: ui-gateway
         name: "@matter/ui-gateway"
   ```

3. 建 profile symlink（与本机既有 `@matter/ui-*` 一样指向主仓库包目录）：

   ```sh
   ln -s /Users/dylan/projects/matter-v3/packages/client/ui-gateway ~/.dsh/profiles/desktop/node_modules/@matter/ui-gateway
   ln -s /Users/dylan/projects/matter-v3/packages/client/ui-gateway ~/.dsh/profiles/web/node_modules/@matter/ui-gateway
   ```

4. 改前备份两个 profile（带时间戳），改完重启 DSH / `dsh web`：

   ```sh
   cp -p ~/.dsh/profiles/desktop/cordis.patch.yml ~/.dsh/profiles/desktop/cordis.patch.yml.bak-gateway-panel-$(date +%Y%m%d-%H%M%S)
   cp -p ~/.dsh/profiles/web/cordis.patch.yml ~/.dsh/profiles/web/cordis.patch.yml.bak-gateway-panel-$(date +%Y%m%d-%H%M%S)
   ```

   若网关配置了管理员密钥，确认启动 DSH 的环境里有 `MATTER_GATEWAY_ADMIN_KEY`（`launchctl setenv MATTER_GATEWAY_ADMIN_KEY '…'`，只放环境变量，不写进 profile/仓库/日志）；也可在插件行 `config.adminKeyEnv` 指定别的变量名。网关未启动时面板显示「模型网关未启动或不可达」，DSH 自身仍可运行（Host 半边无 `webServer` 时只不注册，不报错）。

### 验收

- 重启后在 DSH 侧栏出现「模型网关」，打开能看到 9 家供应商、258 个模型、4 把虚拟 Key、今日用量与各家余额（数字随网关实时状态变化；以 `curl -s 'http://127.0.0.1:4320/admin/overview?days=1'` 对照）。
- 在「概览 / 供应商」把某家 enabled 关掉再打开，`~/.matter-llm-gateway/gateway-catalog.json` 的该家开关随操作变化；点「刷新全部目录」成功并刷新模型数。
- 在「虚拟 Key」签发一把新 Key（弹窗显示明文一次、关闭后不可见），列表多一条；再点吊销后该条状态变「已吊销」。
- 在「模型目录」搜索/筛选，用行内胶囊开关切换隐藏（确认同时写 hidden/blocked 与说明文案），悬停查看摘要，点击模型名称打开详情弹窗保存 alias 并查看上下文/最大输出/服务状态，用分组头开关全部隐藏/全部显示该供应商模型（开=全部隐藏）；在「用量与费用」切换今日/7 天/30 天/90 天，检查 totals、分桶表、按天柱状图与余额窗口。
- 重启 DSH 后入口与数据仍在。

### 回滚管理面板

停 DSH 后恢复两个 profile 备份（`cp -p <备份> ~/.dsh/profiles/<profile>/cordis.patch.yml`），删除 `~/.dsh/profiles/{desktop,web}/node_modules/@matter/ui-gateway` symlink，再重启 DSH；网关与 `~/.matter-llm-gateway/` 数据无需改动。Host 路由随插件卸载一起移除。

## 延伸

- 设计决策与拍板：[统一模型网关一期 Agent Note](../../.agents/notes/implemented/feature/2026-12-24-unified-model-gateway-phase1.md)、[DSH 走网关（二期）Agent Note](../../.agents/notes/implemented/feature/2026-12-24-dsh-on-gateway.md)、[模型网关管理面板 Agent Note](../../.agents/notes/implemented/feature/2026-12-24-model-gateway-panel.md)。
- 包契约：[`@matter/llm-gateway`](../../packages/llm/llm-gateway/README.md)；OpenCode 插件：[`@matter/oc-model-gateway`](../../plugins/oc-model-gateway/README.md)。
