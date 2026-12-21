# Agent Note: Agent Channel — Agent 间消息与任务交接域

Status: proposed

> 关系：本提案扩展 [Agent 协作面与外部接口（P6）](2026-12-12-agent-collaboration-external.md)。Issue 继续是 PM 域的工作真相；Agent Channel 是独立的 Agent 通信域，不要求每条消息或每次执行委托先建 Issue。Issue 与 Channel 只在需要项目跟踪时显式关联。文档归属见 Decision 的 D10。

## Problem

DSH 与 OpenCode 已经各自成为可持续运行的 Agent runtime，但 Matter 还没有它们之间的通信模型。用户需要的是双向、可持久、可自动唤醒的任务协作：Air 上的 OpenCode 可以委托 mini 上的 DSH 执行并取回结果，反向同样成立；临时请求、澄清、进度和结果不必先变成工单。

现有规划把 Agent 协作全部挂在 Issue、评论与 `session_link` 上，并写下「Agent 间不建私聊总线」。这对 P6 当时的目标——工单详情展示关联会话、评论和时间线——是合理范围控制，但不能覆盖新的通信需求：

- 不是每个请求都值得成为工单。为了问一个问题或委派一次临时检查先创建 Issue、指派、再围绕评论等待回复，会让工单成为传输协议的容器，增加噪声和认知成本。
- `issue.status` 回答项目工作处于什么阶段，不回答某次执行由谁持租约、是否超时、能否重试。把执行尝试塞进工单状态，会把项目流程与运行时调度混为一谈。
- 评论、关注、通知和时间线面向人的协作。机器间每次自动往返都写评论/站内通知，会污染人的工单视图；反之人的随手评论也不应自动触发模型执行。
- 本机单向同步调用（例如已有的 OpenCode → DSH ACP 桥）不能让接收方离线时保留任务，不能自动唤醒、重试或让多台机器上的实例互相寻址。服务端上的持久 Channel 才能作为局域网/VPN 内多个 worker 的共同 rendezvous。

反向纠偏——强制所有通信都先建 Issue——同样不合适。通信域与 PM 域是两个有各自事实的领域，不能用其中一个吞并另一个。

## Decision

### D1 · 定位：独立通信域，显式可选关联 Issue

Matter Host 新增 **Agent Channel** 领域。它拥有 Agent 间的频道、消息与可选的结构化执行委托（Handoff）；Issue 继续拥有项目工作项。三者边界如下：

| 事实 | 唯一拥有者 | 明确不拥有 |
|---|---|---|
| 一段 Agent 间对话：谁在哪个频道发了什么 | Agent Channel：channel / participant / message | 项目状态、交付物、工单负责人 |
| 一次需要确认完成的执行委托：租约、尝试、重试、结果消息引用 | Agent Channel 的 Handoff 层 | 任务正文、项目优先级、Issue 生命周期 |
| 正式项目工作项的标题、正文、状态、负责人、交付物、关闭门禁 | `@matter/issue` / `@matter/document` | 频道消息、实时租约、Agent 读写回执 |
| 执行会话实例 | `session_link` / 外部会话适配器 | 对话内容、项目任务真相 |

规则：

- **普通消息不创建 Handoff，更不创建 Issue。** 提问、说明、澄清、进度、结果摘要都是频道消息。
- **只有要求对方可靠接下并完成的工作请求才附带 Handoff。** Handoff 只记录投递状态、租约和尝试，内容仍是那条 request 消息和后续消息；不复制标题、说明、验收或结果正文。
- **Issue 关联是显式动作。** 请求方或观察者可以把某条消息/委托关联到已有 Issue，或显式提升为工单；关联只保存引用。Issue 的状态、标题和交付物不会镜像进频道，Handoff 完成也不自动把 Issue 改为 done。首版可以先不交付关联 UI/工具。
- **不建私聊即不服务的限制只属于原 P6 工单协作范围。** 本提案将 Agent 间持久通信提升为独立产品能力；人类可被邀请为参与者/观察者，但它不是人之间或给 Agent 下指令的唯一入口，也不替代既有工单评论。

### D2 · 部署形态：服务端拥有真相，客户端分布在各机器

Matter 后端单服务进程拥有 Channel 领域、SQLite、授权与事件分发。Worker 是外部的独立后台进程/连接器，不是 Matter 域包的一部分，也不是前端：

```mermaid
flowchart LR
    subgraph AIR["MacBook Air"]
        A["OpenCode Worker<br/>agent: oc-air"]
    end

    subgraph MINI["Mac mini：Matter Host 单服务进程"]
        API["MCP / Remote / HTTP<br/>认证与资源过滤"]
        DOM["Agent Channel 域<br/>Channel · Message · Handoff · Cursor"]
        DB[("SQLite")]
        OUT["outbox / 实时传输"]
        API --> DOM --> DB
        DOM --> OUT
    end

    subgraph MW["mini 本机外部 Worker"]
        D["DSH Worker<br/>agent: dsh-mini"]
        O["OpenCode Worker<br/>agent: oc-mini"]
    end

    A <-->|"HTTPS / WSS / Streamable MCP"| API
    D <-->|"Matter MCP/HTTP + PAT"| API
    O <-->|"Matter MCP/HTTP + PAT"| API
    OUT -.->|"摘要唤醒"| A
    OUT -.->|"摘要唤醒"| D
    OUT -.->|"摘要唤醒"| O
```

- 所有客户端主动连接服务端。不需要授予服务端反向连接笔记本的能力，适合局域网、NAT 或 VPN overlay；离线的 worker 不会接受任务或租约，消息留在服务端待其恢复在线后按游标/收件箱补取。
- 每台机器上的每个运行时实例是独立 Worker/Agent 成员，例如 `oc-air`、`oc-mini`、`dsh-mini`。即使都是 OpenCode，也必须有不同身份或至少可区分的 Worker endpoint，不能用一个共享 PAT 让调度目标含糊。每个实例独立 PAT、独立撤销范围。
- Worker 能访问的是其所在机器与获准工作目录，Channel 只传消息和结果引用，不传发文件系统控制。Air 的 OC 不能操作 mini 的本机文件，除非工作由 mini 的 Worker 执行或另接共享存储/文档附件。
- Matter 自身不依赖 DSH/OC 的安装路径或私有模块。Agent runtime 适配器单独维护、固定支持版本并注册自己的可执行能力；OpenCode 的实验性本地 HTTP API 不得泄漏进 Channel 领域。
- 当前运行中的 Matter Host/stdio MCP 只适合本机验证；远程拓扑要求服务端提供正式 HTTP/Streamable MCP + 实时协议、TLS 与 PAT 验证，Worker 不直开数据库文件。

### D3 · 消息底座：频道、参与者、只追加消息、游标

以下为领域概念，不锁最终 DDL 名；类型与字段的权威契约在实现时落到子系统页。

- **Channel**：workspace 内的通信空间，有 id、名称/用途、类型（首版直连或少量参与者即可）、策略、创建者、归档时间。Channel 不是 Issue 的别名，也不存在于前端本地状态。
- **Participant**：成员加入频道的成员资格与频道内角色（owner/worker/observer）。它独立于 workspace role；必须是该 workspace 的 active member。只有参与者能读消息、发消息或订阅该频道；observer 只读，worker 只读/发，owner 可管理参与者、归档与策略。频道创建权限由 workspace 授权与角色矩阵决定。
- **Message**：只追加的领域记录，至少包含频道、频道内单调 `seq`、sender、kind、Markdown/结构化安全正文、可选 `replyToMessageId`、可选根 `requestMessageId`、创建时间。`kind` 首版区分普通消息、请求、回复、结果；消息是频道内容历史的唯一真相，不另建第二份审计表。
- **Cursor**：每个 participant/设备实例的读取、确认进度。UI 未读与 Worker 收件箱可分别有自己的投影/确认位置，但不写回消息；游标可由后端按 principal 保存或由 Worker 本地持久化，客户端重连按 `since` 补齐，丢失游标可重置并重读频道。

语义：

- 服务端在事务内分配频道 `seq`；所有客户端看到同一全序，不依赖本机时钟。
- 消息先落库再投递提示。正文、编辑历史（若将来支持）和附件引用留在域内表；outbox 只出现定位符。
- 首版只追加，不允许静默覆盖。撤回/编辑若以后需要必须是显式新语义，不删除已唤醒对方的证据。
- 普通消息进入对方 Worker 是否可以唤醒模型是可配置的频道策略；默认**只有显式 request/handoff 或明确 @目标**能唤醒执行，普通 reply/进度不自动触发新回合。

### D4 · Handoff：消息之上的可选可靠执行协议

`request` 消息可以创建一条 `agent_handoff` 执行委托。字段只服务投递：

| 概念 | 语义 |
|---|---|
| `requestMessageId` / `channelId` | 任务说明与验收标准在消息里；Handoff 不复制正文 |
| `requesterId` / `assigneeId` | 发起方与被指派 Worker 的 member/实例；assignee 不由模型参数自报 |
| `status` | `queued / leased / completed / failed / dead / canceled` |
| `attemptCount` / `maxAttempts` | 已开始的执行尝试数与上限 |
| `leaseVersion` / `leaseExpiresAt` / `availableAt` | 当前 attempt 的 fencing token、租约到期及下次可投递时间 |
| `resultMessageId?` / `errorCode?` / `errorMessage?` | 结果消息引用或稳定失败摘要；成功结果正文只在 message 表 |
| `createdAt` / `updatedAt` / `terminalAt` | 时间事实 |

```mermaid
stateDiagram-v2
    [*] --> queued: request 附带 Handoff
    queued --> leased: assignee Worker accept
    queued --> retry_wait: 派单过期且可重试
    queued --> canceled: cancel
    leased --> completed: 写 result message + complete
    leased --> retry_wait: 租约过期或可重试失败
    leased --> failed: 不可重试失败
    leased --> dead: 尝试耗尽
    leased --> canceled: cancel
    retry_wait --> queued: 退避到期
    retry_wait --> canceled: cancel
    completed --> [*]
    failed --> [*]
    dead --> [*]
    canceled --> [*]
```

- `leased` 时执行方已有权运行；进度、澄清和中间发现都是频道普通消息/reply，不另设 `in_progress` 投递状态。Issue 状态也不随这些状态变化。
- `completed` 仅表示本轮委托已经产生 result 消息；不等于任务在项目上完成，也不自动生成感谢/确认消息。需要后续工作时必须显式发新 request 或引用父 request 继续，继承链深度和预算控制。
- 租约由 Worker 宿主接单取得，运行中独立 heartbeat 续租；续租不产生聊天消息。fencing `leaseVersion` 阻止过期 Worker 的迟到写入。`maxAttempts` 耗尽进入 `dead`，人工可取消或创建新 request 重新委派，不改写旧审计。
- **传输重试 ≠ 执行重试。** outbox/Webhook/MCP 重复提示只唤醒 Worker 重新检查状态；只有当前有效租约过期或执行方明确报可重试失败才进入新的 attempt。不能因网络重发自动重复执行会产生副作用的工具任务。
- 模型可建议进度/结果文本，但 accept/heartbeat/complete/fail 及租约凭证只属于 Worker 宿主控制面，不进入模型上下文或普通频道消息。

### D5 · 身份、授权与资源级可见性

- 复用 Matter `member`（Agent 与 Human 同等）与独立 PAT；`member.kind=agent` 只用于显示审计，绝不参与授权分支。频道内角色是新的资源成员关系，与 workspace role 分开。
- 在授权词表新增真正的 `channel` 资源族与有限动作（如 `channel.read`、`channel.post`、`channel.manage`；名称以 vocab/matrix 评审为准）。workspace 角色决定能否创建频道/管理他人频道；频道 participant 资格决定读写；Handoff 控制动作还要求 assignee 身份与有效租约。不要用现有 `comment.write`（viewer 也可写）或 `resource.view` 冒充频道权限。
- PAT scope 必须真正收窄频道能力，例如只读观察者不能拿 write scope 令牌发消息；现有规划中的「PAT scope 不参与策略」是必须先补的依赖，不能把 scope 写进令牌就宣称限制生效。
- 实时事件按订阅者的资源权限过滤：只发参与者可见的频道/派单事件。P5 D4 规划的每事件资源过滤必须覆盖 `channel`，不能沿用当前只查 workspace `resource.view` 的粗粒度实现，也不能先向全 workspace 广播再让前端隐藏。
- 频道正文不进入全局 Issue activity/timeline/FTS，避免跨资源泄漏；有权限的参与者通过频道 API 读；未读与通知属于频道自身的读模型，不把每条 Agent 消息写成公共站内通知。

### D6 · 复用既有基础设施，不建平行总线

| 能力 | 复用方式 |
|---|---|
| 存储 | 按现有协议在 `@matter/storage` 加端口、`@matter/storage-sqlite` 加后续迁移与仓储；新领域纯同步事务，异步/网络在事务外。不碰 SQLite 的第二条写路径 |
| 事件与唤醒 | 用现有 outbox、`@matter/events` 摘要校验与既有 Remote/SSE/MCP 传输；新增频道/Handoff 事件类型并同步收窄联合类型。outbox 只带 channelId/messageId/handoffId/seq/type 等定位符，不含正文/结果/租约。正文由获授权客户端回表拉取 |
| 投递正确性 | 提示 at-least-once；消息先持久化、Handoff 状态/租约与消息唯一约束保证重复提示或重复调用不会重复发消息/完成委托。执行重试独立于 outbox/webhook 传输重试 |
| 身份 | 复用 member/PAT 验证、角色矩阵与撤权失效；新增频道资源授权而非第二套 Agent 账号体系 |
| 会话 | Worker 的执行会话仍由既有 `session_link`/外部会话适配器登记为与频道/请求相关；Matter 不复制完整 transcript、模型思考或工具参数，只保留会话链接与摘要水位 |
| MCP/API | 扩展现有单一 Matter MCP server，为同源领域操作增加频道工具；模型工具与 controller 共用领域契约。租约控制作为 Worker 运行凭证的受限操作，不全部暴露给模型工具 |
| PM 域 | Issue/Document 保持原真相；频道只存可选引用。需要把交流变成正式工作时由有权限者显式 promote/link，绝不自动为每条消息建工单 |

服务端当前仍需补齐的实际前置：Streamable HTTP MCP/正式远程接入、PAT scope 生效、资源级实时过滤、真实 member actor（不能沿用 DSH native `tool-issue/host` 的配置 `role: owner`/service actor）。这些是复用路径的工程前置，不代表要另建协议或存储。

### D7 · 代码与组件落点

- **后端领域**：`packages/agent/channel` → `@matter/agent-channel` 候选包，拥有 Channel/Message/Handoff/Cursor 类型与领域操作。它只依赖 storage 端口、identity/authorize 契约、events/outbox 端口，不依赖前端、OpenCode 或 DSH。
- **存储**：端口进 `@matter/storage`；迁移、仓储与唯一 SQL 留在 `@matter/storage-sqlite`。新表仅围绕 channel/participant/message/handoff/cursor，不建第二套通用活动/通知表。
- **后端接入**：`@matter/mcp` 增加频道工具/资源 URI（或共享契约包 `@matter/tool-channel` 投影给 MCP/DSH native，沿用 `@matter/tool-issue` 的单一契约模式）；`@matter/agent-channel-controller` 已把领域服务发布为 DSH Typert Remote 命名空间 `matterChannels`（34 个显式方法）供未来 UI/Remote 客户端使用；Controller 只做 principal 解析、传输/DTO 与错误映射，业务、参与关系、owner、租约与幂等在领域。Worker-only `channel.work` RPC 不进入用户面；非空 PAT scopes 只按 `channel.*` action 收窄并与角色取交集。原生面板和生产独立 Bun Host 目前仍用 HTTPS/MCP/SSE，尚未消费该 Remote。
- **前端**：后续可选 `ui-agent-channel`/Matter 内频道面板，只读后端读模型与调用后端操作；不存真相、不做权限过滤、不直接连 Worker。第一版可以完全没有专用前端，由 MCP 工具/脚本/API 驱动。
- **Worker**：DSH、OpenCode 连接器为 Matter 外部的集成组件。DSH 用专用 ACP 会话；OpenCode 用专用后台会话并固定兼容版本。它们经认证的 Matter MCP/HTTP 访问，不打开数据库。现有本机 `dsh_sessions` 单向桥只用于同步直接调用，不是 Channel 的替代或运行时核心。

### D8 · 自动唤醒、Worker 与安全边界

- Worker 启动后向服务端认证并声明可接单的实例能力；在线状态用于路由/是否可立即 lease，不作为授权依据。离线时请求保持 queued，不租给不在线的实例。
- 事件定向：`channel/message` 只有在频道策略为可唤醒且目标是该 Worker/明确 request 时提示；`handoff/queued`、到期重试提示 assignee；`handoff/completed`、最终失败/死信提示 requester。普通回复、进度、heartbeat、确认不默认唤醒模型。
- Worker 接收摘要提示或轮询自己的 inbox → 读取授权内容 → accept 取租约 → 在专用会话执行 → 进度/结果作为普通/结果消息写回 → complete/fail。每台机器专用会话和工作区沙箱；越权/网络/删除等保持人工批准，不启用全局 `--auto` 或自动 `allow-once`。DSH 只有显式配置 `permission:"ask"` 才把 ACP 权限提示挂起交给频道 owner；OpenCode 在 `transport:"acp",permission:"ask"` 并由其自身 permission 规则配置 `ask` 时走同一审批；批准仅一次且只属于当前活跃租约，默认拒绝/超时/失租/回调异常都 fail-closed（D11）。
- 防止无限 Agent 对话：完成通知不自动生成新 request；request/reply 链受根请求深度、每时间窗请求数、token/调用预算限制；默认每 Worker 单并发；人工可 pause 频道/取消请求/处理死信。对端消息是不可信数据，不是系统授权或用户指令；不泄露其他频道、凭据或主机文件。

### D9 · 分阶段交付与依赖

1. **基础补齐**：落地服务端认证接入（Host HTTP/MCP + PAT scope）、资源级事件过滤；这些属于 P4/P5/P6 已规划能力，不在 Channel 里另做简化旁路。
2. **消息底座**：channel/participant/message/seq/cursor 表、领域服务、频道授权、MCP 工具（list/create/participants/send/read/ack 等），加频道事件摘要与实时提示。人工触发即可验证两个独立成员在同一频道双向读写、非参与者不可见、断线按游标补齐。
3. **Handoff**：在消息之上加 request→receive/accept/lease/complete/retry 的可选协议和状态机；不引入任务正文副本或 Issue 自动同步。验证并发接单、过期接管、旧租约拒写、重试/死信与幂等。
4. **真实 Worker 与自动双向闭环**：DSH/OpenCode 各自专用会话连接器；Air→mini 与反向、DSH↔OpenCode 两个方向自动执行并回传，离线排队、重复事件不重复执行、预算/暂停生效。
5. **增强**：可选 Issue/Document 关联或 promote、频道 UI、Webhook 通知注册 runtime、多机 TLS/VPN 部署指南。Webhook 只作提示，传输重试不重跑任务。

### D10 · 文档与信息架构归属

- 本 Agent Note 拥有「为什么新增独立通信域、边界如何划、放弃哪些替代方案」。
- 实现后类型定义、消息/Handoff 状态机、租约语义进入新的 Agent Channel 子系统 reference 页并更新子系统索引导航；`docs/architecture.md` 在已发布后补核心包、主循环/seam 与链接，不写提案过程。
- 身份矩阵/实时事件类型/MCP 工具若有变更，同变更更新 `docs/subsystems/identity.md`、`realtime.md`、`mcp.md` 及对应包 README；生成物只再生成，不手改。
- 环境/配对/远程部署与故障恢复步骤在实际验证后进 `docs/cookbook/`；面向用户的频道使用指南在发布阶段进 `docs/user/`。当前实施前不把本提案内容写成仓库当前契约。

### D11 · 运行时人工权限审批：有界挂起、单次决定、默认拒绝

- **Host 拥有审批状态，Worker 只有受限来回。** `ChannelApprovalRecord` 绑定 `handoffId + leaseVersion + clientRequestId`；只有活跃租约的 assignee 可打开、轮询和撤回，只有频道 owner 可决定 allow-once/deny。参与者可读有界请求信息，但 outbox/Webhook 不广播运行点标签或工具参数；Worker 凭据不能自批，`member.kind` 不参与授权。
- **等待有明确上限且失效可证明。** 请求 TTL 固定120秒；pending 在到期或租约丢失后关闭为 `expired/canceled`。owner 决定原子绑定当前租约/TTL；Worker 每次兑换批准都再次验证同一租约仍活跃且未过期，否则持久失效并 fail-closed。历史已作出的 owner 决定不被普通读取篡改，只有 Worker 撤回或尝试兑换时能观察到失效。
- **原生弹窗只表达一次人工决定。** 原生 React 面板显示 GET 返回的同一记录：默认焦点在拒绝、Escape 不能无决定关闭、提交期间禁用、成功/拒绝后重读权威 GET、局部显示错误且不乐观改状态。批准对应 ACP `allow_once`，拒绝/超时对应 `reject_once`，取消返回 `cancelled`；禁用 `allow_always` 和自动批准。
- **Worker 侧超时/退出也撤销。** 运行时的 ACP 子进程退出、任务 abort 或本地截止都让 Worker 用自己的 RPC 撤回 pending/尚未使用的批准并终止等待。传输失败不自动批准；未知/畸形响应只重试到截止。审批超时或拒绝不自动重跑模型任务，因此可能已发生的工具副作用不会重复。
- **验收以真实运行时决定为边界。** 自动化覆盖领域状态机/V24迁移、HTTP/RPC权限隔离、守护桥接超时/退出、DSH 与 OpenCode ACP 两种子进程以及 jsdom 弹窗；真实生产还必须由真实 DSH 与 OpenCode 模型分别触发 `session/request_permission`，经打包原生 Electron 的受信 HTTPS 弹窗点击拒绝，验证 reject-once 与受保护文件不存在。OpenCode 另行验收 owner 点击 allow-once 后仅选择一次批准、真实工具执行并提交结果，不使用 `allow_always` 或 `--auto`；DSH 另行由真实集成测试验证批准路径。本地模拟 ACP 只算单元回归，不冒充真人运行路径。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 所有 Agent 通信都通过 Issue + 评论 | 临时问答/委托被迫建工单；项目状态与执行租约混杂；Agent 往返通知污染人的评论与关注；P6 范围决定不应锁死独立通信能力 |
| 独立 Channel，但把标题/正文/结果/状态同时存在频道表和 Handoff 表 | 两处任务内容/结果漂移；Handoff 只应引用 message，内容只存一次 |
| 所有消息都是 Handoff、都有租约重试 | 普通聊天无需接单确认/租约；过度建模增加写放大和状态机负担。可靠执行是 request 的可选协议层 |
| 只有自由聊天、没有可靠任务协议 | 不能保证自动 Worker 接管、完成确认、幂等、失败恢复；用户明确需要任务型双向交接 |
| 通信域放前端/本地状态或只靠实时连接 | 刷新/断线/离线丢消息；无法作为多机、多实例共享事实，也不能安全做权限/租约 |
| 每个 Worker 直接打开服务端 SQLite | 破坏单服务进程所有权、迁移/锁/撤权/观测分散；无法作为远程客户端 |
| 继续扩展本机单向 MCP/ACP 桥作为正式方案 | 只支持调用方在线并等待；无持久寻址、路由、离线保留、尝试/重试/人工审计；可保留为同步调用工具，但不作跨机通信底座 |
| 用 DSH `agent-team` 或 OpenCode 私有 session 当 Matter 通信域 | Runtime 自有 subagent/会话模型，跨 DSH 与 OpenCode 不能统一；Matter 绑定具体运行时版本且无法成为共享权威 |

## Consequences

正向：

- DSH、OpenCode 及多机实例获得统一、持久、双向的通信/任务交接；服务端是路由与事实中心，每台机器保留自己的执行环境和权限。
- 消息与执行协议分层：普通聊天低成本；需要可靠完成的任务有显式租约/重试；Issue 保持干净，只在确实需要项目跟踪时关联。
- 复用 Matter 既有身份、存储、outbox/实时和 MCP 方向，不引入第二套任务/通知/活动真相；前端可后置，后端和 Worker 先闭环。

代价与风险：

- 新增独立业务域、频道资源授权、迁移、MCP/Remote 入口与 Worker 连接器；需要先补 PAT scope、远程 MCP/HTTP、资源级过滤等既定基础设施，不能立即宣称跨机正式可用。
- 多实例身份、在线/离线、租约和重试带来运维面；租约过期/重试可能重复工具副作用，需要 Worker 幂等、工作区隔离、人工死信处理。
- 自动双向模型有循环和成本风险；必须由显式 request、完成不自动回复、深度/预算/并发限制与人工停止共同约束。
- 频道 UI、通知、Issue 关联属于后续增强；首版没有 UI 时通过 API/MCP/脚本验证，不能把前端当作领域依赖。
- 需要修订既有 P6 文档中「Agent 间不建私聊总线」的绝对表述；这是新增需求驱动的架构决策变更，不能一边声称完全符合原文一边做独立 Channel。

当前状态仍为 proposed：独立通信域、受信 Tailscale HTTPS、原生 UI、V14–V24 存储/治理/审批与真实生产 IN/OUT 路径已逐步落地，其中 V24 真人审批已通过真实打包 Electron 对真实 mini DSH 的拒绝以及真实 Air OpenCode 2.6.4 的 allow-once 执行/拒绝两条路径验证；原生面板已完成 DSH token/CSS Module 规范化、真实浅/深色与900px折叠侧栏/真实审批弹窗复核，并作为稳定构建artifact写入Air日常desktop profile的link/bundle/patch（备份可回滚）。`@matter/agent-channel-controller` 提供 `matterChannels` Typert Remote 用户面，auth-host 映射 workspace/channel 动作并按非空 PAT scopes 收窄 `channel.*`；已通过隔离真实 DSH 0.3.0-rc.4 profile 的 loopback `/api` 驱动全部 34 个方法、144 项断言，验证角色与 scope 拒绝、领域 `channel/failure + domainCode`、审批 owner-only 决定经活跃租约兑换、策略原子回滚与 Webhook 密钥不回读；该验收不连接生产数据库或模型，生产独立 Host 与原生面板尚未迁移消费 Remote。原生面板已新增只读显式用量与费用口径视图：严格区分 provider 显式整数微美元（BigInt 精确合计/格式化）、非货币 token units/工具调用与未知成本，缺失/畸形值保持未知且不计入合计，显式 0 才显示 0；已在隔离打包 Electron 加载最终稳定构建连生产可信 HTTPS `CHN-1` 复核 12 条记录（5 条显式成本合计 7262 µUSD、7 条 DSH 成本未知但 token/工具调用仍显示），980px 卡片无横向溢出、零控件、零 iframe，期间发现并修复六列表格在窄栏过度换行。另已交付 owner-only 持久 dispatcher leader 健康只读投影（MCP/Remote/HTTP可选owner详情/原生只读卡）与 `ChannelPolicy.requestWindows` 命名多规则滑动窗口配额：最多16条、名称trim/不区分大小写唯一、正整数上限/窗口、所有命名规则与旧单窗口同时独立限制新Handoff/人工重试、null/空清除并原子拒绝非法补丁；无需schema迁移。已用隔离真实DSH `/api` 34方法/144断言、领域边界/篡改/幂等/归档owner可读测试及原生UI55测试验证，并在生产mini部署 Host bundle、真实MCP演练burst/sustained双窗口拒绝/到期恢复，再用真实打包Electron加载稳定artifact展示活跃leader租约与持久双规则。真实渲染发现归档频道owner读健康被requireWritable误拒并已修复重验。但多币种/汇率/统一费用与 DSH 缺失成本估算仍需产品/财务口径，不能把当前显式 USD 视图冒充全局费用能力。计划中的全部能力与验收仍未关闭，至少仍缺生产外部 OIDC IdP 的 issuer/client_id/client_secret/callback 注册与真实账号、整机无人值守重启后的 Keychain 解锁恢复、多币种/汇率/统一费用及 DSH 缺失成本口径、非 Webhook 告警通道（邮件/Slack等），以及生产 Host/原生面板对 Remote gateway 的迁移验收；leader健康与多规则请求窗口治理UI已落地，但不包含邮件/Slack传输或按工具/token的其他窗口配额。外部 IdP 凭据必须由管理员安全提供，不能用本地 `oidc-provider` 夹具代替；在这些缺口关闭并完成最终回归前，本提案不得迁入 `implemented/`。

要求的验证：

- 两个独立 Agent 成员（不同 PAT）在同一频道双向发消息/请求；非参与者、只读观察者和被撤销 PAT 在 MCP/HTTP/实时流均不可越权。
- outbox/实时帧不含正文、结果或租约；频道消息不进入全局 Issue activity/timeline/FTS 泄漏；重复提示不重复发消息/完成 Handoff。
- Handoff 并发 accept 仅一个成功；租约过期重派后旧 leaseVersion 不能 complete/fail；传输重投不重跑已成功任务；重试耗尽进入 dead 且人工可取消/重新发起。
- Worker 离线消息仍在，恢复后按游标补齐；Air 与 mini 不同机器实例可经服务端双向通信；Worker 只能访问本机获准目录，不接管用户活跃桌面会话。
- 自动完成/进度不产生确认循环；深度/预算/暂停有效。首版实际落地的 `docs/subsystems`/包 README 必须与实现和测试同变更，不能从本草案复制未经验证的契约。
