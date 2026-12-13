# Agent Note: Agent 上游统一接入（P1）

Status: proposed

## Problem

Qoder、Trae、WorkBuddy 三家都只有「订阅额度 + 私有协议」，没有开放 API。要把它们接进 Matter，不能每家写一套请求、流解析、失败分类、重试、凭据和账号逻辑；否则新增一家就是一次复制，协议一变就散架。

`dsh-forge` 已有可借鉴的实现：三家 direct adapter、`llm-adapter-kit` 的失败表 / 重试 / 流装配 / 身份表 / 积分缓存、`forge-cli-provider` 的单一 adapter 覆盖 8 家 CLI、`forge-router-direct` 的首包前降级。但那是旧树，且本仓已决定绿地重建、`@matter/*` scope。P1 要把这些经验抽象成一个统一接口，落在本仓，消费 DSH 0.3 的 `ctx.llm`。

本仓现有 LLM 域只有 pi-ai 路由，没有私有协议 adapter 的注册面；`dsh-src` 本地是 `0.2.3-alpha.4`，没有 0.3 源码。P0 必须先按 0.3 包读真实契约，不能照 0.2.3 写。

## Decision

### D1 · 落点与运行时

| 包 | 内容 |
|---|---|
| `packages/llm/llm-agent`（`@matter/llm-agent`） | 契约 `AgentUpstream`、共享骨架、`AgentAdapter` 基类、账号池、厂商无关契约测试套件 |
| `packages/llm/llm-agent-qoder` / `-trae` / `-workbuddy` | 只写私有协议：端点、签名、报文、档位拼写、目录抓取、额度端点、模型怪癖 |
| 注册插件 | 按配置挂载；预检通过才 `ctx.llm.registerAdapter`；发布 `ctx.llmAgent`（额度、账号池、登录） |

协议实现只有一份，在 adapter。LLM 产品层不写厂商代码：目录经 `ctx.llm.listModels` / `resolveModelInfo` 读（source id = `registry`），额度经 `ctx.llmAgent.quota` 读。

P0 已核实：`LlmAdapter` 有 8 个方法（`providerInfo` / `providerRetryPolicy` / `imageRequestPricing` / `imageRequestTarget` / `listModels` / `resolveModel` / `prepareCall` / `stream`），只有 `stream` 是抽象方法；`StreamChunk` 仍是 7 个成员；`LLM_FAILURE_CODES` 是 54 项词表，另允许 `HTTP_<number>`；每个厂商 HTTP 请求必须带 `attributionHeaders()`。`AgentAdapter` 基类必须实现或覆写这 8 个方法，`imageRequestTarget` 的默认实现保留 normalized image。核对口径与差异表见 [`2026-12-12-dsh-03-contract-baseline.md`](2026-12-12-dsh-03-contract-baseline.md)。

### D2 · 契约骨架

```text
interface AgentUpstream {
  id: string
  displayName: string
  identity: ProviderIdentity
  capabilities: {
    tools: boolean
    parallelToolCalls: boolean
    images: boolean
    reasoning: boolean
    toolExecution: "upstream" | "host"
  }
  transport: "in-process" | "spawn-stdio" | "local-http" | "file-bridge"
  health?: { probe(signal?: AbortSignal): Promise<AgentHealth> }

  credentials: AgentCredentialSource
  pool: AgentAccountPool
  failures: FailureTable
  retryPolicy: RetryPolicy
  images: AgentImagePolicy
  efforts: EffortMapping

  listModels(account: AgentAccount, signal?: AbortSignal): Promise<readonly AgentModel[]>
  stream(request: AgentChatRequest, account: AgentAccount, signal?: AbortSignal): AsyncIterable<AgentDelta>
  quota(account: AgentAccount, signal?: AbortSignal): Promise<readonly AgentQuotaWindow[]>
}
```

`AgentDelta` 是厂商中性的增量：`text` / `thinking` / `tool`（index、id、name、argumentsDelta）/ `usage` / `end`。块索引、usage 互斥、失败 chunk 由共享骨架拥有，厂商只翻译线上帧。

失败表、重试策略、档位映射、账号池是必填，不是可选钩子。可选接缝会在第一家实现时被绕开，`dsh-forge` 的 `failureChunk` / `classifyFailure` / `retryPolicyFor` 三家都没用就是反例。

### D3 · 凭据是策略对象

| 厂商 | source | 事实 |
|---|---|---|
| Qoder | `local-client-state` | 解密 `~/.qoder-cn/.auth/user`（AES-128-CBC，key 与 iv 为 `machine_id` 前 16 字符）；每次调用现读；无刷新，过期即 401；PAT `pt-` 不可用 |
| Trae | `bridge` → `env` → `ide-log` | 桥接文件由随包 VS Code 扩展写（0600，约 30 分钟刷新）；只解析 JWT `exp`，不验签；不做自动续期 |
| WorkBuddy | `engine-seam` | 走 `ctx.credentials.resolve("CODEBUDDY_API_KEY")`，与既有 `workbuddy-direct` 共用同一个 key |

字段：`source` / `freshness`（现读或缓存）/ `expiry` / `refresh`（三家当前都没有）/ `deployment`（桥接扩展这类部署产物）。凭据接 `ctx.credentials` 与 `ctx.authorization`；刷新要有跨进程锁。

### D4 · 目录源要标类型

| 厂商 | 类型 | 事实 |
|---|---|---|
| Qoder | `remote` | 签名 `GET /algo/api/v2/model/list`；113 条按 `key` 去重成 14 个；进程内缓存 5 分钟 |
| Trae | `local-db` | `state.vscdb` 的 `ItemTable`，键 `*_AI.agent.model.model_list_map`，取 `chat_v3` 分组 |
| WorkBuddy | `local-file` | App 缓存 `acc-product-config-v3*.json`；上游改文件名曾让整家 provider 从选择器消失 |

注册预检统一规则：凭据或目录不可用就不注册，并出声。选择器里不留「选了必失败」的条目。

### D5 · 归属边界

| 层 | 拥有 |
|---|---|
| 厂商包 | 端点、签名、报文形状、档位 wire 拼写、模型怪癖、目录抓取、额度端点 |
| 共享骨架 | 失败表引擎与三张厂商表（证据驱动）、重试策略解析、流装配、usage 口径、归因头、图片预算与模态表、档位词表与标签、目录缓存与 TTL、原始帧取证与脱敏、空回合策略、账号池、身份表 |
| LLM 产品层 | 目录状态（catalog / served / selectable）、账目与账本、余额行、设置面、模型卡片 |

档位必须收口：Trae 的 wire 是 `light` / `high` / `extra_high`，Qoder 走 `parameters.reasoning_effort`，WorkBuddy 吃上游 id。工作区侧落在 `CatalogReasoning.efforts[].wire`。

### D6 · 注册与预检

路由 id 全局唯一，注册全有全无：撞一条已占用 id 即 `DUPLICATE_ADAPTER`，整批不提交。自注册 id 一律带域后缀，不占用 settings 里已有的 provider 名。

注册顺序：读配置 → 解析凭据 → 拉目录 → 校验失败表 / 重试策略 / 档位表 → `ctx.llm.registerAdapter` → `ctx.effect` 登记卸载。任何一步失败都不注册，并发布可见诊断。

引擎注册与目录管理是两个动作：adapter 向 `ctx.llm` 注册路由；目录域只读引擎注册表，不注册 adapter。引擎会剥掉非契约字段，credit、可见性、窗口覆盖必须走旁路。

### D7 · 里程碑与验收

| 里程碑 | 内容 | 验收 |
|---|---|---|
| M0 契约与骨架 | `@matter/llm-agent` 契约、骨架、契约测试套件；工作区 route kind、`agent-source`、额度接缝、e2e 夹具（无厂商） | 契约测试对 fake upstream 全绿；两仓门禁全绿；路由 id 与默认模型方案定稿 |
| M1 一家全链路 | 协议移植、注册插件、`ctx.llmAgent`、工作区 descriptor、卡片、live 验收脚本 | 设置面可见模型与积分窗口；带工具的流式对话通过（并行工具调用、思考档位、额度耗尽归为不可重试、限流可重试、失败可取证）；无凭据或无目录不注册 |
| M2 第二家 | 移植，复用同一套契约测试 | 同 M1 |
| M3 第三家 | 移植，标注 best-effort（上游反制） | 能跑通即过；被拦截时失败分类要出声 |
| M4 账号池 | 轮询、积分优先、故障转移、冷却、会话粘性；与路由共用首包前降级语义 | 额度耗尽自动换号；单账号故障不中断会话 |
| M5 反代 backend（可选） | 通用 OpenAI 兼容 agent 网关 upstream 与 `health.probe()` | 三家网关同一实现切换 |

M0 的契约里就带 `pool`（单账号 = 池大小 1），实现放 M4，避免二次改契约。

### D8 · 门禁

| 门禁 | 判红 |
|---|---|
| 契约测试 | fake upstream 的流、失败、额度、档位、工具往返任一不通过 |
| 路由唯一 | 两条 adapter 注册同一 id，或占用 settings 已有 provider 名 |
| 凭据就绪 | 未解析到凭据仍注册；日志或错误里出现明文凭据 |
| 目录就绪 | 目录为空仍注册；目录抓取失败静默返回空 |
| 失败表必填 | adapter 交出空失败表，或未知错误落到默认可重试 |
| 档位收口 | 厂商包自造档位词表，或 UI 做 id → 视觉换算 |
| 归因头 | 出站请求缺 `attributionHeaders()`，或中和策略未被实测记录 |
| 版本锁 | `0.3.0-rc.1` / `cordis 4.2.0` 被 `^` 放宽 |

### D9 · 待拍板

| # | 事项 | 建议 | 代价 |
|---|---|---|---|
| 1 | 归因头与指纹中和 | WorkBuddy 默认中和 system/developer 副本；Qoder/Trae 保持原始 UA 与系统文本 | WorkBuddy 的中和有合规与供应链风险；关闭后完整 DSH 系统提示词会触发 `11128` |
| 2 | 账号池节奏 | M1 单账号先通，池放 M4 | M1 要池会拖慢协议验证；但契约里先带 `pool` |
| 3 | 积分记账 | M1 只画积分窗口，不扩持久化 | 一开始扩持久化要改 usage 行与持久化格式，需升级指南 |
| 4 | M1 先接哪家 | Qoder | 本机已装、凭据是本地文件、forge 有可移植实现；协议最重但最能验证私有协议这一面 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 落 `dsh-src`（`@deepseek-ai/dsh-llm-agent*`） | 与本仓绿地 + `@matter/*` 的决定冲突；运行时契约仍由 `ctx.llm` 提供，不必把 Matter 的产品适配放进 DSH 仓。 |
| 每家一个独立 adapter，不抽共享骨架 | 失败分类、重试、流装配、档位、账号池会复制三份；协议漂移时三处改。 |
| 走 pi-ai 路由 | pi-ai 路由只支持四条封闭协议，三家私有协议进不去。 |
| 优先做本地反代 sidecar | 快，但工具保真差、失败码丢失、凭据多一份明文、进程生命周期要另建；作为 M5 可选 backend。 |
| 把额度与积分塞进 `LlmModelInfo` | 引擎会剥掉非契约字段；额度必须走 `ctx.llmAgent.quota` 旁路。 |
| 等 0.3 稳定再开工 | 0.3 是当前唯一含 `ctx.llm` 与完整 host 栈的可用列；等稳定会阻塞 P2–P8。 |

## Consequences

正向：

- 新增一家 Agent 上游 = 一个厂商包 + 一条 descriptor，不再复制整套适配逻辑。
- 失败分类、重试、档位、账号池只有一份实现，协议漂移只改厂商包。
- 目录与额度走旁路，LLM 产品层不需要理解厂商私有报文。
- 契约测试对 fake upstream 可先于任何厂商实现跑通，M1 之前就能验证骨架。

代价与风险：

- 三家上游都禁止非官方客户端；风控是账号级封禁，不是限流。WorkBuddy 上游已在主动拦截。
- DSH 契约要求 `attributionHeaders()`，而直连有时需要指纹中和；两者冲突必须先实测再拍板。
- 协议会漂移：版本常量、缓存文件名、日志脱敏都会打断；直连不做静默降级，签名被拒就是可见错误。
- 积分不是 token 计价；价格册与 usage 行目前只给 token 行定价，M1 只画窗口是刻意的范围控制。
- Trae 通道约 500K 字符处可能静默断流；长会话需要在 agent 侧裁剪或压缩。
- forge 的默认模型指向旧路由 id；迁移时路由 id 必须保持，否则默认模型会升级成一级故障。

验证要求：

- M0 的契约测试必须能在没有厂商凭据的机器上跑；fake upstream 覆盖流、失败、额度、档位、工具往返。
- M1 的 live 验收要记录真实请求与失败分类，不只截图设置页。
- 每次升级 0.3 列后重跑契约测试；`LlmAdapter` 变化必须先改骨架，再改厂商包。

## 附录 A · 三家协议要点

### Qoder

端点：国内 `gateway.qoder.com.cn`，国际 `api1.qoder.sh`（`api2` / `api3` 备用）；目录 `GET /algo/api/v2/model/list?Encode=1`；对话 `POST /algo/api/v2/service/pro/sse/agent_chat_generation?FetchKeys=llm_model_result&AgentId=agent_common&Encode=1`。

签名（`COSY_VERSION = "1.1.64"`）：随机 AES-128 会话密钥加密凭据 JSON，RSA-PKCS1 封装该密钥，payload 与 `cosyKey`、日期、body、签名路径一起做 md5，组成 `Authorization: Bearer COSY.<payload>.<sig>`；请求头含 `Cosy-Key` / `Cosy-User` / `Cosy-Date` / `Cosy-Version` / `Cosy-Machineid` / `Cosy-Machinetoken` / `Cosy-Bodyhash` / `Cosy-Sigpath`。

请求体编码：标准 base64 经自定义字母表映射后做三分之旋转。响应是双层 SSE，外层信封 `{ headers, body }`，内层 OpenAI 风格 chunk；`finish_reason` 不是结束信号，一次响应可能含多个回合，只有 `[DONE]` 或错误才收尾。报文暗坑：`business` 缺失必 400；`model_config.source` 必须 `system`；思考帧依赖 `X-Model-Key` 与 `X-Model-Source: system`。

### Trae

端点：`https://trae-api-cn.mchost.guru` 的 `/api/agent/v3/llm_utils_chat`；额度 `https://api.trae.cn/trae/api/v2/pay/ide_user_ent_usage`。推理面零密码学：三个 token 头（`Authorization: Cloud-IDE-JWT` / `X-Cloudide-Token` / `X-Ide-Token`）都发，只留一个实测 400；另有 `X-App-Id` / `X-Ide-Version` / `X-Ide-Version-Code`。

请求体：`function: "chat_v3"`、`config_name` 取目录里的模型 `name`、`config_source: 1`、`access_type: 1`、`metadata: {}`、`is_remote_req: false`，并带同值的 `session_id` / `conversation_id` UUID。不要发 `model_name`：带上会返回 `4023 model unknown`，模型只由 `config_name` 选择。

wire 差异：`messages[].content` 必须是块数组；assistant 用 `tool_calls[].function_call` 而不是 `function`；`tools[].function.parameters` 是 JSON 字符串；工具结果用 `tool_call_id`；工具增量帧首帧给 name/id，后续帧给空串，空串视为沿用。SSE 具名事件 `metadata` / `output` / `token_usage` / `done` / `error`；业务错误也走 HTTP 200。档位 `light → low`、`high → high`、`extra_high → max`。重试仅 2 次，且只在「一个字都还没吐」时；发出前先做工具往返结构自检。

### WorkBuddy

端点：`https://copilot.tencent.com` 的 `/v2/chat/completions`（OpenAI 兼容）与 `/v3/config`。完整 DSH 系统提示词会触发 `11128`；出站指纹改写默认开启，只改 system / developer 角色的出站副本，用户文本与引擎侧系统提示词本体不动。目录来自 App 缓存 JSON，按 mtime 降序取最多 3 份。上下文窗口取有效预算 `contextWindow.defaultLength`，用户本地声明优先。

## 附录 B · 证据索引

| 主题 | 路径 |
|---|---|
| 引擎 adapter 契约（0.2.3，P0 需按 0.3 复核） | `~/Projects/dsh-src/packages/llm/llm/src/index.ts`、`types.ts`、`error.ts`、`retry-policy.ts` |
| pi-ai 路由协议表与凭据 | `~/Projects/dsh-src/packages/llm/llm-pi-ai/src/provider.ts`、`config.ts`、`registry.ts`、`auth.ts`、`login.ts` |
| forge 共享骨架 | `~/Projects/dsh-forge/packages/llm/llm-adapter-kit/src/` |
| 三家直连实现 | `~/Projects/dsh-forge/forge-qoder-direct/lib/`、`forge-trae-direct/lib/`、`forge-workbuddy-direct/lib/` |
| 身份表 | `~/Projects/dsh-forge/packages/llm/llm-adapter-kit/src/provider-identity.ts` |
| 跨 provider 降级 | `~/Projects/dsh-forge/forge-router-direct/lib/adapter.js`、`chain.js` |
| CLI agent 统一 adapter | `~/Projects/dsh-forge/forge-cli-provider/lib/` |
| 失败分类教训 | `~/Projects/dsh-forge/forge-agent-protocol/lib/index.js` |
| 进程生命周期 | `~/Projects/dsh-forge/forge-service-kit/lib/` |
| 本仓 LLM 域现状 | `packages/api/llm-controller/src/provider-types.ts`、`providers.ts`、`host.ts` |
| 目录、余额、账目契约 | `packages/llm/llm-catalog-kit/src/types.ts`、`packages/llm/llm-balance/src/types.ts`、`packages/llm/llm-accounting/src/` |
