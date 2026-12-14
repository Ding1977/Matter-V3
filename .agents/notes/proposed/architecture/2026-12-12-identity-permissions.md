# Agent Note: 身份与权限（P4）

Status: proposed

## Problem

DSH 0.3 没有 accounts / workspaces / orgs 包；`PrincipalMap` 只有 `owner`，`remote-access` 对 `owner` 永不放行检查。Matter 需要多成员、角色、邀请、PAT，并保证 Agent 与 Human 同等身份。

另一个硬事实：`dsh-api-remote-access` 0.3 明确把 `session/attachment` 当作整个附件库的访问，不是单会话；同一 Host 下不同成员可能通过 `sessionId` 读到别人的图片。单 home + 多成员不能直接依赖这个面。

## Decision

### D1 · Principal

| Principal | 谁 | 权限来源 |
|---|---|---|
| `owner` | 部署所有者 / 破窗 | DSH 保留，绕过策略 |
| `member` | 人类或 Agent：`{ kind: "member", id, memberKind }` | 工作区角色 + 项目成员 + 令牌 scope |
| `service` | 内部后台 | 固定内部权限，不暴露网络 |

`memberKind` 只用于显示与审计，不参与授权。Agent 与 Human 走同一张成员表、同一套邀请、同一套角色。

### D2 · 表

| 表 | 关键列 |
|---|---|
| `user` | `id, email, name, password_hash, status, kind` |
| `workspace` | `id, name, slug, settings_json` |
| `member` | `workspace_id, user_id, role` |
| `invite` | `workspace_id, email, role, token_hash, expires_at` |
| `auth_session` | `user_id, token_hash, expires_at, revoked_at` |
| `personal_token` | `user_id, name, scopes_json, token_hash, expires_at` |
| `external_identity` | `member_id, provider, external_id, login, verified_at`（可选外部账号映射，Human 与 Agent 对称绑定，供 GitHub 等外部同步投射，见 [`2026-12-14-dsh-workflow-and-github-sync.md`](2026-12-14-dsh-workflow-and-github-sync.md)） |

### D3 · 认证

| 场景 | 流程 |
|---|---|
| 首次部署 | `/setup` 创建 owner 账号与工作区 |
| 邀请成员 | admin 生成邀请链接；人或 Agent 设密码或领 PAT |
| 日常登录 | 邮箱 + 密码 → 服务端会话 Cookie |
| Agent / CLI | PAT（Bearer）→ `member` + scope |
| 桌面本地模式 | 保留 DSH 启动 token 换 Cookie，仅回环 |
| 登出 / 撤销 | 删除会话；PAT 立即失效 |

传输层接 `dsh-host-authentication-token` 与 `dsh-client-connection`；账号、密码、邀请、PAT 由 Matter 自建。密码用 Argon2id；Cookie HttpOnly / Secure / SameSite=Lax；mutation 加 CSRF 双提交 token。

### D4 · 授权

角色：`owner` / `admin` / `member` / `viewer`。资源种类：`workspace` / `project` / `issue` / `document` / `session`。

| 动作 | owner | admin | member | viewer |
|---|---|---|---|---|
| 工作区设置 | ✅ | ✅ | ❌ | ❌ |
| 邀请 / 移除成员 | ✅ | ✅ | ❌ | ❌ |
| 建 / 归档项目 | ✅ | ✅ | ✅ | ❌ |
| 建 / 改工单、文档 | ✅ | ✅ | ✅ | ❌ |
| 删除 / 彻底删除 | ✅ | ✅ | 仅自己创建 | ❌ |
| 评论 / @ | ✅ | ✅ | ✅ | ✅ |
| 查看私有文档 | ✅ | ✅ | 被授权时 | 被授权时 |
| 管理令牌 | ✅ | ✅ | 仅自己 | 仅自己 |

执行点：Gateway 用 `ctx.remoteAccess.decide()`；controller 的进程内入口问同一策略；列表用 `allows()` 过滤；实时事件按订阅者资源过滤。策略判定读内存快照，成员 / 角色变更调用 `invalidate(principal)`。

### D5 · Agent 与 Human 同等

Agent 被邀请为 `member` 就拥有 `member` 的全部权限；被授予 `admin` 就拥有 `admin` 的全部权限。需要收窄时用 PAT scope，scope 对人也同样适用。

实施者不得关闭自己实施的单，这条四眼原则按关系执行，不按物种；Agent 若被授予 Lead 角色，可以履行 Lead 的关单动作。

### D6 · 附件隔离

Matter 的文档附件不依赖 DSH 的 `session/attachment` 面，而是走 `@matter/storage-media`：媒体元数据在 Matter 库，二进制在对象存储，下载按 Matter 资源权限鉴权。

DSH 的 `session/attachment` 只对 `owner` 开放；非 owner 成员不暴露该 Remote 面。P0 已核实：该接口的 `sessionId` 只用于 Gateway 的资源检查，handler 既不校验会话存在，也不校验图片属于该会话；因此单 home 下不能靠 session 资源隔离附件。若未来需要成员查看 Agent 会话截图，另建 Matter 媒体副本与 ACL，不复用 DSH 的 store-wide 语义；必须用 DSH 原生图片读取时，每成员独立 `DSH_HOME`。

### D7 · 门禁

| 门禁 | 判红 |
|---|---|
| 授权分支 | 授权路径出现 `memberKind`、`kind === "agent"` |
| 写入口 | controller 写方法未调用策略 |
| 列表过滤 | 列表返回未授权条目 |
| 实时过滤 | 事件发送前未按订阅者资源检查 |
| 撤权 | 成员 / 角色变更后未 `invalidate`，或旧快照继续放行 |
| 密码 / 令牌 | 明文存储、无过期、无撤销 |
| 附件 | 非 owner 能通过 `session/attachment` 读图 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 每成员独立 DSH home | 隔离最强，但会话、凭据、工作目录、备份都要复制一套；成本与升级面成倍。 |
| 只用 DSH `owner`，不做成员 | 无法多人协作；所有请求都是 owner，审计没有真实 actor。 |
| 给 Agent 单独 principal kind | 授权会出现物种分支；与「Agent 与 Human 同等」冲突。 |
| 直接复用 `session/attachment` 做文档附件 | store-wide 语义会泄漏跨成员图片；权限无法按文档收敛。 |
| 一开始做 per-item ACL | 角色 + 项目成员已覆盖当前场景；per-item ACL 会让权限模型翻倍。 |

## Consequences

正向：

- 成员、角色、邀请、PAT 由 Matter 拥有，DSH 只负责传输认证。
- Agent 与 Human 同一身份模型，授权只有一条路径。
- 附件走 Matter 媒体与 ACL，不继承 DSH 的 store-wide 语义。
- 撤权有 `invalidate` 与实时过滤两个执行点。

代价与风险：

- 自建账号 / 密码 / 邀请 / PAT 是安全敏感面；需要审计、限流、密码策略与恢复流程。
- 单 home 下 DSH 的 session / 工作目录仍可能被同 host 的其他成员看到；P4 必须实测并在必要时限制 Remote 面。
- 角色与项目成员的组合会出现边界情况；需要权限矩阵测试覆盖。
- 附件另建存储会增加上传、清理、备份的工作。

验证要求：

- 两个非 owner principal 跑完整权限矩阵；同一角色的人与 Agent 结果一致。
- 撤权后下一次请求与下一条事件都不可见。
- 非 owner 无法通过 `session/attachment` 读取他人图片。
- 登录失败限流、PAT 过期、会话撤销各有一个负例。
