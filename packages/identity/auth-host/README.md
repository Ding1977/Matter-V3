# @matter/auth-host

## Summary

DSH 认证宿主：认证 provider 把有效 PAT 或 `matter_session` Cookie 映射为 `matter-member` Peer（PAT 带 `tokenId`/非空 `scopes`）；`remoteAccess` 按角色与 scope 过滤端点；`webServer` 注册 `/matter/auth/*`（setup/login/password/logout/me/invites、CSRF、失败限流）及可选 OIDC SSO。

## Use this package

```ts
import { apply } from "@matter/auth-host"

// cordis.yml 里挂载；config.workspaceId 是该 provider 服务的工作区
export const inject = ["connection.authentication", "matterDb"]
apply(ctx, { workspaceId: "WS-1" })
```

CLI / agent 调用方带 `Authorization: Bearer <personal-token>`；浏览器经 `/matter/auth/login` 拿到 `matter_session`（HttpOnly）与 `matter_csrf` Cookie。验证失败或账号不在工作区时不放行。

## Understand the implementation

`authenticate(request)` 从两种 header 形态（Fetch `Headers` 与 node:http 记录）读 `authorization`，只认 `Bearer`；没有 Bearer 时改读 `cookie` 里的 `matter_session`。PAT 走 `verifyPersonalToken`，Cookie 走 `verifySession`（过期、撤销、账号禁用都会被拒），再由 `resolvePrincipal` 取该账号在配置工作区的角色；通过则 `new Peer(ctx, { principal: { kind: "matter-member", memberId, workspaceId, role, tokenId?, scopes? } })`，其中非空 PAT scopes 与 `tokenId` 随 principal 传递，会话与空 scope 令牌不带 `scopes`。

`routes.ts` 的 `createAuthRoutes` / `registerAuthRoutes` 定义七条基础路由：`POST /matter/auth/setup`（仅在 `users.count() === 0` 时建 owner，随后写 Cookie；已初始化返回 409；短密码 400 `invalid-password`）、`POST /matter/auth/login`、`POST /matter/auth/password`、`POST /matter/auth/logout`、`GET /matter/auth/me`、`POST /matter/auth/invites`、`POST /matter/auth/invites/accept`。会话 Cookie 是 `matter_session`（`HttpOnly; SameSite=Lax; Path=/`，HTTPS 加 `Secure`），CSRF Cookie 是 `matter_csrf`，`logout` / `password` / `invites` 要求 `x-matter-csrf` 头与之常量时间相等；`invites` 走 `member.invite` 策略。`password` 校验旧密码与本端策略（8–256 字符），成功后撤销全部会话与令牌并清空 Cookie。`invites/accept` 带密码时按同一策略校验，成功直接登录并写会话 Cookie。`rate-limit.ts` 的 `AttemptLimiter` 为 login / invites/accept 提供固定窗口失败计数（默认 10 / 20 次每分钟，成功清零），超额返回 429 与 `Retry-After`。

插件卸载时撤销 provider 注册并 dispose 此前创建的每个 Peer。

访问策略：`ENDPOINT_ACTIONS` 把三个命名空间的每个 `@Remote` 端点映射到一个 `AuthorizationAction`；`allowedEndpoints(role, scopes)` 用 `decideRequest` 按角色与令牌 scope 过滤。viewer 只有读端点（list / get / getForEditor / tree）；member 有读写但不能调 `trash` / `restore` / `delete`（映射到 `entity.deleteAny`）；owner 与 admin 对空 scope 全量；非空 PAT scopes 只能收窄到所列动作对应的端点，`channel.work` 等能力 scope 不产生任何端点。有测试读 controller 源码核对「每个声明的端点都在表里」。

## 原理

Matter 的 Remote 方法不声明 `TypertResourceMap` 资源，所以网关把每次调用解析成 `global` 资源；策略只需要在 `global` 上给一条 binding，动作列表就是该角色与令牌 scope 的授权全集。`explain` 在角色允许但 scope 拒绝时说明缺少的授权动作。

`dsh-api-remote-access@0.3.0-rc.1` 在自己的依赖里带了一份 `dsh-typert-protocol` 的 rc.1，而本仓统一在 rc.2，所以它的 `PrincipalMap` 类型收不到 `matter-member` 的 augmentation；`policy.ts` 用结构类型描述策略而不是 import 它的泛型，桥接处用窄接口调用 `registerPolicy`（运行时本来按字符串分派）。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

**OIDC 安全边界。** `OidcClient` 延迟拉取并缓存 `${issuer}/.well-known/openid-configuration`，要求发现 issuer 与配置精确相等、支持 `response_type=code` 与 PKCE `S256`、配置的 token client auth 和签名算法被提供方声明。签发权限的 code 流程仅用 authorization code + PKCE，无 implicit/hybrid；`OidcTransactionCodec` 用 AES-256-GCM（`transactionSecret`，至少32字符）把 state/nonce/code_verifier/intent/returnTo/expiry 绑定到 issuer/client/redirectUri 后放入 HttpOnly、SameSite=Lax、默认 Secure(HTTPS) 的 `matter_oidc_tx` cookie，Max-Age 600；cookie 不存 IdP token/secret。callback 常量时间核对 state/expiry/intent 后清除 cookie，再以 `code_verifier` 换码；confidential/public client 支持 `client_secret_basic|client_secret_post|none`，client secret 仅进程内存。ID token 仅接受配置白名单中的非对称 JWS (`RS*/PS*/ES*/EdDSA`)，拒 `none`/HS/嵌入密钥混淆，按 JWKS 验签并对新 kid/同 kid 轮换做冷却限频刷新；严格验证 `iss`、`aud`、`azp`、`exp`、`iat`、`nbf`、常量时间 `nonce`、`sub` 和非空时的 `at_hash`。返回的 `VerifiedOidcIdentity` 不含任何原始 token。

**显式绑定、未知主体拒绝。** OIDC callback 登录只在 `external_identities(provider, subject)` 已有已验证绑定、账号是 active human 且是配置工作区成员时，由 `identity.loginWithExternalIdentity` 原子开出随机 Matter session（库内只存 hash）。未知 subject 返回 `403 oidc-identity-not-linked`，不会按 email 自动匹配/建号/绑定。显式 link 只能从已有 Matter session 发起（POST+CSRF），callback 必须仍是同一 session id；`identity.linkExternalIdentity` 只允许 active human 工作区成员、写 `verifiedAt` 并保留可选的 provider login 元数据，已有其他成员绑定同一 subject 时返回409且不重绑。自服务列表/解绑只能操作调用者自己的绑定；有 Matter 密码的账号可解除自己的绑定，passwordless 账号须保留至少一个其他已验证登录方式（另一个已验证外部绑定），否则409；解除后未来 SSO 立即失效但不撤销既有 Matter 会话，旧会话仍由 logout/disable 撤销。敏感错误对外泛化并清除临时 cookie；原 IdP/client token 不写 cookie、日志、URL 或报告。

**真实提供方测试。** `tests/oidc.spec.ts` 用生成 RSA/EC 密钥和真实 JWS/JWKS 验签覆盖 PKCE、Basic/post/public 换码、签名/issuer/audience/azp/nonce/exp/iat/nbf/subject/at_hash 负例、`none`/HS/嵌入JWK、密钥轮换及刷新限频、发现不一致/不安全配置、cookie 篡改。`tests/oidc-provider.spec.ts` 启动实际 `oidc-provider@9.16.2` 进程，经真实 discovery/JWKS/token/authorization login+consent 流程验证：未绑定 IdP 账号拒绝且不建号、owner 显式绑定、另一成员不能抢已绑定 subject、退出/不同 session 的 callback 不绑定、provider denial、已绑定后真实 OIDC session 可读频道并写 MCP、旧 cookie 退出后401。该测试 IdP 使用库自带内存 adapter/临时密钥/devInteractions，且走 loopback HTTP（显式 `allowInsecureLoopback` 仅测试），不是生产外部 IdP 或生产部署证明。

## Known Limitations and Deferred Work

- 登录路由是 JSON API，OIDC login 直接 302 到提供方，回调成功 303 同源相对路径；失败为泛化 JSON，无 HTML 错误页；`POST /matter/auth/password` 提供 JSON 改密。
- 每实例至多一个 OIDC 配置和 provider namespace；`MATTER_OIDC_*` 需部署方在真实外部 provider 注册 client、redirect URI 和 PKCE 后配置，client/transaction secret 必须只在进程内存或 Keychain；尚无外部 IdP 注销联动、token 刷新、组/角色 claims 映射、自动 provisioning/JIT 或管理员列出他人绑定。
- 令牌 scope 通过端点→动作映射收窄到端点粒度；`remoteAccess` 策略不按单资源实例判定，通道/团队资源成员规则由域服务与独立服务内补充。
- 策略不区分资源：所有调用都是 `global`，没有按 issue / document / 通道实例的细粒度授权。
- 限流计数只在进程内，重启清零；多进程部署需要共享计数存储。OIDC 登录协议与 CORS 白名单由本包与部署层配置。
- 一个 provider 服务一个工作区（`config.workspaceId`）；多工作区需要按请求解析或注册多个。
- 每次请求新建一个 Peer，连接断开后的复用与回收由 DSH 的 Peer 生命周期处理。
- 限流计数只在进程内，重启清零；多进程部署需要共享计数存储。OIDC 登录协议与 CORS 白名单不在本包。
