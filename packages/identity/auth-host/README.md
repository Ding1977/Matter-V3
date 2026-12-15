# @matter/auth-host

## Summary

Cordis host 插件：在 DSH 的 `connection.authentication` 上注册 Bearer 认证 provider（有效 PAT → 携带 `matter-member` principal 的 Peer），并在 `remoteAccess` 上注册 `matter-member` 策略（角色 → 允许的 Remote 端点）。

## Use this package

```ts
import { apply } from "@matter/auth-host"

// cordis.yml 里挂载；config.workspaceId 是该 provider 服务的工作区
export const inject = ["connection.authentication", "matterDb"]
apply(ctx, { workspaceId: "WS-1" })
```

调用方带 `Authorization: Bearer <personal-token>` 即可；验证失败或账号不在工作区时不放行。

## Understand the implementation

`authenticate(request)` 从两种 header 形态（Fetch `Headers` 与 node:http 记录）读 `authorization`，只认 `Bearer`。随后 `verifyPersonalToken` 校验令牌（过期、撤销、账号禁用都会被拒），`resolvePrincipal` 取该账号在配置工作区的角色；通过则 `new Peer(ctx, { principal: { kind: "matter-member", memberId, workspaceId, role } })`。

插件卸载时撤销 provider 注册并 dispose 此前创建的每个 Peer。

访问策略：`ENDPOINT_ACTIONS` 把三个命名空间的每个 `@Remote` 端点映射到一个 `AuthorizationAction`；`allowedEndpoints(role)` 用 `decide` 过滤。viewer 只有读端点（list / get / getForEditor / tree）；member 有读写但不能调 `trash` / `restore` / `delete`（映射到 `entity.deleteAny`）；owner 与 admin 全量。有测试读 controller 源码核对「每个声明的端点都在表里」。

## 原理

Matter 的 Remote 方法不声明 `TypertResourceMap` 资源，所以网关把每次调用解析成 `global` 资源；策略只需要在 `global` 上给一条 binding，动作列表就是该角色的授权全集。

`dsh-api-remote-access@0.3.0-rc.1` 在自己的依赖里带了一份 `dsh-typert-protocol` 的 rc.1，而本仓统一在 rc.2，所以它的 `PrincipalMap` 类型收不到 `matter-member` 的 augmentation；`policy.ts` 用结构类型描述策略而不是 import 它的泛型，桥接处用窄接口调用 `registerPolicy`（运行时本来按字符串分派）。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 只支持 PAT Bearer；浏览器 Cookie 登录（登录路由、Cookie 写入、CSRF）未做。
- 令牌 scope 未参与策略：bindings 只看角色。
- 策略不区分资源：所有调用都是 `global`，没有按 issue / document 细粒度授权。
- 一个 provider 服务一个工作区（`config.workspaceId`）；多工作区需要按请求解析或注册多个。
- 每次请求新建一个 Peer，连接断开后的复用与回收由 DSH 的 Peer 生命周期处理。
