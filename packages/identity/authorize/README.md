# @matter/authorize

## Summary

Matter 的授权内核：角色 × 动作矩阵（`cellOf` / `decide`）、列表可见性谓词（`filterVisible`）与成员快照（`createMembershipCache`）。零运行时依赖，只 import 词表，因此网关、控制器与客户端可以用同一份判定而不产生漂移。

## Use this package

判定一个动作：

```ts
import { decide } from "@matter/authorize"

const { allowed, reason } = decide({ role: "member", action: "entity.deleteOwn", ownership: "own" })
```

持有角色快照（网关与控制器共用）：

```ts
import { createMembershipCache } from "@matter/authorize"

const cache = createMembershipCache()
cache.set({ principalId: "u1", workspaceId: "w1", role: "admin" })
cache.invalidate("u1") // 撤权：下一次 get 必然未命中，version() 递增
```

## Understand the implementation

矩阵是逐格转录而不是规则推导：`src/matrix.ts` 的 `MATRIX` 与身份笔记 D4 表一一对应，`tests/matrix.spec.ts` 保留第二份抄本，两边不一致时以失败的 diff 呈现。

四种格：`allow` / `deny` 固定；`own` 要求调用方声明资源由自己创建（未声明按「别人的」处理）；`granted` 要求显式授权（私有文档）。

成员种类（`human` / `agent`）不参与任何判定：`decide` 的入参里没有这个字段，`verify-matter-authorization-branch` 会在授权源码里读到 `memberKind` 或与 `"agent"` 比较时判红。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 未建表：`user` / `workspace` / `member` / `invite` / `auth_session` / `personal_token` / `external_identity` 在下一片落地。
- 认证未接入：控制器仍固定返回部署所有者；网关的 `ctx.remoteAccess.decide()` 在后续切片接入。
- 只有「查看」一个粗粒度可见性门，按项目成员与令牌 scope 的收窄未实现。
- 尚未处理委托与 break-glass 之外的临时授权。
