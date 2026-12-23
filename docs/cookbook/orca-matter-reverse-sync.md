# 从 Orca 反向创建 Matter 工单并双向追踪

## 你会得到

一台临时 loopback `matter-server`（临时 SQLite、端口 `34872`）上，经真实 linmo stdio MCP 桥（`matter-mcp-bridge`）完成 Orca → Matter 反向通道：一句话建工单并指派、写 Orca 来源评论、发频道 request 并 `linkIssue` 到工单、用 `matter_watch` 回拉创建/状态/失败事件；同一 `requestId` 与 `since` 重试不重复写入，游标保留期过期时按 `reset` 从 0 恢复。全程不触碰生产 Matter 数据、生产令牌或固定端口 `3211` / `63564`。

## 前置条件

- macOS 本机，Node 24+、Corepack pnpm 10.34.9，在仓库根目录执行过 `pnpm install`。
- 本机存在 linmo 的 Matter MCP stdio 桥：`/Users/dylan/.orca/bots/linmo/skills/matter-mcp-bridge/bridge.mjs`（可用 `MATTER_MCP_BRIDGE` 覆盖路径）。桥只从环境变量或临时 `0600` 令牌文件读取临时 PAT。
- Orca CLI 可用；`orca bot item add/comment` 只能在 linmo 自己的 bot chat 中执行（worker 会话调用会返回 `Only a bot writes items, from one of its own chats.`）。
- 端到端脚本拒绝 `3211`、`63564`、`34871`，默认端口 `34872`（用 `MATTER_REVERSE_PORT` 覆盖）；临时目录在退出时删除。

## 步骤

### 1. 运行反向创建端到端 smoke（已实跑）

```sh
node scripts/orca-reverse-e2e.mjs
```

脚本内部：`matter-server admin bootstrap` 建临时 owner 与两个 agent 成员，经 owner API 签发最小权限业务 PAT（bridge）与 `channel.work` PAT（worker），把 bridge PAT 写入临时 `0600` 文件，然后启动 `bridge.mjs` 发送 JSON-RPC 调用；期间通过 Worker RPC 完成 `registerWorker → inbox → accept → fail`。本机实跑输出（2026-12-23）：

```text
PASS bridge initialize 正常 · server=matter-mcp
PASS bridge tools/list 暴露 7 个 Matter MCP 工具 · matter_issue,matter_project,matter_doc,matter_comment,matter_timeline,matter_channel,matter_watch
PASS bridge 创建频道 CHN-1 · id=CHN-1
PASS 一句话建工单并指派 ISS-1 · id=ISS-1
PASS 同一 requestId 重试返回同一工单 · id=ISS-1
PASS 重试后工单列表只有 1 条 · count=1
PASS 工单读回指派人与 Orca 来源引用 · assignees=["USR-3"]
PASS Matter 评论可见 Orca 来源键 · id=CMT-1
PASS 同一 requestId 重试评论返回原评论 · id=CMT-1
PASS 重试后评论列表只有 1 条 · count=1
PASS 一句话发频道 request 并派给 Matter worker · handoff=DSP-1
PASS 同一 requestId 重试返回同一 Handoff · handoff=DSP-1
PASS 重试后频道 request 消息只有 1 条且含 ISS-1 · count=1
PASS Handoff linkIssue 写入 linkedIssueId · linkedIssueId=ISS-1
PASS getHandoff 读回双向结构引用 · linkedIssueId=ISS-1
PASS matter_watch 拉回创建/关联事件 · channel/created,channel/participant-added,issue/created,handoff/queued,handoff/reference-linked
PASS matter_watch 游标推进且不报 reset · next=5
PASS 同一 since 重试拉取结果一致 · events=5
PASS 工单状态推进到 in_progress · status=in_progress
PASS matter_watch 回拉状态变更 issue/status · issue/status
PASS Worker RPC inbox 看到 DSP-1 · inbox=["DSP-1"]
PASS Worker RPC accept 获得租约 · leaseVersion=1
PASS Worker RPC fail 进入 failed · status=failed
PASS matter_watch 回拉失败事件 handoff/leased + handoff/failed · handoff/leased,handoff/failed
PASS handoff/failed 事件实体为 DSP-1 · {"kind":"handoff","id":"DSP-1"}
PASS 失败事件同一游标重试结果一致 · events=2
PASS 失败终态保留 linkedIssueId 与错误码 · status=failed linked=ISS-1
PASS 令牌明文不进入 server 日志与 SQLite 文件 · leaks=0

28 passed, 0 failed
```

### 2. Orca Item 侧双向留链（需在 linmo 的 Home Chat 执行；本 worker 会话未验证）

桥接 Bot 在 linmo 的 bot 会话里按同一逻辑意图只写一次 Matter；创建 Orca Item 前先按已有 `ISS-<n>` 精确字面量查重，命中就更新原 Item，不重复 `add`：

```sh
# 1) 建前按已有引用查重（输出含 description / links）
orca bot item list --bot linmo --all --json

# 2) 新建 Item 追踪该 Matter 工单（描述写原生键 ISS-1；可同时挂 dispatch/PR/URL）
orca bot item add --title '反向创建：登录超时' \
  --description 'Matter 工单 ISS-1 · 来源 Orca Home Chat（linmo）' \
  --done-means 'Matter 工单 ISS-1 完成并回写结果' \
  --link 'dispatch:ctx_<worker-id>' --json

# 3) 或对已有 Item 追加链接与评论（写前带 --expected-version）
orca bot item comment <n> --text 'Matter 工单 ISS-1 已创建并指派；来源引用已写在工单评论。' --json
orca bot item show <n> --json
```

Matter 侧来源用 `matter_issue { action: "get", issueId: "ISS-1" }` 的正文与 `matter_comment { action: "list", entityKind: "issue", entityId: "ISS-1" }` 核对（含 `Orca Item (host=..., uid=...)`）；Orca 侧用 `orca bot item show <n>` 核对描述/评论含 `ISS-1`。桥接 Bot 的完整可复制调用约定见 linmo 的 `skills/matter-mcp-bridge/SKILL.md`「反向创建与追踪（L2-3）」。

### 3. 清理检查

```sh
lsof -nP -iTCP:34872 -sTCP:LISTEN
```

应无输出；临时目录在脚本退出时删除。

## 验证

1. 第 1 步退出码 0，末尾输出 `28 passed, 0 failed`；逐项应看到：
   - 一句话建单 `ISS-1`，同 `requestId` 重试仍是 `ISS-1` 且 list 只有 1 条；`get` 读回 `assignees` 与正文 `Orca Item` 来源引用；
   - 来源评论 `CMT-1` 幂等重试不新增；频道 request `DSP-1` 幂等重试不新增 request 消息；`linkIssue` 与 `getHandoff` 读回 `linkedIssueId=ISS-1`；
   - `matter_watch` 首批事件含 `channel/created`、`issue/created`、`handoff/queued`、`handoff/reference-linked`，同 `since` 重放结果完全一致；`issue/status`、`handoff/leased`、`handoff/failed` 在推进后的批次出现，失败事件实体为 `DSP-1`，工单引用仍保留；
   - 令牌明文不出现在 server 日志与 SQLite 文件（`leaks=0`）。
2. 第 3 步 `lsof` 无输出，表示临时 loopback 服务已退出。
3. 第 2 步在 linmo bot chat 执行后，`orca bot item show <n>` 应显示描述/评论中的 `ISS-1`，且 Orca Item 不重复；本 worker 会话因非 bot 身份未能自动执行该步。

## 失败与恢复

- 端口被占用 → 用 `MATTER_REVERSE_PORT=34873 node scripts/orca-reverse-e2e.mjs`，不要改回生产端口 `3211` 或 DSH Web `63564`。
- 找不到桥脚本 → 用 `MATTER_MCP_BRIDGE=/path/to/bridge.mjs` 指定本机 `matter-mcp-bridge` 路径。
- 工单 / 请求被重复创建 → 检查重试是否复用了同一 `requestId`；每个逻辑意图生成新 id，重试不得换 id，也不要跨意图复用。
- `matter_watch` 返回 `reset: true` → `next` 已为 `0`；先全量重读工单/频道，再从 `since: 0` 继续，不要把旧游标写回。
- `matter_watch` 调用失败或超时 → 保留上次成功的 `next`，用同一 `since` 重试并按事件 `seq` 去重；失败时不要推进游标。
- `orca bot item add` 报 `Only a bot writes items` → 在 linmo 的 bot chat 执行，或由 linmo 用 `orca bot item comment/set` 更新已有 Item。
- 令牌泄漏断言失败 → 立即停止临时服务并清理临时目录，只用临时数据库/临时令牌；生产令牌只放环境变量或 `0600` 文件，不进仓库、日志或聊天。

## 延伸

- 关联键、字段归属、状态映射、幂等重放与审批分工：[Orca 互通](../subsystems/orca-interop.md)
- 反向创建与 `matter_watch` 可靠性决策：[Orca 反向创建与追踪](../../.agents/notes/implemented/architecture/2026-12-23-orca-reverse-creation.md)
- 关联与回写契约理由：[Orca 与 Matter 关联与回写契约](../../.agents/notes/implemented/architecture/2026-12-23-orca-matter-linkback-contract.md)
- MCP 工具契约与限制：[MCP 工具面](../subsystems/mcp.md)；事件流游标：[实时协作](../subsystems/realtime.md)
- 桥 worker 常驻、断线重连与失败/死信恢复：[验证 Orca 桥 worker 端到端闭环与故障恢复](orca-bridge-worker-smoke.md)
