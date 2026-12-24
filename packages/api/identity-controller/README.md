# @matter/identity-controller

## Summary

Matter 身份管理服务与 Remote 契约：成员、邀请、角色、账号启停、个人令牌、会话、外部身份与 Agent 入职管理，命名空间 `matterIdentity`；管理规则与审计归 `IdentityControllerService`，传输层只做鉴权与错误映射。

## API Surface

`IdentityControllerService` 暴露 `whoami`、组织资料 `getWorkspace` / `updateWorkspace`、`listMembers`、聚合目录与详情 `listMemberDirectory`（`joinedAt` / `lastActiveAt` / 聚合 `worker` / 按 `channel.read` 软裁剪的 `channels` / 邮箱打码）与 `getMemberProfile`（追加 `emailMasked`、按 `token.manageAny|Own` 与 `identity.manageAny|Own` 条件出现的 `tokenCount` / `sessionCount` / `externalIdentities`，以及不含 `payload` 的最近 10 条 `activity` 安全切片）、`inviteMember` / `listInvites` / `revokeInvite`、`setMemberRole` / `removeMember` / `setAccountStatus`、`changeOwnPassword` / `resetUserPassword`、`listOwnTokens` / `createOwnToken` / `revokeOwnToken` / `rotateOwnToken`、`listUserTokens` / `createUserToken` / `revokeUserToken` / `rotateUserToken`、`listOwnSessions` / `revokeOwnSession` / `revokeOwnSessions`、`listUserSessions` / `revokeUserSession` / `revokeUserSessions`、`listResourceGrants` / `grantResource` / `revokeResource`、`listOwnExternalIdentities` / `linkOwnExternalIdentity` / `unlinkOwnExternalIdentity`、`listUserExternalIdentities` / `unlinkUserExternalIdentity`、`registerAgent` / `createAgentRegistrationCode` / `listAgentChannels` / `listMemberChannels`。独立导出 `redeemAgentRegistrationCode(db, scope, request)` 供匿名 `/api/v1/agent-register` 原子兑换。`IdentityRemoteService` 绑定到 `matterIdentity` Remote；`identityFailureOf` 将 StorageError / IdentityError 映射为 `identity/forbidden` / `identity/not-found` / `identity/conflict` / `identity/invalid-request`。令牌与外部身份响应不含哈希或明文，明文只在创建 / 轮换响应中出现一次。

管理规则：非 owner 不能授予或操作 owner；不能修改自己的角色、移除自己或停用自己；最后一名 owner 不能降级、移除或停用；移除成员与停用账号在同一事务撤销其全部会话与个人令牌；密码无密码且仅有一个外部登录方式的账户不能解绑该登录方式；`changeOwnPassword` 校验旧密码，`resetUserPassword` 不能操作自己或由 admin 重置 owner，二者走 `setPassword`（8–256 字符策略）并撤销目标的全部会话与令牌。组织资料与授权管理要求 `workspace.settings`（owner / admin）；资源授权记录 `grantedBy` 与审计。所有变更写 `member` / `workspace` / 资源实体的 `activity` 记录（事件名 `member/invited`、`workspace/updated`、`resource/granted`、`password/changed` 等）。`IdentityControllerService` 的 `assertAction` 经 `decideRequest` 同时检查角色与令牌 scope。

## Configuration

`apply(ctx, config)` 默认解析 `matterDb` 并挂载本地 `IdentityControllerService`；`config.remote = { url, tokenEnv? }` 时不开数据库，用 `IdentityRemoteBackend` 经 `@matter/matter-http-client` 转发同一命名空间端点。其它入口只通过 `./service` 调用。

## Model Experience

#### What the model sees

无。身份管理不作为 MCP 工具暴露；前端的 `whoami` 只返回当前成员与 token scopes。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 邮件发送、OIDC 登录流（由 `@matter/auth-host` 与 `@matter/mcp/http` 提供）与通道 / webhook / 审批管理不在本包；`linkOwnExternalIdentity` / `unlinkUserExternalIdentity` 只管理绑定记录。注册码默认 10 分钟、明文只返回一次、库中只存 sha256 哈希且单次消费；匿名兑换不提供重试凭据，失败需重新签发。
- 没有 owner 转让专用端点；owner 自降级被禁止，需要先由 owner 授予另一成员 owner 再由对方操作。
- 邀请的列表含已接受记录；撤销只删除未接受记录。
- 身份管理写操作与对应的 `activity` 审计是相邻事务，不是同一个存储事务；`registerAgent` 与注册码兑换在单一事务内组合成员、最小 scope PAT（worker 默认 `channel.work`，observer 默认 `channel.read`）与频道参与者，失败整体回滚。
- 组织首期是一台服务实例一个组织；多组织路由与切换后置。
