# @matter/auth-host

## Summary

Cordis host 插件：在 DSH 的 `connection.authentication` 上注册 Bearer 认证 provider，把有效 PAT 换成携带 `matter-member` principal 的 Peer；无凭证返回 `undefined` 让后续 provider 继续。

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

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 只支持 PAT Bearer；浏览器 Cookie 登录（登录路由、Cookie 写入、CSRF）未做。
- 令牌的 scope 未参与授权：provider 只把 userId 与工作区角色放进 principal，scope 校验留到 remoteAccess 策略。
- 一个 provider 服务一个工作区（`config.workspaceId`）；多工作区需要按请求解析或注册多个。
- 每次请求新建一个 Peer，连接断开后的复用与回收由 DSH 的 Peer 生命周期处理。
