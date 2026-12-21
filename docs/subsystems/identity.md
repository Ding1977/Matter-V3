# 身份与权限

## 职责

把「谁能做什么」做成可判定的纯函数：角色 × 动作矩阵、列表可见性谓词、成员快照。这一页只写当前契约；成员管理页面在后续切片。

## 类型定义

`@matter/vocab` 提供四个词表，全部为字面量联合：

| 词表 | 取值 |
|---|---|
| `MEMBER_ROLES` | `owner` / `admin` / `member` / `viewer` |
| `MEMBER_KINDS` | `human` / `agent`（只用于显示与审计，**不参与授权**） |
| `RESOURCE_KINDS` | `workspace` / `project` / `issue` / `document` / `session` / `channel` |
| `AUTHORIZATION_ACTIONS` | `<资源>.<动作>` 形式，共 18 条；含 `project.create` / `project.write` / `project.archive` 与 `channel.read` / `channel.post` / `channel.manage` |

`@matter/identity` 提供域操作与两个哈希接缝：`createOwner` / `createWorkspace` / `addMember` / `setRole` / `removeMember` / `listMembers` / `resolvePrincipal` / `authenticate`，以及 `PasswordHasher`（当前 scrypt 实现，记录算法与参数）与 `hashToken`。

调用者身份：`@matter/identity` 通过 `PrincipalMap` 声明 `matter-member`（`{ kind, memberId, workspaceId, role, scopes? }`；`scopes` 来自 PAT，session 与空 scope 令牌省略），并提供 `actorOfInvocation(invocation, fallback)`——三个控制器的 `CallerResolver` 接收 `ctx.invocation`，无调用信息或 `owner` 回退部署所有者，`matter-member` 映射为 `{ kind: "member", actorId, workspaceId }`，其它种类抛 `identity/unknown-principal`。

认证 provider：`@matter/auth-host` 是 Cordis host 插件（`inject = ["connection.authentication", "matterDb", "remoteAccess"]`），做三件事：
- 在 `connection.authentication` 上注册 `AuthenticationProvider`：优先读 `Authorization: Bearer <pat>` 经 `verifyPersonalToken` 校验；没有 Bearer 时读 `matter_session` Cookie 经 `verifySession` 校验；再经 `resolvePrincipal` 建一个携带 `matter-member` principal 的 `Peer`。无凭证或验证失败返回 `undefined` 让下一个 provider 继续。
- 在 `remoteAccess` 上注册 `matter-member` 策略：端点 → 授权动作映射的唯一真源在 `@matter/authorize` 的 `endpoints.ts`（`matterProjects/update` 与 `setMembers` 用 `project.write`，`archive` 与 `unarchive` 用 `project.archive`），`bindings(principal)` 用 `decide` 过滤出该角色允许的端点并在 `global` 返回一条 binding；`matterChannels` 的 `channel.*` action 另按非空 PAT `scopes` 取交集，session 与空 scopes 沿用角色约定，项目引用等非频道端点不受 scope 限制；`@matter/auth-host` 只重导出映射。有测试读各 controller 源码的 `@Remote` 核对映射无遗漏。独立数据服务也用同一映射按 Bearer PAT 鉴权，见[独立数据服务](standalone-server.md)。
- 有 `webServer` 时（`ctx.inject(["webServer"])`，无 webserver 的 CLI/Electron host 不受影响）注册浏览器登录路由，全部 `auth: "anonymous"` 由 Matter 自己验 Cookie：`POST /matter/auth/setup`（空库建 owner 并写会话 Cookie；非空库 409）、`POST /matter/auth/login`、`POST /matter/auth/logout`、`GET /matter/auth/me`、`POST /matter/auth/invites`、`POST /matter/auth/invites/accept`。

Cookie 与 CSRF：`matter_session` 是 `HttpOnly; SameSite=Lax; Path=/`（webserver 为 HTTPS 时加 `Secure`）的会话令牌，值就是 `login` 签发、库里只存 sha256 的明文；`matter_csrf` 是 `SameSite=Lax` 可读的双提交令牌。已登录后的写路由（`logout`、`invites`）要求 `x-matter-csrf` 请求头与 `matter_csrf` Cookie 常量时间相等，否则 403。登出撤销会话并清空两个 Cookie。前后没有会话的 `setup` / `login` / `invites/accept` 靠 `SameSite=Lax` 与 JSON 请求体约束。

认证原语：`createInvite` / `acceptInvite`（邀请兑换，一次性）、`login` / `verifySession` / `logout` / `logoutAll`（会话）、`createPersonalToken` / `verifyPersonalToken` / `revokePersonalToken`（PAT）。三者的明文都只出现在创建返回里，库里只有 `sha256`。

存储侧有四个端口：`users`（账号，含 `count()` 供首次部署 guard）、`workspaces`（工作区 / 成员 / 邀请）、`sessions`（登录会话 / PAT）、`externalIdentities`（外部账号绑定）。迁移 v5 建七张表：`user` / `workspace` / `member` / `invite` / `auth_session` / `personal_token` / `external_identity`。

`@matter/authorize` 提供三个面：

| 导出 | 契约 |
|---|---|
| `cellOf(action, role)` | 返回矩阵格：`allow` / `deny` / `own` / `granted` |
| `decide({ role, action, ownership?, granted? })` | 返回 `{ allowed, reason }`；矩阵外动作返回 `unknown-action` |
| `filterVisible({ role, items, factsOf })` | 列表谓词，只按 `document.viewPrivate` 收窄 |
| `createMembershipCache()` | 快照 + `invalidate(principalId)`，每次真正撤销 bump `version()` |

## 语义

**矩阵是逐格转录，不是规则推导。** `matrix.ts` 的 `MATRIX` 与身份笔记 D4 表一一对应；`tests/matrix.spec.ts` 保留第二份抄本，两边不一致时以失败的 diff 呈现，而不是两份互相印证的代码。

**`own` 格的默认值是拒绝。** `entity.deleteOwn` 只有 `ownership === "own"` 才放行；传 `"unknown"` 与不传等价，都按「别人的资源」处理——调用方说不清归属时没有删除权。

**`granted` 格需要显式授权。** `document.viewPrivate` 对 `member` / `viewer` 是被授权时允许；`owner` / `admin` 直接允许。

**Agent 与 Human 同权是结构性的。** `decide` 的入参里没有成员种类，`MEMBER_KINDS` 只出现在显示层；`verify-matter-authorization-branch` 会在授权源码里出现 `memberKind` / `kind === "agent"` 这类分支时判红。

**错误基础类不依赖 DSH。** `PrincipalError` 是 Matter 自有 `Error` 子类并携带 `code`；`StorageError` 与 `EventError` 同口径，独立服务因此不引入 `@deepseek-ai/dsh-error`。

**撤权立即生效。** 成员或角色变更调用 `invalidate(principalId)`：下一次 `get` / `snapshot` 必然未命中，`version()` 递增，持有旧快照的调用方可以据此发现过期。

## 已知限制

- 没有密码重置与邮件发送；邀请链接由调用方送达。
- 登录路由是 JSON API，不带浏览器 HTML 表单；前端登录页在后续切片。
- 令牌 scope 收窄只覆盖 `matterChannels` 的 `channel.*` action（`@matter/mcp` 的 `matter_channel` 同样按 scope 收窄）；其他 Remote 端点仍只看角色。
- 本包只提供角色矩阵与资源可见性谓词；项目成员过滤与频道参与者校验分别由对应的领域/读模型执行。
