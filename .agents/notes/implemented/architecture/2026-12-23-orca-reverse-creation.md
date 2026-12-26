# Agent Note: Orca 反向创建与追踪

Status: implemented

## Problem

L2-2 已规定 Matter 工单号 `ISS-<n>`、Handoff `DSP-<n>` 与 Orca Item `(host, item.uid)` 的关联键、字段归属、幂等与状态映射，但 Orca 侧还没有可执行的反向路径：桥接 Bot 需要在一句话里经 MCP 建工单并指派、发频道 request、把两边原生键写进对侧正文/评论，并在重试、重复事件和 outbox 保留期裁剪下可靠回拉状态与失败。约束是继续遵守 L2 边界：不改 Orca 核心、不新增 Matter schema 字段或专用 MCP 工具、不写生产 Matter 数据。

## Decision

- **反向创建继续复用现有 Matter MCP 工具。** 桥接 Bot（linmo）通过现有 `matter-mcp-bridge` 调用 `matter_issue/create`（稳定 `requestId` 幂等、`assignees` 指派）、`matter_comment/create`（把 `Orca Item (host, uid)` 原文写进工单评论）、`matter_channel/request`（正文含 `ISS-<n>` 与 Orca 引用）和 `linkIssue`（写 `linkedIssueId`）；Matter 侧不保存 Orca Item 字段，Orca 侧用 `orca bot item` 在描述/评论写 `ISS-<n>`，新建前按已有 `ISS-<n>` 精确字面量查重，命中就更新原 Item。
- **确定的幂等约定。** 每个逻辑意图派生一个稳定 `requestId`（例如 `orca:item:<uid>:issue`、`orca:item:<uid>:channel`），重试复用同值；Matter 的 `issue.create` / `comment` / `agent-channel.*` 幂等记录与 Orca 侧先查后写共同避免重复。
- **`matter_watch` 的可靠性语义。** `matter_watch/poll` 对 `since` 取非负整数、把 `limit` 钳制在 1–200（默认 50）；同一 `since` 重放是幂等只读，调用失败不推进游标；outbox 保留期裁剪导致欠账时返回 `reset: true` 且 `next: 0`，调用方全量重读后从 0 恢复，不再重试失效旧游标。`matter_watch` 只回拉 outbox 摘要事件，正文仍经 `matter_issue/get`、`matter_comment/list`、`matter_channel/read` 读取。
- **桥接 Bot 的执行规范与验证。** linmo 的 `matter-mcp-bridge` 技能记录反向创建/留链/游标恢复的可执行约定；仓库新增 `scripts/orca-reverse-e2e.mjs`，在临时 loopback `matter-server`（临时数据库、端口 `34872`、临时令牌，退出清理）上用真实 `bridge.mjs` 与 Worker RPC 实跑 28 项断言，覆盖幂等重试、双向留链、状态与失败事件回拉及令牌不落盘。

## Alternatives considered

- **新增专用反向创建 MCP 工具或 Matter 外部引用字段**：会扩大授权面与 schema/生成契约，也违反 L2 不新增跨系统外键的既有决定；现有工具 + 稳定 `requestId` + 原生键字面量已经足够，放弃。
- **在 Matter 侧保存 Orca Item 编号或镜像 Orca 状态**：把 Orca 本地编号或调度状态复制进 Matter 会制造第二份真相与同步冲突；关联只放在正文/评论与 `item_links`，放弃。
- **`reset` 时保持旧游标或返回空批次**：旧游标会让调用方永远卡在 `reset: true`，空批次会被误读成「没有新事件」；返回 `next: 0` 并让调用方全量重读后从保留下界恢复，放弃前两者。
- **不限制 `matter_watch` 页大小**：大 `limit` 会把整段 outbox 塞进一次 JSON-RPC 响应；默认 50、上限 200 由服务端钳制，调用方按 `next` 分页，放弃无上限。
- **加一个状态巡检 automation 自动反向唤醒**：L2 规划明确先不做自动巡检，反向事件仍由现有 Webhook → Orca `webhook.call` 通知 + 桥接 Bot 用 `matter_watch` 回拉；不在本阶段新增 automation，放弃。

## Consequences

- Matter MCP 工具面、权限表与数据库 schema 不变；代码改动仅为 `matter_watch` 参数/重置语义、工具描述与文档/技能补充。
- 反向创建仍是显式调用而非分布式事务：Matter 与 Orca 各自提交，任一侧失败都用同一 `requestId` 重试另一侧，不静默回滚。
- 令牌只保存在临时 `0600` 文件或环境变量，验证证据不包含明文令牌；真实 Orca Item 的创建/更新需在 linmo bot chat 执行。
- 新增回归测试 `packages/agent/mcp/tests/reverse.spec.ts` 与事件游标测试覆盖幂等重放、分页上限、保留期 reset 恢复；操作步骤与实跑输出见 [从 Orca 反向创建 Matter 工单并双向追踪](../../../../docs/cookbook/orca-matter-reverse-sync.md)。
