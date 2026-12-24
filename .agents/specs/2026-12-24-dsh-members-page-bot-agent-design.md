# DSH 成员页用户化改版与 Bot / Agent 设置信息设计 · 规格说明（Spec）

> 状态：待评审，2026-12-24。本文是计划文档：只定义 DSH Matter 成员页从「账号管理后台」改成面向用户的「团队伙伴」页要做成什么、数据契约长怎样、怎样分期与验收；**本单据不改任何代码、package、locale、样式或 `docs/**`**，P0-P3 的实现按本文另立单据。
> 关联权威文档：身份角色与动作矩阵见 [identity.md](../../docs/subsystems/identity.md)，团队名册与可见性见 [teams.md](../../docs/subsystems/teams.md)，频道与 Worker presence 见 [agent-channel.md](../../docs/subsystems/agent-channel.md)，客户端包契约见 `packages/client/ui-matter/README.md`；Bot 插件的唯一架构来源是 `/Users/dylan/projects/matter-v3/.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md`（下称「bot spec」，当前不在本 worktree，只读参考）；体例参照 `/Users/dylan/projects/matter-v3/.agents/specs/2026-12-24-orca-activity-components-in-matter.md`。本文不重复这些层的细节。

## 1. 一句话

把 DSH 的「成员」页从「账号管理后台」改成面向用户的「团队伙伴」页：人 / Bot / Agent 三类主体用同一套面向用户的呈现（头像、名字、一句话职责或角色、在做什么、怎么联系），把开发者细节（`userId`、scope 自由文本、频道角色、注册码、slug）收进详情与「开发者与高级」二级入口；同时给出引入 Bot 与 Agent 设置面的数据设计（新增只读聚合 DTO / 端点由 Matter identity 提供，Bot 只由 `@matter/dsh-bots` 的 `BotRegistry` 提供只读投影，Matter 不建 Bot 表）。

## 2. 目标与非目标

### 2.1 目标

- **用户语言优先**：页面上第一眼只看到「谁在这里、是什么角色、在做什么、是否在线、怎么找到他/她」；`userId`、`email`、`scope`、`slug`、`channelRole=worker/observer`、`一次性注册码` 不再出现在一级界面。
- **三类主体同一套呈现**：人（`kind=human` 成员）、Agent（`kind=agent` 成员，带频道参与与 Worker presence）、Bot（`@matter/dsh-bots` 的长期伙伴，带家目录与 Home 会话）用同一张列表行与同一个详情页；数据来源与可设置项不同，呈现骨架相同。
- **信息层级清楚**：页头（标题 + 一句话 intro + 主操作）→ 组织栏（一行组织名 + 编辑）→ 分类与搜索 → 成员列表 → 待接受的邀请（可折叠）→ 开发者与高级（折叠）；点一行进入成员详情整页。
- **数据够用而不重构**：P0 只用现有 `listMembers` / `listMemberChannels` / `whoami` / `getWorkspace`；P1 在 identity-controller 增加只读聚合 DTO 与端点（`joinedAt`、`lastActiveAt`、`activity` 切片、按权限的 token/session/external-identity 计数），**不改数据库 schema、不新增迁移、不改 `MemberDto` 既有字段**。
- **Bot 边界清楚**：Bot 不是 Matter 实体；成员页通过 `MatterIssueSource.listBots?()` / `getBot?()` 可选端口消费 `@matter/dsh-bots` 的 `BotRegistry` 只读投影；投影不存在时「Bot」分类整段隐藏，不显示假数据。
- **可分期、可回退**：P0 纯前端；P1 后端聚合；P2 Agent 设置与添加向导；P3 Bot（等 bot spec 的 M0/M1 的 `BotRegistry` 落地后接入）。每期有独立验收与回滚范围。

### 2.2 非目标

- 不改权限模型、角色矩阵、token scope 语义或任何既有动作的准入结果；`MEMBER_KINDS` 仍只用于显示与审计，不进入授权判定（[identity.md](../../docs/subsystems/identity.md) 第 63 行与 `packages/identity/authorize/src/matrix.ts:1-13`）。
- 不在 Matter 建 `bot` 表、不把 Bot 记录写进 Matter 数据库或迁移；不把 Orca 的 bot 数据搬进 Matter。
- 不做头像上传、图片库、照片裁剪或生成；头像默认沿用 `PersonAvatar` 首字母色块（`packages/client/ui-matter/src/client/components/Capsule.tsx:76-89`）。
- 不新增可写的用户资料列（`title` / `bio` / `avatar_url`）；如最终要加，见 §8 第 ⑤ 项，另立迁移单据并先请示。
- 不做 OAuth / 外部身份绑定流程的展开；外部身份只在「开发者与高级」按权限列出已有绑定。
- 本计划单据不改后端、不动 `dto.ts` / `service.ts` / `remote.ts` / `endpoints.ts`、不改 `packages/client/ui-matter/README.md` 与 `docs/**`；P0 实现单据落地后按 §5.8 另行同步 README，P1 起同步 `docs/subsystems/identity.md`。
- 不改工单 / 项目 / 文档 / 团队 / 频道页面；不引入新的 UI 框架、Tailwind、状态管理库或请求依赖。
- 不做 Bot 的可写设置（agent / model / permissions / soul & memory / who can ask / skills 的写入留在 `@matter/dsh-bots` 自己的设置面；Matter 内嵌设置页另立单据）。

### 2.3 本次必须做（P0 实现单据的交付边界）

- 在 `packages/client/ui-matter/src/client/views/` 落地新版成员页：分类分段（全部 / 成员 / Bot / Agent）、搜索、成员列表行（头像 + 名称 + 角色/职责 + 徽章 + 最近活跃 + 「…」菜单）、成员详情整页（P0 用现有字段）、组织栏 + 编辑弹窗（slug 收进弹窗）、添加菜单（邀请成员 / 添加 Agent）、待接受邀请折叠区、开发者与高级折叠区（含我的个人令牌）。
- 把现有 4 个常驻 panel 全部拆掉；保留 `data-*` 锚点并新增测试锚点（§7.3）。
- 文案全部走 `locale.ts` 的 zh / en 两处成对新增；更新 `introMembers` 等第一阶段可见文案；不在 JSX 写死中英文。
- 更新 `packages/client/ui-matter/tests/members.interactive.spec.tsx` 的 5 个 it（只改选择器与交互路径，不删断言），新增 P0 的目录 / 搜索 / 详情 / 折叠交互测试。
- 跑通 `pnpm --filter @matter/ui-matter typecheck`、`pnpm exec vitest run packages/client/ui-matter/tests`、`pnpm --filter @matter/ui-matter build`、`pnpm run check:docs`、`pnpm run doc-sync`、`pnpm run test:gates`；构建后重启 DSH 桌面做真实成员页目视验收。

### 2.4 本次明确不做

- 不改 `packages/api/**`、`packages/identity/**`、`packages/storage/**` 与任何迁移；P0 不调用新端点。
- 不改 `packages/client/ui-matter/src/client/contract/index.ts` 的既有方法签名（`listMembers` / `listMemberChannels` / `registerAgent` / `listOwnTokens` 等原样保留）；只在 P1 起**新增**可选方法（`listMemberDirectory?` / `getMemberProfile?`）与 P3 的 `listBots?` / `getBot?`。
- 不删除 `tests/members.interactive.spec.tsx` 的任何断言，不降低断言强度；不把 `data-member-row`、`data-member-channels`、`data-worker-status`、`data-agent-badge`、`data-token-row`、`data-invite-row`、`data-org-settings`、`data-org-slug`、`data-member-secret` 这些既有锚点改名或移除。
- 不把 Bot 段做成 P0/P1/P2 的假入口：`source.listBots` 不存在时「Bot」分类不渲染（或仅当 `source.listBots` 为函数时显示并带数量）。
- 不把成员页拆成独立导航入口（默认复用现有 `matter-members` 中央面板，见 §8 第 ⑦ 项）；不改 `MatterCentralPage.tsx:47` 的 `tab_members` / `introMembers` 映射键名。
- 不复制 Orca 源文件、不引入 `@/` 别名或 Orca 运行时依赖；样式只用 CSS Modules + 现有 `--dsw-*` token，不定义新的 `--dsw-*` 变量。

## 3. 范围与现状证据

### 3.1 改版前：成员页现状

| 位置 | 现状 | 证据 |
|---|---|---|
| 入口 | 中央面板 `matter-members` 渲染 `WorkspaceView` 的 `fixedSection="members"`；页头标题 / intro 由 `WorkspaceView` 渲染，正文由 `MembersSection` 渲染 | `packages/client/ui-matter/src/client/views/MatterCentralPage.tsx:47`（`members: { titleKey: "tab_members", introKey: "introMembers" }`）、`MatterCentralPage.tsx:70-84`、`WorkspaceView.tsx:749-751`、`WorkspaceView.tsx:820` |
| 四个常驻 panel | `MembersSection` 是一个 `div.root` 内纵向堆四个同权 `section.panel`：组织设置（`data-org-settings`，309 行）→ 成员（353 行）→ 邀请（526 行）→ 我的个人令牌（591 行）；全部永远展开 | `MembersSection.tsx:286-652`；状态只有 11 个 `useState`（83-98 行），没有 `query` / `filter` / `selectedMember` / `openPanel` 状态 |
| 组织设置 | 标题旁直接显示 `地址标识: {workspace.slug}`；owner/admin 永远看到 name / description 两个输入 + 保存按钮 | `MembersSection.tsx:309-350`（slug 在 313 行，表单 315-341 行） |
| 成员行 | 一行：`{name} + Agent 徽章`、`{email} · {userId}`、频道 / Worker 徽章、一个裸角色 `<select>`、一个常驻「移除」按钮 | `MembersSection.tsx:456-520`（副行 461 行，select 485-503 行，移除 504-518 行） |
| Agent 表单 | 「添加 Agent 成员」按钮展开一排原生控件：名称 / 邮箱 / 工作区角色 / 所属频道（你管理的频道）/ 频道角色 / 注册 Agent / 生成注册码 / 取消 | `MembersSection.tsx:358-448`（表单 373-448 行，控件 376-440 行）；locale 文案 `locale.ts:793-807`（en 1692-1706） |
| 邀请 | 一个常驻面板，内含邮箱 + 角色 + 生成邀请表单和邀请列表（`data-invite-row`） | `MembersSection.tsx:526-589` |
| 个人令牌 | 一个常驻面板，`p` 提示「建议按最小权限填写 scope…」；scope 是逗号分隔自由文本输入；列表里 `token.scopes.join(", ")` | `MembersSection.tsx:591-651`（hint 596 行，scope 输入 607-613 行，展示 629 行）；`locale.ts:831-841`（en 1720-1740） |
| 刷新与失效 | 只有「刷新」按钮触发 `reload()`；没有订阅 `subscribeChanges`，不随身份事件自动重读 | `MembersSection.tsx:130`（依赖 `[available, source, refresh]`）、142-144 行、371 行 |
| 错误兜底 | `listMemberChannels()` 失败被 `.catch(() => [])` 吞掉，窄 scope 下频道 / Worker 信息静默消失 | `MembersSection.tsx:121` |
| 页头 intro | 中文默认「管理工作区成员、邀请与个人令牌」，英文「Manage workspace members, invitations and personal tokens」；把三个后台职责并列，且英文宿主直接露出 invitations / personal tokens | `locale.ts:21`（zh）、`locale.ts:920`（en）；主工作区同键在 `locale.ts:21` / `:1083` |
| 样式 | `members.module.css` 共 51 行：只有 `.row` / `.badge` / `.form` / `.input` / `.btn` / `.secret` 等基础件；没有头像、抽屉、弹窗、分段筛选、搜索框样式 | `packages/client/ui-matter/src/client/views/members.module.css:1-51` |

### 3.2 开发者思维的逐条表现（file:line）

| 表现 | 证据 | 为什么是开发者思维 | 改版后 |
|---|---|---|---|
| 露出内部 ID | 成员副行 `{member.email} · {member.userId}` | 用户只认名字；`USR-3` 这类 ID 只对排查 / 脚本有用；邮箱还夹在副行里被所有角色看到 | 主行只显示名字与角色/职责；`userId` 进详情「开发者与高级」；邮箱按权限打码（§8 ③） |
| 裸 `<select>` 改角色 + 常驻「移除」 | 角色 select 与 danger 按钮并排，无说明、无确认 | 角色是治理动作，选项名（owner/admin/member/viewer）没有解释；误点「移除」会撤销会话与令牌（`service.ts:622-634`） | 行内只留「…」菜单；修改角色弹窗给每个角色一句可读说明 + 保存；移除弹窗说明「会同时撤销其全部会话与个人令牌」并要求确认 |
| 后端术语摊在添加表单 | 「所属频道（你管理的频道）」「频道角色：Worker / 观察者」「Agent 一次性令牌」「生成注册码」全是实现词 | 用户不知道 Worker 与 observer 的差别，也不知道注册码与令牌该选哪个；表单把六个后端字段一次全要 | 添加菜单只有「邀请成员」「添加 Agent」；Agent 走 4 步向导（P2），频道角色写成「执行任务（可读写频道）」/「只读观察」；一次性凭据在完成页统一展示并带复制按钮；高级项折叠 |
| scope 是逗号分隔自由文本 | `tokensScopes` 输入 + `tokensScopesHint` 提示「建议按最小权限填写 scope」 | 用户不知道有哪些 scope、写错会得到什么结果；逗号分隔是 CLI / API 习惯 | 令牌区收进「开发者与高级」；P0 原样保留输入但补清楚的说明与 capsule 展示；P2 改成从 `TOKEN_SCOPES` 生成的多选列表（带每个 scope 的人话描述） |
| 组织 slug 与常驻编辑表单 | 页头 `orgSlug` + name / description 输入永远展开，`locale.ts:787` 把它叫「地址标识」 | slug 不可修改（`identity/src/index.ts` 的 `updateWorkspace` 注释：The slug is immutable），却和可编辑字段同等醒目；组织设置本该低频操作 | 页面顶部一行「组织名 + 描述 + 编辑」；点编辑弹窗改 name / description；slug 收进弹窗的只读「组织地址（不可修改）」行并可复制 |
| 四个常驻 panel 平权、无搜索无筛选、无详情 | §3.1 第 2 行；没有成员详情组件，也没有点击行的事件 | 30 个成员时要在四个面板之间长滚动；想「看一位成员」没有入口；邀请、令牌等低频设置压在一级界面 | 页头主操作 + 分段筛选 + 搜索 + 行点击进整页详情；邀请、令牌降级为折叠区 / 详情内区块 |
| 只有「账号」概念，没有「人 vs 伙伴」叙事 | 页面只统计 `members.length`，Agent 仅靠一个小徽章区分；没有 Bot 入口 | 成员页把 Agent 当「另一种账号」；用户关心的是「我的团队里有谁在替我干活」，不是 `kind` 字段 | 三个分类「成员 / Bot / Agent」+ 每类一句用途说明；三类共用列表行与详情骨架（§4.8） |
| 数据贫瘠导致页面只能当后台 | `MemberDto` 只有 7 个字段；没有加入时间、最近活跃、职责、头像；`member` 的 `activity` 未在 UI 出现 | 没有「这个人在团队里做什么、最近活跃什么时候」的用户信号，只剩角色编辑与移除这类管理动作 | P1 聚合 `joinedAt` / `lastActiveAt` / `activity` 切片 / presence；P0 先用角色 + 频道 + presence 撑起行副行与详情概览 |

### 3.3 现有测试与同页参考

- `packages/client/ui-matter/tests/members.interactive.spec.tsx`（335 行）共 5 个 `it`，覆盖：无身份端口提示（194 行）、组织资料显示与保存（202 行）、Agent 徽章 / 频道 / Worker 在线与注册 Agent + 注册码 + 一次性令牌（222 行）、成员列表 / 改角色 / 移除 / 邀请（258 行）、个人令牌创建 / 轮换 / 撤销（304 行）。fixture `identitySource()`（66-191 行）提供 2 个成员（`USR-1` owner human、`USR-2` agent 名「Bot」）、1 条邀请、1 条令牌、2 个频道、`USR-2` 的 Worker 在线记录（`runtime: "codex"`）。这些断言是 P0 回归基线（§7.1）。
- 同页参考（主工作区已合入「团队管理界面与 matterTeams Remote 接线」、本 worktree 基线尚未包含）：`views/TeamsSection.tsx`（222 行）、`views/TeamDetailView.tsx`（352 行）、`views/TeamRosterEditor.tsx`（145 行）。可复用的模式：`TeamRosterEditor.tsx:14` 复用 `PersonAvatar`、`:43` 过滤 active 成员、`:94-113` 用 `memberLabel` + 头像 + Agent 徽章 + 邮箱/ID 副行；`TeamDetailView.tsx:246-340` 的卡片分区（基础信息 / 名册 / 状态）；`TeamsSection.tsx:59-63` 的 `subscribeChanges` 重读（`kind === "reset" || change.kind === "team"`）。成员页 P0 沿用整页详情模式与 `PersonAvatar`，但把 `TeamRosterEditor` 的邮箱/ID 副行换成面向用户的角色/职责行。

### 3.4 后端现有数据能力

| 能力 / 字段 | 现状与证据 | 对成员页的缺口 |
|---|---|---|
| 工作区成员 `MemberDto` | 7 个字段：`workspaceId / userId / email / name / role / kind / status`（`packages/api/identity-controller/src/dto.ts:11-19`；注意不是 8 个，`WhoAmIDto` 才多一个可选 `scopes`，dto.ts:172-175） | 没有头像、职责、加入时间、最近活跃；`email` 对所有 `resource.view` 调用者明文返回 |
| 成员列表 | `IdentityControllerService.listMembers` 只做 `resource.view` 断言后返回 `this.members(caller)`（`service.ts:548-551`）；底层 `IdentityService.listMembers` 把 `member` 与 `user` join 后丢掉 `member.createdAt`（`packages/identity/identity/src/index.ts:816-832`；`MemberView` 325-333 行无 createdAt） | 加入时间存在于 `member.created_at`（`storage-sqlite/src/schema.ts:238-246`、`storage-sqlite/src/identity.ts:229-230`、`storage/src/types.ts:1640-1651`），但未暴露到任何 DTO |
| 成员频道参与 + Worker | `listMemberChannels` 需要 `channel.read`；遍历调用者可见的频道，取参与者并 join `agent_channel_worker`；`workerOnline = at - lastHeartbeatAt <= CHANNEL_WORKER_ONLINE_TTL_MS`（`service.ts:408-431`，425 行；TTL = `60_000` ms，`packages/agent/agent-channel/src/index.ts:85`；表字段见 `storage-sqlite/src/channel.ts:370-375`、`storage-sqlite/src/schema.ts` v30 与 `storage/src/types.ts:1746-1772`） | 仅返回「调用者可见频道」内的行；`resource.view` 但无 `channel.read` 的令牌调用会报 `identity/forbidden`，前端目前 `.catch(() => [])` 静默降级（`MembersSection.tsx:121`）；没有按成员聚合的 `worker` 顶层字段 |
| Agent 入职 | `registerAgent` 需要 `member.invite` + `channel.manage`（调用者须是频道 owner），单事务建 `kind=agent` 账号 + 最小 PAT + 频道参与者（`service.ts:240-306`；默认 scope：worker=`channel.work`，observer=`channel.read`，263-264 行）；`createAgentRegistrationCode`（`service.ts:326-388`）与匿名兑换 `redeemAgentRegistrationCode`（`service.ts:878-997`） | 前端把这两个能力混在一个表单里；注册码与令牌两条路径没有分流说明 |
| 角色 / 状态 / 移除 | `setMemberRole`（`service.ts:603-620`）、`removeMember`（622-634）、`setAccountStatus`（636-653）；均校验 owner 保护与不能改自己；`setAccountStatus` 已在服务端存在但 UI 完全没用到 | 缺少「停用 / 启用」入口；角色没有可读说明 |
| 邀请 | `inviteMember`（`service.ts:554-586`，写 `member/invited`）、`listInvites`（588-591，需要 `member.invite`）、`revokeInvite`（594-601） | 邀请是常驻 panel；接受邀请后成员才出现，用户看不到「邀请待接受」与成员列表的关系 |
| 令牌 / 会话 / 外部身份 | 自助：`listOwnTokens` / `listOwnSessions` / `listOwnExternalIdentities` 等需要 `token.manageOwn` / `identity.manageOwn`（`service.ts:656-701`、751-775、802-822）；管理员：`listUserTokens`（703-709，`token.manageAny`）、`listUserSessions`（776-782，`token.manageAny`）、`listUserExternalIdentities`（837-843，`identity.manageAny`） | 这些能力已具备，但只暴露为各自独立端点；成员详情需要按权限汇总计数 / 列表 |
| 成员 activity | `record()` 默认 `entityKind="member"`（`service.ts:173-184`）；以 `userId` 为 `entityId` 写入的事件有 `agent/registered`（302、959-968）、`password/changed|reset`（480、495）、`member/role-changed`（617）、`member/removed`（631）、`account/status-changed`（651）、`token/issued|revoked|rotated`（672、682、698、720、730、746）、`session/revoked|revoked-all`（762、771、788、797）、`external-identity/linked|unlinked`（818、832、864）；`member/invited` / `member/invite-revoked` 记在 `inviteId` 上（574、598），`agent/registration-code-issued` 记在 `codeId` 上且 `entityKind=agent_registration_code`（384）；`workspace/updated` 记在 workspaceId 上且 `entityKind=workspace`（467） | `activity` 表有 `entityKind="member"` 行但 UI 完全没显示；邀请相关事件不挂在成员 userId 上；没有「按成员取最近活动」的读模型（只有 `ActivityStore.list/listNewest/listWorkspace`，`storage/src/types.ts:124-163`） |
| 登录 / 身份 | `whoami` 返回 `MemberDto & { scopes? }`（`service.ts:193-211`、`dto.ts:172-175`）；`user` / `auth_session` / `personal_token` 表见 `storage-sqlite/src/schema.ts:216-225`、`:262-284`；`agent_channel_participant.joined_at` 见 `storage-sqlite/src/channel.ts:85-110` | 无 `isSelf` 便于详情与菜单判断；无「最近活跃」（`auth_session` 无 last_active 列）；无头像 / bio / title 列 |

### 3.5 Bot 在 Matter 没有实体

- 全仓没有 `bot` 表、`BotDto` 或 `matterBots` 命名空间；`MEMBER_KINDS` 只有 `human / agent`（`packages/storage/vocab/src/index.ts:200-209`），没有 `bot`。
- Bot 的设计与数据归属以 bot spec 为准：`@matter/dsh-bots` 插件落在 `plugins/dsh-bots/`，`BotRegistry` 持有 Bot 记录、家目录、Home 会话绑定与权限/模型设置（bot spec §4.3）；Bot 设置到装配层的映射见 bot spec §5.2（`agentPreset`、`launch: { model, options }`、`permissionMode`、`homeDir`、`SOUL.md`/`MEMORY.md`/规则、`skills/`）；Bot + 家目录可映射到「频道参与者 / agent 成员（可选）」（bot spec §9）；Who can ask 默认仅 owner（bot spec §10）；分期 M0-M4 里 M0 是插件骨架、M1 是 Activity 域与 Home 聚合视图（bot spec §11）。
- Orca 侧参考（只读）：`/Users/dylan/projects/orca/src/shared/bots/bot-record-schemas.ts:164-193`、`:234`（`avatar` / `avatarColor` / `avatarOutfit` / `permissionMode` / `launch` / `members` / `shares` / `skillProjects`）；设置页分组与行结构见 `.../settings-view/BotSettingsRoot.tsx:1`（头部 bot 卡 → Agent L343-376 → Schedule L103-134 → Soul and memory L148-162 → Access L187-220 → Notifications L234-270 → Delete L393-396）与 `BotSettingsRows.tsx:19-51`、`:154`；People 页搜索阈值 `SEARCH_FROM = 9` 与搜索框在 `.../bots/people/BotPeoplePanel.tsx:42-43`、`:276-281`；侧栏行与头像在 `.../bots/BotRow.tsx:73`、`:136` 与 `BotAvatar.tsx`；用户语言见 `/Users/dylan/projects/orca/docs/site/content/docs/bots/index.mdx:13`（「a name, a purpose, a memory and automations, and lives in a folder on one computer」）、`:33`、`:43`、`:56`、`:80`、`:129`。
- 结论：成员页的 Bot 段只能是**可选只读投影**；Matter 不拥有 Bot 的写路径，也不为它建表（§5.7）。

### 3.6 数据缺口汇总

| 缺口 | 现状 | 归属方案 | 期 |
|---|---|---|---|
| 加入时间 `joinedAt` | 库里有 `member.created_at`；identity 层 `listMembers` 丢弃；`MemberDto` 无字段 | 新 DTO `MemberDirectoryEntryDto.joinedAt`，P1 服务端从 `tx.workspaces.listMembers` 的 `MemberRecord.createdAt` 读；不改 `MemberDto` | P1 |
| 最近活跃 `lastActiveAt` | `activity` 表有 `entityKind="member"` 行；无按成员聚合 | P1 服务端取该成员 `activity` 的 `max(at)`；`ActivityStore` 增加只读 `latestAt` 或先有界 `listNewest` 扫描（§5.5） | P1 |
| 最近活动切片 | `ActivityStore.listNewest` 已存在（`storage/src/types.ts:139-146`） | `getMemberProfile` 内嵌最近 10 条安全投影（只带 `seq/event/at/actorId`） | P1 |
| 头像 / 职责 / title | 无列、无字段 | 默认不加（§8 ⑤⑥）；P0/P1 用首字母色块与角色文案；Bot 的 `purpose` 来自 SOUL 首段 | 不做（待确认） |
| 成员级 Worker presence 顶层对象 | `MemberChannelDto` 每行重复 worker 字段（dto.ts:52-62） | 新 DTO 顶层 `worker?: MemberWorkerDto` 聚合 | P1 |
| 邮箱脱敏 | `listMembers` 对所有 `resource.view` 返回明文 email | P0 前端按角色打码；P1 新端点服务端脱敏（原 `listMembers` 保持兼容，另立评估是否收紧） | P0 展示 / P1 服务端 |
| token / session / 外部身份计数 | 端点已有，按 `token.manageAny` / `identity.manageAny` 或 own 动作鉴权 | `getMemberProfile` 按调用者权限条件返回 `tokenCount` / `sessionCount` / `externalIdentities` | P1 |
| Bot 列表与详情 | Matter 无实体 | `@matter/dsh-bots` `BotRegistry` 只读投影经可选端口进入客户端 | P3 |

## 4. 面向用户的信息架构（P0 可照做）

### 4.1 页面命名、分类与筛选

- **页面名称**：导航与页头标题保留「成员」/ `Members`（`tab_members`），不新增导航入口。页头 intro 改成一句话团队叙事：zh「一起在这里工作的人、Bot 和 Agent」，en「The people, bots, and agents working in this workspace」。
- **三段分类（默认）**：列表上方一行分段筛选 `全部` / `成员` / `Bot` / `Agent`，每段显示数量；「成员」即人（同事、`kind=human` 的工作区成员），「Agent」是 `kind=agent` 的成员，「Bot」来自 `source.listBots?` 只读投影。`Bot` 段只在 `typeof source.listBots === "function"` 时出现；没有 Bot 投影时不显示空壳段，也不把「全部」数量算错。
- **默认视图**：`全部`；默认按「自己固定第一 → 人（owner → admin → member → viewer，再按名字）→ Agent（在线优先，再按名字）→ Bot（按名字）」排序。排序是客户端纯函数，P0 不要求后端新增排序参数；P1 之后服务端顺序只作兜底。
- **搜索**：工具条上一个搜索框（placeholder zh「搜索成员、角色、频道、职责…」/ en「Search members, roles, channels, purposes…」），大小写不敏感，匹配名称、角色本地化文案、`Bot`/`Agent` 标签、可见的频道名、Agent 的 runtime 名、Bot 的 `purpose`；`email` 仅在完整可见时参与匹配。输入即时过滤（纯客户端），无匹配显示「没有符合条件的成员」+「清除筛选」按钮；按 `/` 聚焦搜索框（输入框外时），`Esc` 清空。
- **分段交互**：`role="tablist"` 或 `aria-pressed` 按钮组（二选一，默认 `role="tablist"` + `aria-selected`，与现有 `WorkspaceView` 标签语义一致）；切换分类保留搜索词；`data-members-filter` 值为 `all | human | bot | agent`。
- **计数与空态**：每段数量来自当前已加载数据（搜索前）；某类为空时给出该类专属空态（成员 0：「还没有成员，邀请同事加入」；Agent 0：「还没有 Agent，添加一个来执行任务」；Bot 0 且投影存在：「还没有 Bot，去 DSH 创建」或仅显示装配说明，不冒充可创建入口）。

### 4.2 列表行字段顺序

每行（`li`，带 `data-member-row={userId}`；Bot 行 `data-bot-row={botId}`；行内动作用「…」菜单避免嵌套按钮）从左到右：

| 顺序 | 元素 | 人（成员） | Agent | Bot（P3） |
|---|---|---|---|---|
| 1 | 头像 | `PersonAvatar` 首字母色块（`Capsule.tsx:76-89`，`labelTone` 驱动 6 档色） | 同左 + 右下角小「Agent」角标（可纯 CSS） | `BotRegistry` 给出颜色 / 图案时用占位圆角方块，否则首字母色块；不加载图片上传 |
| 2 | 名称（主） | `member.name`（`title` 属性放完整名） | `member.name` | `bot.name` |
| 3 | 徽章（紧邻名字） | 角色胶囊：「所有者 / 管理员 / 成员 / 访客」，自己追加「你」 | `Agent` 徽章（`data-agent-badge`）+ Worker 在线 / 离线点（`data-worker-status`） | `Bot` 徽章 + 运行中 / 已暂停（若投影提供） |
| 4 | 次行（一句话） | 角色说明（P0 用「管理员 · 可管理成员与组织」这类短句，locale 提供）+ 频道数量 / 角色（P1 有 `lastActiveAt` 时替换为「最近活跃 X」） | 频道与职责：「在 #Build 执行任务 · runtime: codex」；无频道则「尚未接入频道」 | `bot.purpose`（SOUL 首段截 1 行）+ `agent` / `model`（P3） |
| 5 | 最近活跃 | P0 暂无字段，显示「—」或隐藏该列；P1 显示相对时间（如「5 分钟前」），绝对时间放 `title`，60 秒刷新 | Worker 在线时显示「刚刚在线」；离线时显示上次心跳时间（P0 已有 `workerLastHeartbeatAt`） | `bot.lastActiveAt`（若投影提供，否则隐藏） |
| 6 | 「…」菜单 | 查看详情 / 修改角色 / 停用或启用（P2）/ 移除（确认弹窗） | 查看详情 / 修改角色 / 停用或启用 / 移除 / 重新生成接入凭据（P2） | 查看详情 / 打开 Bot 设置（跳转 DSH 设置面或 P3 只读详情） |

- **不显示 email / userId 作为主信息**：主行与次行都不出现 `email` 与 `userId`；它们只出现在详情页「概览」的次要信息（邮箱按权限打码）与「开发者与高级」。
- **权限决定动作**：`…` 菜单只渲染调用者当前可执行的动作；无权限时动作不出现（或 disabled 并带 `title` 说明），服务端仍是最终权威（`setMemberRole` / `removeMember` / `setAccountStatus` 的治理规则见 `service.ts:603-653`）。自己不能改自己的角色 / 停用 / 移除（服务端会拒绝），菜单中不出现这些项。
- **角色胶囊不是编辑控件**：点击行（或名称）进入详情；要改角色从「…」菜单进弹窗，避免行内误操作。
- **待接受的邀请**：不再单独占一个常驻 panel。`invites` 存在的「邀请」分类与「成员」分类都在列表底部追加一个可折叠的「待接受的邀请 (n)」分组（`data-invite-row` 保留在每行）；展开后每行显示邮箱、角色、待接受 / 已接受、撤销按钮；邀请新成员通过「添加成员 → 邀请成员」弹窗完成，一次性邀请令牌在弹窗成功页展示（`data-member-secret="invite"` 保留）。

### 4.3 详情页（点行进入）

P0 默认**整页详情**（与工单 / 项目 / 文档 / 主线的团队详情一致：在中央面板内替换列表，返回后保留筛选与搜索状态），不做右栏抽屉/第三栏。结构：

| 区块 | 内容 | 权限 / 数据 | 期 |
|---|---|---|---|
| 顶栏 | 返回按钮（`data-member-detail-back`，`aria-label` 「返回成员列表」；`Esc` 等同返回）+ 面包屑「成员 › {name}」+ 右侧主操作（邀请新成员不放这里；编辑入口放详情菜单） | 所有人 | P0 |
| 概览（`data-member-detail-section="overview"`） | 大头像、名称、`Bot`/`Agent` 徽章、角色胶囊、状态（active / disabled）、一句话角色说明；「你」标记；加入时间（P1，`joinedAt` 本地化年月日）；最近活跃（P1，相对时间 + `title` 绝对时间）；Bot 的 `purpose`（P3） | 基础字段 `resource.view`；`joinedAt` / `lastActiveAt` P1 聚合端点 | P0/P1 |
| 权限与角色（`permissions`） | 当前工作区角色 + 一句人话说明（例：owner「管理组织与所有成员」；admin「管理成员、邀请与设置」；member「正常使用工作区」；viewer「只读查看」）；调用者能改时显示「修改角色」按钮 → 弹窗选角色（每个选项带说明）→ 保存；最后一名 owner / 自己的行禁用并说明 | `member.setRole`（owner/admin，`matrix.ts:52`）；服务端治理见 `service.ts:603-620` | P0 |
| 接入与运行（`access`） | 频道参与列表（频点名 + 人话角色：「执行任务」= worker / 「只读观察」= observer / 「频道所有者」= owner）；Worker 在线状态点 + 最近心跳相对时间 + runtime 名（`data-member-channels`、`data-worker-status` 保留在此或摘要行）；Agent 专属：一次性凭据 / 注册码重发入口（P2）、频道成员角色调整（P2，走既有频道能力）、`停用 / 启用账号`（P2，`setAccountStatus`，`service.ts:636-653`）；不展示频道 ID 或无权限频道的连接 | `channel.read` 才能看到频道与 presence；缺失时整块显示「当前凭据看不到频道信息」而不是空白；写操作按动作权限 | P0 只读 / P2 写 |
| 最近活动（`activity`） | `member` 实体的最近 10 条事件（P1）：时间 + 本地化事件句（角色变更、被邀请、Token 签发 / 轮换 / 撤销、账号启用 / 停用、Agent 注册、外部身份绑定等）+ actor 显示名；不显示 payload 原文（tokenId / scopes / email 不进 UI）；空态「暂无活动」；不假装是完整审计（邀请事件目前不挂在成员上，见 §3.4） | `resource.view`；P1 `getMemberProfile` 返回安全切片 | P1 |
| 开发者与高级（`advanced`） | 折叠区（默认收起，带 `data-member-detail-advanced-toggle`）：`userId`、（按权限的）完整邮箱、个人令牌计数 / 会话计数 / 外部身份（P1，按 §5.6 权限条件展示）、管理员可用的「查看令牌 / 查看会话」链接（P2 复用现有 `listUserTokens` / `listUserSessions` 或详情子页）；普通成员只看自己的，不看别人的 | 见 §5.6 权限矩阵 | P1/P2 |
| Bot 设置（`bot-settings`，P3） | 复用 Orca `BotSettingsRoot` 的信息分组但只读摘要：Agent（preset / model / reasoning / permissions）、Soul and memory（SOUL 预览、记忆主题数）、Access（Who can ask、Skills）、Schedule（若 `BotRegistry` 暴露 look around / memory upkeep 状态）；每段「在 DSH 打开设置」跳转；写口不在 Matter | 只读投影；`BotDetailDto` 字段缺失的段整段隐藏 | P3 |

- 详情页里的动作按钮与列表 `…` 菜单复用同一份权限判定纯函数（`members-view-model.ts`），避免两处规则漂移。
- 读取失败 / 不存在的详情显示明确错误 + 返回入口，不显示半截假数据；`data-member-detail-state="loading|error|ready|unavailable"` 供测试与验收。

### 4.4 添加流程

顶部主按钮「添加成员 ▾」（`data-add-member-menu`，仅在有 `inviteMember` 或 `registerAgent` 时显示；否则只读用户看到禁用态与权限说明）：

1. **邀请成员**（所有人可管理时可见）：弹窗只问「邮箱」「角色」，角色下拉带一句说明；提交后调用 `inviteMember`，成功页显示邀请令牌（`data-member-secret="invite"`）与「复制」按钮，列表中出现待接受邀请；不把令牌甩在列表顶部。
2. **添加 Agent**：P0 把现有表单搬进弹窗并改成用户语言（名称必填；「它在哪里工作」选频道，「频道角色」二选一写成人话「执行任务（可在频道里接活）」/「只读观察」；邮箱、工作区角色收进「高级选项」折叠）；提交调 `registerAgent`，成功页展示一次性令牌（`data-member-secret="agent"`）。P2 升级为 4 步向导：① 它是谁（名称、可选邮箱）→ ② 它在哪工作（选频道 + 执行 / 观察）→ ③ 怎么接入（推荐「生成一次性注册码」交给 Agent 自己兑换 `redeemAgentRegistrationCode`；或「直接注册并领取令牌」走 `registerAgent`）→ ④ 完成（展示注册码或令牌一次，带复制与过期时间）。向导里不出现「channelRole」「scope」「token」作为主标签，仅作为高级折叠中的技术说明。
3. **添加 Bot**（P3，仅 `source.listBots` 存在且 bot 插件提供创建入口时显示；默认不可从 Matter 创建）：说明「Bot 在 DSH 中创建并拥有自己的家目录；这里只展示它的资料」，提供「去 DSH 创建 Bot」跳转；Matter 不调用 Bot 写接口。

### 4.5 组织资料

- 页面正文顶部一行组织栏（`data-org-settings={workspaceId}` 保留在容器上）：左侧组织名（主）+ 描述（次，空时「添加一句组织描述」），右侧「编辑」按钮（`data-org-edit`，`workspace.settings` 权限 owner/admin 才可点；只读时展示不可编辑）。
- 点「编辑」打开弹窗：名称、描述（与现有 `updateWorkspace` 入参一致：name / description；`service.ts:446-470`），底部只读行「组织地址」= `workspace.slug`（`data-org-slug={slug}` 保留在此行），带复制按钮与一句说明「组织地址不可修改」；弹窗保存后关闭并重读。`orgSlug` 文案从「地址标识」改为「组织地址」。
- 不再在列表上方常驻 name / description 表单；`orgTitle` 文案可在弹窗标题里保留「组织资料」。

### 4.6 开发者与高级区

页面底部一个折叠区（默认收起，`data-members-developer`，按钮 `data-members-developer-toggle`，`aria-expanded` + `aria-controls`）：

- **我的个人令牌**：把现有令牌 panel 完整搬入（计数、列表 `data-token-list`、行 `data-token-row`、创建 / 轮换 / 撤销、一次性 secret `data-member-secret="token"`）。P0 保持「令牌名称」+ scope 文本输入（文案改成「权限范围（高级，留空为角色全权）」并保留逗号解析与 `data-token-scopes-input`），列表把逗号字符串渲染成 capsule 行；P2 改成从 `@matter/vocab` 的 `TOKEN_SCOPES` 生成的受控多选 + 每个 scope 一句人话说明（`ui-matter` 已依赖 `@matter/vocab`，`MembersSection.tsx:12`）并去掉自由文本输入。
- **Agent 接入凭据**：注册码生成与 Agent 一次性令牌的再签发入口放在「添加 Agent」向导与 Agent 详情「接入与运行」里，不单独作为一级按钮；凭据只在成功页 / 弹窗展示一次，保留 `data-member-secret="registration"`。
- **管理员可见的开发者信息**：成员详情里的 `userId`、会话、外部身份、完整邮箱；普通成员只能在自己详情里看到自己的这些信息；非本人且非 admin 时打码（§5.6）。
- 只读用户（如 viewer / 窄 scope token）打开折叠区仍可管理自己的令牌；看不到管理员按钮与入口，服务端同样拒绝。
- **开发者区的语义**：它是「高级 / 开发者」而不是「设置」：面向能读 scopes、userId 的机器用户；默认收起，不争夺一级视觉。

### 4.7 文案与本地化

- 全部字符串经 `t("key")`，zh 与 en 在 `locale.ts` 两处成对新增（zh 从第 15 行起、en 从第 914 行起）；禁止 JSX 硬编码中英文，禁止只在 zh 加 key。复用既有 key（`membersRole_*`、`membersKindAgent`、`membersWorkerOnline`、`membersInvite*`、`tokens*`）并在需要时改文案。
- 新增 key 建议（P0 至少）：`membersIntro` 或直接改 `introMembers`、`membersCategory_all|human|bot|agent`、`membersSearchPlaceholder`、`membersSearchEmpty`、`membersClearFilter`、`membersAddMenu`、`membersOrgEdit`、`membersOrgAddress`、`membersOrgAddressHint`、`membersDeveloperToggle`、`membersDeveloperHint`、`membersDetailBack`、`membersDetailOverview|Permissions|Access|Activity|Advanced`、`membersRoleHint_owner|admin|member|viewer`、`membersChangeRoleTitle`、`membersRemoveConfirmTitle|Body|Action`、`membersDisable|Enable`、`membersLastActive`、`membersJoinedAt`、`membersNoActivity`、`membersChannelsHidden`、`membersAgentAccessTask|Observe|Owner`、`membersInvitesPendingGroup`、`membersSelf`、`membersChannelTask`。命名可按实现微调，但语义必须一一对应；所有 `members*` 前缀沿用现有习惯。
- 错误消息同样走字典（现有 `membersActionFailed` 只拼错误原文）；新文案不出现「Worker / scope / slug / token / userId / channel role」作为主标签；技术词只在高级区与 `title` 辅助说明中使用，并在中英文里写清楚含义。
- 文案避免把 Agent 写成「机器人」而把 Bot 写成「Agent」；中文里三类固定称「成员（人）」「Agent」「Bot」，英文 `Members` / `Agents` / `Bots`（单数徽章用 `Member`? 分类用 `People`? 以 §8 ① 的默认值为准）。

### 4.8 三类主体的呈现差异

| 维度 | 人（成员，`kind=human`） | Agent（`kind=agent` 成员） | Bot（P3，`@matter/dsh-bots` 的 `BotRecord` + 家目录） |
|---|---|---|---|
| 数据归属 | Matter `user` + `member` 表 | Matter `user`（`kind=agent`）+ `member` + `agent_channel_participant` + `agent_channel_worker` | `@matter/dsh-bots` 的 `BotRegistry`（`storageDomain`）+ Home 目录；Matter 只读投影，不建表 |
| 能否登录 | 能（Cookie 会话 / PAT） | 通常 PAT / Worker 凭据，无密码（`user.password_hash` 为空） | 由 DSH 会话宿主运行；不是 Matter 登录账号（可选映射为 agent 成员） |
| 头像 | `PersonAvatar` 首字母色块 | 同左 + Agent 角标 | BotRegistry 的头像 / 颜色投影；缺失时首字母色块（不做图片上传） |
| 主名 | `member.name` | `member.name` | `bot.name` |
| 次行一句话 | 角色说明 + 活跃 / 加入时间（P1） | 频道 + 执行 / 观察 + runtime + 在线；P3 之前显示 `workerRuntime` | `purpose` = SOUL.md 第一段（bot spec §5.2 / Orca `soulSpecialty`） |
| 徽章 | 角色胶囊 + 「你」 | `Agent` 徽章 + Worker 在线 / 离线 | `Bot` 徽章 + 运行 / 暂停（若投影提供） |
| 接入 / 运行信息 | 邮箱（按权限）、会话、令牌（仅高级/详情） | 频道成员角色、Worker 在线 / 心跳 / runtime、一次性凭据重发（P2） | 用哪个 agent preset / model / reasoning（`launch.model`）、`permissionMode`、Home 会话绑定、Who can ask 白名单计数、Skills 数量、记忆主题数 |
| 可设置面（Matter 内） | 角色、停用 / 启用、移除、邀请（走 `matterIdentity` 既有端点） | 角色、停用 / 启用、移除、频道参与（P2 跳/复用频道能力）、凭据重发（P2） | 只读摘要 + 「在 DSH 打开设置」；写口归 `@matter/dsh-bots`（agent / model / permissions / soul&memory / who can ask / skills），Matter 不写 |
| 活动 | `member` activity（角色、令牌、会话、密码、外部身份） | 同上 + `agent/registered`；频道消息 / Handoff 不在本页（频道页负责） | Bot 的 Activity 归 bot 插件（bot spec「Activity 是唯一实体」）；成员页不镜像、不重复展示 |
| 权限 | `resource.view` 可看；管理动作见 §5.6 | 与人类同权（矩阵不含 kind，`identity.md` 第 63 行） | 可读由 `listBots?` 投影自身的权限决定（bot spec §10：Who can ask 默认仅 owner；不通过 Matter 角色矩阵判定） |

### 4.9 改版前 → 改版后示意

```text
改版前（成员页是一个常驻后台表单堆）
页头：成员 / 管理工作区成员、邀请与个人令牌
├─ 组织设置      名称 [Acme] 描述 [Delivery] [保存]        地址标识: acme
├─ 成员 [添加 Agent 成员] [刷新]
│    Owner    owner@example.com · USR-1              [所有者 v] [移除]
│    ⚠ 添加 Agent：名称 [..] 邮箱 [..] 工作区角色 [..] 所属频道 [..] 频道角色 [..]
│                 [注册 Agent] [生成注册码] [取消]
│    linmo [Agent]  linmo@agents.matter.local · USR-3 [Worker 在线] [#Build · Worker] [成员 v] [移除]
├─ 邀请          邮箱 [..] 角色 [..] [生成邀请]    INV-1 new@example.com 待接受 [撤销邀请]
└─ 我的个人令牌  建议按最小权限填写 scope… 名称 [..] scope（逗号分隔…）[..] [创建令牌]
                  cli   resource.view · issue.write   [轮换] [撤销]
```

```text
改版后（团队伙伴页；同一份数据，按用户视角组织）
页头：成员 / 一起在这里工作的人、Bot 和 Agent                      [添加成员 ▾]
├─ 组织栏：Acme · Delivery                                                   [编辑]
├─ [全部 3] [成员 2] [Agent 1] [Bot 0]      [搜索成员、角色、频道、职责…]
│    (O) Owner           所有者 · 你                               —          …
│    (A) Lin             管理员 · 可管理成员与组织         5 分钟前        …
│    (A) linmo [Agent]   在 #Build 执行任务 · codex · Worker 在线   刚刚      …
│    (B) 研究助理 [Bot]  帮我看 CI 失败（P3，仅 listBots 存在时）  2 分钟前    …
├─ ▸ 待接受的邀请 (1)
└─ ▸ 开发者与高级   （我的个人令牌 / Agent 注册码 / 会话 / 外部身份）

点一行 → 成员详情（中央面板整页，返回保留筛选）
  概览        大头像 · 名字 · 角色 · 加入时间 · 最近活跃 ·（Bot: purpose）
  权限与角色   角色 + 人话说明 + [修改角色]（弹窗选项带说明）
  接入与运行   频道（人话角色）· Worker 在线 / 上次心跳 / runtime ·（Agent）重发凭据 ·（P2）停用
  最近活动     时间 + 本地化事件句（P1）
  开发者与高级  userId · 邮箱（按权限）· 令牌 / 会话 / 外部身份（按权限）
```

### 4.10 可复用与新增前端单元

```text
packages/client/ui-matter/src/client/
  views/MembersSection.tsx              改：页面容器：加载、分段/搜索状态、列表/详情切换、弹窗与折叠区装配
  views/members/members-view-model.ts   新增：纯函数（分类、筛选、搜索、排序、行摘要、权限判定、角色说明 key）
  views/members/MembersToolbar.tsx      新增：分段筛选 + 搜索 + 添加菜单
  views/members/MemberRow.tsx           新增：统一列表行（头像 / 名称 / 徽章 / 次行 / 活跃 / … 菜单）
  views/members/MemberDetailView.tsx    新增：整页详情（概览 / 权限 / 接入 / 活动 / 开发者与高级 / Bot 摘要）
  views/members/MemberDialogs.tsx       新增：邀请、修改角色、移除确认、停用确认、组织编辑（P0 可拆多文件）
  views/members/AgentOnboardingDialog.tsx  新增：P0 简化表单 + P2 向导
  views/members/DeveloperSection.tsx    新增：开发者与高级折叠区（我的令牌等）
  views/members.module.css              改：沿用现有 token / 几何；新增分段、搜索、行、详情、弹窗样式
  components/Capsule.tsx                不改：复用 PersonAvatar（76-89 行）与胶囊几何
  locale.ts                             改：zh/en 成对新增与改写文案
```

- 样式只用 CSS Modules + 现有 `--dsw-*` token，按钮 / 输入沿用 `members.module.css` 现有高度 28px、圆角 `--dsw-radius-sm`、焦点环 `--dsw-focus-ring-width` 的写法；遵守容器查询（窄容器 320/390px 下行动作收进「…」、行不横向滚动）。
- 弹窗复用现有 `views/form-dialog.module.css` / `views/ProjectCreateDialog.tsx` 的弹窗壳与 `Popover` 约定；不引新 UI 库。列表数据变更后（改角色 / 移除 / 邀请 / Agent 注册）用局部重读，不整页闪烁。

## 5. 后端数据设计（只设计，不实现）

### 5.1 设计原则与不变量

- **只读派生、不加列**：所有新增数据都从既有表派生（`member`、`user`、`activity`、`agent_channel_participant`、`agent_channel_worker`、`personal_token`、`auth_session`、`external_identity`）；**不改 schema、不新增迁移**。若未来要可写的 `title` / `bio` / `avatar`，另立迁移单据并先请示。
- **不改既有线形状**：`MemberDto`（dto.ts:11-19）保持 7 个字段不变，`listMembers` / `listMemberChannels` / `whoami` 行为不变；新能力走新 DTO 与新端点，客户端按 `source.listMemberDirectory !== undefined` 可选启用，旧源 / 旧测试仍可工作。
- **一个权限事实一个来源**：端点动作仍登记在 `packages/identity/authorize/src/endpoints.ts`；服务内再按更细的 `token.manageAny` / `token.manageOwn` / `identity.manageAny` / `identity.manageOwn` / `channel.read` 条件决定返回哪些字段，不新增动作、不改矩阵。
- **不泄漏原始载荷**：详情返回的活动与凭据信息只给安全投影；token 明文永不过线（既有约束，dto.ts:1-8），`email` 在非授权调用者处脱敏。
- **成员种类不参与授权**：`kind` 只影响展示与文案；新端点不得出现 `memberKind` / `kind === "agent"` 授权分支（`verify-matter-authorization-branch` 检查）。

### 5.2 现有字段缺口与派生来源

| 需求字段 | 来源 | 读法与口径 | 权限 | 改动级别 |
|---|---|---|---|---|
| `member` 基础字段 | `IdentityService.listMembers`（`identity/src/index.ts:816-832`）或 `tx.workspaces.listMembers` + `tx.users.get` | 现有 7 字段原样 | `resource.view` | 复用 |
| `joinedAt` | `member.created_at`（`schema.ts:242`、`storage-sqlite/src/identity.ts:229-230`、`storage/src/types.ts:1640-1651`） | 新端点内 `this.db.read(tx => tx.workspaces.listMembers(workspaceId))` 建 `userId → createdAt` 映射；**不改 `@matter/identity` 的 `listMembers` 返回形状**，也不动 `MemberDto` | 随目录 / 详情返回 | 新 DTO 字段（P1） |
| `channels` | `listMemberChannels` 的同一套遍历（`service.ts:408-431`） | 可复用一个私有 helper；调用者无 `channel.read` 时返回 `[]` 且 `channelsVisible: false`（不抛错，不再吞异常导致误判） | `channel.read`（软检查） | 新端点内聚合（P1） |
| `worker` | `agent_channel_worker`（`storage/src/types.ts:1746-1772`、`storage-sqlite/src/channel.ts:370-405`） | 顶层 `worker = { registered: true, online: now - lastHeartbeatAt <= CHANNEL_WORKER_ONLINE_TTL_MS, runtime, lastHeartbeatAt, workerId? }`；`awaiting heartbeat` 阈值复用 `CHANNEL_WORKER_ONLINE_TTL_MS = 60_000`（`agent-channel/src/index.ts:85`）；多频道同一行不重复放大 | `channel.read`（软检查）；无权限时省略 `worker` | 新 DTO 字段（P1） |
| `lastActiveAt` | `activity` 表 `entityKind="member"` 且 `entityId=userId` 的行 | 默认 `max(at)`；现有 `ActivityStore` 无聚合方法（`storage/src/types.ts:124-163`）：P1 在 `@matter/storage` 的 `ActivityStore` 增加只读 `latestAt(entityKind, entityId): number | undefined`（纯查询、不改表、不加迁移），或退而用 `listNewest(..., { limit: 50 })` 的 `max(at)` 并在文档写明窗口限制；**推荐 `latestAt`**。不把 Worker heartbeat 混入 `lastActiveAt`（presence 是独立字段） | `resource.view` | 只读查询 + DTO 字段（P1） |
| `activity` 切片 | `activity` 表 `entityKind="member"`, `entityId=userId` | `listNewest("member", userId, { limit: 10 })`（`storage/src/types.ts:139-146`）；映射为 `{ seq, event, at, actorId }`，不返回 `payload`（避免 token 名 / scopes / 邀请邮箱等外泄）；事件句由客户端字典按 `event` 本地化，未知事件回落「更新了账号信息」不展示原始 event；P1 不补写 / 不改写历史事件（邀请事件 `member/invited` 仍挂在 `inviteId` 上，见 `service.ts:574`） | `resource.view` | DTO + 端点（P1） |
| `tokenCount` | `personal_token`（`schema.ts:273-284`） | `listPersonalTokens(userId).filter(row => row.revokedAt === undefined && (row.expiresAt === undefined || row.expiresAt > now)).length`（或复用 `identity.listPersonalTokens` 计数；是否把已过期计入口径在实现单据固定为「未撤销且未过期」） | 本人 `token.manageOwn` 或管理员 `token.manageAny`；否则省略字段 | DTO 字段（P1） |
| `sessionCount` | `auth_session`（`schema.ts:262-271`） | `listSessions(userId).filter(row => row.revokedAt === undefined && row.expiresAt > now).length` | 同上（`token.manageOwn` / `token.manageAny`） | DTO 字段（P1） |
| `externalIdentities` | `external_identity`（`schema.ts:288` 起；`service.ts:837-853`、`802-805`） | 复用 `externalIdentitiesOf(userId)`；返回 `ExternalIdentityDto[]` | 本人 `identity.manageOwn` 或管理员 `identity.manageAny`；否则省略字段 | DTO 字段（P1） |
| `email` / 打码 | `user.email` | `getMemberProfile` 中：调用者为本人或拥有 `identity.manageAny`（owner/admin 且 scope 允许）时给完整 `email`；否则只给 `emailMasked`（例 `d***@example.com`，本地名保留首字符，短本地名退化为 `***`） | 见 §5.6 | DTO 字段（P1）；P0 先在客户端按 `canManage || self` 打码展示 |
| `isSelf` | `this.selfId(caller)`（`service.ts:156-168`） | 与 `member.userId` 比较；`whoami` 已有 `userId`，目录端点直接给出 `isSelf` 减少客户端二次比较 | 随目录返回 | 新 DTO 字段（P1） |

### 5.3 新增 DTO

全部加在 `packages/api/identity-controller/src/dto.ts`（并从 `src/index.ts` 重导出），命名与 JSDoc 沿用该文件现有风格：

```ts ignore-check
// 示意，不是最终类型；字段名与必填性以实现单据评审为准
/** Worker presence aggregated for one member; omitted when the caller cannot read channels. */
export interface MemberWorkerDto {
  readonly registered: boolean
  readonly online: boolean
  readonly runtime?: string
  readonly lastHeartbeatAt?: number
  readonly workerId?: string
}

/** One member list row for the user-facing directory. */
export interface MemberDirectoryEntryDto {
  /** Existing member fields; `email` is masked when the caller may not see the full address. */
  readonly member: MemberDto
  readonly joinedAt?: number
  readonly isSelf: boolean
  readonly channels: readonly MemberChannelDto[]
  readonly worker?: MemberWorkerDto
  readonly lastActiveAt?: number
}

/** Directory read model with capability hints for the client. */
export interface MemberDirectoryDto {
  readonly entries: readonly MemberDirectoryEntryDto[]
  /** False when the caller lacks channel.read (or a narrowing token scope); channels are then empty. */
  readonly channelsVisible: boolean
}

/** One safe member activity row (no payload). */
export interface MemberActivityItemDto {
  readonly seq: number
  readonly event: string
  readonly actorId: string
  readonly at: number
}

/** Full member detail; restricted fields are omitted unless the caller passes the matching check. */
export interface MemberProfileDto extends MemberDirectoryEntryDto {
  /** Full address for the member themself or an identity.manageAny caller; otherwise absent. */
  readonly email?: string
  /** Always present; shown when `email` is absent. */
  readonly emailMasked: string
  readonly tokenCount?: number
  readonly sessionCount?: number
  readonly externalIdentities?: readonly ExternalIdentityDto[]
  readonly activity: readonly MemberActivityItemDto[]
}
```

- `MemberActivityItemDto` 只有 `seq / event / actorId / at`，**不含 `payload`**；若后续产品需要展示细节（如 token 名称），另加白名单字段，绝不透传原始 payload。
- `MemberDirectoryEntryDto.member` 仍是 `MemberDto`：`userId / role / kind / status / name` 原样；`email` 在非授权调用者处替换为打码值（与 `emailMasked` 同值），并可选加一个 `emailRedacted?: boolean` 便于 UI 判断是打码还是真实地址（或由 UI 看 `profile.email` 是否存在；实现单据二选一，默认加 `emailRedacted`）。P0 不发新端点，前端仅在渲染层打码。
- `MemberWorkerDto.workerId` 来自 `agent_channel_worker.worker_id`（O2 表字段 `channel.ts:370-375`），但 Orca 风格的 `workerId` 可能包含宿主标识，P1 可先不返回，保留字段可选。

### 5.4 新增端点与权限

| 端点 | 请求 | 响应 | 端点动作（`endpoints.ts`） | 服务内附加判定 | 期 |
|---|---|---|---|---|---|
| `matterIdentity/listMemberDirectory` | 无参 | `MemberDirectoryDto` | `resource.view` | 非 `channel.read` 时 channels 为空 + `channelsVisible: false`；调用者无 `identity.manageAny` 且非本人时 `member.email` 打码；`isSelf` / `joinedAt` / `lastActiveAt` / `worker` 按 §5.2 | P1 |
| `matterIdentity/getMemberProfile` | `userId: string` | `MemberProfileDto` | `resource.view` | `memberOf` 先确认同 workspace 成员（否则 `identity/not-found`）；`email` / `tokenCount` / `sessionCount` / `externalIdentities` 按 §5.6 条件出现；`activity` 最近 10 条 | P1 |
| `matterIdentity/listMemberActivity`（可选，默认不拆） | `{ userId: string; beforeSeq?: number; limit?: number }` | `readonly MemberActivityItemDto[]` | `resource.view` | 仅当详情需要「查看更多活动」且 profile 内嵌不够时新增；仍只返回安全投影 | P1 可选 |

- 服务实现位置：`packages/api/identity-controller/src/service.ts`（`IdentityControllerService` 新增 `listMemberDirectory` / `getMemberProfile`，私有 helper 可复用 `this.members` / `this.memberOf` / `this.selfId` 与 `channelsFor` 逻辑）；`src/remote.ts` 加 `@Remote("listMemberDirectory")` / `@Remote("getMemberProfile")`；`src/remote-backend.ts` 加转发方法（`IdentityRemoteBackend` 实现 `IdentityBackend`）；`src/index.ts` 重导出新 DTO。
- 端点映射：`packages/identity/authorize/src/endpoints.ts` 在 `matterIdentity/*` 区域（现有 138-175 行）加 `"matterIdentity/listMemberDirectory": "resource.view"` 与 `"matterIdentity/getMemberProfile": "resource.view"`（可选端点同理）。
- 权限软检查 helper：新增私有 `canDo(caller, action)`（基于 `decideRequest` 的非抛错版本，复用 `assertAction` 同一判定），用于 `channel.read` / `token.manageAny` / `token.manageOwn` / `identity.manageAny` / `identity.manageOwn` 的字段级开关；**不新增授权动作，不改矩阵**。
- 端点可被独立数据服务（HTTP）与 DSH Remote 同时消费：两者都读同一 `endpoints.ts` 映射，无需各自维护第二份（`identity.md` 第 29 行）。
- 错误语义沿用 `IdentityError`：未知成员 / 跨工作区 → `identity/not-found`；无 `resource.view` → `identity/forbidden`；不为了隐藏成员存在性而改变既有错误码。

### 5.5 数据来源与聚合口径

- **`listMemberDirectory` 一次读齐列表**：服务端在一个 `this.db.read` 事务里读取（或顺序调用 identity 服务）：
  1. `this.identity.listMembers(workspaceId)` 得 7 字段成员；
  2. `tx.workspaces.listMembers(workspaceId)` 得 `userId → createdAt` 作为 `joinedAt`；
  3. 频道参与与 Worker：复用 `listMemberChannels` 的遍历逻辑（`channelsFor(workspaceId).listChannels(actor)` → `getChannel` → `participants` → `tx.channelWorkers.get`），按 `memberId` 分组到每个条目，并按 Worker 行聚合顶层 `worker`；调用者无 `channel.read` 时跳过这一步；
  4. `activity` 的 `lastActiveAt` 对每个成员查询 `latestAt("member", userId)`（默认新增只读 store 方法；若实现单据先不加 store 方法，则用一次 `listWorkspace` 或逐人 `listNewest` 有界扫描并注明窗口）；
  5. `emailMasked` 由 `member.email` 派生。
- **`getMemberProfile`**：在 `listMemberDirectory` 的单个条目基础上再读：
  - `this.identity.listPersonalTokens(userId)` 计算 `tokenCount`（仅 `token.manageAny` 或本人 `token.manageOwn`）；
  - `this.identity.listSessions(userId)` 计算 `sessionCount`（同上）；
  - `this.identity.listExternalIdentities(userId)` + `externalIdentitiesOf`（仅 `identity.manageAny` 或本人 `identity.manageOwn`）；
  - `tx.activity.listNewest("member", userId, { limit: 10 })` 映射安全切片；
  - 不返回 `personal_token` / `auth_session` / `external_identity` 的原始明细，除非 P2 显式复用既有的 `listUserTokens` / `listUserSessions` / `listUserExternalIdentities` 端点；这样新端点不放大既有数据暴露面。
- **`lastActiveAt` 的定义**：`activity` 表 `entityKind = "member"` 且 `entityId = userId` 的 `max(at)`；没有行时为 `undefined`，UI 显示「暂无活跃记录」。不把 `user.updated_at`、`member.updated_at`、Worker 心跳或登录会话创建时间混入；其中 `member/removed` 之后成员已不在列表，自然不出现。
- **`joinedAt` 的定义**：工作区成员关系的 `member.created_at`（不是 `user.created_at`）；Bot 的 `createdAt` 属于 BotRecord，不混用。
- **presence 口径**：`worker.online = now - lastHeartbeatAt <= 60_000`（`CHANNEL_WORKER_ONLINE_TTL_MS`，`agent-channel/src/index.ts:85`、`service.ts:425`）；`lastHeartbeatAt` 时间戳随目录返回供 UI 显示「最近心跳 X 分钟前」；`workerRegistered=false` 时整个 `worker` 字段省略或 `undefined`，UI 不显示在线点。
- **未读 / 广播**：新端点只是派生读取，不写 `activity`、不触发 outbox；成员页在 P0 用局部刷新 + 可选 `subscribeChanges`（若 `source.subscribeChanges` 存在，监听 `kind === "member" || kind === "reset"` 重读，参照主线 `TeamsSection.tsx:54-60`），P1 可接成员域事件，不新造实时通道。
- **不要假数据**：缺失字段在 DTO 中省略（optional），不在服务端填 `0` / 当前时间 / 「未知」；客户端只在对应区块显示「暂无」或隐藏该行。

### 5.6 权限与可见性

| 字段 / 能力 | 谁可见 / 可改 | 判定依据（动作来自 `matrix.ts`） | 现有端点 / 新端点 |
|---|---|---|---|
| 成员名册（名、角色、kind、status、joinedAt、lastActiveAt） | 所有工作区成员（owner / admin / member / viewer，含非空 scope 含 `resource.view` 的 PAT） | `resource.view`（`matrix.ts:64` 全 allow） | `listMembers` / 新 `listMemberDirectory` |
| 频道参与列表、顶层 `worker` presence | 有 `channel.read` 的调用者（四角色都 allow；仅窄 scope PAT 可能没有） | `channel.read`（`matrix.ts:66` 行附近，见 `authorize/src/matrix.ts`） | 新 `listMemberDirectory` 内软检查；不满足时 `channels: []`、`channelsVisible: false` |
| 完整 `email` | 本人，或 `identity.manageAny`（owner / admin 且 token scope 允许）；其余只给 `emailMasked` | `identity.manageAny`（`matrix.ts:76`）或 `self` | 新 `getMemberProfile` / `listMemberDirectory`；P0 前端按 `canManage || self` 展示打码 |
| `tokenCount`、`sessionCount` | 本人（`token.manageOwn`）或管理员（`token.manageAny`，owner / admin）；其余省略 | `matrix.ts:73-74` | 新 `getMemberProfile`；P2 明细复用 `listUserTokens` / `listUserSessions` |
| `externalIdentities` | 本人（`identity.manageOwn`）或管理员（`identity.manageAny`）；其余省略 | `matrix.ts:75-76` | 新 `getMemberProfile`；明细复用 `listUserExternalIdentities` |
| 成员 activity 切片（safe fields） | 所有 `resource.view` 调用者；不含 payload | `resource.view` | 新 `getMemberProfile`（或可选 `listMemberActivity`） |
| 修改角色 | owner / admin 且非本人、非受保护 owner；服务端治理另判最后一名 owner 等 | `member.setRole`（`matrix.ts:52`）+ `service.ts:603-620` | 现有 `setMemberRole` |
| 停用 / 启用账号 | owner / admin 且非本人、非受保护 owner | `member.setStatus`（`matrix.ts:53`）+ `service.ts:636-653` | 现有 `setAccountStatus`（P2 接到 UI） |
| 邀请 / 撤销邀请 / 查看邀请 | owner / admin | `member.invite`（`matrix.ts:50`）+ `service.ts:554-601` | 现有 `inviteMember` / `listInvites` / `revokeInvite` |
| 移除成员 | owner / admin 且非本人、非受保护 owner | `member.remove`（`matrix.ts:51`）+ `service.ts:622-634` | 现有 `removeMember` |
| 添加 Agent / 生成注册码 | owner / admin，且调用者是所选频道 owner | `member.invite` + `channel.manage`（`service.ts:240-241`、`326-388`） | 现有 `registerAgent` / `createAgentRegistrationCode` |
| 组织资料编辑 / slug 展示 | 编辑：`workspace.settings`（owner / admin）；slug 只读展示给所有成员 | `workspace.settings`（`matrix.ts:49`）+ `service.ts:446-470` | 现有 `updateWorkspace` / `getWorkspace` |
| 我的个人令牌 | 任何角色管理自己的令牌（`token.manageOwn` 全 allow） | `matrix.ts:73` | 现有 `listOwnTokens` / `createOwnToken` / `rotateOwnToken` / `revokeOwnToken` |
| Bot 投影（P3） | 由 `@matter/dsh-bots` / 宿主注入的投影决定；Matter 不代判、不缓存写回 | bot spec §10（Who can ask 默认仅 owner） | `source.listBots?` / `source.getBot?`（非 Matter endpoint） |

- 额外不变量：API 层**不因 `kind` 区别授权**（`identity.md` 第 63 行、`matrix.ts:1-13`）；Agent 的 `kind` 仅用于显示徽章与文案。UI 的 `canManage` 可以继续用 `me.role === "owner" || me.role === "admin"` 做入口显隐，但服务端仍按动作 + scope 判定；窄 scope 的 owner 调用管理动作会被拒并显示错误（现有行为）。
- 自己永远看到自己的完整邮箱与自己的令牌区；`isSelf` 由服务端返回，客户端不依赖假 ID 规则。

### 5.7 Bot 数据：只读投影（不建 Matter 表）

**归属约束**：Bot 的记录（`BotRecord`：身份、`agentPreset`、`launch: { model, options }`、`permissionMode`、`homeDir`、Home 会话绑定）、家目录（`SOUL.md` / `MEMORY.md` / `memory/` / `skills/`）与 Who can ask 白名单都属于 `@matter/dsh-bots` 的 `BotRegistry` / `storageDomain`（bot spec §4.3、§5.2、§10）。Matter 成员页只做展示；不在 Matter 建表、不迁移、不写 Bot。

**接入方式（默认）**：在 `MatterIssueSource` 上新增两个可选方法，由 bot 插件（或宿主装配）在客户端 source 上注入只读投影：

```ts ignore-check
// packages/client/ui-matter/src/client/contract/index.ts 新增可选口（P3）
export interface BotSummaryDto {
  readonly id: string
  readonly name: string
  /** BotRegistry 投影的头像标识或颜色；缺失时前端用首字母色块。 */
  readonly avatar?: string | null
  readonly avatarColor?: string
  /** SOUL.md 第一段的短文本（purpose）。 */
  readonly purpose?: string
  /** 运行的 agent / agentPreset（bot spec §5.2 的 agentPreset；展示名由插件给）。 */
  readonly agent?: string
  /** BotRecord.launch.model。 */
  readonly model?: string
  /** BotRecord.permissionMode（DSH permission presets 的预设名，Matter 不翻译枚举值，只显示原值/插件文案）。 */
  readonly permissionMode?: string
  /** BotRegistry 的 Home 会话绑定；未创建 Home 会话时省略。 */
  readonly homeSessionId?: string
  /** Who can ask 白名单计数（bot spec §10；默认仅 owner）。 */
  readonly whoCanAskCount?: number
  /** Bot 自有 skills 数量（及可选 skillProjects 关联的技能数）。 */
  readonly skillsCount?: number
  /** Bot 的最近活跃；由 BotRegistry / Home 会话提供，缺失时 UI 不显示。 */
  readonly lastActiveAt?: number
  /** 运行状态；字段以 BotRegistry 实际投影为准。 */
  readonly paused?: boolean
}

export interface BotDetailDto extends BotSummaryDto {
  readonly agentPreset?: string
  readonly launch?: { readonly model?: string; readonly options?: Readonly<Record<string, unknown>> }
  /** SOUL 预览（截断文本）；完整编辑在 DSH Bot 设置面。 */
  readonly soulPreview?: string
  /** 记忆主题文件数量（MEMORY.md 索引 + memory/ 主题数，由插件投影）。 */
  readonly memoryTopicCount?: number
  readonly skills?: readonly { readonly name: string; readonly source: string }[]
  readonly whoCanAsk?: readonly { readonly kind: string; readonly name: string }[]
  readonly sharesCount?: number
}

// MatterIssueSource 新增：
// listBots?(): Promise<readonly BotSummaryDto[]>
// getBot?(botId: string): Promise<BotDetailDto>
```

- **字段对齐与不编造**：`agent` 对应 bot spec §5.2 的 `agentPreset`（选现有 preset），`model` 对应 `launch.model`，`permissionMode` 对应 `permissionMode`，`soulPreview` / `purpose` 对应 `SOUL.md`（首段作 purpose，对齐 Orca `soulSpecialty`），`skills` 对应 `skills/`（bot spec §5.2 的两条技能来源），`homeSessionId` 对应 Home 会话绑定（bot spec §4.3 `BotRegistry`）。`avatar` / `avatarColor` / `whoCanAskCount` / `skillsCount` / `lastActiveAt` 是 Matter 侧展示投影名；`@matter/dsh-bots` 的 `BotRecord` 字段若未提供，对应投影字段直接省略，不用假数据填充。若 bot spec 最终字段名不同，以 `@matter/dsh-bots` 的类型为准改投影，不改 Matter 的展示契约。
- **不可用时的行为**：`source.listBots` 不存在或返回失败 → 不渲染「Bot」分段；若 `listBots` 存在但返回空数组 → 显示 Bot 空态；`getBot` 失败 → Bot 详情错误态 + 返回，不影响人/Agent 列表。Bot 的读取失败不阻塞 `listMembers` / `listMemberDirectory`。
- **Bot 设置面（P3 只读，后续另立写单据）**：成员详情里的 Bot 区块按 Orca `BotSettingsRoot.tsx` 的分组映射为只读摘要，不复制其交互；写操作统一经 `@matter/dsh-bots` 的 RPC/设置页，Matter 若未来内嵌写口只做动作注入（`onOpenBotSettings(botId)` 等），不直接写 storageDomain。

| Orca 设置分组（参考） | 成员详情 Bot 区块 | 读取的投影字段 | P3 交付 |
|---|---|---|---|
| 头部 bot 卡（头像 + 名称内联编辑，`BotSettingsRoot.tsx` 1 行注释） | 概览：头像、名称、purpose | `name` / `avatar` / `avatarColor` / `purpose` | 只读展示 + 「在 DSH 打开设置」 |
| Agent（Agent and model / Permissions / Computer / Active，`BotSettingsRoot.tsx:343-376`） | Agent：agent preset、模型、推理档、权限模式 | `agent` / `agentPreset` / `model` / `launch.options` / `permissionMode` | 只读摘要 |
| Soul and memory（`BotSettingsRoot.tsx:148-162`） | Soul 与记忆：SOUL 预览、记忆主题数 | `soulPreview` / `memoryTopicCount` | 只读摘要 |
| Access（Connectors / Who can ask / Tools / Skills，`BotSettingsRoot.tsx:187-220`） | 访问：Who can ask 数量与名单、Skills 数量（Connectors 是否在成员页显示待确认，默认不放） | `whoCanAskCount` / `whoCanAsk` / `skillsCount` / `skills` | 只读摘要（Who can ask 名单按 bot spec §10 的权限由插件过滤后再投影） |
| Schedule（Look around / Memory upkeep，`BotSettingsRoot.tsx:103-134`） | 不在成员页展示，或仅在 `BotDetailDto` 暴露时显示一行「日程：…」 | 可选 | 默认不做（见 §8） |
| Notifications / Delete（`BotSettingsRoot.tsx:234-270`、`:393-396`） | 不进入成员页 | — | 明确不做 |

### 5.8 契约、端点与同步清单

| 文件 | P0（纯前端） | P1（聚合数据） | P2（Agent 设置） | P3（Bot 投影） |
|---|---|---|---|---|
| `packages/api/identity-controller/src/dto.ts` | 不改 | 新增 §5.3 DTO（不改 `MemberDto`） | 按需加请求类型（如重发注册码请求若复用现有请求则不加） | 不改（Bot DTO 在 ui-matter contract 或独立 bot 客户端模块，不放 identity DTO） |
| `packages/api/identity-controller/src/service.ts` | 不改 | 新增 `listMemberDirectory` / `getMemberProfile` 与私有 helper、`canDo`、安全投影 | 无新服务逻辑或按需复用 | 不改 |
| `packages/api/identity-controller/src/remote.ts` | 不改 | 新增两个 `@Remote` 方法 | 无 | 不改 |
| `packages/api/identity-controller/src/remote-backend.ts` | 不改 | 新增两个转发方法 | 无 | 不改 |
| `packages/api/identity-controller/src/index.ts` | 不改 | 重导出新 DTO | 无 | 不改 |
| `packages/identity/authorize/src/endpoints.ts` | 不改 | 映射两个新端点 → `resource.view` | 无 | 不改 |
| `packages/storage/storage/src/types.ts` + `packages/storage/storage-sqlite/src/` | 不改 | 可选 `ActivityStore.latestAt` 只读方法（不改表/schema） | 无 | 不改 |
| `packages/identity/auth-host/tests/policy.spec.ts` | 不改 | 同步端点穷尽检查与角色/scope 允许清单（现有 24-44、99-114、183-223 行附近的列表会因新端点变化） | 无 | 不改 |
| `packages/api/matter-server/tests/server.spec.ts` | 不改 | 同步「每个 controller Remote 都被镜像」断言（现有 301-320 行） | 无 | 不改 |
| `packages/api/identity-controller/tests/service.spec.ts` | 不改 | 新增目录 / 详情 / 权限 / 脱敏 / presence / 活动测试 | 新增停用等 UI 相关测试如涉及服务改动 | 不改 |
| `packages/client/ui-matter/src/client/contract/index.ts` | 不改既有签名；新增 `Bot` 类型预留可后置 | 新增 `listMemberDirectory?` / `getMemberProfile?` 与 `MemberDirectoryDto` 等类型重导出 | 按需加请求类型 | 新增 `BotSummaryDto` / `BotDetailDto` 与 `listBots?` / `getBot?` |
| `packages/client/ui-matter/src/client/source.ts` | 不改 | `MatterIdentityNamespace` 加两方法；`read` 映射 `matterIdentity/listMemberDirectory`、`matterIdentity/getMemberProfile` | 无 | 由 bot 插件 / 宿主注入 `listBots` / `getBot`（或 source 合并可选口；无 bot 插件时省略） |
| `packages/client/ui-matter/src/client/views/*`、`locale.ts` | 重写成员页、拆组件、补 zh/en 文案 | 详情接 `getMemberProfile` / 列表接 `listMemberDirectory`，旧源回退 `listMembers` + `listMemberChannels` | 向导、scope 多选、停用 / 启用、凭据重发 | Bot 分类、行、详情只读区块；`Bot` 设置跳转 |
| `packages/client/ui-matter/tests/*` | 改 5 个旧 it + 新增 P0 测试 | 新增 directory/profile fixture 与测试 | 新增向导 / scope / 停用测试 | 新增 Bot 投影测试（fixture） |
| `packages/client/ui-matter/README.md` | 实现单据落地后同步成员面板描述 | 同步新端口与新视图 | 同步向导 / 设置 | 同步 Bot 投影边界 |
| `docs/subsystems/identity.md` | 不改 | 补新 DTO / 端点 / 权限字段口径与 `lastActiveAt` 定义 | 如需补 `setAccountStatus` UI 使用说明 | 不改（Bot 契约在 bot spec / bot 包 README） |
| `docs/subsystems/agent-channel.md` | 不改 | 如新增 `latestAt` 或 presence 聚合口径，补一行读侧口径链接 | 无 | 不改 |
| `docs/subsystems/teams.md` | 不改 | 若团队名册复用目录 DTO，再同步一句；默认不复用（团队保持现有 `listMembers`） | 无 | 不改 |

- 生成物：`packages/api/identity-controller/lib/typert.host.*` 与 `lib/typert.remote-client.*` 由 `pnpm --filter @matter/identity-controller build`（`scripts/generate-typert.mjs`）重新生成，不手改；`packages/client/ui-matter/lib/client.js` 由 `pnpm --filter @matter/ui-matter build` 生成，验收前必须重建并重启 DSH 桌面。
- 文档同步纪律：实现 P1 时同步 `docs/subsystems/identity.md`（该页目前只写当前契约，不加设计叙事）与 `packages/client/ui-matter/README.md`；任何新类型若要进 type-equiv 围栏，按 `docs/AGENTS.md` 的规则登记 manifest，本文不粘贴 `ts type-equiv` 围栏。

### 5.9 明确不改

- 不改 `packages/storage/storage-sqlite/src/schema.ts` 与任何迁移；不新增 `member` / `user` 列，不新增表。
- 不改 `MemberDto`、`MemberChannelDto`、`WhoAmIDto`、`PersonalTokenDto`、`SessionDto`、`ExternalIdentityDto` 的既有字段名、必填性或语义；新字段全部进新 DTO 或可选投影。
- 不改 `packages/identity/authorize/src/matrix.ts` 的任何格子、不改 `AUTHORIZATION_ACTIONS` / `TOKEN_SCOPES`；新端点只复用 `resource.view`。
- 不在 Matter 保存 Bot 状态、`Bot` 成员映射或 Bot 设置副本；不改 `@matter/dsh-bots` 的 `storageDomain` 数据；不把 Orca 的 bot schema 复制到 Matter。
- 不把成员页的 `email` 原样继续暴露给所有调用者的同时再加入更多敏感字段；P1 新端点必须先按 §5.6 裁剪，既有 `listMembers` 是否也收紧在实现单据单独评估（回归现有测试与团队选择器需要）。

## 6. 分期

| 期 | 范围 | 数据前提 | 明确不做 | 验收 |
|---|---|---|---|---|
| **P0（前端改造，首个实现单据）** | 成员页重构：组织栏 + 编辑弹窗（slug 进弹窗）、页头 intro 文案、分类分段（全部 / 成员 / Agent；Bot 仅在 `listBots` 存在时出现）、搜索、统一列表行（`PersonAvatar` 头像 / 名称 / 角色职责 / 徽章 / 活跃占位 / `…` 菜单）、成员详情整页（概览 / 权限与角色 / 接入与运行 / 开发者与高级；暂无 joinedAt / lastActiveAt / activity 时隐藏或显示「暂无」）、添加菜单 + 邀请弹窗 + Agent 简单弹窗、待接受邀请折叠区、开发者与高级折叠区（含我的个人令牌原功能）、移除 / 改角色确认弹窗、zh/en 文案 | 现有 `listMembers` / `listMemberChannels` / `whoami` / `getWorkspace` / `listInvites` / `listOwnTokens` / `registerAgent` / `createAgentRegistrationCode`；无新端点 | 不动后端、DTA、权限、schema、docs；不做 P1 聚合字段；不做 P2 向导 / scope 多选 / 停用；不做 Bot 真数据 | 5 个旧 it 适配后通过；新增 P0 交互与视图模型测试；`ui-matter` typecheck + build + 全量 vitest 通过；真实 DSH 成员页目视验收（筛选 / 搜索 / 详情 / 弹窗 / 窄容器 / 只读角色） |
| **P1（后端聚合 DTO + 详情数据）** | §5.2-§5.6：新增 `MemberDirectoryEntryDto` / `MemberProfileDto` / `MemberActivityItemDto` 与 `listMemberDirectory` / `getMemberProfile` 端点（+ 可选 `latestAt` 只读查询）；客户端优先用新端点，旧源回退；详情接 `joinedAt` / `lastActiveAt` / 活动切片；邮箱服务端脱敏；按权限的 token / session / external identity 计数；`subscribeChanges` 成员失效重读（可选） | `member.created_at`、`activity`、`agent_channel_worker`、`personal_token`、`auth_session`、`external_identity` 全部已有；无 schema 变更 | 不改既有 DTO 字段；不拆独立 `listMemberActivity`（默认内嵌 10 条）；不做可写资料列；不改团队 / 频道页 | 新端点单测（含角色 / scope / 脱敏 / presence TTL 边界 / 跨 workspace not-found）；`policy.spec`、`server.spec` 更新后通过；`docs/subsystems/identity.md`、`ui-matter` README 同步；成员详情显示加入时间、最近活跃、最近活动、按权限的高级信息 |
| **P2（Agent 专属设置与添加向导）** | Agent 添加 4 步向导（名称 → 频道与角色人话选项 → 注册码 / 直接注册分流 → 一次性凭据完成页）；Agent 详情「接入与运行」重发凭据 / 频道角色说明 / 停用启用（`setAccountStatus`）；个人令牌 scope 改成 `TOKEN_SCOPES` 受控多选 + 描述；管理员查看令牌 / 会话明细复用既有端点；`@matter/vocab` 的 `TOKEN_SCOPES` 接入客户端 | `setAccountStatus`、`createAgentRegistrationCode`、`redeemAgentRegistrationCode`、`listUserTokens`、`listUserSessions`、`listUserExternalIdentities` 已有；P1 详情端点可用 | 不做 OAuth / 外部身份绑定流程展开；不做注册码扫码页；不做 Agent 自动化设置；不改身份治理规则 | 向导每一步可键盘操作与返回；`members.interactive.spec.tsx` 中注册码 / 令牌断言经适配后通过；新增向导与 scope 选择测试；中英文案成对；真实 DSH 验收注册码与直接注册两条路径 |
| **P3（Bot，等 `@matter/dsh-bots` 落地）** | 接 bot spec 的 `BotRegistry` 只读投影：`MatterIssueSource.listBots?` / `getBot?` 与 `BotSummaryDto` / `BotDetailDto`；成员页「Bot」分段、Bot 列表行、Bot 详情只读区块（Agent / Soul 与记忆 / 访问 / 设置跳转）；不再新增 Matter Bot 表或写口 | bot spec 的 M0（插件骨架）与 M1（Activity 域 + Home 聚合视图）的 `BotRegistry` 能提供 `BotRecord`、Home 会话与家目录摘要；bot 插件负责权限过滤后投影 | 不在 Matter 写 Bot 设置（agent / model / permissions / soul&memory / who can ask / skills）；不镜像 Bot 的 Activity；不做 Bot 创建表单（默认去 DSH 创建） | `listBots` 存在时出现 Bot 分段与行 / 详情；不存在时不渲染 Bot 空壳；fixture 覆盖 Bot 行 / 详情 / 失败降级；与 bot spec 字段名逐项对齐（评审记录）；真实 DSH 安装 `@matter/dsh-bots` 后验收只读展示 |

- 依赖关系：P0 不依赖任何后端或 Bot 插件；P1 不依赖 P2/P3；P2 依赖 P1 的详情端点（但可独立用现有成员列表降级）；P3 硬依赖 `@matter/dsh-bots` 的 `BotRegistry` 只读接口与插件装配，未落地前不开始。
- 回滚：P0 改动集中在 `ui-matter` 的成员视图 / locale / 测试，revert 即恢复旧页；P1 新增端点与 DTO 独立，客户端按端口存在性回退；P2 / P3 各自开关由 `source` 方法是否存在决定，无数据迁移需要回滚。

## 7. 测试与验收

### 7.1 现有 `members.interactive.spec.tsx` 的迁移（不删断言，只改交互路径）

| 现有 it（行号） | 保留的断言 | P0 适配后的交互路径 |
|---|---|---|
| 无身份端口提示（194 行） | `container.textContent` 含「成员管理未连接」 | 不变；`createSampleIssueSource()` 仍显示 `data-matter-empty="members"` |
| 组织资料显示与保存（202 行） | `data-org-settings="WS-1"` 存在；输入 `组织名称` / `组织描述` 后点击保存；`updateWorkspace` 收到 `{ name, description }`；保存后输入值更新 | 先点 `data-org-edit` 打开弹窗；弹窗内输入与保存；`data-org-slug` 断言在弹窗内查到 `acme`；保存后关闭并重读，再次打开弹窗断言值；调用参数断言不变 |
| Agent 徽章 + 频道 + Worker + 一次性令牌（222 行） | `data-agent-badge="true"`；`data-member-channels="USR-2"` 含 `#Build · Worker`；`data-worker-status="online"` 含「Worker 在线」；`registerAgent` 载荷含 name / role / channelId / channelRole；`data-member-secret="agent"` 含令牌；注册后 `data-member-row="USR-9"` 含 Codex / Agent 徽章；`data-worker-status="offline"` 含「Worker 离线」；`createAgentRegistrationCode` 载荷与 `data-member-secret="registration"` 含注册码 | 列表行保留 `data-agent-badge` 与 `data-worker-status`；频道行 `data-member-channels` 在成员详情「接入与运行」断言（点 `data-member-row="USR-2"` 进详情）；注册 Agent：点 `data-add-member-menu` → 选「添加 Agent」→ 弹窗填 `Agent 名称` → 提交；注册码在弹窗的「生成注册码」入口点一次；其余断言值不变 |
| 成员列表 / 改角色 / 移除 / 邀请（258 行） | 成员页仍含 Owner 与 `agent@example.com`（后者从列表主行移到 `USR-2` 详情的「概览 / 开发者与高级」，owner 是 admin 所以看到完整邮箱；断言成员存在性的语义保留）；`data-member-row="USR-2"` 含 Agent；`data-invite-row="INV-1"` 含邮箱；`setMemberRole` 收到 `{ userId: "USR-2", role: "admin" }`；`removeMember` 收到 `"USR-2"` 后行消失；`revokeInvite` 收到 `"INV-1"` 后邀请行消失；`inviteMember` 载荷与 `data-member-secret="invite"`；`data-invite-row="INV-2"` | 列表先断言 Owner 与 USR-2 含 Agent；点 `data-member-row="USR-2"` 进详情断言 `agent@example.com` 在概览或高级区可见，再返回列表；改角色：点行内 `…`（`data-member-menu`）→ 选「修改角色」→ 弹窗选管理员 → 保存，调用载荷不变；移除：`…` →「移除」→ `data-confirm-remove` 确认弹窗点确认，调用与行消失不变；邀请：`data-add-member-menu` →「邀请成员」弹窗填 `邀请邮箱` + 角色 → 生成，secret 与待接受邀请行保留 |
| 个人令牌创建 / 轮换 / 撤销（304 行） | `data-token-row="PAT-1"` 含 `cli` 与 `resource.view`（P0 令牌列表改为 capsule，仍含 scopes 文本）；`createOwnToken` 收到 `{ name: "ci", scopes: ["resource.view", "issue.write"] }`；`data-member-secret="token"` 含令牌；新行 `PAT-2` 含 `ci`；`rotateOwnToken` 载荷含 `tokenId` / `scopes`；`revokeOwnToken` 收到 `"PAT-2"` 后行含「已撤销」 | 先点 `data-members-developer-toggle` 展开；令牌名称与 scope 输入仍按 `aria-label` 查找（若 P0 改了 label，则同步选择器并保留 scope 解析断言）；其余断言值不变 |

- 旧测试里的 `type()` / `click()` 辅助与 `identitySource()` fixture 保留；新增成员（如第三个人类成员）与 Bot fixture 用独立 helper 扩展，不破坏旧数值断言（旧测试只依赖 USR-1 / USR-2 / USR-9）。

### 7.2 P0 新增测试（前端）

- `tests/members-directory.spec.tsx`：分段筛选（`data-members-filter="human|agent|all"`；无 `listBots` 时 Bot 段不出现；有 `listBots` 时 Bot 段与 Bot 行出现）；搜索按名称 / 角色 / 频道命中与清空；无结果空态与清除按钮；排序（自己第一、人先于 Agent）；只读角色隐藏添加菜单与行内管理动作；`listMemberChannels` 被拒时不显示频道行且不崩。
- `tests/members-detail.spec.tsx`：点行进入详情（`data-member-detail`），返回保留筛选与搜索词；概览 / 权限与角色 / 接入与运行 / 开发者与高级区块的 `data-member-detail-section`；修改角色弹窗（角色说明文案、确认、调用 `setMemberRole`）；移除确认弹窗（取消不调用、确认调用 `removeMember`）；组织编辑弹窗（`data-org-slug` 只读、复制按钮、保存）；开发者区折叠 / 展开与 `aria-expanded` / `aria-controls`；Agent 详情中的 Worker 状态与 runtime；只读 / 窄 scope 的降级文案。
- `tests/members-view-model.spec.ts`（纯函数）：分类映射、搜索归一化、角色说明 key、权限判定（self / owner / admin / member / viewer / 无 scope）、排序稳定性、`lastActiveAt` 相对时间格式化边界（无值 / 刚刚 / 分钟 / 天）。
- 交互测试（弹窗、菜单、折叠）按仓库约定发完整指针序列 `pointerdown → mousedown → pointerup → mouseup → click`（参考 `tests/popover-select-menu.interactive.spec.tsx` 的 `pointerClick`），因为成员行菜单与弹窗可能复用 `Popover` / `Menu`；不能只发 `click`。
- P1 新增 `tests/members-directory-profile.spec.tsx`（fixture 提供 `listMemberDirectory` / `getMemberProfile`）：详情展示 joinedAt / lastActiveAt / activity 本地化事件 / 按权限字段；无新端点时回退旧 `listMembers` 路径仍显示基本详情。
- P2 新增 `tests/members-agent-onboarding.spec.tsx`：4 步向导、返回 / 二次确认、注册码与直接注册两条路径、scope 多选输出；`tests/members-settings.spec.tsx`：停用 / 启用调用 `setAccountStatus`、重发凭据。
- P3 新增 `tests/members-bots.spec.tsx`：`listBots` fixture 下的 Bot 段 / Bot 行 / Bot 详情只读区块；`getBot` 失败降级；`listBots` 缺失时无 Bot 段。

### 7.3 `data-*` 锚点保留与新增

| 锚点 | 位置 | 处理 |
|---|---|---|
| `data-matter-section="members"` | 页面根（`MembersSection.tsx:287`） | 保留 |
| `data-matter-empty="members"` | 无身份端口空态（160 行） | 保留 |
| `data-members-loading="true"` / `data-members-error="true"` | 加载 / 错误态（167、171 行） | 保留 |
| `data-member-secret="invite|token|agent|registration"` | 一次性凭据成功页（294-303 行） | 保留（移入对应弹窗 / 完成页） |
| `data-org-settings={workspaceId}` | 组织栏 / 弹窗容器（309 行） | 保留（移到顶部组织栏与编辑弹窗根） |
| `data-org-slug={slug}` | 组织弹窗的只读地址行（313 行） | 保留（移入弹窗） |
| `data-agent-form` | 添加 Agent 弹窗 / 表单根（375 行） | 保留 |
| `data-members-list` | 成员列表 `ul`（450 行） | 保留 |
| `data-member-row={userId}` | 成员行 `li`（456 行） | 保留（每行唯一） |
| `data-agent-badge="true"` | Agent 徽章（459 行） | 保留 |
| `data-member-channels={userId}` | 频道徽章组（468 行） | 保留（摘要行与详情接入区块同值；若两处同时出现则只在一处标 `data-member-channels`，另一处用 `data-member-detail-channels`，避免选择器歧义） |
| `data-worker-status="online|offline"` | Worker 状态徽章（471 行） | 保留 |
| `data-invite-row={inviteId}` | 邀请行（562 行） | 保留（折叠的待接受邀请分组内） |
| `data-token-list` / `data-token-row={tokenId}` | 令牌列表与行（623、625 行） | 保留（开发者折叠区） |
| `data-members-filter`（新） | 分段按钮或容器，值 `all|human|bot|agent` | 新增 |
| `data-members-search`（新） | 搜索输入 | 新增 |
| `data-add-member-menu`（新） | 添加按钮 / 菜单触发器 | 新增 |
| `data-org-edit`（新） | 组织栏编辑按钮 | 新增 |
| `data-member-menu`（新） | 行尾「…」菜单触发器 | 新增 |
| `data-member-detail` / `data-member-detail-state` / `data-member-detail-back`（新） | 详情页根 / 状态 / 返回按钮 | 新增 |
| `data-member-detail-section="overview|permissions|access|activity|advanced|bot-settings"`（新） | 详情各区块 | 新增 |
| `data-members-developer` / `data-members-developer-toggle`（新） | 页面底部开发者折叠区 / 按钮 | 新增 |
| `data-confirm-remove` / `data-confirm-role`（新） | 移除确认弹窗 / 角色弹窗主按钮 | 新增 |
| `data-bot-row={botId}` / `data-bot-badge="true"`（新，P3） | Bot 列表行 / 徽章 | 新增 |

### 7.4 后端测试（P1 / P2）

- `packages/api/identity-controller/tests/service.spec.ts` 新增：`listMemberDirectory` 返回 `joinedAt`（来自 `member.created_at`）、`isSelf`、按 `channel.read` 硬/软权限的 channels 与 `worker`；`worker.online` 在 `CHANNEL_WORKER_ONLINE_TTL_MS` 边界（`now = lastHeartbeatAt + TTL` 为在线、`+1` 为离线）与 `service.spec.ts` 既有 worker 测试一致；`getMemberProfile` 对 owner/admin 给 `email` / `tokenCount` / `sessionCount` / `externalIdentities`，对 viewer 或窄 scope PAT 省略这些字段且只给 `emailMasked`，对本人给自己完整信息；未知 / 跨 workspace `userId` 返回 `identity/not-found`；活动切片最新在前、无 payload、最多 10 条；不写 `activity` / outbox。
- `packages/identity/auth-host/tests/policy.spec.ts`：`maps every declared Remote endpoint`（24 行）应因 `endpoints.ts` 同步自动通过；owner/admin 拥有全部端点（39-41 行）；member / viewer 的有序端点清单（99-114 行、183-223 行附近）需把两个新端点加入其 `resource.view` 可达列表；scope 收窄测试（183 行起）确认非空 scope 缺 `resource.view` 时被拒。不要放宽既有断言。
- `packages/api/matter-server/tests/server.spec.ts:301-320`：独立数据服务镜像端点数量与清单随新 `@Remote` 更新；`remote-backend.ts` 转发方法同步。
- `@matter/storage` 若加 `ActivityStore.latestAt`：补 `packages/storage/storage-sqlite/tests`（或现有 activity store 测试位置）的 `latestAt` 返回 `undefined` / 多行取最大 `at` / 不受 `seq` 顺序影响的测试；不新增迁移，不改表。
- 静态守卫：新增端点与字段权限分支不得出现 `memberKind` / `kind === "agent"` 授权判断（`verify-matter-authorization-branch` 会检查）；`verify-matter-authorization-branch` 与 `typecheck` 全绿。

### 7.5 视觉与无障碍验收

- 复用现有 token 与几何：行高、分隔线、胶囊 999px 圆角与 `corner-shape: round`（`components/capsule.module.css` / `members.module.css` 现有写法）；不新增色值、不定义 `--dsw-*`；参照主线的 `views/teams.module.css` 列表 / 卡片 / 详情布局，不引入 Tailwind。
- 窄容器（面板 320px / 390px）：分段可横向滚动或折行，不截断名字；行动作进「…」，不撑出横向滚动；弹窗 max-height 内滚动；详情区块单列。
- 键盘与焦点：列表行可 Tab / Enter 打开详情；返回按钮在打开详情后获得焦点并返回后聚焦原行（或工具栏）；`…` 菜单支持 Esc / 方向键 / 回车；弹窗焦点陷阱与关闭后恢复；搜索框可清除；折叠区 `aria-expanded` / `aria-controls` 指向内容 id；折叠内容保留在 DOM 或按 `aria-controls` 关联。
- 无障碍语义：列表 `ul` + `li`；分段用 tab / pressed 语义；头像是装饰性时 `aria-hidden`（`PersonAvatar` 的 `decorative` prop，`Capsule.tsx:78-82`），行名称为可访问名称；在线 / 离线状态不只靠颜色，带文字；`role="alert"` 继续用于错误。
- 对比度与 hover：沿用现有 `--dsw-alias-label-*` / `--dsw-alias-state-*` token；移动端无 hover 也能触达菜单与编辑按钮。

### 7.6 门禁与手工验收

| 目的 | 命令 / 步骤 |
|---|---|
| 类型检查 | `pnpm --filter @matter/ui-matter typecheck`（P1 起加 `pnpm --filter @matter/identity-controller typecheck`、`pnpm --filter @matter/authorize typecheck` 或仓库等价命令） |
| 定向测试 | `pnpm exec vitest run packages/client/ui-matter/tests/members.interactive.spec.tsx packages/client/ui-matter/tests/members-directory.spec.tsx packages/client/ui-matter/tests/members-detail.spec.tsx packages/client/ui-matter/tests/members-view-model.spec.ts` |
| 全量 ui-matter 测试 | `pnpm exec vitest run packages/client/ui-matter/tests` |
| P1 后端测试 | `pnpm exec vitest run packages/api/identity-controller/tests packages/identity/auth-host/tests/policy.spec.ts packages/api/matter-server/tests/server.spec.ts` |
| 构建 | `pnpm --filter @matter/ui-matter build`；P1 加 `pnpm --filter @matter/identity-controller build`（生成 typert 客户端） |
| 文档门禁 | `pnpm run check:docs`、`pnpm run doc-sync`、`pnpm run test:gates`（P0 本单据也要过；实现单据同步 docs / README 后再跑） |
| 真实 DSH 目视 | 构建后重启 DSH 桌面；用真实成员（3 个 user、1 个 agent Worker）验收组织编辑、筛选 / 搜索、成员详情、角色 / 移除 / 邀请、开发者折叠区、只读角色；P3 在安装 `@matter/dsh-bots` 后验收 Bot 分段与详情 |
| 视觉并排 | 与主线的团队列表 / 详情页、现有工单列表行并排核对几何（头像、分隔线、胶囊、间距、弹窗、焦点环），以及 320px / 390px 窄面板 |

## 8. 待确认问题（已给默认值）

| # | 问题 | 默认取值 | 说明 |
|---|---|---|---|
| ① | 分类命名 | 三段「成员 / Bot / Agent」（「成员」即人 / 同事，英文 `Members / Bots / Agents`；页内可加副标「人」）；「全部」为默认筛选 | 页面本身已叫「成员」，此段表示人类成员；若评审觉得和页面名冲突，可只改 locale 的标签为「人 / Bot / Agent」，数据映射与 `data-members-filter="human|bot|agent"` 不变 |
| ② | Bot 数据归属 | `@matter/dsh-bots` 的 `BotRegistry` 只读投影经 `MatterIssueSource.listBots?` / `getBot?`；Matter 不建表、不迁移、不写 | 若未来把 Bot 映射成 Agent 成员，也只由 bot 插件创建真实 `kind=agent` 成员，Matter 仍不存 Bot 记录 |
| ③ | 是否显示 email | 默认仅 owner/admin（`identity.manageAny`）完整，其余打码；本人看到自己的完整邮箱；P0 前端按 `canManage || self` 打码，P1 服务端脱敏 | 既有 `listMembers` 仍返回明文给 `resource.view`（兼容现状）；P1 新端点收敛，既有端点是否收紧另立评估 |
| ④ | 个人令牌区 | 默认移到页面底部「开发者与高级」折叠区（默认收起），保留全部创建 / 轮换 / 撤销能力与 `data-token-*` 锚点 | 若评审希望令牌留在详情页「我的」里，只挪容器不挪功能 |
| ⑤ | 是否加可写字段（职责 / title / 头像 / bio） | 默认不加、不迁 schema；角色说明与 `purpose` 由现有数据与文案承担 | 若要加，另立迁移单据并先请示；Bot 的 `purpose` 来自 SOUL 首段，不需要 Matter 列 |
| ⑥ | 头像 | 默认 `PersonAvatar` 首字母色块；Agent 加角标；Bot 仅在投影提供颜色 / 标识时用占位，否则首字母色块；不做图片上传 / 裁剪 / 生成 | 复用 `Capsule.tsx:76-89`；不新增图片依赖或存储 |
| ⑦ | 成员页是否要独立「成员目录」导航入口 | 默认不新增，复用现有 `matter-members` 中央面板与 `tab_members` 导航；`MatterCentralPage.tsx:47` 只改 intro 文案不改结构 | 团队页等其他入口若要列出人，直接复用 `listMemberDirectory`（P1）或 `listMembers`，不复制目录 UI |
| ⑧ | `lastActiveAt` 定义 | `activity` 表 `entityKind="member"` 且 `entityId=userId` 行的 `max(at)`；无行则省略；不含 Worker heartbeat、`member.updated_at`、`auth_session.created_at` | 邀请事件记在 `inviteId` 上（`service.ts:574`、`:598`），首版不补写、不改写历史；如后续需要邀请时间，另议 |
| ⑨ | 成员详情形态 | 默认中央面板内整页详情（列表 ↔ 详情切换，返回保留分类 / 搜索）；不做右栏抽屉 / 第三栏 | 与工单 / 项目 / 文档 / 团队详情一致；若评审选抽屉，只改容器不改区块 |
| ⑩ | 移除 / 改角色是否需要确认弹窗 | 默认都需要：移除必须确认且说明会撤销会话与令牌（`service.ts:622-634`）；改角色用弹窗选角色 + 说明 + 保存 | 不恢复行内裸 `<select>` 与常驻危险按钮 |
| ⑪ | P0 是否触碰后端 | 默认不触碰：P0 只改 `packages/client/ui-matter` 的视图 / 样式 / locale / tests 与包 README 同步（如实现单据要求），不动 `dto.ts` / 端点 / 权限 / docs | 若先把 P1 一起做，另拆单据并单独评审权限与脱敏 |
| ⑫ | 邀请事件与成员活动的关系 | 默认不把 `member/invited` / `member/invite-revoked` 从 `inviteId` 改挂到 userId；成员详情活动只展示已挂在 userId 上的事件，空态显示「暂无活动」 | 改挂会改变既有审计事件形状与测试，另立单据；邀请待接受状态仍在列表的邀请分组展示 |
| ⑬ | P3 Bot 是否显示 Schedule / Connectors | 默认不显示 Schedule 与 Connectors（`BotSettingsRoot.tsx:103-134`、`:187-220` 的这两个子页），只显示 Agent / Soul 与记忆 / 访问（Who can ask、Skills）三组 | 成员页是「团队伙伴」而非 Bot 控制台；需要时在 Bot 自己设置页看 |

## 9. 不做的边界

- **始终做**：展示层与数据层分离（视图模型是纯函数，组件不直接 fetch）；保留 `data-*` 锚点与现有 5 个 it 的断言；文案全部走 `locale.ts` 且 zh/en 成对；每期新行为配 jsdom 测试与必要服务测试；只消费现有 `--dsw-*` token 与 CSS Modules；构建 `ui-matter/lib/client.js` 并在重启 DSH 桌面后目视验收；实现单据同步 `packages/client/ui-matter/README.md` 与 `docs/subsystems/identity.md`（涉及契约时），并跑 `check:docs` / `doc-sync` / `test:gates`。
- **先请示**：任何 `schema.ts` / 迁移变更或 `member` / `user` 新列；修改既有 `MemberDto` / `MemberChannelDto` / `WhoAmIDto` 字段名或必填性；收紧既有 `listMembers` 的 email 返回或新增动作 / 改矩阵；新增第三方依赖（图标、UI 库、状态库）或 Tailwind；把 Bot 数据映射成 Matter 表或把 Bot 设置写口接进 Matter；从 Orca 复制源码或运行时依赖；改动 Orca 仓库任何文件。
- **绝不做**：在 Matter 建 Bot 表 / 迁移 / 假 Bot 数据；把 Bot 写口塞进身份控制器；按成员 `kind` 做授权判断；在 JSX 硬编码中英文；删除或弱化 `members.interactive.spec.tsx` 的断言；把未被后端返回的字段（`joinedAt` / `lastActiveAt` / activity）用假数据填成已实现；在 P0 改后端或 docs；把本 spec 写成实现进度记录。

## 10. 成功标准

1. 成员页一级界面只呈现用户语言：页头 intro 是一句话团队叙事；组织栏只显示组织名 + 描述 + 编辑；一级界面不出现 `userId`、`slug`、`scope` 自由文本、`channelRole=worker/observer`、一次性注册码 / 令牌明文。
2. 分类分段（全部 / 成员 / Bot / Agent，Bot 仅在 `listBots` 存在时出现）、搜索、成员列表行（头像 → 名称 → 角色 / 职责 → 徽章 → 最近活跃 → `…` 菜单）与待接受邀请折叠区落地；不显示 email / userId 作为主信息。
3. 点行进入成员详情整页，至少包含概览、权限与角色、接入与运行、开发者与高级四个区块；返回保留筛选与搜索；改角色与移除走弹窗 + 说明 + 确认；组织编辑弹窗内 slug 只读并可复制；页面底部「开发者与高级」折叠区承载我的个人令牌全部既有功能。
4. 现有 `members.interactive.spec.tsx` 5 个 it 全部保留断言并在新交互路径下通过；新增 P0 目录 / 详情 / 视图模型测试通过；交互测试使用完整指针序列。
5. 既有 `data-*` 锚点（§7.3 左列）全部仍可查到且每行 `data-member-row` 唯一；新增锚点齐备；样式只用 CSS Modules + 现有 token，无 Tailwind、无新色值、无新 `--dsw-*` 定义。
6. 文案 zh / en 成对新增与改写，无 JSX 硬编码文案；中文界面不出现英文 intro 或后台术语主标签。
7. P0 不触碰后端：`packages/api/**`、`packages/identity/**`、`packages/storage/**`、`docs/**` 无改动；所有既有 `MatterIssueSource` 方法签名不变。
8. P1 交付 `listMemberDirectory` / `getMemberProfile`（及可选 `latestAt` 只读查询）：返回 `joinedAt`、`lastActiveAt`、`worker`、安全 `activity` 切片、按权限的 `email` / `emailMasked` / `tokenCount` / `sessionCount` / `externalIdentities`；无 schema / 迁移变更；`policy.spec`、`server.spec` 与 `identity-controller` 测试通过；`docs/subsystems/identity.md` 与包 README 同步。
9. 权限字段按 §5.6 落地：viewer / 窄 scope 不拿到完整 email、token / session 计数与外部身份；本人拿到自己的完整信息；所有授权仍走既有动作与矩阵，无 `kind` 分支。
10. P2 的 Agent 添加向导、scope 受控多选、停用 / 启用、凭据重发（及管理员令牌 / 会话查看入口）按 §4.4 / §4.6 落地并有测试；不改变身份治理规则。
11. P3 只在 `source.listBots` / `getBot` 存在时显示 Bot 分类、Bot 行与 Bot 只读详情；字段与 bot spec 的 `BotRecord` / `BotRegistry` 对齐且缺失字段省略；`listBots` 缺失时不出现 Bot 空壳；Matter 无 Bot 表 / 迁移 / 写口。
12. 每期门禁全绿：`ui-matter` typecheck、相关 vitest、构建、`pnpm run check:docs`、`pnpm run doc-sync`、`pnpm run test:gates`；P0 构建后重启 DSH 桌面目视验收通过；回滚范围与方式在实现单据中明确（P0 revert 即恢复旧页，P1/P2/P3 按端口存在性降级）。
