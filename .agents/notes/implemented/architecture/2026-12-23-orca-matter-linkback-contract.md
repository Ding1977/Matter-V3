# Agent Note: Orca 与 Matter 关联与回写契约

Status: implemented

## Problem

Matter 与 Orca 在 L2 边界下各自拥有独立的数据、状态机与调度：Matter 拥有工单、频道、Handoff、审批与 Webhook，Orca 拥有 Item、worker/dispatch、PR-CI 链接与主人问答。桥接 Bot 同时调用两侧工具后，如果没有确定性的关联与回写规则，就会按标题或正文猜关联、把 Orca Item 状态镜像进 Matter、用非当前租约的迟到写入覆盖 Handoff、在 Webhook 重放时重复生效、把同一个主人问题在 Matter 审批与 Orca 问答两处各弹一次，或让长任务挂 `requestPermission` 超过 TTL。约束是沿用现有字段与工具，不新增无法落地的协议或表，不把 L2 边界扩成共享存储或双向实时同步。

## Decision

跨系统契约的唯一权威是 [Orca 互通](../../../../docs/subsystems/orca-interop.md)（关联键、字段归属、状态映射与终态、幂等重放与冲突胜负、审批分工）；本笔记记录选择理由。

- **关联键只用两侧原生键。** Matter 以 `ISS-<n>`、`DSP-<n>`、`APR-<n>`、`WHK-<n>:<eventSeq>` 与 Worker attempt 幂等键 `<workerId>:<DSP-n>:<leaseVersion>:<phase>` 为规范引用；Orca 以 `(host, item.uid)`、同机显示用 `item.number`、`dispatch:<ctx_id>`、PR `owner/repo#number` 为规范引用。跨系统引用以原文字面量写在既有评论、结果消息、正文或 link 中；Matter 不新增 Orca 专用外键，Orca 不写 Matter 外键。
- **字段各归其主。** Matter 是工单、文档、Handoff、审批与 Webhook 的唯一写者；Orca 是 Item、调度、worker/终端与 PR-CI 链接的唯一写者；PR/CI 在 Matter 只读投影，不回写工单状态。桥接 Bot（linmo）是唯一的显式回写执行方：写 Matter 走业务 PAT 的 MCP 工具，写 Orca 走 `orca bot item` CLI；Matter 不调用 Orca，Orca 进程不直连 Matter 数据库或 HTTP 接口。
- **状态不自动同步。** Matter 状态到 Orca Item 只在桥接 Bot 显式创建或更新 Item 时按展示映射使用，反向不映射；两侧终态各自维持，关闭两侧分别满足自己的前置检查（Matter `done` 的交付物或无交付原因、Orca 关闭时对 open PR/live worker/active wait 的拒绝）。
- **幂等与冲突沿用现有机制。** Matter 用 `idempotency_key` 的 `(scope, request_id)`、`session_link` 的 `(handoff_id, session_id)`、Webhook 同 delivery id 的重试/人工重放与 Worker 的租约代数 requestId；Handoff 并发由当前 `leaseVersion` 决定胜负，旧尝试或过期租约失败关闭；Orca 用 `--expected-version` 乐观锁与 link 去重，Item 创建无幂等键时由桥接 Bot 先按精确键查重再写入。跨系统没有分布式事务，冲突按字段唯一写者裁决，不自动合并。
- **审批按运行点分工。** 活跃租约内的单次工具/动作权限走 Matter `requestPermission` / `permissionDecision`（`APR-<n>`，TTL 固定 120 秒，频道 owner 做 allow-once/deny，Worker 兑换按租约与 TTL fail-closed）；需要主人回答的产品/任务问题和等外部对象分别走 Orca Item 的 `needs_you` 与 `waiting`。同一事项只在一处提问；长任务靠租约心跳与 Orca Item 跟踪，不靠 pending 审批干等。

## Alternatives considered

- **新增 Matter↔Orca 关联表、Orca 外链字段或专用 MCP 工具**：需要改 schema、扩授权面与生成契约，而现有 `linkedIssueId`、`session_link`、`external_link(kind=pr)` 与 Orca `item_links` 已能承载引用；也会逼近 L2 不合并存储的边界；放弃。
- **双向状态同步或让 PR/CI 自动驱动工单状态**：把 Orca 调度状态与 Matter 交付门禁混成一套状态机，绕过 `done` 的交付物/原因检查，并引入循环写与冲突仲裁后台；放弃。
- **按标题、项目 key、URL 或模糊文本匹配关联**：标题可改、项目 key 不是工单键、Orca Item `number` 只在单机有效、Matter URL 随 DSH Web 实例变化，会导致错链和重复 Item；放弃。
- **把 Matter 审批扩展为通用提问或长任务等待**：`APR-<n>` 的 TTL 固定 120 秒且只授权一次工具调用，需频道 owner 且绑定租约；用来等产品决策会过期 fail-closed，并与 Orca `needs_you` 重复弹窗；放弃。
- **让 Orca 直接访问 Matter HTTP/数据库或代批 Matter 审批**：违反最小权限 PAT 分面与 L2 边界，并混淆频道 owner 与 Orca 主人的决定权；放弃。

## Consequences

- 不需要代码或 schema 变更；Phase 1 的 L2 边界、最小权限 PAT 分面与插件职责保持不变，契约以 [Orca 互通](../../../../docs/subsystems/orca-interop.md) 为唯一权威，相关子系统页只链接过去。
- 跨系统关联是显式引用而非数据库外键：桥接 Bot 必须把规范键原文写入对侧内容并按精确键查重或更新，不做模糊推断。
- 两侧状态可以长期并存且不一致（例如 Orca Item 已 `done` 而 Matter 工单仍在 `in_review` 且无交付物）；对齐需要主人或桥接 Bot 显式调用目标系统并满足其前置条件。
- 幂等责任落在各入口：Webhook 接收方必须按 `matter-webhook-id` 去重并为派生写入复用稳定 `requestId`；Orca Item 创建无幂等键的缺口由桥接 Bot 先查后写承担。
- 审批不会自动重发或重复弹窗：`requestPermission` 过期或取消后 fail-closed；需要主人长时决策时，在审批关闭后再转为 Orca `needs_you`，租约、审批与结果仍各自留痕。
