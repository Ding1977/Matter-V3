# @matter/authorize

## Summary

Matter 的授权内核：角色 × 动作矩阵（`cellOf` / `decide`）、令牌 scope 与资源成员角色收窄（`scopeAllows` / `resourceAllows` / `decideRequest`）、列表可见性谓词（`filterVisible`）与成员快照（`createMembershipCache`）。零运行时依赖，只 import 词表，因此网关、控制器与客户端可以用同一份判定而不产生漂移。

## Use this package

判定一个动作：

```ts
import { decide, decideRequest } from "@matter/authorize"

const { allowed, reason } = decide({ role: "member", action: "entity.deleteOwn", ownership: "own" })

// 工作区角色 + 令牌 scope + 资源成员角色：拒绝原因为 deny / scope / resource-role。
const scoped = decideRequest({
  role: "member",
  scopes: ["channel.read", "channel.post"],
  action: "channel.post",
  resource: { kind: "channel", role: "worker" },
})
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

`decideRequest` 在矩阵之后叠加两层只收窄的判定：非空令牌 scope 必须列出动作（空或未传等价角色全权）；传入资源实例时资源成员角色再收窄（通道 `owner` > `worker` > `observer`，非成员 `role: null` 拒绝通道动作；团队 `team.manageOwn` 要求 lead，owner/admin 绕过，非成员拒绝）。能力 scope `channel.work` 在词表中与业务动作并列，但不通过矩阵，因此不能授予任何业务动作。

成员种类（`human` / `agent`）不参与任何判定：`decideRequest` 与 `decide` 的入参里都没有这个字段，`verify-matter-authorization-branch` 会在授权源码里读到 `memberKind` 或与 `"agent"` 比较时判红。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 逐资源授权表 `resource_grant` 已建并接入私有文档可见性（`document.viewPrivate` 的 `granted` 由 `hasResourceGrant` 查询）；通道 / 团队资源的授权读路径随 agent-channel 合并接入。
- 现有资源成员角色规则覆盖 `channel.*` 与 `team.*` 动作；后续资源类型需要扩展 `ResourceScope` 与判定表。
- 尚未处理委托与 break-glass 之外的临时授权。
