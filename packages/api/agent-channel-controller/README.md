# @matter/agent-channel-controller

## Summary

Agent Channel 的 DSH Typert Remote 接口：`matterChannels` 的 34 个方法覆盖频道读写、Handoff 人控、项目引用、审批、策略与 Webhook 治理；Remote 层只解析 principal 并把失败投影为 `channel/failure`，授权、DTO 投影、幂等与租约都在 transport-neutral 的 `AgentChannelControllerService` 与领域里，不含 Worker RPC。

## Use this package

在挂有 `@matter/storage-sqlite/host` 与 `@matter/auth-host` 的 DSH profile 中追加 Host 插件；`config.workspaceId` 必须与存储和认证提供者一致，省略时使用 `default`。`ownerMemberId` 只用于进程内无 invocation 或 DSH `owner` principal 的部署 owner 映射，默认 `owner`；真实成员始终使用认证后的 `USR-*` id。`now` 仅用于测试注入时钟。`webhookAllowedHosts` 是部署级非公网 Webhook 主机名 allowlist（小写、去括号/尾点后精确匹配），传给 Agent Channel service 的注册/更新目标校验；省略时只允许公网目标，独立 Host 还需把同一列表传给 dispatcher 与 HTTP server。`remote: { url, tokenEnv? }` 时不开本地数据库，把同名 Remote 方法经 `@matter/matter-http-client` 转发到独立服务的 `/api/matterChannels/*`，授权与投影由服务端按令牌身份重算。

```yaml
- insert:
    - id: matter-storage-sqlite
      name: '@matter/storage-sqlite/host'
      config: { file: /absolute/path/matter.sqlite, workspaceId: default }
    - id: matter-auth-host
      name: '@matter/auth-host'
      config: { workspaceId: default }
    - id: matter-agent-channel-controller
      name: '@matter/agent-channel-controller/host'
      config: { workspaceId: default }
```

客户端可以 `ctx.remote.$mount` 导入 `@matter/agent-channel-controller/remote` 的生成贡献，或经 DSH `/api/matterChannels/<method>` 调用。生成物 `lib/typert.host.*`、`lib/typert.remote-client.*` 由 `pnpm --filter @matter/agent-channel-controller generate:typert` 产出，不手改。`types` 子路导出线协议 DTO。

验证真实网关：`pnpm --filter @matter/agent-channel-controller smoke:gateway`（默认使用 `/Applications/DeepSeek Harness.app` 内的 `dsh 0.3.0-rc.4`，可用 `DSH_EXEC` 与 `DSH_BIN` 覆盖可执行文件与入口，仅 macOS；脚本以 `ELECTRON_RUN_AS_NODE=1` 无窗口运行）。脚本在临时 DSH home 挂真实存储、认证策略与控制器，只通过 loopback `/api` 驱动全部 34 个方法并覆盖角色/scope 拒绝、幂等、审批决定经领域活跃租约兑换、策略原子拒绝与 Webhook 密钥不回读；PAT 与签名密钥只在进程内存，报告只含断言与错误码。它不连接生产数据库或模型额度。

## Understand the implementation

- **读模型走领域真相。** `get` 组合同一授权的 `getChannel/listHandoffs/listUsage/listApprovals/listWebhooks/listWebhookDeliveries/listWebhookAlerts`；`readMessages` 与 `ackMessages` 只推进调用者自己的游标；`getCursor` 不写入。`PromotedIssueDto` 是 `promoteToIssue` 创建工单的显式标量投影，不含自由形态 `props/blocks`。
- **写方法一一委托。** `create/addParticipant/setParticipantRole/removeParticipant/pause/resume/archive/post/request/cancel/retry/updatePolicy` 与 `registerWebhook/rotateWebhookSecret/updateWebhook/setWebhookEnabled/removeWebhook/acknowledgeWebhookAlert/replayWebhookDelivery` 保留领域幂等键、频道 owner、暂停/归档与租约规则。`linkIssue/linkDocument/promoteToIssue` 只接受同工作区已有引用或从 request 正文创建工单，不复制/同步工单状态。
- **双层授权。** `@matter/auth-host` 的 endpoint 策略按 workspace 角色映射 `channel.read / channel.post / channel.manage`；`linkIssue/promoteToIssue` 映射 `issue.write`，`linkDocument` 映射 `document.write`，与 `matter_channel` 一致。非空 PAT `scopes` 按 `decideRequest` 收窄每个动作（含 `issue.write` / `document.write`）并与角色取交集，授权永不扩权；空 scopes 与会话保持角色约定。`AgentChannelControllerService` 是唯一授权点，本地与远程模式都经它判定；Remote 层只解析 principal，未知/跨工作区/其他 principal kind 一律 `channel/failure` + `domainCode: channel/forbidden`。频道参与关系、channel role 与 owner 仍由领域按每次调用判定。
- **多窗口配额与 leader 健康。** `ChannelPolicyDto`/patch 的 `requestWindows` 是命名滑动窗口规则数组；`updatePolicy` 原子校验名称（1–64可打印字符、trim后不区分大小写唯一）和正整数 `maxRequests/windowMs`，最多16条，空数组/normalize省略或显式 `null` 清除；每条规则与兼容旧 `maxRequestsPerWindow/requestWindowMs` 同时独立计数新 Handoff/手动重试。`dispatcherHealth` 及 owner 的详情投影只返回持久 dispatcher lease 的脱敏状态（`active/expired/released/unclaimed`、leaderId、fencingToken、时刻与剩余毫秒）；详情投影只在调用者具备 `channel.manage` scope（session/空 scopes 视为具备）且为当前频道 owner 时附加，非 owner 或缺少该 scope 的 PAT 省略；显式 `dispatcherHealth` 需要 `channel.manage` 且为当前频道 owner。归档频道仍可由 owner只读查看，非 owner 被拒；它不是 Worker/租约结算接口，不参与选主。
- **运行时审批。** `listApprovals` 为参与者可读；`decideApproval` 仅频道 owner（`channel.manage` + channel owner）可提交 `approve|deny`。`approve` 只记录当前请求/活跃租约/TTL 内一次决定，状态与失效规则由领域管理；Worker 的 `requestPermission/permissionDecision/cancelPermission` 不暴露给此 Remote，不能经用户面自批或轮询。
- **错误与秘密。** `ChannelError` 统一映射为 `RemoteError` code `channel/failure`，`details.domainCode` 是稳定领域码（如 `channel/forbidden`、`channel/lease-invalid`、`webhook/not-found`）； Gateway 角色的拒绝先表现为 `remote-access/denied` 或 HTTP 401。`signingSecret` 只出现在 `registerWebhook`/`rotateWebhookSecret` 的单次结果，列表、频道详情、投递与告警投影永不含旧或新密钥；Webhook 仍是摘要事件的至少一次投递，不传正文，不含 exactly-once。

## Model Experience

#### What the model sees

无。本包不向模型注入提示词；模型仍只经既有 `matter_channel` MCP 工具或 Worker RPC 访问领域。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 这是 DSH Remote gateway surface，不提供 Worker 的 `registerWorker/heartbeatWorker/inbox/accept/heartbeat/complete/fail/requestPermission/permissionDecision/cancelPermission/releaseDue/recoverExpired`；这些只在认证 `channel.work` 的 `/api/v1/agent-worker`。`matterChannels` 也没有事件推送，实时可见性由既有 `matterEvents/follow`、SSE 与客户端刷新承担。
- 本机模式与 `remote` 模式共用 `AgentChannelControllerService` 的授权与投影；远程模式把 34 个方法转发到独立服务的 `/api/matterChannels/*`，`listWorkers` 仍只在读模型上，不进 Remote 与端点。原生 `@matter/ui-agent-channel` 仍经 Matter HTTPS GET 读模型、MCP 与 SSE 使用同一领域服务，不消费 `matterChannels` 命名空间；本包的真实网关验收使用隔离 DSH profile。
- 频道 action 对非空 PAT scopes 精确匹配，单个 `channel.manage` scope 不会隐式包含 `channel.read`；空 scopes 与浏览器会话沿用既有角色约定。
- 审批 TTL 固定 120 秒，决定需在活跃租约内作出；本包不自动批准、不重跑任务、不提供跨进程审批恢复。Webhook 只发事件摘要，业务/告警 sink 的重试与 owner 治理由领域 dispatcher 和策略持有；无自动重试模型任务。
