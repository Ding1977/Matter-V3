# @matter/identity

## Summary

身份域：账号、工作区、成员与角色，外加两个哈希接缝——密码（慢速、带盐）与令牌（快速摘要）。写操作走 `MatterDb` 同步事务，创建带 `requestId` 幂等；角色变更与移除同时失效共享的成员快照，撤权在下次判定生效。

## Use this package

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

identity.addMember({ requestId: "m1", workspaceId: "WS-1", email: "bot@example.com", name: "Bot", role: "member", kind: "agent" })
identity.resolvePrincipal({ workspaceId: "WS-1", userId: owner.id }) // { role: "owner", … }
```

## Understand the implementation

四条写路径对应存储的四个端口：`users`（账号）、`workspaces`（工作区 / 成员 / 邀请）、`sessions`（登录会话 / PAT）、`externalIdentities`（外部账号绑定）。

**密码算法是接缝。** 笔记要求 Argon2id，Node 只带 scrypt；`PasswordHasher` 是接口，当前实现记录自己的算法与参数（`N` / `r` / `p` / `keylen`），因此换实现不需要迁移数据，只影响新哈希，旧哈希仍可验证。

**令牌从不落库。** 会话与 PAT 是随机秘钥，库里只有 `sha256(secret)`；查表走唯一索引，明文只出现在创建响应里一次。

**幂等创建。** `createOwner` / `createWorkspace` 用 `idempotency_key` 去重，重放返回首次结果而不是第二个账号。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 认证流程未接：邀请兑换、登录 Cookie、PAT Bearer 校验在 P4b2；本包只提供 `authenticate` 与哈希原语。
- 没有密码重置、邮件发送与 CSRF 双提交；这些随登录一起落地。
- `external_identity` 只有基础读写，GitHub 同步的投射在 P6。
- 成员快照是进程内缓存，多进程部署需要共享失效通道。
