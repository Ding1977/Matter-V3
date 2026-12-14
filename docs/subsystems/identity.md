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

- 尚未建表：`user` / `workspace` / `member` / `invite` / `auth_session` / `personal_token` / `external_identity` 在下一片落地。
- 认证未接入：controller 的 `resolveCaller` 仍固定返回部署所有者；网关的 `ctx.remoteAccess.decide()` 接入在 P4c。
- 矩阵只有「查看」一个粗粒度门；按项目成员与令牌 scope 的收窄在 P4b。
