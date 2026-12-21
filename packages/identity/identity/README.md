# @matter/identity

## Summary

身份域：账号、工作区、成员与角色，外加两个哈希接缝——密码（慢速、带盐）与令牌（快速摘要）。写操作走 `MatterDb` 同步事务，创建带 `requestId` 幂等；角色变更与移除同时失效共享的成员快照，撤权在下次判定生效。

## Use this package

把一次 Remote 调用映射成域操作需要的 `ActorContext`：

```ts
import { actorOfInvocation } from "@matter/identity"

const resolveCaller = (invocation: Context["invocation"]) => actorOfInvocation(invocation, owner)
```

```ts
import { createIdentityService } from "@matter/identity"
import { createMembershipCache } from "@matter/authorize"

const cache = createMembershipCache()
const identity = createIdentityService(db, { memberships: cache })

const owner = identity.createOwner({
  requestId: "setup-1",
  email: "owner@example.com",
  name: "Owner",
  workspaceSlug: "matter",
  workspaceName: "Matter",
  password: "…",
})

// 邀请 → 兑换
const invite = identity.createInvite({ requestId: "i1", workspaceId: "WS-1", email: "dev@example.com", role: "member", createdBy: owner.id })
identity.acceptInvite({ token: invite.token, name: "Dev", password: "…" })

// 登录 → 会话
const session = identity.login({ email: "owner@example.com", password: "…" })
identity.verifySession({ token: session?.token ?? "" })

// 个人令牌（CI / Agent）
const pat = identity.createPersonalToken({ requestId: "p1", userId: owner.id, name: "CI", scopes: ["issue.write"] })
identity.verifyPersonalToken({ token: pat.token })
```

## Understand the implementation

四条写路径对应存储的四个端口：`users`（账号）、`workspaces`（工作区 / 成员 / 邀请）、`sessions`（登录会话 / PAT）、`externalIdentities`（外部账号绑定）。`linkExternalIdentity` 只把已验证 provider subject 显式绑定到现有 active human 工作区成员，其他成员已绑定时 conflict 不重绑；`loginWithExternalIdentity` 仅对该已验证绑定开 Matter session，未知/未验证/非成员/禁用/agent 一律拒绝且不自动建号，明文 session 仅返回一次、库内仍只存 hash。`listExternalIdentities(userId)` 只读自有 provider/externalId/login/verifiedAt 元数据；`unlinkExternalIdentity({userId,provider,externalId})` 只移除自己的匹配绑定，未知/他人返回false，passwordless账号若移除后无其他已验证登录方式则 `storage/conflict` 保留绑定；解绑不自动撤销既有 session。

**密码算法是接缝。** 笔记要求 Argon2id，Node 只带 scrypt；`PasswordHasher` 是接口，当前实现记录自己的算法与参数（`N` / `r` / `p` / `keylen`），因此换实现不需要迁移数据，只影响新哈希，旧哈希仍可验证。

**令牌从不落库。** 会话与 PAT 是随机秘钥，库里只有 `sha256(secret)`；查表走唯一索引，明文只出现在创建响应里一次。

**幂等创建。** `createOwner` / `createWorkspace` 用 `idempotency_key` 去重，重放返回首次结果而不是第二个账号。

**发放是一次性的。** `createInvite` / `createPersonalToken` 也带 `requestId`，但语义是「防重复发放」而不是「幂等重放」：明文令牌只返回一次且不落库，重放无法给出同一个令牌，因此抛 `storage/conflict` 而不是静默签发第二个有效令牌。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 传输层未接：Cookie 下发、CSRF 双提交、Bearer 解析与网关鉴权在 P4c；本包只提供判定所需的结果。
- 没有密码重置与邮件发送；邀请链接需要由调用方送达。
- 认证 provider 未注册到 DSH 的 `connection.authentication`：Cookie / Bearer 到 Peer 的转换在 P4c2，`remoteAccess` 的 Matter 策略在 P4c3。
- 没有密码重置、邮件发送与 CSRF 双提交；这些随登录一起落地。
- `external_identity` 提供基础读写与上述 link/login/list/unlink 方法；尚无管理员跨账号绑定管理、自动 provisioning、角色 claims 映射或密码设置流程；GitHub 同步投射在 P6。
- 成员快照是进程内缓存，多进程部署需要共享失效通道。
