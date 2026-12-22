# Agent Note: 身份、权限与用户体系（成员、组织、团队）与 agent-channel 统一规划

Status: proposed

## Problem

Matter 的 P4 身份与权限已经落地了内核与大部分传输接线：四个工作区角色（`owner` / `admin` / `member` / `viewer`）、十五个授权动作、`@matter/authorize` 的矩阵 / 判定 / 列表谓词 / 成员缓存接缝、端点→动作映射、账号与成员七张表、邀请 / 会话 / 个人令牌、DSH 本机 Remote 与独立数据服务的 PAT 鉴权、SSE 与 MCP 的按请求判定，以及真实 profile 上的权限矩阵验证。但当时的设计假设了“单工作区 + 浏览器经本机 DSH + 业务 API 走 Matter Remote”，而实际架构已经前后端分离、后端常驻 mini，并且多出了 OpenCode 插件 RPC、独立服务的 HTTP/SSE/MCP、以及一个已经在运行的 **agent-channel** 部署（构建包与独立数据库，布局版本 24）。规划必须把这些通道和 agent-channel 已经落地的权限结构纳入同一个模型。

现状的缺口分两类。身份与权限自身：没有在线成员 / 角色 / 邀请 / 会话 / 个人令牌管理接口与页面（`@matter/ui-matter` 的成员 tab 仍是占位）；PAT 的 scope 存了但除 agent-channel 外没有参与判定；逐资源授权表未建，`document.viewPrivate` 的 `granted` 恒为 `false`；项目成员名册只是受众；登录路由只在 DSH 本机 webserver 上；没有组织 / 团队层级，运行时固定单个 `workspaceId`。通道与真源：当前 mini 上同时运行独立数据服务（`matter-server`，主仓 schema 版本 13；布局版本 13）与 agent-channel host（布局版本 24），各持一份 `matter.sqlite`，它们的身份与权限实现已经分叉。

agent-channel 不是单纯“多了一条消息通道”，它已经落成一个新业务域，并把三层权限跑了起来：工作区角色（矩阵新增 `channel.read` / `channel.post` / `channel.manage`）、个人令牌 scope（`channel.read` / `channel.post` / `channel.manage` / `channel.work`，空 scope 仍等于角色全权）、通道参与者角色（`agent_channel_participant.role`：`owner` / `worker` / `observer`，observer 只读、owner 才能管理参与者）。它还新增了浏览器会话与 OIDC（`/matter/auth/*`、`oidc.ts`、`external_identity` 的 link / unlink 与“无密码账户不能解绑唯一登录方式”保护）、HTTPS/TLS + Tailscale 域名 + CORS 白名单（含 `dsh-app://app`）、worker 控制面（`POST /api/v1/agent-worker`）、通道读模型与 SSE（`GET /api/v1/agent-channels`、`/events`，按参与者过滤）、`/channels` 面板与 MCP `matter_channel` 工具，以及 agent 成员用受 scope 收窄的 worker PAT 通过轮换脚本接任务。

它直接验证了“有效权限 = 工作区角色 ∩ 令牌 scope ∩ 资源作用域”的方向，同时也暴露了三个必须先修的问题。第一，权限判定散在 host 路由、MCP handler、事件流、worker 端点与通道域服务里，没有统一入口；`channel.work` 是 scope 而不是矩阵动作，scope 词表与动作词表仍是两套。第二，agent 成员与 worker 令牌的生命周期靠外部轮换脚本与离线 `admin` 命令，没有在线成员 / 令牌治理。第三，agent-channel 的迁移、包与认证改动没有合回主仓，两个后端 / 两个数据库并存，主仓上的成员或团队改动不会生效到 mini 的 agent-channel 服务，撤权、审计与单一事实来源都会被分裂。

本笔记拥有身份、权限与用户体系（成员、组织、团队）的目标模型、agent-channel 权限与身份接入的统一口径与分阶段计划。agent-channel 自身的业务语义（消息、派单租约细节、预算与 webhook 策略）归它的实现与后续说明，不在这里重复；Project v2 的边界（项目不拥有 Team / 项目级角色）仍归[项目域规划](2026-12-19-matter-project-delivery-plan.md)，本笔记引入的团队是组织内的独立权限与资源边界，不改 Project 的数据与工作流。

## Decision

### D0 · 范围与现状基线

已实现并继续作为下限：P4a 授权内核、P4b 身份表与身份域、P4c 工作区角色 principal 与三种入口的策略、P4d1 文档私有可见性过滤与事件流重判、P4d2 真实 profile 权限矩阵、P4d3 Cookie 登录后端，以及[独立数据服务](../../implemented/architecture/2026-12-20-matter-standalone-data-service.md)的 PAT 鉴权与远程适配。对应现状见 [identity.md](../../../../docs/subsystems/identity.md)、[standalone-server.md](../../../../docs/subsystems/standalone-server.md) 与 [部署指南](../../../../docs/cookbook/deploy-matter-server.md)。旧的身份决策见[身份与权限（P4）](2026-12-12-identity-permissions.md)；本笔记不删除旧矩阵，只在其上扩展并修订被新架构推翻的假设。

已存在但不属于主仓源码的 agent-channel 实施事实，作为本次收编对象记录：`agent_channel`、`agent_channel_participant`、`agent_channel_message`、`agent_channel_handoff`、`agent_channel_approval`、`agent_channel_cursor`、`agent_channel_usage`、`agent_channel_webhook`、`agent_channel_webhook_delivery`、`agent_channel_webhook_dispatcher_lease`、`agent_channel_webhook_alert` 共十一张表；`GET /api/v1/agent-channels` / 详情 / `/messages` / `/events`、`POST /api/v1/agent-worker`、`POST /mcp`（含 `matter_channel`）、`GET /channels` 面板与 `/matter/auth/*`（含 OIDC）；worker 由 DSH / OpenCode 运行时与成员 PAT（scope `channel.work`）驱动。这些事实来自当前运行产物与数据库，不是主仓仓库布局的权威。

### D1 · 统一授权模型

**有效权限 = 工作区角色 ∩ 令牌 scope ∩ 资源成员角色。** `@matter/authorize` 成为唯一的组合判定入口，新增一个统一判定函数（暂记 `decideRequest({ role, scopes, action, resourceRole? })`）：先按角色 × 动作矩阵判上限，再用非空 scope 收窄动作集合，最后按资源成员角色判该资源实例内是否允许；资源成员角色只传入授权，不接受成员种类。空 scope 保持现有语义等于角色全权（兼容旧令牌与 `admin bootstrap` 生成的令牌）；Cookie / OIDC 浏览器会话视为角色全权。

`@matter/vocab` 的 `AUTHORIZATION_ACTIONS` 增加 `channel.read` / `channel.post` / `channel.manage` 与身份管理动作 `member.setRole` / `member.setStatus` / `identity.manageOwn` / `identity.manageAny`（共二十二个），矩阵按 agent-channel 与身份管理口径录入：`channel.read` 四角色 `allow`，`channel.post` / `channel.manage` 对 `viewer` 为 `deny`，其余 `allow`；成员管理动作与 `identity.manageAny` / `token.manageAny` 只允许 owner / admin，self 动作允许全部角色。令牌 scope 词表与动作词表统一：普通业务 scope 就是授权动作；`channel.work` 单独登记为 **worker 控制面能力 scope**，只授予 worker 令牌并只允许调用 `/api/v1/agent-worker` 这组控制面操作，它不进入普通业务动作矩阵，也不能当 `channel.read` 使用。矩阵抄本测试、端点穷尽性测试与工具权限表同步扩展，授权路径仍禁止出现 `memberKind` 分支。

**资源成员角色先抽象再复用。** 通道的 `owner` / `worker` / `observer` 是第一个已落地的资源成员角色实例；后续团队、项目授权、私有资源授权使用同一套“资源类型 → 角色词表 → 成员关系表 → 判定函数”的形状，只是各资源类型的角色词表不同（通道：`owner` / `worker` / `observer`；团队：`lead` / `member`）。不把 `agent_channel_participant` 误当团队表，也不为团队再造第二套成员判定。

### D2 · 用户、组织与团队模型

账号（`user`）是全局身份，人（`human`）与 Agent（`agent`）共用一张表与同一套成员规则，成员种类只用于显示与审计。现有 `workspace` 明确定义为**组织**：不新造 `organization` 表，不重命名物理表或 `workspace_id` 列；组织仍是最外层权限与数据边界，组织设置复用 `workspace.settings_json`。

新增**团队（team）**作为组织内的资源归属与可见性收窄边界：`team(id, workspace_id, name, slug, visibility, ...)`、`team_member(team_id, member_id, role ∈ lead | member, ...)`；团队可见性首期为 `workspace`（组织内可见，默认）与 `private`（仅团队成员与组织 owner / admin）。组织角色仍是上限：团队关系只能收窄可见范围，不能放大权限；团队 `lead` 只能管理自己团队的成员与团队设置，不能更改组织角色。资源归属：`project.team_id`、`issue.team_id`、`document.team_id` 可空（工单 / 文档可继承项目团队）；`agent_channel.team_id` 作为可选后续增量，首期通道直属组织。项目成员名册保持“受众名单、通知对象、UI 头像”，不是授权边界；项目级角色与逐项目 ACL 不在本期引入。

所有列表、详情、事件、搜索与引用解析在服务端按“组织角色 + 团队 / 通道可见性 + 资源成员角色”过滤：单条无权读取返回统一的不可见结果而不泄露存在；事件流（独立服务 SSE、DSH 远程流、OC 插件事件桥、MCP `matter_watch`、`/api/v1/agent-channels/events`）只投递过滤后的事件；`matter_fts` 检索结果同样先过滤。

**部署单元**：首期保持“一台服务实例 = 一个组织”，`--workspace` 仍是实例级默认；团队在组织内。多组织（多 workspace 路由、账号跨组织切换、请求按路径或请求头解析组织）后置为独立切片，不在客户端配置与现有单值 `workspaceId` 上先做半套。

### D3 · 通道与身份入口统一

所有入口只解析成同一个 principal（`memberId` + `workspaceId` + `role` + `scopes` + 可选 `tokenId`），再交给 D1 的统一判定；入口自身不重新实现权限规则。入口包括：独立服务 / agent-channel host 的 HTTP API 与读模型、SSE / 事件流、MCP（`/mcp` 的全部工具）、worker 控制面、DSH 远程控制器转发、OpenCode 插件服务端 RPC 与转发、以及浏览器面板的 Cookie / OIDC 会话。

认证按客户端性质分两类并允许在同一服务共存：Agent / worker / CLI / MCP / 自动化用 **PAT**（每个成员、每个用途单独签发，不共享 owner 令牌）；浏览器与 DSH 应用内面板用 **Cookie 会话**，口令登录与 **OIDC** 可选叠加（`external_identity` 绑定 / 解绑、无密码账户不能解绑唯一登录方式、OIDC 交易 Cookie 与 post-login 白名单）。每次请求现验令牌或会话、现读角色与 scope；撤销、改角色、移除成员、禁用账号、解绑或撤销令牌在下一次请求与下一条事件立即生效。浏览器发起的写请求必须带 CSRF 双提交；跨域只用显式白名单（含 `dsh-app://app` 与部署域名）；服务在 mini 上以 HTTPS 暴露的部署事实进入安全口径（TLS / Tailscale / 自签 CA 由部署方负责），此前“仅可信局域网明文 HTTP、无浏览器登录”的假设作废。

### D4 · agent-channel 收编与单一真源

先把 agent-channel 的改动合回主仓，再在主仓上做身份与团队扩展：`packages/agent/agent-channel` 与服务端维护 / webhook 模块、worker 运行时包（DSH ACP 与 OpenCode worker）、`auth-host` 的 `oidc.ts` 与路由扩展、`@matter/identity` 的外部身份 link / unlink、`@matter/authorize` 的通道动作、MCP 通道工具与 `/channels` 面板、以及布局版本 14–24 的迁移。迁移只追加、不改已发布条目；主仓 `MATTER_SCHEMA_VERSION` 升到 agent-channel 最新版本，现有 v13 与 v24 两个数据库都必须能按同一迁移链升到同一版本并保留备份。

服务边界收敛为一个 mini 实例只运行一个 Matter 服务进程、只打开一个 `matter.sqlite`：agent-channel 作为该服务的域与路由合并进去（保留 `/api/v1/agent-channels*`、`/api/v1/agent-worker`、`/channels`、`/mcp` 与现有业务命名空间）；不再保留第二份身份表、第二份端点映射或第二套 scope 判断。若过渡期必须双进程，二者必须共享同一数据库与同一套 `@matter/authorize` / 身份代码，不能各开一份库；单写者与 `.server-lock` 门禁仍适用。验收门禁覆盖：迁移链连续性（从 v1 到最新）、端点与工具穷尽性（含 agent-channel 读模型、worker 控制面与 `matter_channel`）、矩阵抄本、授权分支门禁（无成员种类分支）、独立服务隔离门禁。

### D5 · 实施顺序

| 阶段 | 内容 | 出口判据 |
|---|---|---|
| **U0 收编与真源对齐** | 合并 agent-channel 包 / worker / OIDC / 外部身份 / v14–v24 迁移 / 通道动作与 scope / MCP 工具；决定并落实单服务单库（或过渡双进程共享同库同判定）；把当前部署产物与主仓对齐 | 主仓从空库迁移到最新版本成功；现有 v13 / v24 库升级演练通过；条带化的端点 / 工具 / 权限映射穷尽性测试全绿；mini 只剩一个写者打开业务库 |
| **U1 统一判定内核** | 在 `@matter/authorize` 落 `decideRequest` 与 scope 词表；加入通道动作与 `channel.work` 能力 scope；替换 host 路由零散 scope 判断、MCP handler、事件流、worker 端点与 `matter-server` 各入口；资源成员角色判定接入同一入口 | 四工作区角色 × 空 / 收窄 scope × 通道三种角色 × HTTP / SSE / MCP / worker / 插件转发结果一致；空 scope 兼容；越权与撤权负例可判红 |
| **U2 成员、令牌与登录治理** | 在线身份管理端点（成员列表、邀请创建 / 列表 / 撤销、改角色、移除、会话列表 / 撤销、PAT 列表 / 签发 / 撤销 / scope、worker 令牌轮换 / 到期、账号禁用、OIDC 绑定 / 解绑）；管理规则：最后 owner 保护、不能改自己角色或移除自己、admin 不操作 owner、仅 owner 授予 owner、移除与禁用同时撤销会话与全部令牌；成员变更写 `activity`；DSH 成员页先行、OC 后置；离线 `admin` 仅保留 bootstrap 与停服应急 | 页面可完成邀请 → 登录 / 令牌配置 → 改角色 → 移除；移除、改角色、撤销令牌与解绑后下一条请求与事件在所有通道立即失效；worker 令牌轮换后旧令牌失效；OIDC / 最后 owner / 自操作 / CSRF 负例全绿 |
| **U3 资源成员抽象与团队** | 抽出通用资源成员关系与判定（通道参与者为第一个实例）；新增 `team` / `team_member` 与资源 `team_id`；团队 `lead` / `member` 角色、可见性 `workspace` / `private`；组织角色上限 + 团队收窄；项目、工单、文档、通道（后续）继承或直接归属；各读面与事件流 / 搜索 / 引用过滤 | 两个团队互相不可见对方的私有团队资源；团队 lead 可管理自己团队与团队内成员，不能改组织角色或管理其他团队；org owner / admin 可见全部；项目名册仍不影响授权 |
| **U4 组织与部署单元** | 把 `workspace` 作为组织的界面口径与设置面；固定一台服务实例一个组织；多组织路由 / 跨组织切换后置为独立切片；客户端配置保持一个地址 + 一个令牌 | 组织设置与名称可改；同一实例所有资源（含 agent-channel）只属于一个组织；不出现第二套租户模型 |
| **U5 私有资源与通道安全** | 落逐资源授权表，使 `document.viewPrivate` 的 `granted` 真正可判并可扩展到通道 / 团队资源；审批、租约、webhook 订阅与 secret、投递重放、告警的操作权限与审计；读模型对 secret 脱敏；引用、搜索、事件统一过滤 | 被授权成员可见私有文档 / 资源，撤销授权立即不可见；未授权调详情报错不泄露存在；webhook secret 不出现在非授权读模型；审批 / 重放 / 告警越权负例全绿 |
| **U6 加固与全通道验收** | 登录 / 邀请限流与密码策略、密码重置或管理员重置、PAT 最小权限与轮换提示、令牌明文不落日志 / 配置的门禁、单写者锁复核、两机真实验收（Air ↔ mini）覆盖 DSH 远程、OC 插件 RPC、HTTP、MCP、SSE、worker 控制面、浏览器面板 / OIDC；更新 `docs/subsystems/identity.md`、`standalone-server.md`、`mcp.md`、`realtime.md`、部署 cookbook 与包 README | 各通道权限矩阵脚本通过；令牌与密钥不出现于日志 / 仓库；文档只写已合并的真实状态；现有待确认问题在下表有结论 |

### D6 · 待确认问题（默认值）

| 问题 | 默认取值 |
|---|---|
| 组织与 workspace 的关系 | 现有 workspace 即组织，不新建表、不改列名 |
| 团队可见性首期 | 支持 `workspace`（默认）/ `private` 两档 |
| 谁能建 / 归档团队 | owner / admin；团队 lead 只管理自己团队 |
| 通道与团队的关系 | 首期通道直属组织，`agent_channel.team_id` 后置 |
| 浏览器登录 | Cookie 会话 + OIDC 共存；Agent / worker / MCP 用 PAT，不共享 owner 令牌 |
| worker 令牌签发 / 轮换 | 通过在线令牌管理（成员或管理员按其 scope 以 `channel.work` 签发 / 轮换 / 撤销），离线脚本退场或降级为应急 |
| `channel.work` 的定位 | 只作为 worker 控制面能力 scope，不是普通授权动作 |
| 多组织 | 后置；一台服务实例只服务一个组织 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 把 agent-channel 的通道角色、scope 检查继续留它在 host 与域服务里，身份 / 团队另建一套 | 同一套规则散在三四个入口，新增团队或私有资源会复制判定；撤权、scope 收窄与资源角色组合会出现漏判。 |
| 把现有 workspace 改名为 organization 并新增表与全部 `workspace_id` 列迁移 | 二十余张业务表与真实数据库都要改，收益只是名字；现有 workspace 已经承担最外层权限与数据边界，保留物理名称、统一语义即可。 |
| 引入项目级角色 / 项目 ACL 替代团队 | 项目成员名册已经是受众；项目级角色会让权限模型在组织角色之外再加一套；首期用团队边界 + 资源成员角色，项目级授权延后。 |
| 立即做多租户 / 多工作区路由 | 当前运行与部署都是一实例一组织；多租户会把权限、备份、运维与客户端配置同时翻倍，等团队与 scope 稳定后再立切片。 |
| 维持“只有 PAT、没有浏览器登录、仅局域网明文 HTTP”的旧假设 | agent-channel 已有 HTTPS / Tailscale、Cookie + CSRF、OIDC 登录与绑定；拒绝这些等于要求删除已落地能力，安全问题也并未减少。 |
| 继续用外部脚本轮换 worker PAT、用离线 `admin` 管成员 | 服务常驻 mini 后离线管理写被锁拒绝，轮换脚本持有成员令牌与密钥却不在成员治理内；审计与撤权都不可靠。 |
| 双进程、双数据库长期并存 | 两套身份 / 权限实现已开始分叉，主仓的成员与角色改动不会作用于运行中的 agent-channel；单写者原则也会被破坏。 |

## Consequences

正向：agent-channel 已落地的三层权限（工作区角色、令牌 scope、资源成员角色）被收编成一套共享判定，团队、通道与后续私有资源不再各造一套；Agent 与 Human 继续同表同权，同时能以最小 scope 令牌执行 worker 任务；在线成员、令牌与登录治理替代离线脚本；单服务单库消除主仓与 mini 部署的事实分裂；权限验收覆盖真实多通道（HTTP、SSE、MCP、worker、DSH 远程、OC 插件与浏览器/OIDC）。

代价与风险：合并 agent-channel 涉及迁移 v14–v24、认证扩展与 worker 运行时，回归面大，必须先做 U0 再做身份与团队；OIDC / Cookie / CSRF / CORS / TLS 让认证面变宽，需要限流、唯一登录方式保护与审计；团队加入后，项目 / 工单 / 文档 / 通道 / 搜索 / 引用 / 事件流每一处都要过同一可见性谓词，遗漏一处就是泄漏；单实例单组织是当前简化，未来多组织要另做服务端路由与令牌归属解析；成员与令牌管理 UI 在 DSH 与 OpenCode 两套客户端中都要对齐，OC 一期只保留工单与后置入口。

### 实施进度与阻塞

已落地：U0 收编与真源对齐（`origin/wt/agent-channel-docs` 合入主仓；Agent Channel 领域、Worker、auth-host、MCP/HTTP 与 v14–v26 迁移进入主仓；迁移收敛到 `MATTER_SCHEMA_VERSION=30`：v27 团队/授权/project v3/saved_view、v28 `agent_channel_worker`、v29 `agent_registration_code`、v30 `session_link`，启动时 `reconcileSchema` 兼容主线旧库与通道 v24 库；单一 `matter-server` 同进程同库挂载 `matterChannels/*`、MCP、`/matter/auth/*`、`/api/v1/agent-channels*`、`/api/v1/agent-worker`、`/api/v1/agent-register`、`/channels` 与业务 API；统一 `decideRequest`）、U1 统一判定内核（`decideRequest` / scope 词表 / `channel.work` 能力 scope / 动作矩阵与端点映射）、U2 在线身份治理（`matterIdentity/*` 含组织资料、成员、邀请、角色、账号启停、个人令牌 / 会话、密码修改 / 重置、资源授权、外部身份绑定；Agent 入职 `registerAgent`、最小 scope PAT、频道参与者校验、一次性注册码 `createAgentRegistrationCode` 与匿名兑换 `redeemAgentRegistrationCode`；DSH 中央面板成员页、OC 插件成员面板；auth-host 登录 / 邀请限流、密码路由与策略）、U3 团队域与资源 `teamId`（存储 / 控制器 / 查看见面 / 引用 / 事件流 / MCP / 客户端过滤）、U4 组织口径与设置（`workspace` 即组织，`getWorkspace` / `updateWorkspace`，一实例一组织）、U5 文档私有授权（`resource_grant`，`document.viewPrivate` 的 `granted` 接入文档列表 / 树 / 详情 / 编辑器 / 引用 / SSE / Remote 流 / MCP 与撤销即时失效）与 Agent Channel 的审批 / 租约 / webhook 订阅、secret 脱敏、重放与告警权限，P1 Worker presence（`registerWorker` / `heartbeatWorker`，60 秒在线阈值，频道详情与 UI 展示 Worker 在线状态与 Assignee Worker 选择器）、P2 Worker 上报 `sessionId/provider/workerId` 写入 `session_link`、`matterIssues/getSessions` 与详情会话块、注册码创建/匿名兑换与 Worker helper、U6 加固（8–256 字符密码策略、`setPassword` 撤销会话与令牌、管理员与自助改密、令牌最小权限 / 轮换提示、`verify-matter-credential-storage` 明文日志门禁、单写者测试、两机验收探针 `scripts/verify-matter-two-machine.ts` 与部署 cookbook 加固节）。

阻塞与未完成：两机（Air ↔ mini）真实环境验收与浏览器 OIDC 生产 IdP 路径尚未在真实设备执行（需部署方提供凭据）；外部 IdP 账号与凭据配置不在仓库。旧独立 `scripts/agent-channel/host.ts` 与独立 v24 数据库作为历史运行器保留，部署统一以 `matter-server` 单进程单库为准。

验证要求：U0 的迁移连续性与单写者检查可复现；U1 的矩阵 / scope / 资源角色组合在各入口一致且越权负例可判红；U2 的撤权、改角色、移除、禁用、令牌撤销与 OIDC 解绑即时生效于下一条请求和下一条事件；U3 的团队私有资源与事件流隔离负例、团队 lead 边界负例可复现；U5 的私有文档授权与撤销、webhook secret 脱敏与审批 / 重放越权负例可复现；U6 在真实两机（Air ↔ mini）上覆盖所有通道与浏览器 / OIDC 路径，且令牌与 secret 不进入日志、配置或仓库。
