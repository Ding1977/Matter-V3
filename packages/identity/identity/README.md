# @matter/identity

## Summary

身份域：账号、组织资料、成员与角色、密码策略与资源授权，加密码 / 令牌两个哈希接缝。写操作同步事务且创建幂等；角色、移除与改密会失效成员快照。`setPassword` 执行 8–256 字符策略并撤销会话与令牌；`getWorkspace` / `updateWorkspace` 读写组织资料，`hasResourceGrant` 查授权表。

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

四条业务写路径对应存储的四个端口：`users`（账号）、`workspaces`（工作区 / 组织资料 / 成员 / 邀请）、`sessions`（登录会话 / PAT）、`externalIdentities`（外部账号绑定）；`resource_grant` 由独立存储端口读写，不混入账号表。`linkExternalIdentity` 只把已验证 provider subject 显式绑定到现有 active human 工作区成员，其他成员已绑定时 conflict 不重绑；`loginWithExternalIdentity` 仅对该已验证绑定开 Matter session，未知/未验证/非成员/禁用/agent 一律拒绝且不自动建号，明文 session 仅返回一次、库内仍只存 hash。`listExternalIdentities(userId)` 只读自有 provider/externalId/login/verifiedAt 元数据；`unlinkExternalIdentity({userId,provider,externalId})` 只移除自己的匹配绑定，未知/他人返回false，passwordless账号若移除后无其他已验证登录方式则 `storage/conflict` 保留绑定；解绑不自动撤销既有 session。

**密码算法是接缝。** 笔记要求 Argon2id，Node 只带 scrypt；`PasswordHasher` 是接口，当前实现记录自己的算法与参数（`N` / `r` / `p` / `keylen`），因此换实现不需要迁移数据，只影响新哈希，旧哈希仍可验证。

**令牌从不落库。** 会话与 PAT 是随机秘钥，库里只有 `sha256(secret)`；查表走唯一索引，明文只出现在创建响应里一次。

**令牌 scope 有词表。** `createPersonalToken` 只接受 `@matter/vocab` 的 `TOKEN_SCOPES`（业务授权动作加 `channel.work` 能力 scope），未知 scope 抛 `storage/invalid-request`；空 scope 保持角色全权。`verifyPersonalToken` 原样返回 `scopes` 供入口收窄。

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

- 没有邮件发送；邀请链接需要由调用方送达，密码重置由管理员或账号本人经控制器 / 浏览器路由发起。
- 本包不处理 Cookie 下发、CSRF 双提交与 DSH 的 Peer 注册：流程路由在 `@matter/auth-host`，本包只提供判定所需的结果与令牌 scope 校验。
- 成员快照是进程内缓存，多进程部署需要共享失效通道。
- `resource_grant` 首期接入文档私有可见性，通道 / 团队授权读路径在统一服务内复用；外部身份只支持显式自服务绑定/解绑，管理端跨账号绑定、自动 provisioning 与角色 claims 映射尚未实现，GitHub 同步投射在 P6。
- 成员快照是进程内缓存，多进程部署需要共享失效通道。
- `resource_grant` 首期只接入文档私有可见性；通道 / 团队资源的读路径随 agent-channel 合并接入。
