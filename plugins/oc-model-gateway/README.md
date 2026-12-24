# @matter/oc-model-gateway

OpenCode 插件：启动时用虚拟 key 拉取本机统一模型网关（`@matter/llm-gateway`）的 `GET /v1/models`，在 OpenCode 中注册 `matter-gateway` provider 与全部可见模型，之后每 5 分钟刷新并在清单变化时调用 `ctx.provider.reload()`。虚拟 key 只从环境变量或插件 options 读入内存，不落盘、不写日志。

## 安装与配置

在 `~/.config/opencode/opencode.json` 的 `plugins` 中加入插件目录（`baseUrl` 与 `apiKeyEnv` 可选，缺省值如下）：

```jsonc
{
  "plugins": [
    {
      "package": "/Users/dylan/projects/matter-v3/plugins/oc-model-gateway",
      "options": {
        "baseUrl": "http://127.0.0.1:4320",
        "apiKeyEnv": "MATTER_GATEWAY_KEY",
        "providerId": "matter-gateway"
      }
    }
  ]
}
```

启动 OpenCode 前把签发的虚拟 key 放进 `apiKeyEnv` 指向的环境变量（例如 `launchctl setenv MATTER_GATEWAY_KEY 'vk-…'` 后重启 OpenCode）。不要把 key 写进 `opencode.json`、插件 Store 或日志；也不需要在配置里预先声明 `providers.matter-gateway`，插件会动态注册；若已存在同名 provider 壳，插件改为更新它。

使用 OpenCode Console 时，工作区 Providers 策略的 `provider.use` 允许列表必须包含 `matter-gateway`（只加这一条，不要改成 allow-all）；否则插件照常加载并拉取目录，但终态策略转换会移除 provider，模型列表不会出现它。回滚时把 `matter-gateway` 从该允许列表删掉并重启 OpenCode 即可。排障见下方「排障：provider 未出现在模型列表」。

## 选项

| 选项 | 缺省 | 说明 |
|---|---|---|
| `baseUrl` | `MATTER_GATEWAY_URL` 或 `http://127.0.0.1:4320` | 网关根地址，去掉尾部 `/` |
| `providerId` | `matter-gateway` | OpenCode provider id |
| `apiKeyEnv` | `MATTER_GATEWAY_KEY` | 存放虚拟 key 的环境变量名 |
| `apiKey` | 无 | 直接提供的虚拟 key（优先于环境变量；仅供测试，不建议写配置） |
| `refreshMs` | `300000` | 刷新间隔（毫秒；`0` 关闭定时器） |
| `timeoutMs` | `10000` | `/v1/models` 请求超时 |

## 行为

- 请求 `GET <baseUrl>/v1/models`，带 `Authorization: Bearer <key>` 与 `accept: application/json`；响应 `data` 中每个模型映射为 OpenCode `Model.Info`：`id`/`modelID` 为网关命名空间 id（如 `opencode-go/deepseek-v4.1-flash`），`name` 取 `display_name`/`name`/`id`，`limit.context`/`limit.output` 取 `context_window`/`max_tokens`（缺省 128000/8192），`capabilities` 为 `{tools:true, input: input ?? ["text"], output:["text"]}`，`cost: []`、`variants: []`、`status: "active"`、`enabled: true`。
- provider 注册为 `{id, name: "Matter Gateway", activation: "enabled", package: "@opencode/ai/providers/openai-compatible", settings: {baseURL: "<baseUrl>/v1", apiKey: "<key>"}}`；`settings.apiKey` 只在内存里。
- 网关 `kid` → `agent` 由虚拟 key 决定：给 OpenCode 单独签一把 `agent: "opencode"` 的 key，别与 DSH 共用（`dsh` 的 key 记出来的用量会算在 `agent=dsh` 头上）。本机做法：`launchctl setenv MATTER_GATEWAY_KEY_OPENCODE` 指向这把 key，插件 `apiKeyEnv` 改成 `MATTER_GATEWAY_KEY_OPENCODE`（key 存 Keychain `matter-gateway-opencode`，由 com.dylan.matter-token-env 那个 launchd 任务开机 `launchctl setenv`）。
- 刷新失败保留上次成功清单，告警只包含脱敏后的失败原因（不回显 key）；未配置 key 时告警一次并保持空清单；`baseUrl` 非法时告警并禁用插件。
- 清理时清除定时器并释放 provider transform。

## 排障：provider 未出现在模型列表

插件加载成功（日志有 `loading plugin`、`/api/plugin` 显示 `model-gateway` 状态 `active`，且 `model.updated` 事件出现）但 `opencode models` 没有 `matter-gateway/*` 时，先确认是否被 OpenCode 的 `provider.use` 策略拦截。常见来源是 OpenCode Console 集成下发的配置文档：`opencode debug config` 第一条 document（无 `path`）带有 `policies`，例如 `deny provider.use *` 加一组 `allow provider.use <id>`；若 `matter-gateway` 不在允许列表，它会在 provider transform 链末尾被 `opencode.config.policy` 删除。开启 DEBUG 日志可见 `providers denied by policy` 且 `providers` 数组包含 `matter-gateway`。

策略优先级：系统级 managed policy 最高，其后是 Console 集成文档，最后是用户与项目 `opencode.json` / `OPENCODE_CONFIG_CONTENT`。用户配置里的 `policies` allow 不能覆盖 Console 文档的 deny；补 `providers.matter-gateway` 壳也不能绕过策略。

可用解锁方式：

- **A（推荐，使用 Console 时必需）** 在 OpenCode Console 工作区把 `matter-gateway` 加入 Providers 策略允许列表后重启 OpenCode。需要 Console 工作区管理权限，保留 Console 托管 provider 与策略；回滚时从允许列表移除 `matter-gateway` 并重启。
  - Console 界面（`/console/<org>/rules` →「所有人的服务商」→「选择服务商」）只能从它的 provider 目录里挑（333 家），`matter-gateway` 是本地自定义 provider，目录里没有、搜不到，所以界面加不进去。2026-12-24 实际生效的方式：浏览器已登录 Console（`/console/auth/session` 的 `recent_sign_in_expires_in > 0`）时，在页面上下文调 `PUT /console/api/policies/rules`，payload 为 `{audience:{mode:"everyone"},rule:{id:"rule_…",kind:"provider-access",restriction:"only",workspace:true,providers:[…原有五家…,"matter-gateway"]}}`。用 CLI 设备码 OAuth token 调同一接口是 403 `{"_tag":"Forbidden"}`（设备码登录不算 Console 的「最近登录」）。
  - 改完策略后 `opencode models` 可能仍无 `matter-gateway/*`：先看 `opencode debug config` 的 `policies` 里有没有 `{"action":"provider.use","resource":"matter-gateway","effect":"allow"}`；没有就 `opencode service restart`（Console 配置只在服务重启/刷新时重拉）。服务进程还必须带 `apiKeyEnv` 指向的环境变量，否则插件只告警一次并保持空清单。
- **B** 注销 `opencode` Console 账号集成（`opencode auth logout opencode`）。Console 文档及其策略消失，但会失去 Console 托管 provider 与 websearch；重新登录会恢复策略。
- **C** 管理员写入系统级 managed policy（macOS 为 `/Library/Application Support/opencode/opencode.json`，内容 `{"policies":[{"action":"provider.use","resource":"matter-gateway","effect":"allow"}]}`）。managed policy 优先级高于 Console，但需要管理员权限且影响整台机器。

插件本身是否正常可在隔离 XDG 目录（不加载 Console 凭据）下验证：用同一份 `plugins` 配置设置 `XDG_CONFIG_HOME` / `XDG_DATA_HOME` / `XDG_CACHE_HOME` / `XDG_STATE_HOME`，带 `MATTER_GATEWAY_KEY` 运行 `opencode models --standalone`，应出现 200+ 条 `matter-gateway/*`（本机网关 9 家目录实测 258 条）。解锁后重启 OpenCode，用 `opencode models | grep -c '^matter-gateway/'` 确认，并用 `opencode debug config` 确认策略已允许。

## 开发与验证

```sh
npm test            # node --import tsx --test：单测 + 本地 HTTP 端点注册/清理
npm run typecheck   # tsc --noEmit
```

插件包约定与 `plugins/oc-matter` 一致：`src/index.ts` 默认导出 `Plugin.define({ id: "model-gateway", setup })`，测试位于 `test/index.test.ts`。

## 已知限制

- 一期只注册模型清单与基础能力，不把 `reasoning_efforts` 映射为 OpenCode 的 `capabilities.reasoning` 或 variants；`cost` 保持空数组，避免把 CNY/credit 误当 USD。
- OpenCode 进程环境缺少虚拟 key 时不注入 provider；已运行进程需更新环境并重启。
- 网关不可用时保留上次清单，但实际对话请求会失败。
- OpenCode 的 `provider.use` 策略拒绝 `providerId` 时（如 Console 工作区白名单未含 `matter-gateway`），provider 会被终态策略转换移除；需按排障小节解锁，插件侧无法也不应绕过策略。
- 依赖 `@opencode/plugin` 2.6.4 的 `ctx.provider.transform` / `ctx.provider.reload`；本机 OpenCode v2.6.7 验证。
