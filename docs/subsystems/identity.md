# 身份与权限

## 职责

把「谁能做什么」做成可判定的纯函数：角色 × 动作矩阵、令牌 scope 与资源成员角色收窄、逐资源授权、列表可见性谓词、成员快照；成员、邀请、角色、账号启停、会话、令牌、组织资料、资源授权与外部身份的管理规则由 `@matter/identity-controller` 的 `IdentityControllerService` 执行。这一页只写当前契约；客户端页面见包 README。

## 类型定义

`@matter/vocab` 提供以下词表，全部为字面量联合：

| 词表 | 取值 |
|---|---|
| `MEMBER_ROLES` | `owner` / `admin` / `member` / `viewer` |
| `MEMBER_KINDS` | `human` / `agent`（只用于显示与审计，**不参与授权**） |
| `RESOURCE_KINDS` | `workspace` / `project` / `issue` / `document` / `session` / `channel` |
| `CHANNEL_PARTICIPANT_ROLES` | `owner` / `worker` / `observer`（资源级成员角色，不能放大工作区角色） |
| `TEAM_ROLES` | `lead` / `member`（资源级成员角色，不能放大工作区角色） |
| `TEAM_VISIBILITIES` | `workspace` / `private` |
| `AUTHORIZATION_ACTIONS` | `<资源>.<动作>` 形式，共 26 条；含 `project.create` / `project.write` / `project.archive`、`channel.read` / `channel.post` / `channel.manage`、`team.create` / `team.manageOwn` / `team.manageAny` / `team.archive` 与 `member.setRole` / `member.setStatus` / `identity.manageOwn` / `identity.manageAny` |
| `TOKEN_CAPABILITY_SCOPES` | `channel.work`（worker 控制面能力 scope，不是业务授权动作） |
| `TOKEN_SCOPES` | 全部 `AUTHORIZATION_ACTIONS` 加 `TOKEN_CAPABILITY_SCOPES`；`isTokenScope()` 校验令牌 scope 值 |

`@matter/identity` 提供域操作与两个哈希接缝：`createOwner` / `createWorkspace` / `getWorkspace` / `updateWorkspace` / `addMember` / `setRole` / `removeMember` / `listMembers` / `resolvePrincipal` / `authenticate` / `setPassword` / `hasResourceGrant`，以及 `PasswordHasher`（当前 scrypt 实现，记录算法与参数）与 `hashToken`。`createPersonalToken` 只接受 `@matter/vocab` `TOKEN_SCOPES` 中的 scope；`verifyPersonalToken` 原样返回 token scopes 供入口收窄。管理操作还包括 `setAccountStatus`、`listInvites` / `revokeInvite`、`listSessions` / `revokeSession`、`listPersonalTokens` / `rotatePersonalToken`、`linkExternalIdentity` / `listExternalIdentities` / `unlinkExternalIdentity`。最后一名 owner 不能降级、移除或停用；移除成员与停用账号会撤销该账号的全部会话与个人令牌；无密码账户不能解绑唯一外部登录方式。新设密码（创建 owner、接受邀请、修改或重置）经过 `assertPasswordPolicy`：最少 8、最多 256 字符；`setPassword` 同时撤销该账号的全部会话与个人令牌。

调用者身份：`@matter/identity` 通过 `PrincipalMap` 声明 `matter-member`（`{ kind, memberId, workspaceId, role, tokenId?, scopes? }`），并提供 `actorOfInvocation(invocation, fallback)`——三个控制器的 `CallerResolver` 接收 `ctx.invocation`，无调用信息或 `owner` 回退部署所有者，`matter-member` 映射为 `{ kind: "member", actorId, workspaceId }`，其它种类抛 `identity/unknown-principal`。PAT 认证的 principal 带 `tokenId` 与非空 `scopes`；Cookie 会话和空 scope 令牌不带 `scopes`，等价于角色全权。

认证 provider：`@matter/auth-host` 是 Cordis host 插件（`inject = ["connection.authentication", "matterDb", "remoteAccess"]`），做三件事：
- 在 `connection.authentication` 上注册 `AuthenticationProvider`：优先读 `Authorization: Bearer <pat>` 经 `verifyPersonalToken` 校验；没有 Bearer 时读 `matter_session` Cookie 经 `verifySession` 校验；再经 `resolvePrincipal` 建一个携带 `matter-member` principal 的 `Peer`（PAT 的 `tokenId` 与非空 `scopes` 随 principal 传递）。无凭证或验证失败返回 `undefined` 让下一个 provider 继续。
- 在 `remoteAccess` 上注册 `matter-member` 策略：端点 → 授权动作映射的唯一真源在 `@matter/authorize` 的 `endpoints.ts`（`matterProjects/update` 与 `setMembers` 用 `project.write`，`archive` 与 `unarchive` 用 `project.archive`），`bindings(principal)` 用 `allowedEndpoints(role, scopes)` 过滤出该角色与令牌 scope 允许的端点并在 `global` 返回一条 binding；`@matter/auth-host` 只重导出映射。有测试读各 controller 源码的 `@Remote` 核对映射无遗漏。独立数据服务也用同一映射按 Bearer PAT 鉴权，见[独立数据服务](standalone-server.md)。
- 有 `webServer` 时（`ctx.inject(["webServer"])`，无 webserver 的 CLI/Electron host 不受影响）注册浏览器登录路由，全部 `auth: "anonymous"` 由 Matter 自己验 Cookie：`POST /matter/auth/setup`（空库建 owner 并写会话 Cookie；非空库 409）、`POST /matter/auth/login`、`POST /matter/auth/password`（CSRF 保护，校验旧密码后换新密码并撤销全部会话与令牌）、`POST /matter/auth/logout`、`GET /matter/auth/me`、`POST /matter/auth/invites`、`POST /matter/auth/invites/accept`。登录与邀请接受按客户端地址做内存固定窗口限流（默认每分钟 10 / 20 次失败），超额返回 429 与 `Retry-After`，成功后清空计数。

Cookie 与 CSRF：`matter_session` 是 `HttpOnly; SameSite=Lax; Path=/`（webserver 为 HTTPS 时加 `Secure`）的会话令牌，值就是 `login` 签发、库里只存 sha256 的明文；`matter_csrf` 是 `SameSite=Lax` 可读的双提交令牌。已登录后的写路由（`logout`、`invites`）要求 `x-matter-csrf` 请求头与 `matter_csrf` Cookie 常量时间相等，否则 403。登出撤销会话并清空两个 Cookie。前后没有会话的 `setup` / `login` / `invites/accept` 靠 `SameSite=Lax` 与 JSON 请求体约束。

认证原语：`createInvite` / `acceptInvite`（邀请兑换，一次性）、`login` / `verifySession` / `logout` / `logoutAll`（会话）、`createPersonalToken` / `verifyPersonalToken` / `revokePersonalToken`（PAT）。三者的明文都只出现在创建返回里，库里只有 `sha256`。

存储侧有五个端口：`users`（账号，含 `count()` 供首次部署 guard）、`workspaces`（工作区 / 组织资料 / 成员 / 邀请）、`sessions`（登录会话 / PAT）、`externalIdentities`（外部账号绑定）、`resourceGrants`（逐资源显式授权）。迁移 v5 建七张身份表：`user` / `workspace` / `member` / `invite` / `auth_session` / `personal_token` / `external_identity`；统一 v27 迁移收敛团队、逐资源授权 `resource_grant`、项目 v3 字段与 `saved_view`；v28 建 `agent_channel_worker`（成员 presence），v29 建 `agent_registration_code`（一次性注册码只存哈希），v30 建 `session_link`（`(handoff_id, session_id)` 主键、按 issue 索引）。旧主线 v14–v17 与通道 v14–v24 分叉版本由启动时 schema reconciliation 幂等补齐。

`@matter/authorize` 提供以下接口面：

| 导出 | 契约 |
|---|---|
| `cellOf(action, role)` | 返回矩阵格：`allow` / `deny` / `own` / `granted` |
| `decide({ role, action, ownership?, granted? })` | 只按角色 × 动作矩阵判定，返回 `{ allowed, reason }`；矩阵外动作返回 `unknown-action` |
| `decideRequest({ role, scopes?, action, ownership?, granted?, resource? })` | 统一判定：矩阵 → 非空 scope 收窄（拒绝 `reason: "scope"`）→ 资源成员角色（拒绝 `reason: "resource-role"`） |
| `scopeAllows(scopes, action)` | 空或未传 scope 放行；非空 scope 要求包含该动作 |
| `resourceAllows(resource, action, workspaceRole?)` | 资源成员角色规则：通道 `owner` 可 read/post/manage、`worker` 可 read/post、`observer` 只可 read；团队 `team.manageOwn` 要求 lead 或 owner/admin 绕过；非成员 `role: null` 拒绝通道动作 |
| `filterVisible({ role, scopes?, items, factsOf })` | 列表谓词，只按 `document.viewPrivate` 收窄 |
| `allowedEndpoints(role, scopes?)` | 端点→动作映射过滤出角色与 scope 允许的端点 |
| `createMembershipCache()` | 快照 + `invalidate(principalId)`，每次真正撤销 bump `version()` |

## 语义

**矩阵是逐格转录，不是规则推导。** `matrix.ts` 的 `MATRIX` 与身份笔记 D4 表一一对应；`tests/matrix.spec.ts` 保留第二份抄本，两边不一致时以失败的 diff 呈现，而不是两份互相印证的代码。

**令牌 scope 只收窄、不放大。** 非空 `scopes` 白名单把令牌限制为角色本来就允许的动作子集；`channel.work` 只作 worker 控制面能力 scope，不能代替 `channel.read` 等业务动作。`createPersonalToken` 拒绝不在 `TOKEN_SCOPES` 中的 scope 值。独立数据服务、MCP、SSE 与 DSH Remote 策略都调用同一判定。

**最小权限 PAT 分面：业务 PAT 与 `channel.work` PAT。** 业务 PAT 的 `scopes` 从 `AUTHORIZATION_ACTIONS` 取子集（或空 scopes 继承角色全权），由 `decideRequest({ role, scopes, action })` 在角色矩阵之后收窄，覆盖 `/api/*` 业务端点、MCP 工具与资源、SSE 与 DSH Remote；拒绝保留 `details.reason: "scope"`（MCP 为工具错误）。`channel.work` 属于 `TOKEN_CAPABILITY_SCOPES`，只授权 Worker 控制面 `/api/v1/agent-worker`，不进入业务动作矩阵，持有 `channel.work` 的令牌调用业务端点、MCP 工具或业务读面时被 scope 拒绝；两种令牌的签发与默认值见 Agent 入职段。Orca 启动器插件不持有业务 PAT，只把 `MATTER_TOKEN` 注入 DSH Web 子进程（插件边界见 [Orca 客户端接入 Agent Note](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)）。

**浏览器来源由显式 CORS 白名单约束，不是授权来源。** `allowedOrigins`（部署环境 `MATTER_ALLOWED_ORIGINS`，精确来源列表或显式 `*`）只由 MCP HTTP 组合对 `/mcp`、`/channels`、`/matter/auth/*`、Agent 读模型/事件流与 `OPTIONS` 放行；未列入来源的预检返回 403 `cors/forbidden`，`/api/*` 不发送 CORS 头。每个请求仍按 Bearer PAT 或同源 Cookie 做认证与授权，CORS 不替代 `decideRequest`；细节见 [MCP 工具面](mcp.md) 与 [独立数据服务](standalone-server.md)。

**资源成员角色在工作区角色之后收窄。** 现有实例上的 `channel.read` / `channel.post` / `channel.manage` 先过工作区矩阵与 scope，再按 `agent_channel_participant.role` 判定；不在通道中的调用者拒绝。团队 `team.manageOwn` 传入 `{ kind: "team", role: "lead" | "member" | null }`：lead 允许，owner/admin 绕过，其余拒绝；团队读面按 `teamVisible` 与 `teamScopeVisible` 过滤（owner/admin 全见，workspace 可见团队对全员可见，private 团队仅名册成员）。集合列表不传资源实例，由列表按同一资源角色规则过滤。团队及其他资源类型沿用这一形状，各自拥有独立角色词表。团队域、存储与 `matterTeams` 端点见[团队](teams.md)。

**`own` 格的默认值是拒绝。** `entity.deleteOwn` 只有 `ownership === "own"` 才放行；传 `"unknown"` 与不传等价，都按「别人的资源」处理——调用方说不清归属时没有删除权。

**`granted` 格由逐资源授权打开。** `document.viewPrivate` 对 `member` / `viewer` 需要 `resource_grant` 中存在 `(workspace, "document", documentId, userId, "document.viewPrivate")` 行；授予与撤销立即生效。授权管理用 `matterIdentity/listResourceGrants` / `grantResource` / `revokeResource`，端点为 `workspace.settings`（owner / admin）；被授权者仍受工作区角色与令牌 scope 约束（收窄令牌也须含 `document.viewPrivate`）。未授权的私有文档在列表、树、`get`、编辑器、引用与事件流中都按不存在处理（`document/not-found` 或 `unavailable`），不返回标题或正文；项目 / 工单 / 文档的团队可见性仍先过 `teamScopeVisible`。

**Agent 与 Human 同权是结构性的。** `decide` 的入参里没有成员种类，`MEMBER_KINDS` 只出现在显示层；`verify-matter-authorization-branch` 会在授权源码里出现 `memberKind` / `kind === "agent"` 这类分支时判红。

**Agent 入职与一次性注册码。** `matterIdentity/registerAgent`（`member.invite` + `channel.manage`，调用者须为该频道 owner）在单个事务中创建 `kind=agent` 成员、最小权限个人令牌（worker 默认 `channel.work`，observer 默认 `channel.read`）并写入频道参与者；角色治理与人类成员相同，失败整体回滚。`matterIdentity/createAgentRegistrationCode` 为频道 owner 签发一次性注册码（明文只返回一次、库中只存 sha256，默认 10 分钟、单次消费）；匿名 `POST /api/v1/agent-register` 经 `redeemAgentRegistrationCode` 原子兑换成员、令牌、频道参与者与可选 Worker 注册，重复/过期/未知码分别返回冲突或无效请求。`matterIdentity/listAgentChannels` / `listMemberChannels` 返回调用者可见频道的参与者行，并标注已注册 Worker 的在线状态。

**错误基础类不依赖 DSH。** `PrincipalError` 是 Matter 自有 `Error` 子类并携带 `code`；`StorageError` 与 `EventError` 同口径，独立服务因此不引入 `@deepseek-ai/dsh-error`。

**撤权立即生效。** 成员或角色变更调用 `invalidate(principalId)`：下一次 `get` / `snapshot` 必然未命中，`version()` 递增，持有旧快照的调用方可以据此发现过期。

管理面：`@matter/identity-controller` 的 `IdentityControllerService` 提供 `whoami`、组织资料 `getWorkspace` / `updateWorkspace`、成员与邀请管理、角色与账号启停、密码 `changeOwnPassword` / `resetUserPassword`、Agent 入职 `registerAgent` / `createAgentRegistrationCode` / `listAgentChannels` / `listMemberChannels`、成员目录 `listMemberDirectory` 与详情 `getMemberProfile`、个人令牌 / 会话的自助与管理员端点、资源授权与外部身份绑定（`matterIdentity/*`），相关端点映射在 `@matter/authorize` 的 `endpoints.ts`；`IdentityError` 与 `StorageError` 由 `identityFailureOf` 映射为 `identity/forbidden` / `identity/not-found` / `identity/conflict` / `identity/invalid-request`。组织资料与授权管理写 `workspace/updated` / `resource/granted` / `resource/revoked`，密码与身份写操作写 `member` 实体的 `activity` 记录（`member/invited` / `member/role-changed` / `member/removed` / `account/status-changed` / `password/*` / `token/*` / `session/*` / `external-identity/*`）。

**成员目录与详情聚合（`matterIdentity/listMemberDirectory` / `matterIdentity/getMemberProfile`，端点动作 `resource.view`）。** DTO 为 `MemberDirectoryDto { entries, channelsVisible }`、`MemberDirectoryEntryDto { member, joinedAt?, isSelf, channels, worker?, lastActiveAt?, emailRedacted? }`、`MemberWorkerDto { registered, online, runtime?, lastHeartbeatAt?, workerId? }`、`MemberProfileDto extends MemberDirectoryEntryDto { email?, emailMasked, tokenCount?, sessionCount?, externalIdentities?, activity }` 与 `MemberActivityItemDto { seq, event, actorId, at }`（不含 `payload`），均从 `@matter/identity-controller/types` 导出且不改 `MemberDto` / `MemberChannelDto` / `WhoAmIDto`。`joinedAt` 取工作区成员关系的 `member.created_at`（`tx.workspaces.listMembers`）；`lastActiveAt` 取 `ActivityStore.latestAt("member", userId)`，即 `activity` 表 `entity_kind = "member"` 且 `entity_id = userId` 行的 `max(at)`（无行时省略，与 `seq` 顺序无关）；`activity` 取 `listNewest("member", userId, { limit: 10 })` 的最新在前安全切片。`channels` 与顶层 `worker` 复用 `listMemberChannels` 的可见频道遍历，`worker.online = now - lastHeartbeatAt <= CHANNEL_WORKER_ONLINE_TTL_MS`（60 秒）；调用者缺少 `channel.read`（含窄 scope PAT）时不抛错，返回 `channels: []`、`channelsVisible: false` 且省略 `worker`。完整 `email` 仅本人（`isSelf`）或 `identity.manageAny` 可见；其余调用者看到打码地址（本地名首字符 + `***` + `@domain`，单字符本地名或无 `@` 退化为 `***`），目录条目的 `member.email` 替换为同一打码值并标记 `emailRedacted: true`，详情 `emailMasked` 恒有而 `email` 仅在可见时出现。`tokenCount` / `sessionCount` 仅在 `token.manageAny` 或本人 `token.manageOwn` 时返回（未撤销且未过期的个人令牌 / 登录会话计数）；`externalIdentities` 仅在 `identity.manageAny` 或本人 `identity.manageOwn` 时返回；其余情况省略字段。`getMemberProfile` 先确认目标为同工作区成员，未知或跨工作区 `userId` 返回 `identity/not-found`；新端点为纯读取，不写 `activity` 或 outbox。

## 已知限制

- 没有邮件发送；邀请链接、邀请令牌与密码重置由调用方或管理员离线送达。
- 登录路由是 JSON API，不带浏览器 HTML 表单。
- 组织（`workspace`）首期仍是一台服务实例一个组织；多组织路由与跨组织切换后置。
- 逐资源授权首期只用于文档私有可见性；通道参与者与通道资源的读路径由频道参与关系和 `@matter/authorize` 判定；后续可将 `resource_grant` 扩展到团队/通道资源。
- 注册码自注册帮助文档与 CLI 凭据落盘流程仍需部署方配置；匿名兑换只返回一次令牌，重试需重新签发注册码。
- 外部身份只提供管理员/自助绑定与解绑；OIDC 登录协议与回调由 `@matter/auth-host` + `@matter/mcp/http` 提供（未配置 issuer 时关闭）。
- CORS 没有通配默认：未配置 `MATTER_ALLOWED_ORIGINS` 时浏览器跨源预检全部拒绝；原生客户端与 Orca 启动器插件不依赖浏览器跨域访问。
- Orca 启动器插件不是 Identity 或数据 API 的调用方：它只启动 DSH Web 并把 `MATTER_TOKEN` 注入其子进程，不持有或签发业务 PAT；令牌仍由身份域签发、按哈希存储并在撤销后下一次请求失效。Matter 运行时审批权与 Orca Item 主人回答权的分工见 [Orca 互通](orca-interop.md)。
