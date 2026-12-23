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
- 刷新失败保留上次成功清单，告警只包含脱敏后的失败原因（不回显 key）；未配置 key 时告警一次并保持空清单；`baseUrl` 非法时告警并禁用插件。
- 清理时清除定时器并释放 provider transform。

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
- 依赖 `@opencode/plugin` 2.6.4 的 `ctx.provider.transform` / `ctx.provider.reload`；本机 OpenCode v2.6.7 验证。
