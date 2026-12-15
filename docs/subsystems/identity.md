# 身份与权限

## 职责

把「谁能做什么」做成可判定的纯函数：角色 × 动作矩阵、列表可见性谓词、成员快照。这一页只写当前契约；登录、邀请、令牌与成员管理页面在后续切片。

## 类型定义

`@matter/vocab` 提供四个词表，全部为字面量联合：

| 词表 | 取值 |
|---|---|
| `MEMBER_ROLES` | `owner` / `admin` / `member` / `viewer` |
| `MEMBER_KINDS` | `human` / `agent`（只用于显示与审计，**不参与授权**） |
| `RESOURCE_KINDS` | `workspace` / `project` / `issue` / `document` / `session` |
| `AUTHORIZATION_ACTIONS` | `<资源>.<动作>` 形式，共 14 条 |

`@matter/identity` 提供域操作与两个哈希接缝：`createOwner` / `createWorkspace` / `addMember` / `setRole` / `removeMember` / `listMembers` / `resolvePrincipal` / `authenticate`，以及 `PasswordHasher`（当前 scrypt 实现，记录算法与参数）与 `hashToken`。

调用者身份：`@matter/identity` 通过 `PrincipalMap` 声明 `matter-member`（`{ kind, memberId, workspaceId, role }`），并提供 `actorOfInvocation(invocation, fallback)`——三个控制器的 `CallerResolver` 接收 `ctx.invocation`，无调用信息或 `owner` 回退部署所有者，`matter-member` 映射为 `{ kind: "member", actorId, workspaceId }`，其它种类抛 `identity/unknown-principal`。

认证 provider：`@matter/auth-host` 是 Cordis host 插件（`inject = ["connection.authentication", "matterDb", "remoteAccess"]`），做两件事：
- 在 `connection.authentication` 上注册 `AuthenticationProvider`：读 `Authorization: Bearer <pat>`，经 `verifyPersonalToken` 与 `resolvePrincipal` 后建一个携带 `matter-member` principal 的 `Peer`；无凭证或验证失败返回 `undefined` 让下一个 provider 继续。它不读 Cookie。
- 在 `remoteAccess` 上注册 `matter-member` 策略：`ENDPOINT_ACTIONS` 把三个命名空间的每个 `@Remote` 端点映射到 P4a 的 `AuthorizationAction`，`bindings(principal)` 用 `decide` 过滤出该角色允许的端点，返回 `global` 资源上的一条 binding（Matter 方法不声明 `TypertResourceMap` 资源，所以调用只解析到 `global`）。有测试读三份 controller 源码核对端点无遗漏。

认证原语：`createInvite` / `acceptInvite`（邀请兑换，一次性）、`login` / `verifySession` / `logout` / `logoutAll`（会话）、`createPersonalToken` / `verifyPersonalToken` / `revokePersonalToken`（PAT）。三者的明文都只出现在创建返回里，库里只有 `sha256`。

存储侧有四个端口：`users`（账号）、`workspaces`（工作区 / 成员 / 邀请）、`sessions`（登录会话 / PAT）、`externalIdentities`（外部账号绑定）。迁移 v5 建七张表：`user` / `workspace` / `member` / `invite` / `auth_session` / `personal_token` / `external_identity`。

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

**撤权立即生效。** 成员或角色变更调用 `invalidate(principalId)`：下一次 `get` / `snapshot` 必然未命中，`version()` 递增，持有旧快照的调用方可以据此发现过期。

## 已知限制

- 传输层未接：Cookie 下发、CSRF 双提交、Bearer 解析与网关鉴权在 P4c。
- 没有密码重置与邮件发送；邀请链接由调用方送达。
- 浏览器 Cookie 登录链路未做：需要 HTTP 响应写入 Cookie 与登录路由，归后续切片；当前只有 PAT Bearer。
- 令牌 scope 不参与策略：`matter-member` 的 bindings 只看角色；PAT 的 scope 收窄未实现。
- 矩阵只有「查看」一个粗粒度门；按项目成员与令牌 scope 的收窄在 P4b。
