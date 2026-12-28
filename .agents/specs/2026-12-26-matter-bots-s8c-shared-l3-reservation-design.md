# Matter Bots S8c：共享 L3 预留设计（Spec · 仅设计）

> 状态：待老板/协调者拍板（2026-12-26）。本文只交付设计文档与接口草约，**不改运行时代码、不创建表结构迁移、不改部署配置与真实 `~/.dsh` profile**；后续实现按 §10 另立单据，实现前先回填主规格 §16.19/§16.14/§16.6 再动代码。
> 依据：主规格 [Matter Bots 规格](2026-12-24-dsh-orchestration-bot-plugin-design.md)（§16.19 跨设备 Bot 与执行主机、§16.20 工作树 host-qualified 身份、§16.6 存储域、§16.14 错误与幂等、§16.15 保留与迁移、§16.17 非目标、§16.18 UI、§18.2 S8c 行）；现状见 [dsh-bots README](../../plugins/dsh-bots/README.md) 与 [S8b 审查报告](../../plugins/dsh-bots/audit-2026-12-26-s8b-report.md)；相关契约见 [identity.md](../../docs/subsystems/identity.md)、[agent-channel.md](../../docs/subsystems/agent-channel.md)、[orca-interop.md](../../docs/subsystems/orca-interop.md)。

## 1. 结论先行

1. **S8c「共享 L3 预留」要解决什么**：让 Bot 不再只是 owner 一个人在本机（或 owner 配对设备）上的私有编排体——未来其他账号/受邀人（非 owner）可以经授权访问 owner 的某个 Bot、它的 Activity/WorkerRun 视图，或者在未来多个 DSH 主机之间共享同一个 Bot 的编排状态与执行入口。它同时要求把「同一 Bot/Worktree 在不同执行主机上不混淆」的 S8b host-qualified 身份延伸到共享对象（分享记录、被授权人会话、共享审计）。
2. **与 L1 / S8b L2 的关系**：L1（同 Host 多设备）共享的是**同一个 owner 身份**，所以单写源不变、不需要共享表；S8b L2 解决**执行主机**（Bot/Worker 的 `hostId=ssh:<alias>`，状态仍留 origin Host）；L3 解决**非 owner 共享与跨主机共享编排层**，在 L1/L2 之上增加授权、资源级鉴权、跨主机一致性边界与离线暂存预留。三层不互相替代：L1 owner 永远放行；L2 只换执行位置不换权威；L3 才引入非 owner principal 与共享记录。
3. **为什么现在只预留不实现**：DSH 0.4.0-alpha.1 没有账号共享、Relay 或云端离线暂存设施，也没有通用的非 owner 账号/邀请身份签发链路（当前非 owner principal 只有实验性的 `dsh-experimental-liveshare` 的 `share-viewer`，以及 Matter 侧 auth-host 注册的 `matter-member`）；`dsh-api-remote-access` 的 policy `bindings()` 要求同步读取而共享表在持久化 domain 中；跨主机同步与离线冲突规则没有真实需求与基础设施。v1 明确把 L3 移出验收（§16.17、§18.4），所以本期只钉住表结构、资源与策略草约、错误/幂等语义、最小预留点与转实现触发条件，避免现在把运行时代码或迁移写成不可退的承诺。
4. **本期实际交付**：只新增本设计文档，并在 [`plugins/dsh-bots/README.md`](../../plugins/dsh-bots/README.md) 顶部预算外增补一个链接；不改 `src/**`、`test/**`、迁移、`cordis.patch.yml`、其它插件、根配置或主 worktree。
5. **关键草约一句话**：Bot 是共享根（Activity、WorkerRun、Worktree 的可见性经 Bot 归属与 `hostId` 派生，不新增权限列）；共享记录 `bot_shares` 扩列为 host-qualified；资源种类声明 `TypertResourceMap.bot`，Remote 读方法加 `{ resources: { bot: … } }`，列表方法用 `ctx.remoteAccess.allows({ kind: 'bot', id })` 逐项过滤；角色先定 `read` / `chat` 两档；所有 owner-only 写方法与执行面（worker/automation/group 管理）不向共享开放；单写源永远是 origin Host；无 Relay/离线暂存时拒绝而不静默本地暂存或回落 local。

## 2. 背景、目标与非目标

### 2.1 要解决的问题

- 多人使用同一个 DSH Host 时，owner 希望把某个 Bot 以只读或可对话方式分享给另一个账号/受邀人，而不是让对方共用 owner 的本地登录或复制一份 Bot 数据。
- Bot 固定在执行主机（`ssh:<alias>`）时，Activity、WorkerRun、Worktree 记录仍属 origin Host，共享访问者必须看到与执行主机一致且不混淆的视图；同一个 `botId` / `worktreeId` 在不同主机上视为不同实体（S8b 已建立 `botHostKey` / `worktreeIdentityKey`）。
- 未来若同一 Bot 需要在多台主机/设备组成的「共享编排层」里被访问，必须预先明确：谁是权威写源、谁能执行、哪些数据可以只读镜像、哪些命令/事件可以离线暂存、冲突如何裁决。核心结论是**状态留 origin、执行按 Bot 的 `hostId` 路由、共享主机只做传输/投影/暂存，不做第二个写源**。
- 共享能力的权限模型比 owner-only 复杂得多：新增非 owner principal、资源级策略、撤销传播、审计 actor、隐私字段暴露、邀请一次性兑换。先把这些边界写清楚，再决定何时实现，避免在运行时里留下半成品权限旁路。

### 2.2 本期交付范围

| 项 | 本期做 | 本期不做 |
|---|---|---|
| 设计文档 | 本文件（中文面向老板，规格草约中英混排） | 不改主规格正文（§16 契约待实现前统一回填） |
| 数据表 | 表结构/新列/索引/迁移版本草约（§5） | 不修改 `domain.ts`、不创建迁移、不改 version |
| 接口 | Remote/Typert DTO、方法、工具边界草约（§7） | 不改 `remote.ts` / `remote-types.ts`、不生成 Typert 产物 |
| 身份与权限 | `hostId` 延伸、资源声明、policy 草约（§6） | 不声明 `TypertResourceMap.bot`、不注册 policy、不改变 owner-only |
| 代码位置 | 只列出最小预留点（§9） | 不改 `plugins/dsh-bots/src/**`、`test/**`、`cordis.patch.yml` |
| 文档链接 | 在 `plugins/dsh-bots/README.md` 增补一处 S8c 设计链接 | 不改 `docs/**`、其它插件、根配置、真实 profile |

### 2.3 非目标（明确不做）

- 不实现电话 Relay、云端离线暂存、Orca 式账号共享登录、二维码/邀请签入；这些等 DSH 提供设施或另立立项。
- 不做多租户、跨 workspace 的 Bot 共享；不新增 Matter 侧 Bot 表或写口；不把共享状态写进 Matter。
- 不实现跨主机分布式共识、CRDT 或双向自动合并；冲突以 origin Host 的单写源与 `expectedRev` 为准。
- 不改变现有 Bot 工具面（10 个 `activity_*`、4 个 `worker_*`、3 个 `bot_group_*`）；不给非 owner 注册模型工具；不开放任何提权、预算放宽、Bot 创建/删除/归档、Automation/Group 写口给共享访问者。
- 不实现共享 UI（设置页的分享管理、被分享者的侧栏/看板视图）——UI 另立单据，先用 Remote 契约验证数据面。
- 不修改 S8b 已实现的 `execHost` 行为、`hostId` 语义、真实 `~/.ssh/config` / `~/.dsh/profiles`。

## 3. 现状基线（与已实现 S0–S8b 对齐）

### 3.1 三层关系：L1 / L2 / L3

| 层 | 身份与入口 | 状态归属 | 执行位置 | 当前状态 |
|---|---|---|---|---|
| L1 同 Host 多设备 | 同一 owner 身份（`dsh-client-remote-connection` 配对设备，owner cookie） | origin Host 唯一 | origin Host（或 Bot 既有 host） | 主规格已定，S8a 验证未实现；不影响本预留 |
| L2 执行主机 SSH | `BotRecord.hostId` 为 `local` 或 `ssh:<alias>`；host-qualified identity（`botHostKey`、`worktreeIdentityKey`） | origin Host 单写：`bots` / Activity / outbox / scheduler / `worker_runs` / `worktrees` 元数据都在 origin `dsh_bots` domain | 远端经 DSH `ctx.execHosts` + `ExecHostFiles`（远程家目录、远程 Home/Worker 会话、远程 git 工作树） | **S8b 已实现**；真实 SSH 目标仍需部署窗口验证 |
| L3 共享 | 非 owner grantee（`account` / `invite`）+ `shareId` + host-qualified 共享身份 | 预留：origin Host 仍是权威；跨主机只允许投影/暂存 | origin Host 或 Bot 的既有 `hostId` 执行主机；共享端不另起执行 | **S8c 仅设计预留**；不进入 v1 验收 |

用一句话说明关系：L1 是「同一个 owner 换设备」，所以不需要同步协议；L2 是「owner 的执行换一台 SSH 主机，但状态与状态变更仍回 origin Host」；L3 是「把 origin Host 的 Bot 编排视图/对话能力授权给非 owner，或将同一编排层跨主机共享」，因此必须新增共享记录、资源级鉴权和跨主机一致性边界。L3 复用 L2 的 host-qualified 身份与 origin 单写源，不重造执行主机路由。

### 3.2 已实现的现状事实（L3 预留的出发点）

- **hostId 与 host-qualified identity 已就绪**：`src/shared/host-identity.ts` 提供 `LOCAL_HOST_ID='local'`、`parseHostId`/`validateHostId`/`normalizeHostId`（旧记录缺省归 `local`）、`botHostKey(hostId, botId)`、`worktreeHostKey(hostId, worktreeId)`、`worktreeIdentityKey(hostId, instanceId)` = `wt2:<hostId>:<instanceId>`；仅支持 `local` 与 `ssh:<alias>`。
- **Bot/Activity/WorkerRun/Worktree 已带 hostId**：`BotRecord.hostId` 默认 `local`；`BotSummaryDto.hostId?`、`ActivitySummaryDto.hostId?`（由 Bot 记录派生，默认 `local`）、`WorkerRunDto.hostId?`、`CreateBotRequestDto.hostId?`、`WorktreeInfo.hostId/identity`；`BotRegistry.getBotByHost`、`botsByHost` 索引按 `botHostKey`；`WorktreeManager` 存储 key/列表/预检/删除均 host-qualified；`WorkerRuns` 记录 `hostId` 并仅支持远程 `dsh-session`。
- **状态留 origin 的单写源**：`BotRegistry`、`BotActivity`（sidecar/events/links/usage）、`mail_outbox`、`scheduler_jobs`、`worker_runs`、`worktrees` 元数据全部写 origin Host 的 `dsh_bots` domain；远程执行主机只承载文件/命令/git/会话；权限按 Bot/Worker preset 只收窄不扩大。
- **`dshBots` Remote 当前是 owner-only**：`BotAdminService`（`src/host/remote.ts`）每个方法的实现首行都调用 `requireOwner()`；`principalOf(this.ctx.invocation) !== undefined` 即抛 `bots/forbidden`（details `{ reason: 'not-owner' }`）。所有 `@Remote('...')` 目前只声明端点名，**没有声明 `resources`**；按 DSH Gateway 规则，未声明资源的调用只触达 `global` 资源。
- **`remoteAccess` 目前只是可选服务观察**：`src/host/services.ts` 的 `OPTIONAL_SERVICES` 已包含 `remoteAccess`（仅用于 `watchOptionalServices` 的可用性观察，未用来鉴权，也未注册 policy）。
- **L3 占位已经埋好但未启用**：`dsh_bots` domain 里有占位表 `bot_shares`（`looseTable({ shareId, botId, createdAt })`）；`BotDetailDto` 已有 `sharesCount?: number` 且注释写明「sharing 未实现时省略」；`dsh_bots` 目前版本为 1、`layout: 'per-record'`、20 张表、`looseObject` 表允许向后兼容地追加可选字段。
- **dshBots/changed 事件已存在但不带资源 readers**：Host 发 `dshBots/changed`（payload `{ revision, scope, botId?, activityId? }`，不含正文）；Client 侧当前未固定转发该事件，以 focus/visibility/online 重取 + 30s 轮询兜底。
- **DSH 0.4.0-alpha.1 安装版可用设施**：`@deepseek-ai/dsh-api-remote-access` 提供 `registerPolicy(kind, policy)`（同 kind 只能注册一个 policy，第二个抛错）、`allows(resource)`（读当前 Remote invocation 的 endpoint action，对每项逐个判定）、`invalidate(principal?)`、`snapshotFor`、`follow`；`@deepseek-ai/dsh-typert-protocol` 提供可合并的 `TypertResourceMap`（`TypertResource<Id>`）、`@Remote(name, { resources })` 与 `@RemoteScope` 的资源 reader；资源只从声明 readers 解析，不声明时只检查 `global`；owner 永远放行。
- **DSH 0.4 的缺口**：没有通用账号登录/邀请/账号共享设施，没有 Relay/Cloud 离线暂存；`PrincipalMap` 内置只有 `owner`，安装版里非 owner principal 的现成例子是实验包 `dsh-experimental-liveshare` 的 `share-viewer`（由该包注册 policy）；仓库内 `@matter/auth-host` 也为 Matter 权限注册了 `matter-member` policy（`docs/subsystems/identity.md`）。因此 **L3 的 principal kind 必须独立设计，不能与现有 kind 撞名**。

### 3.3 DSH 0.4 对 L3 的支撑与限制（设计输入）

| 能力 | 现状 | 对 S8c 草约的影响 |
|---|---|---|
| 资源级鉴权 `TypertResourceMap` / `@Remote(resources)` | 存在且协议支持；仓库 `dsh-typert-generator` 0.3.0-rc.2 已识别 `@Remote` 的 `resources` 选项，本插件锁 0.4.0-alpha.1（未在本 worktree 安装，重新生成需装依赖后实测） | 草约声明 `bot` 资源与 `@Remote(..., { resources: { bot } })`；实现前先做一次生成与类型往返验证 |
| 策略注册 `remoteAccess.registerPolicy(kind, policy)` | 存在；同 kind 第二注册抛错；`bindings()`/`explain()` 必须同步；每次 decide/allows 重读不缓存 | 不能复用 `matter-member` 或 `share-viewer` 已占用的 kind；需要 `BotShares` 服务持有内存索引（打开域时重建 + 写后更新），并在授权/撤销/过期时 `invalidate` |
| 列表过滤 `allows(resource)` | 存在；owner 与 Remote 调用之外恒 true；无参调用只看 `global` | `getBotsSnapshot` 等无 bot 入参的列表方法需在 policy 的 `global` 授权中只放白名单 list 动作，并在 handler 内逐项 `allows({ kind: 'bot', id })` 过滤；带 `botId` 的列表方法用 `resources` reader 直接资源级判定 |
| 非 owner principal 签发 | 无通用账号/邀请登录；只有 owner 与实验 liveshare；仓库 auth-host 已有 `matter-member` | L3 不能假装现有远程连接可当非 owner 用；principal kind 命名与身份来源是「待拍板」项（§12），实现前需 DSH 提供设施或另立身份方案 |
| 跨主机共享/Relay/离线暂存 | 无 | 只预留表与一致性边界（origin 单写源、投影游标、暂存账本），不实现；无设施时降级拒绝 |
| 事件转发资源 | `dsh-api-remotes` 的转发条目可声明 `resources` readers | 未来 `dshBots/changed` 转发需按 payload `botId` 声明 bot reader；无 `botId` 的全局事件不转发给非 owner |
| 数据存储 `dsh_bots` | `defineDomain` version 1、per-record JSON、串行写链、`unknown-state` 隔离、无 SQL 二级索引 | 表/索引草约按 key-value + 内存索引表达；扩展优先选 v1 `looseObject` 可选字段；不创建迁移 |

## 4. 共享 L3 预留到底预留什么

### 4.1 共享根与派生边界

- **共享根是 Bot**：授权记录 `bot_shares` 指向 `(hostId, botId)`；`Activity`、`WorkerRun`、`Worktree` 不各自存权限，而是经所属 Bot 的 `hostId + botId` 归属派生可见性。理由：现有 Activity sidecar 与 WorkerRun 都带 `botId`，Activity 的 `hostId` 已由 Bot 记录派生，Worktree 记录带 `ownerBotId/ownerActivityId/workerRunId`；若在每张表复制权限列会让撤销与一致性变成多份写源。
- **共享记录本身 host-qualified**：`bot_shares` 记录 `hostId`（缺省 `local`）与 `botId`；复合键 `botHostKey(hostId, botId)` 保证同 `botId` 在不同执行主机上不会落到同一条共享校验；共享身份延伸到 `shareKey = <hostId>|<shareId>` 与 grantee 身份键 `granteeKey`（账号或邀请 id）。Bot id 本身是 `bot_<uuid>`，但校验仍以 `share.hostId === bot.hostId` 为准，不因 id 全局唯一而省去 host 校验。
- **被授权人的会话与 owner 的会话分离**：`BotRecord.homeSessionId` 仍是 owner 的 Home 会话，共享不覆盖它；grantee 自己的 Home/DM 会话绑定在 `bot_shares.homeSessionId`（规格 §16.19 原字段），按 share 隔离；共享的 `chat` 角色未来发消息时投到共享上下文或 Bot 的 Home 会话由 Host 写出站入队，不暴露 transcript。
- **状态留 origin、执行按 Bot 的 hostId**：L3 不改变 origin Host 对 Bot/Activity/WorkerRun/Worktree 的权威；也不改变 S8b 执行路由（Bot 的 `hostId` 决定执行位置）。共享访问者不能指定另一个 `hostId` 或另起执行面。

### 4.2 三种拓扑与一致性边界

| 拓扑 | 含义 | 一致性与写源 | 预留判断 |
|---|---|---|---|
| T1 同 Host 非 owner 共享（近期最可能） | 多个账号/受邀人经 DSH 的 remote peer 访问同一 origin Host 上 owner 的 Bot | 单写源就是 origin Host；每次 Remote 调用由 Gateway + `RemoteAccess` 策略判定；无同步协议 | 阶段 1/2 的目标形态；依赖 DSH 提供非 owner principal 与邀请/账号身份 |
| T2 跨设备（同一 owner） | 同一个 owner 在另一浏览器/手机访问同一 Host | 已有 L1；owner 永远放行 | 不属于 L3，S8a 验证 |
| T3 跨主机共享编排层（远期） | 多个 DSH Host 共享同一 Bot 编排层或共享访问对方主机上的 Bot | 仍以 `originHostId` 为唯一写源；对端只做只读投影/命令转发/事件游标；离线时最多排队命令/事件，不对 origin 做离线写回覆盖；冲突由 origin `expectedRev` 裁决 | 阶段 3，需 DSH 提供 Relay/暂存设施或另行立项；本期只在 §5.4 预留两张表草约与接口边界 |

### 4.3 为什么现在只预留不实现（结论）

1. **上游设施缺失**：DSH 0.4.0-alpha.1 没有账号共享/邀请/Relay/云端暂存；`PrincipalMap` 没有通用非 owner 账号身份，无法安全地签发给「另一个账号」的 peer；没有身份来源时强行做共享只能退化成共享令牌或匿名入口，违背「外部内容视为不可信、权限只收窄不扩大」的既有安全约束。
2. **策略模型有硬约束**：`registerPolicy(kind, policy)` 同 kind 只能注册一次，而且 `bindings()` 必须同步；`matter-member` 已被仓库 auth-host 占用，`share-viewer` 被实验 liveshare 占用；新增 kind 必须与 DSH/Matter 的身份体系对齐，不能在插件内自行发明一个无法被 Gateway 签发的 principal。
3. **共享面风险高**：共享会把现有只读投影（预览、事件摘要、worker 摘要、hostId、家目录路径）暴露给非 owner，需要逐字段确认隐私边界；撤销传播、审计 actor、邀请一次性、限流与防枚举都需要测试与评审；v1 明确不做多租户/共享（§16.17、§18.4）。
4. **收益与投入不匹配**：当前没有「非 owner 共享」的真实使用路径与验收窗口；S8b L2 已满足执行主机需求；先把草约、表结构、预留点与触发条件钉住，等真实需求与 DSH 设施就位后再分期实现，成本更低且不破坏 v1 数据兼容。
5. **预留成本已很低**：现状已经预留了 `bot_shares` 占位表、`sharesCount` 字段、`remoteAccess` 可选服务观察与 host-qualified identity；S8c 只需把草约定稿与登记最小预留点，不产生运行时分支。

## 5. 数据表结构草约（仅草约，不创建不迁移）

### 5.1 命名、key 与迁移版本约定

- 沿用现有 `dsh_bots` 域命名：表名 `snake_case`，字段 `camelCase`、时间戳 epoch ms、实体 id 带前缀字符串（现有 `bot_`、`act_`、`wr_`、`room_`、`aut_`、`wt_` 等），记录带 `rev` 乐观锁（每次本地写 +1），追加审计表沿用 `bot_events` / `activity_events` 的只读写法。
- **存储形态**：`defineDomain({ name: 'dsh_bots', version: 1, layout: 'per-record' })`；表由 `domainTable` / `looseTable`（`z.looseObject`）声明。JSON per-record 后端没有 SQL 二级索引，所谓「索引」是实现阶段在 `BotShares` 服务打开域时重建并随写更新的内存索引 + 串行写链内的唯一约束检查（见 §5.6）。
- **版本与迁移建议**：现有 S2–S8b 都在 v1 上用可选字段演进；`bot_shares` 已有最小样例 `{ shareId, botId, createdAt }` 且 `test/domain.test.ts` 断言可往返。实现阶段优先**维持 v1**：为 `bot_shares` 增加可选字段、新增表按需声明（不把新字段设成必填、不改变旧字段语义），旧记录缺省值在读取时归一（`hostId` → `local`，缺省 `role/state` 视为未授权/未启用）。若实现时所用 `storageDomain` 版本对「新增表」或 schema 变化要求显式版本迁移，则采用 `version: 2` + `compatibleVersions: [1]` 并同步升级指南与持久化变更记录；**S8c 不创建迁移、不改 `BOTS_STORAGE_VERSION`**。
- **保留与清理**：撤销/过期的 share 行保留用于审计与避免重复邀请（可按与 `bot_events` 一致的保留期归档）；邀请行接受/过期/撤销后保留到保留期，`tokenHash` 过保留期清理；任何表都不存明文邀请码、令牌、transcript、SOUL/MEMORY 全文或消息正文。

### 5.2 `bot_shares`（现有占位表扩列草约，key `shareId`）

```ts
// 草约；S8c 不写入 domain.ts。旧最小样例 { shareId, botId, createdAt } 必须继续可读，
// 所有新增字段均为可选或读取时补默认值。
export interface BotShareRecord {
  readonly shareId: string              // 'shr_<uuid>'（兼容旧 'share_*' 字符串 id）
  readonly hostId?: string              // Bot 的执行主机 id；缺省 'local'（host-qualified）
  readonly botId: string                // BotRecord.id
  readonly grantee?: {
    readonly kind: 'account' | 'invite'
    readonly accountId?: string         // kind='account' 的稳定账号 id（由未来 DSH 身份设施提供）
    readonly email?: string             // 邀请/展示用；不用于鉴权唯一键
    readonly inviteId?: string          // 关联 bot_share_invites.inviteId
    readonly displayName?: string
  }
  readonly role?: 'read' | 'chat'       // 缺省不授予任何访问（旧行视为未启用）
  readonly state?: 'pending' | 'active' | 'revoked' | 'expired'
  readonly createdBy?: string           // 创建者 actor 标记（非密钥）
  readonly acceptedAt?: number
  readonly acceptedBy?: string          // 接受者账号/principal 标记
  readonly expiresAt?: number
  readonly revokedAt?: number
  readonly revokedBy?: string
  readonly homeSessionId?: string       // grantee 自己的会话绑定（不写 BotRecord.homeSessionId）
  readonly lastSeenAt?: number
  readonly lastSeenHostId?: string      // 最近访问来源 host（可选，仅诊断/审计）
  readonly rev?: number                 // 乐观锁；状态/角色/撤销/接受变化 +1
  readonly createdAt: number
  readonly updatedAt?: number
}
```

- **唯一约束（逻辑，写链内检查）**：同一 `botHostKey(hostId, botId)` + 同一 `granteeKey`（`account:<accountId>` 或 `invite:<inviteId>`）下，至多一条 `state in ('pending','active')` 的 share；重复创建按 `requestId` 命中幂等或返回 `bots/conflict`（见 §7.5）。
- **与规格 §16.19 的关系**：规格原草约字段 `shareId, botId, grantee{kind:'account'|'invite',accountId?,email?}, role:'read'|'chat', acceptedAt?, homeSessionId?` 全部保留；本文补了 `hostId`（host-qualified 延伸）、`state`、`rev`、`expiresAt`/`revokedAt` 与 `inviteId` 关联，便于撤销/过期/乐观锁与审计。
- **`sharesCount`**：不落库；`BotDetailDto.sharesCount` 由 `bot_shares` 同一 `(hostId, botId)` 下 active/pending 计数派生（`BotSummaryDto` 未来可加可选 `share` 字段表示 grantee 自己的授权，见 §7.1）。

### 5.3 `bot_share_invites`（新表草约，key `inviteId`）

| 字段 | 类型 | 说明 |
|---|---|---|
| `inviteId` | `string` | key，`sinv_<uuid>`；与 `bot_shares.grantee.inviteId` 对应 |
| `shareId` | `string?` | 创建 share 时生成，兑换时激活；也可邀请时先落一条 pending share 再关联 |
| `hostId` / `botId` | `string` | host-qualified 目标 Bot |
| `role` | `'read' \| 'chat'` | 邀请授予角色 |
| `tokenHash` | `string` | 明文邀请码/令牌只返回一次，落库仅 hash（同 automations 的 `webhookSecretHash` 思路，用恒定时间比较）；不写日志/事件/DTO |
| `state` | `'pending' \| 'accepted' \| 'revoked' \| 'expired'` | 一次性兑换状态机 |
| `expiresAt` | `number` | 过期时间；兑换时校验 |
| `acceptedAt` / `acceptedBy` | `number?` / `string?` | 接受时间与接受者标记 |
| `createdBy` / `createdAt` / `updatedAt` / `rev` | 沿用现有审计字段 | `rev` 用于兑换/撤销 CAS |

- **可选简化**：阶段 1 若不想引入第二张表，可先把邀请字段并入 `bot_shares`（按 `tokenHash` 查），但一次性兑换、过期与撤销的生命周期与 share 授权不同，本文推荐独立表；实现前拍板。
- **兑换流程**：`pending` 邀请 + 有效 hash → CAS 尝试 `share` 的 `pending → active` 与邀请 `pending → accepted`（写链内）+ 写 `bot_events(share/accepted)`；重复同 `requestId` 返回首次结果，同 token 异 requestId 返回 `bots/conflict`/不泄露存在性；过期/错误 token 统一 `bots/forbidden`（防枚举）。

### 5.4 跨主机共享与离线暂存预留表（草约，v1 不建、不启用）

以下两张表只用于把 **T3 跨主机共享编排层** 的边界钉在纸面上，**S8c 不创建、不声明到 `defineDomain`、不写迁移**；只有阶段 3 触发并确认 DSH 提供 Relay/暂存设施（或另行立项）时才实现。

| 表 | key | 用途 | 草约字段（摘要） |
|---|---|---|---|
| `shared_bot_hosts` | `linkId`（`shl_<uuid>`） | 两个宿主之间的共享链接/投影游标（对应 Orca 的 SharedBotHostLink / host link 思路） | `{ linkId, localHostId, remoteHostId, remoteAccountId?, direction: 'inbound'\|'outbound', transport: 'relay'\|'direct', scope: 'bot'\|'activity'\|'worker'\|'worktree', shareIds?: string[], state: 'pending'\|'active'\|'revoked'\|'expired', remoteCursor?, leaseUntil?, lastSeenAt?, createdAt, updatedAt, rev }` |
| `shared_delivery_queue` | `deliveryId`（`sdel_<uuid>`） | 离线期间的命令/事件/邮件暂存账本（对应 Orca 的 waiting/delivered/not_sent 语义），不覆盖 origin 状态 | `{ deliveryId, linkId, shareId?, originHostId, remoteHostId, direction: 'in'\|'out', kind: 'command'\|'event'\|'mail', idempotencyKey, payloadDigest (≤4KiB 有界摘要/引用，不含正文/密钥), state: 'waiting'\|'delivered'\|'not_sent'\|'dead', attempts, nextAttemptAt?, leaseUntil?, lastError?, createdAt, updatedAt, rev }` |
| （可选）`dshBotsGlobal` 扩展 | — | 跨主机事件游标/共享修订号预留 | 未来可在 `dshBotsGlobalSchema` 追加可选 `shareRevision?` / `sharedEventsCursor?`；S8c 不改该 schema |

- 一致性约定：`originHostId` 唯一写源；`shared_delivery_queue` 只缓冲经 `idempotencyKey` 去重的命令/事件转发，状态在 origin 执行；重放是 at-least-once，由 origin 的 `idempotency_keys` / `expectedRev` 吸收重复与冲突；**不做离线写合并，不做对 origin 的静默覆盖**。
- 当无 Relay/Cloud 设施时，这些表保持未启用；共享入口返回 `bots/not-ready`（reason `relay-unavailable` / `cloud-staging-unavailable`），不退回本地暂存。

### 5.5 既有表的增量与「明确不加列」清单

| 表/对象 | 草约变更 | 说明 |
|---|---|---|
| `bot_events` | 新审计 kind：`share/created`、`share/invite-created`、`share/accepted`、`share/revoked`、`share/expired` | 复用现有追加审计字段（actor、summary ≤1KiB、requestId、rev）；不新增列；summary 不写 token/正文 |
| `bots` | **不加列** | `hostId` 已有；`sharesCount` 由 `bot_shares` 派生；共享上下文由请求 principal + share 记录确定 |
| `activity_sidecar` / `activity_events` / `activity_links` | **不加权限列** | 可见性按所属 Bot 的 `hostId + botId` 派生；`activity_events.actor` 现有 `{kind:'external', id}` 可记 `share:<shareId>`（实现时确认是否需要加可选 `shareId?`，不破坏旧读） |
| `worker_runs` / `worktrees` | **不加权限列** | `hostId` 已有；共享只读视图经 Bot 归属过滤；破坏性操作仍 owner-only + host-qualified |
| `mail_outbox` / `scheduler_jobs` / `delivery_slots` | **不加列** | 仍由 origin Host 的 Bot/owner 流程驱动；共享 grantee 不直接写入队列；`chat` 角色未来发消息由 Host 写 outbox |
| `idempotency_keys` | 复用 | 共享写命令的 scope 命名见 §7.5；现有 TTL 7d 与「同 requestId 异参冲突」规则沿用 |

### 5.6 内存索引与唯一约束（实现阶段按此建）

| 索引 | key | 用途 |
|---|---|---|
| `shareById` | `shareId` | 按 share 查授权、撤销、detail |
| `sharesByBotHostKey` | `botHostKey(hostId, botId)` | `sharesCount` 派生、Bot 共享管理列表 |
| `sharesByGranteeKey` | `granteeKey`（`account:<id>` / `invite:<id>`） | policy `bindings(principal)` 同步生成本人授权（每次 decide 重读） |
| `sharesByShareKey` | `<hostId>\|<shareId>` | host-qualified 共享身份/审计定位 |
| `invitesByTokenHash` | `tokenHash` | 邀请兑换（恒定时间匹配） |
| 逻辑唯一 | `(botHostKey, granteeKey)`，仅 active/pending | 写链内检查；冲突 `bots/conflict` details `{ entity: 'bot_share' }` |

- 打开域时由 `BotShares` 服务从 `bot_shares`/`bot_share_invites` 重建内存索引；每次写后同步更新并调用 `ctx.remoteAccess.invalidate(principal?)`；索引与持久数据不一致（domain `unknown-state`/打开失败）时 fail closed（非 owner 一律拒绝）并隔离重开，沿用既有存储规则。
- 跨主机游标/暂存表的索引（`sharedLinksByHost`、`deliveriesByIdempotencyKey`）只在阶段 3 需要时定义。

## 6. 身份与权限草约（host-qualified identity 延伸到 shared）

### 6.1 身份键与 actor

| 身份 | 构造 | 用途 |
|---|---|---|
| Bot host 身份 | `botHostKey(hostId, botId)`（已有） | Bot、Activity、WorkerRun、Worktree 归属与共享根 |
| Worktree 身份 | `worktreeIdentityKey(hostId, instanceId)` = `wt2:<hostId>:<instanceId>`（已有） | 跨主机同 repo/path 不混淆；共享只读派生不过滤错主机行 |
| 共享身份 | `shareKey = <hostId>\|<shareId>`（草约 extend `host-identity.ts`） | 审计、幂等 scope、跨主机投影定位；避免同 id 跨主机冲突 |
| grantee 身份 | `granteeKey = account:<accountId>` 或 `invite:<inviteId>` | `bot_shares` 唯一约束与 policy `bindings(principal)` 查找 |
| 审计 actor | 现有 `activity_events.actor` 使用 `{ kind: 'external', id: 'share:<shareId>' }`；`bot_events.actor` 记录 actor 摘要 | 共享不是 owner，不能记成 owner/bot；不写敏感身份凭证 |

### 6.2 角色与动作矩阵（草约，待拍板项见 §12）

| 能力 / 方法 | owner | share `read` | share `chat` | 说明 |
|---|---|---|---|---|
| `getBotsSnapshot` / `getBoard` / `listWorkerRuns` 列表 | 全部 | 仅被分享 Bot 的活动/WorkerRun | 同 read | 列表 handler 内逐项 `allows({kind:'bot',id})` 过滤；无授权项不出现 |
| `getBot(botId)` / `getActivity(activityId)` | 全部 | 仅共享 Bot 及其实体 | 同 read | 资源 reader 解析到 botId；不存在与无权统一 `not-found`/`forbidden` 防枚举 |
| `dshBots/changed` 事件转发 | 全部 | 仅相关共享 Bot 事件 | 同 read | 转发条目加 resources reader；无 `botId` 的全局事件不转给非 owner |
| `answerBlocker`（未绑定活动） | 可 | 否 | 可（仅共享 Bot 且未绑定 Matter） | 已绑定 Matter 仍 `bots/blocker-in-matter`；写事件 actor 为 share |
| 向 Bot Home 发消息（未来 Remote） | — | 否 | 待拍板；推荐开放受控 `sendBotHomeMessage` | 由 Host 校验 share + 限流，经既有 wake/outbox 语义入 Bot 会话；不暴露 transcript |
| Bot 管理写：`createBot`/`updateBot`/`ensureHomeSession`/`archiveBot`/`restoreBot` | 可 | 否 | 否 | 保持 owner-only（`requireOwner`） |
| `retryOutbox` / Automations 全部 / Group 读写/管理 | 可 | 否 | 否 | 共享不扩大面；群聊与自动化另评，默认 owner-only |
| Worker 管理（`worker_*` 工具、scheduler 触发、stop/retry） | 可（经 Bot 工具/内部服务） | 否 | 否 | Remote 无 worker_start；grantee 不直接驱动执行面 |
| 共享管理：`listBotShares`/`createBotShare`/`createBotShareInvite`/`revokeBotShare` | 可 | 否 | 否 | owner-only；授权动作只给用户，不注册 agent 工具 |
| 邀请兑换 `acceptBotShareInvite` | 可（若走 owner/DSH 设施） | 否 | 否 | 接受者是非 owner，需特殊入口/DSH 邀请设施（§12 待拍板） |
| 提权/放宽预算/删除/归档/密钥/配置 | 可 | 否 | 否 | 永不开放给共享 |

- 权限方向保持「只收窄不扩大」：`chat` 包含 `read` 的读动作，但不改变 Bot/Worker 的 permission preset、预算或工具白名单；共享访问触发的 Bot 行为仍按 Bot 自身冻结的权限快照运行。
- `read` 可见字段需拍板（§12）：默认草约建议 grantee 的 `BotSummaryDto`/`BotDetailDto` 隐藏 `homeDir`、`soulPreview` 全文（只给截断/或整体隐藏）、`whoCanAsk` 明细与 `homeSessionId`；保留名称、头像、用途摘要、paused、Activity/Worker 摘要与 `hostId`（hostId 非秘密，规格已定）。是否展示 `hostId`/`worker` 子行在实现前确认。

### 6.3 Typert 资源声明与 RemoteAccess 策略草约

```ts
// 草约；S8c 不写入源码、不生成 Typert 产物。实现前核对 generator 0.4 对
// @Remote(name, { resources }) 与 TypertResourceMap 合并声明的生成结果。
declare module '@deepseek-ai/dsh-typert-protocol' {
  interface TypertResourceMap {
    /** Shared Bot 资源；id 为 BotRecord.id，host 限定由服务内 botHostKey 校验。 */
    bot: TypertResource<string>
  }
}
```

```ts
// 草约：principal kind 待拍板（不得复用已被注册的 matter-member / share-viewer）。
export interface BotSharePrincipal {
  readonly kind: 'bot-share-grantee'
  readonly accountId?: string
  readonly inviteId?: string
}

// 草约：策略由 BotShares 服务在 ctx.inject(['remoteAccess']) 的 fiber 中注册，
// 注销随 fiber effect 自动清理；bindings() 同步读取 BotShares 内存索引（每次调用重算，不缓存）。
const BOT_SHARE_ROLES = {
  read: {
    name: 'bot-share-read',
    resource: 'bot',
    actions: ['dshBots/getBot', 'dshBots/getBoard', 'dshBots/getActivity', 'dshBots/listWorkerRuns', 'event:dshBots/changed'],
  },
  chat: {
    name: 'bot-share-chat',
    resource: 'bot',
    actions: ['dshBots/getBot', 'dshBots/getBoard', 'dshBots/getActivity', 'dshBots/listWorkerRuns', 'dshBots/answerBlocker', 'event:dshBots/changed'],
  },
} as const

// 无参列表方法默认触达 global；policy 在 global 上也只授予只读列表动作白名单，
// 且方法内部对每项再调用 ctx.remoteAccess.allows({ kind: 'bot', id }) 过滤。
const BOT_SHARE_LIST_ROLE = {
  name: 'bot-share-list',
  resource: 'global',
  actions: ['dshBots/getBotsSnapshot', 'dshBots/getBoard', 'dshBots/listWorkerRuns'],
} as const

// binding 形状（每条 active 且未过期/未撤销的 share 生成一条）：
// { role: BOT_SHARE_ROLES[share.role], resource: { kind: 'bot', id: share.botId } }
// + condition(request): 校验 share.state === 'active'、expiresAt > now、share.hostId === bot.hostId
// explain(request): 返回 'share-revoked' | 'share-expired' | 'share-host-mismatch' | 'role-read-only'
// 授权变化（create/accept/revoke/expire）后调用 ctx.remoteAccess.invalidate(principal?)
```

- **资源级 vs `global`**：`getBot(botId)`、带 `botId` 的 `getBoard`/`listWorkerRuns` 由 `@Remote` 的 `resources` reader 返回 botId，Gateway 在调用前用 bot 资源判定；`getBotsSnapshot` 与不带 `botId` 的 `getBoard`/`listWorkerRuns` 不带资源身份，只能先触达 `global` 的只读列表白名单动作，再由 handler 逐项 `allows` 过滤。`getActivity(activityId)`/`answerBlocker` 的入参是 activityId，草约要求在 `BotActivity` 提供同步的 `botIdOfActivity(activityId)` 内存索引作为 reader；若实现时不做同步索引，则将其归为 `global` 动作并在 handler 内用 `allows` + 归属校验（This is second choice and must be tested just as strictly，以免越权）。实现前钉死一种。
- **policy 注册限制**：`registerPolicy` 同 kind 只能一个；实现前确认 `bot-share-grantee` 未被其它插件注册，并与 `@matter/auth-host` 的 `matter-member` 分离（共享是 DSH 编排层授权，不是 Matter 工作区角色授权）。若 DSH 未来提供通用账号 principal，则改为映射到该 principal 并在 `bindings()` 里组合，或由 DSH 身份提供者代为注册。
- **事件转发**：Client 侧 `dshBots/changed` 转发条目未来加 `resources: { bot: payload => payload.botId }`；payload 的 `botId` 为空（全局 revision）的帧不向非 owner 转发。事件 payload 继续不含正文；Client 仍需用焦点重取/轮询兜底（不把正确性押在事件上）。
- **fail closed**：`BotShares` 索引不可用、policy 抛错、share 记录不可读时一律拒绝非 owner（`remote-access/denied`/`bots/forbidden`），不降级放行。

### 6.4 隐私与暴露边界

- 共享 DTO 不暴露：SOUL/MEMORY 全文、session transcript、工具参数、密钥/凭据引用以外的配置、`bot_events`/`activity_events` 之外的内部分析信息；`soulPreview`、`homeDir`、`whoCanAsk`、`homeSessionId` 按角色裁剪（草约默认 grantee 不返回 `homeDir`/`homeSessionId`）。
- Activity 事件摘要与 Worker summary 继续受既有 ≤4KiB/≤280B 限制且禁正文；共享读模型复用同一有界 DTO，不另开包含正文的视图。
- 日志与审计沿用 `dsh-bots` 前缀最小字段原则；共享新增 `shareId`/`hostId`/`principalKey` 可记，不记明文邀请码/令牌/邮箱明文（邮箱若需要只记 hash/从列表 DTO 按权限返回）。

## 7. 接口草约（Remote/Typert DTO、工具、调度与路由边界）

### 7.1 DTO 草约（仅草约；新增字段都可选，旧客户端忽略）

```ts
// 草约：S8c 不写入 remote-types.ts、不生成 Typert 产物。
export type BotShareRole = 'read' | 'chat'
export type BotShareState = 'pending' | 'active' | 'revoked' | 'expired'
export type BotShareGranteeKind = 'account' | 'invite'

export interface BotShareGranteeDto {
  readonly kind: BotShareGranteeKind
  readonly accountId?: string
  readonly email?: string
  readonly inviteId?: string
  readonly displayName?: string
}

export interface BotShareDto {
  readonly shareId: string
  readonly hostId: string
  readonly botId: string
  readonly grantee: BotShareGranteeDto
  readonly role: BotShareRole
  readonly state: BotShareState
  readonly createdAt: number
  readonly acceptedAt?: number
  readonly expiresAt?: number
  readonly revokedAt?: number
  readonly rev: number
}

export interface BotShareInviteDto {
  readonly inviteId: string
  readonly shareId?: string
  readonly hostId: string
  readonly botId: string
  readonly role: BotShareRole
  readonly state: 'pending' | 'accepted' | 'revoked' | 'expired'
  readonly expiresAt: number
  readonly createdAt: number
  readonly rev: number
  // token 明文只在 createBotShareInvite 的响应中出现一次，不进入 list/get DTO、日志、事件、存储
  readonly inviteToken?: string
}

export interface ListBotSharesOptionsDto {
  readonly hostId?: string
  readonly botId?: string
  readonly state?: BotShareState
}

export interface CreateBotShareRequestDto {
  readonly requestId: string
  readonly hostId?: string        // 缺省 'local'
  readonly botId: string
  readonly grantee: BotShareGranteeDto
  readonly role: BotShareRole
  readonly expiresAt?: number
}

export interface RevokeBotShareRequestDto {
  readonly requestId: string
  readonly shareId: string
  readonly expectedRev: number
}

export interface CreateBotShareInviteRequestDto {
  readonly requestId: string
  readonly hostId?: string
  readonly botId: string
  readonly role: BotShareRole
  readonly expiresAt: number
}

export interface AcceptBotShareInviteRequestDto {
  readonly requestId: string
  readonly inviteId: string
  readonly token: string
}

// 既有 DTO 的可选增量（非破坏性）：
// BotSummaryDto 追加 readonly share?: { readonly shareId: string; readonly role: BotShareRole }
//   —— 只在非 owner 的共享视图中返回；owner 视角不返回。
// BotDetailDto 的 sharesCount?: number 已有，保持由 bot_shares 派生；不把 grantee 名单写进 Bot DTO。
```

### 7.2 Remote 方法草约（`dshBots` 命名空间）

| 方法 | 类型 | 入参 / 返回 | 资源与鉴权 | 说明 |
|---|---|---|---|---|
| `listBotShares(options?)` | owner-only | `ListBotSharesOptionsDto` → `BotShareDto[]` | `global` + `requireOwner` | 管理读；`sharesCount` 来源同源 |
| `createBotShare(request)` | owner-only 写 | `CreateBotShareRequestDto` → `BotShareDto` | `global` + `requireOwner` | `requestId` 幂等；写 `bot_shares(pending/active 视是否需要接受)` + `bot_events`；不改 Bot 主表 |
| `createBotShareInvite(request)` | owner-only 写 | `CreateBotShareInviteRequestDto` → `BotShareInviteDto`（仅此一次返回 `inviteToken`） | `global` + `requireOwner` | 一次性 token；落 `tokenHash`；`expiresAt` 必填有上界 |
| `revokeBotShare(request)` | owner-only 写 | `RevokeBotShareRequestDto` → `BotShareDto` | `global` + `requireOwner` | `expectedRev` 乐观锁；写 `revoked` + `invalidate`；立即生效于下一次 decide/allows |
| `acceptBotShareInvite(request)` | 非 owner 接受入口（待拍板） | `AcceptBotShareInviteRequestDto` → `BotShareDto` | 需非 owner principal 或 DSH 邀请设施；不能用 `requireOwner` 挡住接受者 | 推荐优先由 DSH 账号/邀请设施完成兑换后再写 share，其次才由 dshBots 暴露受限入口（防匿名 token 接口）；S8c 不定死 |
| `getBotsSnapshot()` | owner + 共享读 | `—` → `BotsSnapshotDto` | `global` 只读列表动作白名单 + handler 逐项 `allows({kind:'bot',id})` | 非 owner 只返回共享 Bot（带 `share` 可选字段），不含未授权 Bot |
| `getBot(botId)` | owner + 共享读 | `botId` → `BotDetailDto` | `@Remote('getBot', { resources: { bot: botId => botId } })` | grantee 看到裁剪字段（§6.4） |
| `getBoard(options?)` | owner + 共享读 | 同现状 → `ActivityBoardDto` | 有 `botId` 时资源级；无 `botId` 时 global 列表动作 + 逐项过滤 | grantee 不能借无 botId 调用看到他人活动；`total` 只统计过滤后可读项 |
| `getActivity(activityId)` | owner + 共享读 | 同现状 → `ActivityDetailDto` | 资源 reader `activityId → botId`（同步索引）或 global + handler `allows`/归属校验（二选一，实现前钉死） | 返回读模型与共享 Bot 一致；无权与不存在统一处理 |
| `listWorkerRuns(options?)` | owner + 共享读 | 同现状 → `WorkerRunDto[]` | 有 `botId` 时资源级；否则 global 列表动作 + 逐项 `allows` | 只返回共享 Bot 的 run；不含 prompt/transcript |
| `answerBlocker(request)` | owner + share `chat` | 同现状 `AnswerBlockerRequestDto` → `ActivityDetailDto` | 资源 reader 解析到 botId；chat 角色才允许 | 仅未绑定活动；已绑定 Matter 仍 `bots/blocker-in-matter`；actor 记 share；幂等/冲突规则不变 |
| （未来）`sendBotHomeMessage(request)` | share `chat` | 草约 `{ requestId, botId, text ≤8KiB }` | 资源级 `bot` + chat 角色 | 不直接写会话日志或 transcript；经 Host 投递/入队（待拍板是否开放） |
| 所有现有写方法与 Automations/Group 方法 | owner-only | 保持不变 | `global` + `requireOwner` | Gateway 默认拒绝非 owner；handler 首行 `requireOwner` 纵深防御 |

- **实现形态**：可以继续放在 `BotAdminService` 里按方法区分，也可以拆分 `BotShareService`（同一个 wire 命名空间 `dshBots` 或独立 namespace 需实现前定；规格倾向留在 `dshBots`，避免新增 Remote 挂载）。共享管理方法不得被 UI 之外的第二调用者（模型工具）绕过：不注册 agent 工具。
- **错误与 details 草约**：复用既有稳定码与 details（不破坏 v1）：`bots/invalid`（字段/参数错误、非法 role/grantee）、`bots/not-found`（bot/share/invite 不存在，防枚举）、`bots/conflict`（`expectedRev` 过期、`requestId` 异参、重复邀请已接受；details 含 `rev/entity:'bot_share'|'bot_share_invite'`）、`bots/forbidden`（owner-only 被非 owner 调用 → `not-owner`；share 撤销/过期 → `share-revoked`/`share-expired`；无共享 → `no-share`）、`bots/locked`（分享目标状态不允许）、`bots/not-ready`（`sharing-disabled`、`remote-access-unavailable`、`relay-unavailable`、`cloud-staging-unavailable`）、`bots/limit-exceeded`（邀请/共享数量上限、兑换限流）、`bots/upstream-unavailable`（若阶段 3 经 Relay 失败）。是否新增 `bots/share-*` 独立 code 待拍板；草约推荐沿用现有码 + details reason，减少客户端分支与旧版兼容成本。

### 7.3 工具草约

- **不新增任何模型工具**：共享授权/邀请/撤销是用户授权类动作，按 §16.14 只给 owner Remote/UI，不注册 `bot_share_*` 工具；现有 10 个 `activity_*`、4 个 `worker_*`、3 个 `bot_group_*` 的可见性与 guard 不变（仍只对 Matter 模式 Agent、校验 Bot Home 会话归属）。
- **非 owner 无 Agent 能力**：grantee 不是 Bot、没有 Home Agent 身份，不能调用模型工具、不能创建/停止 WorkerRun 或直接走 `activity_transition/settle`；`chat` 只能经受控 Remote 向 Bot 发消息/回答 blocker，由 Bot 自己的权限快照和护栏决定后续动作。共享不会把 owner 的 Bot 变成执行服务，也不会放大其权限。
- **调度**：`scheduler_jobs` / `delivery_slots` / `mail_outbox` 仍只在 origin Host 由 Bot/owner 的流程领取与投递；共享访问不改变 `maxConcurrentWorkersPerHost/PerBot`，不新增 grantee 并发调度维度（若未来 chat 需要限流，另在共享入口加 rate limit，不占 scheduler 名额）。
- **路由**：`resolveBotHost` / `resolveHost` 是唯一执行主机路由入口（S8b）；共享读/写用记录自身的 `hostId` 定位 Bot，不从客户端入参接受任意 `hostId` 访问他机 Bot；跨主机 Relay 只是把已鉴权命令转给 origin（T3），不在对端 host 执行；worktree 破坏性操作保持 host-qualified + owner-only，grantee 无入口。

### 7.4 幂等与冲突（CAS / 乐观锁）

| 场景 | 幂等键 / requestId | 冲突与恢复 |
|---|---|---|
| 创建分享 | `idempotency_keys` scope `remote:share.create` + 客户端 `requestId`；记录摘要指纹（hostId/botId/grantee/role/expiresAt） | 同 requestId 同参返回首次结果；异参 `bots/conflict`；同 `(botHostKey, granteeKey)` 已有 active/pending 时返回已有 share 或 `bots/conflict`（拍板） |
| 创建邀请 | scope `remote:share.invite-create` + `requestId` | 同 requestId 幂等；tokenHash 唯一；token 明文不落库/日志 |
| 撤销分享 | scope `remote:share.revoke` + `requestId`；`expectedRev` 必填 | `expectedRev != rev` → `bots/conflict` details `{ rev, entity:'bot_share', shareId }`；已 revoked 同 requestId 幂等返回当前状态；新请求对已 revoked 返回 conflict 或幂等成功（按现有状态机约定） |
| 兑换邀请 | scope `remote:share.accept` + `requestId`；写链内 CAS `invite.state:'pending' → 'accepted'` 与 `share.state:'pending' → 'active'` | 并发只一个成功；重复同 requestId 返回首发结果；同 token 新 requestId 返回 `bots/conflict` 或不泄露存在性；过期/错误 token `bots/forbidden`（恒定时间比较） |
| 撤销传播 | 写后调用 `ctx.remoteAccess.invalidate(principal?)` | Gateway 每次 decide 重读 `bindings()`（不缓存）；事件流下一次检查/下一次列表 `allows` 即拒绝；在途已发出的响应不可收回（明确写入文档/测试） |
| 列表过滤 | 无写；每次调用 `allows({ kind:'bot', id })` 重算 | 不缓存授权；`unknown-state`/索引不可用时 fail closed |
| 跨主机投递（T3） | `shared_delivery_queue.idempotencyKey = <originHostId>:<shareId>:<clientEventId>`；重放复用同一键 | at-least-once；origin `idempotency_keys`/`expectedRev` 吸收重复；冲突不自动覆盖，回 `bots/conflict`/`bots/upstream-unavailable` |
| 存储未知状态 | 沿用 `isUnknownStateError` | 结果未知不盲目重试：立即隔离、停止读写、关闭重开 domain 后再继续 |

- 所有共享写遵循「先校验 `expectedRev`/状态 → 共享串行写链内写记录与 `bot_events` → 更新内存索引 → `invalidate` → 发 `dshBots/changed`（scope 可为 `share` 或复用 `bot`，不泄正文）」；不跨服务直写表、不绕过唯一写入口。
- 共享记录变更不改 `activity_sidecar.rev`，不顺带修改 BotRecord；`bot_events.rev` 仅审计。

## 8. 失败与降级

- **能力开关**：草约新增 `Config.sharing = { enabled: false, ... }`（S8c 不加 schema）；默认 `enabled: false` 时共享相关方法全部返回 `bots/not-ready` details `{ service: 'sharing', reason: 'sharing-disabled' }`，不注册 policy，现有 owner-only 行为与 S8b 完全不变；尝试启用但缺少 `remoteAccess` 时预检告警/拒绝激活共享子能力（不阻塞插件整体激活，owner-only 仍可用）。
- **`remoteAccess` 缺失**（CLI/ACP 或不含 Gateway 的组合）：`watchOptionalServices` 已观察该可选服务；缺失时共享管理读/写返回 `bots/not-ready`（`service: 'remoteAccess', reason: 'remote-access-unavailable'`），UI 隐藏共享入口；不退回「所有人都是 owner」。
- **principal 无 policy / 无身份**：Gateway 对非 owner `remote-access/denied`（`no-allow`）；提供方 policy 失败为 `policy-failed`；插件不捕获后放行，不把未知 principal 当 owner。
- **撤销/过期**：下一次调用被 Gateway/handler 拒绝为 `bots/forbidden`（reason `share-revoked`/`share-expired`）；列表不再返回；事件转发停止；已缓存/已加载的页面由客户端下次刷新收敛。
- **执行主机不可达**：沿用 S8b 5s 投影降级/stale 标记：共享只读视图显示 stale/空，不把远程路径当本地路径、不回落 local 执行；共享访问者不能触发执行主机的创建/恢复。
- **DSH 无 Relay/Cloud**：阶段 3 入口返回 `bots/not-ready`（`relay-unavailable`/`cloud-staging-unavailable`）；离线时没有本地暂存自动重放；若未来有 `shared_delivery_queue`，发不出去停在 `waiting`/`not_sent` 并标死信，不冒充已送达。
- **邀请/安全失败**：错误 token 统一 401 风格 `bots/forbidden` + 限流，不区分「不存在/已过期/已使用」防枚举；token 只出现一次；日志/事件/错误 details 不含 token/邮箱明文/正文。
- **存储失败**：`unknown-state` 按既有隔离规则处理；共享索引重建失败 fail closed，所有非 owner 拒绝直到恢复；不吞异常为空 catch。

## 9. 对现有代码的最小预留点（只列文件与位置，S8c 不改）

> 行号基于当前基线（含 S8b），实现时以符号为准；本表只是改动落点清单，**本文档不改这些文件**。

| 文件 | 现状位置（符号） | L3 实现时的最小预留/改动点 |
|---|---|---|
| `plugins/dsh-bots/src/host/domain.ts` | `dshBotsGlobalSchema`（global 单例）；`dshBotsDomain`（`version: 1`、per-record、20 表）；`bot_shares` 占位表（`looseTable({ shareId, botId, createdAt })`） | 按 §5 扩 `bot_shares` 可选字段、新增邀请表/阶段 3 表（若启用）；保持旧最小样例 roundtrip；`bot_share_*` 不设必填 |
| `plugins/dsh-bots/src/shared/constants.ts` | `BOTS_STORAGE_DOMAIN`、`BOTS_STORAGE_VERSION`；服务键常量（`MATTER_BOT_PROJECTION_SERVICE`…`BOTS_GROUPS_SERVICE`） | 未来加 `BOTS_SHARES_SERVICE = 'matterBotsShares'` 等常量；版本号遵循 §5 迁移策略，S8c 不动 |
| `plugins/dsh-bots/src/shared/remote-types.ts` | `BotSummaryDto.hostId?`、`BotDetailDto.sharesCount?`（注释已标 sharing 未实现）、`ActivitySummaryDto.hostId?`、`WorkerRunDto.hostId?`、`CreateBotRequestDto.hostId?` | 按 §7.1 追加共享 DTO（可选字段，不破坏旧客户端）；`sharesCount` 由 BotRegistry/Activity 读模型派生 |
| `plugins/dsh-bots/src/shared/host-identity.ts` | `LOCAL_HOST_ID`、`normalizeHostId`、`parseHostId`/`validateHostId`、`botHostKey`、`worktreeHostKey`、`worktreeIdentityKey` | 追加 `shareKey(hostId, shareId)`、`granteeKey(grantee)`（host-qualified 共享身份延伸）；复用已有 host 校验，不新增 host 类型 |
| `plugins/dsh-bots/src/shared/error-codes.ts` | `BOT_ERROR_CODES`（12 个稳定码） | 草约优先复用既有码 + details reason（§7.2）；如拍板新增 `bots/share-*`，只追加不改旧码 |
| `plugins/dsh-bots/src/host/remote.ts` | `principalOf` 导入；`RemoteErrorDetailsMap`；`BotAdminService`；全部 `@Remote('...')`（目前仅端点名、无 `resources`）；`requireOwner()`（`principalOf(this.ctx.invocation) !== undefined` 即拒绝）；`openDomain()` | 按方法区分 owner-only 与资源级：读方法加 `@Remote(name, { resources: { bot: ... } })`，列表方法用 `ctx.get('remoteAccess')?.allows` 过滤；写方法保留 `requireOwner()`；新增共享管理方法与/或 `BotShareService`；错误映射复用/扩展 details |
| `plugins/dsh-bots/src/host/services.ts` | `REQUIRED_SERVICES`；`OPTIONAL_SERVICES`（已含 `remoteAccess`，仅观察）；`watchOptionalServices` | 共享功能用 `isAvailable('remoteAccess')` 判定降级；policy 注册放在 `ctx.inject(['remoteAccess'], scope => scope.remoteAccess.registerPolicy(...))` 的 effect 内，卸载自动注销 |
| `plugins/dsh-bots/src/host/index.ts` | `apply` 中 `watchOptionalServices(ctx)`、各服务实例化、`new BotAdminService(ctx, {...})`、`ctx.effect` 装配 | 未来创建 `BotShares` 服务并在 `ctx.effect` 持有；注册 policy 前检查 `sharing.enabled` 与 kind 未占用；共享索引随领域 open/close 生命周期管理 |
| `plugins/dsh-bots/src/host/registry.ts` | `getSnapshot()`、`getBot(botId)`、`getBotByHost(hostId, botId)`、`createBot`、`ensureHomeSession`、`requireBotByHost`、`botsByHost`（`botHostKey`）并按 host 过滤 folder 占用 | grantee 视角的读模型过滤（只给共享 Bot、裁剪敏感字段）；校验 `share.hostId === bot.hostId`；不把 grantee 的 `homeSessionId` 写进 `BotRecord`；共享不改 Bot 写入口 |
| `plugins/dsh-bots/src/host/activity.ts` | `buildSummary`（从 Bot 行派生 `hostId`，缺省 `local`）、`getActivityDetail`、`getBoard` | grantee 读路径按 `allows`/共享 Bot 过滤；为 `getActivity`/`answerBlocker` 的资源 reader 提供同步 `botIdOfActivity`（若不做同步索引则改 handler 内校验并专项测试） |
| `plugins/dsh-bots/src/host/worker.ts` | `WorkerRunRecord.hostId`、`startRun` 的 host 校验与 adapter 限制、`workerRunDto`（`hostId`） | 共享只读列表过滤；不向 grantee 开放 start/stop/retry/send；若未来带共享归属展示，只用现有 `hostId` |
| `plugins/dsh-bots/src/host/worktree.ts` | `WorktreeInfo.hostId/identity`；`storageKeyOf`（非 local key 含 host）；`list`/`preflightRemove`/`remove` 的 hostId 过滤 | 共享只读视图经 Bot 归属过滤，不新增权限列；破坏性入口仍 owner-only + host-qualified |
| `plugins/dsh-bots/src/host/exec-host.ts` | `resolveHost`、`resolveBotHost`、`resolveBotHost` 的 `execHost.enabled/aliases` 预检 | 共享路由复用唯一入口，禁止从请求入参取 `hostId`；执行主机缺失/禁用时的既有错误码复用 |
| `plugins/dsh-bots/src/host/config.ts` | `Config` 的 `execHost` schema、`validateExecHostConfig`、`apply` 预检 | 未来追加 `sharing = { enabled: false, ... }` 与 `validateSharingConfig`（同 S8b 预检风格）；S8c 不加字段 |
| `plugins/dsh-bots/src/client/**` | `BotsStore`/`BoardStore`/`BotDetailDialog` 等只渲染 owner 视图；`ctx.remoteAccess` 有 Client 面 Hook（`source`/`whenResourceAccess`/`useRemoteAccess`） | 共享 UI 另立单据：用 `source('bot', botId, action)`/`whenResourceAccess` 隐藏无权项，grantee 视图不显示管理写口；`sharesCount` 可先只读展示 |
| `plugins/dsh-bots/test/**` | `test/domain.test.ts`（`bot_shares` 表清单与最小样例）、`test/exec-host.test.ts`（S8b host 隔离） | 未来新增 `test/share.test.ts`（fake remoteAccess/allows/policy、revoke/expire/CAS/invite/拒绝面）与隔离 DSH profile 验证；保留旧 236+ 测试不回归 |
| `plugins/dsh-bots/README.md` | 顶部说明与 S8b 节（owner-only、`bot_shares`/L3 未启用）；已增补 S8c 设计链接 | 实现阶段把 S8c 节与证据补进 README；本 S8c 只增链接 |

## 10. 分期路线与转实现触发条件

| 阶段 | 范围 | 进入触发条件（全部满足或明确拍板） | 交付与退出 |
|---|---|---|---|
| **阶段 0：S8c 仅设计（本期）** | 本文档 + 最小 README 链接 | 老板批准 B 计划收尾，确认只预留不实现 | 本文档通过门禁；不改运行时/迁移/profile；未做/待拍板清单明确 |
| **阶段 1：同 Host 只读共享（T1）** | `bot_shares` 扩列 + `bot_share_invites`、`BotShares` 服务与内存索引、owner-only 管理 Remote（create/list/revoke/accept 走 DSH/邀请设施）、policy 注册、`bot` 资源声明与 `read` 角色、列表/详情 `allows` 过滤、事件转发 resources、撤销/invalidate、审计 `bot_events`、配置开关 `sharing.enabled=false` 默认 | DSH 提供可用的非 owner principal 签发（或明确接受仅 owner 代兑换邀请的替代方案）；产品确认共享需求与 read 可见字段；`dsh-api-remote-access` 与 generator 对 `resources`/`TypertResourceMap` 在目标 DSH 版本可用；隐私/权限评审通过 | 非 owner 只读看到共享 Bot 与过滤后的活动；owner-only 与 S8b 零回归；撤销即时生效；roundtrip/迁移/隔离 profile 验收通过 |
| **阶段 2：`chat` 角色与体验** | `chat` 角色（`answerBlocker` + 受控 Home 消息）、事件/审计完善、限制/审计与 UI 共享管理入口、侧栏/看板 grantee 视图与资源鉴权隐藏 | 阶段 1 稳定；确定 `chat` 写边界与消息入口方案；UI 评审；共享频度/限流需求 | `chat` 仅能回答未绑定 human blocker/发受控消息，所有管理/执行面仍拒绝；事件不泄正文；真实隔离浏览器验收 |
| **阶段 3：跨主机共享/离线暂存（T3）** | `shared_bot_hosts`、`shared_delivery_queue`、投影游标/只读镜像、命令转发到 origin、离线暂存与死信 | DSH 提供 Relay/Cloud 暂存设施或批准自建协议；真实跨主机共享需求与安全评审；阶段 1/2 已上线且 origin 单写源稳定 | 只允许 origin 单写与可重放暂存；离线不覆盖 origin；冲突按 `expectedRev`；无 Relay 时明确降级拒绝 |

- **转实现的总原则**：任一阶段开始前先把该阶段契约回填主规格 §16 并评审（§18.5），再改运行时；不在 S8c 文档阶段提前写半成品代码或迁移。
- **不进入 v1 验收**：本文档反复确认 L3 不在 v1 验收；S8c 自身的退出只看本文档与最小链接。

## 11. 验收标准

### 11.1 本期（S8c）验收

1. 新文档 `.agents/specs/2026-12-26-matter-bots-s8c-shared-l3-reservation-design.md` 存在，结论用中文，覆盖共享目标、与 L1/L2 关系、只预留理由、表结构草约、接口草约、身份权限、幂等冲突、失败降级、最小预留点、分期触发条件、验收与风险。
2. 改动范围仅新增本文档 + `plugins/dsh-bots/README.md` 一处链接；`git diff --name-only` 不包含 `plugins/dsh-bots/src/**`、`test/**`、迁移、`cordis.patch.yml`、根配置、其它插件、真实 profile；不触碰主 worktree 在途改动。
3. 根文档门禁通过：`pnpm run verify-md-wrap`、`pnpm run verify-md-links`、`pnpm run verify-doc-budgets`；附加检查新文档涉及的 `verify-doc-refs`、`verify-concrete-terms`、`verify-mermaid`、`verify-repository-references` 通过（不引入失效链接/裸提交号/禁用词/坏的 mermaid）。
4. 草约事实与本基线一致：host-qualified `hostId`、`botHostKey`/`worktreeIdentityKey`、`bot_shares` 占位与 `sharesCount`、`remoteAccess` 可选观察、`requireOwner`/`@Remote` 未声明 resources、DSH 无账号共享/Relay 设施、`registerPolicy` kind 唯一与同步 `bindings` 限制。
5. 明确列出「未做/待拍板」项（§12），并给出推荐默认值与转实现触发条件。

### 11.2 未来实现阶段验收（预先登记，供实现单据引用）

- **存储**：`bot_shares`/`bot_share_invites`（以及阶段 3 表若启用）schema roundtrip；旧 `bot_shares` 最小样例读回；`rev` CAS 冲突 `bots/conflict`；唯一约束（同 bot+grantee 仅一条 active/pending）；若升 v2 有 `compatibleVersions`/升级指南与迁移回滚；`unknown-state` 隔离重开；不存明文 token。
- **权限**：owner 永远放行；无 share 的非 owner 对所有 `dshBots` 方法被 Gateway/`requireOwner` 拒绝；`read` 仅能调用只读矩阵且列表只含共享 Bot；`chat` 仅新增 `answerBlocker`（不包含任何 owner-only 写/管理/执行）；`getBoard` 不带 `botId` 时逐项过滤不漏数据；跨主机 `share.hostId !== bot.hostId` 拒绝；提权/预算放宽/Bot 写/Worker 管理全部拒绝；失败 fail closed。
- **生命周期**：邀请一次性（过期/错误/重放/并发的行为符合 §7.4）；撤销后下一次调用与事件转发立即拒绝（在途响应不保证收回的语义有测试）；`invalidate` 被调用；`sharesCount` 与列表一致；`bot_events` 审计完整且无敏感内容。
- **事件与路由**：`dshBots/changed` 仅向有权 bot 的 grantee 转发相关事件；无 `botId` 全局事件不转发；执行主机与 origin 状态仍按 S8b 单写源（`worker_runs`/Activity/outbox 留 origin）；无 Relay 时阶段 3 入口明确降级而不是本地暂存。
- **隔离与隐私**：隔离 DSH 0.4 profile（不触碰真实 profile/账号）用 fake non-owner principal/remoteAccess 验证接入；非 owner DTO 无 `homeDir`/transcript/SOUL 全文/密钥；日志/错误/事件不含 token/正文；现有 owner-only 与 S8b 测试全绿。
- **Go/No-Go**：上述测试与评审通过且主规格 §16 已回填，才可把 L3 从预留转为实现；不满足时继续停留在文档预留。

## 12. 风险与待拍板项

### 12.1 风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| DSH 上游设施缺位或变化 | 无账号共享/邀请/Relay；`PrincipalMap`、`@Remote resources`、`registerPolicy` 行为可能随 DSH 版本变化 | 实现前按 DSH upgrade guide 逐条核对安装版；草约不绑死内部线协议；阶段 1 依赖的最小设施单独列出 |
| policy kind 冲突 | `registerPolicy` 同 kind 第二次注册抛错；`matter-member`（auth-host）与 `share-viewer`（实验 liveshare）已存在 | 使用独立草约 kind `bot-share-grantee`；实现前检查所有已加载插件的注册；若 DSH 提供统一账号 kind 则改由其签发/组合 |
| 同步 `bindings()` 与持久数据不一致 | policy 要求同步返回，域存储是异步；内存索引与磁盘可能短暂不一致或索引损坏 | `BotShares` 服务维护索引、写后更新并 `invalidate`；打开域重建；异常 fail closed；测试覆盖重启重建与 unknown-state |
| 共享权限放大/旁路 | 误把 `chat` 扩大为写 Activity/Worker/Robot 管理，或列表未逐项 `allows` 过滤导致越权读 | 方法矩阵与测试逐项对照 §6.2/§11.2；owner-only 写保留 `requireOwner` 纵深；不新增模型工具；review 门禁 |
| 隐私字段暴露 | 只读投影含 `homeDir`、`soulPreview`、事件摘要、worker summary、hostId 等 | §6.4 字段裁剪清单作为待拍板项；共享 DTO 走白名单与有界字段；测试断言敏感字段不出现在非 owner DTO/日志/事件 |
| 撤销传播的时效与在途请求 | Gateway 每次 decide 重读 bindings，但已发出的响应、已打开的本地缓存无法收回；事件转发有延迟 | 明确语义与 UI 刷新兜底；撤销后 `invalidate`；测试覆盖下次调用/下一次列表/下一次事件；不承诺强撤回 |
| 跨主机离线暂存与冲突 | 离线队列可能重复投递、乱序或覆盖 origin；无 Relay 设施 | 单写源 origin、`expectedRev`/`idempotencyKey` 去重、at-least-once、冲突不自动覆盖、无设施拒绝启用；阶段 3 单独评审 |
| Typert 生成与 DSH 版本 | 仓库 generator 声明 0.3.0-rc.2（devDependency），插件依赖锁 0.4.0-alpha.1，当前 worktree 未安装插件依赖；`resources` 选项虽在 generator 中识别，但未在安装版完整往返验证 | 实现前在已装依赖环境做一次最小 `@Remote(..., { resources })` + `TypertResourceMap` 生成与类型往返；必要时升级 generator 并保持 wire 形状 |
| 旧数据/版本漂移 | `bot_shares` 已有最小行 `{ shareId, botId, createdAt }`（无 hostId/role/state）；若实现时把字段设必填会让旧行被 `storageDomain.open` 拒绝 | 新字段全部可选 + 读取归一（hostId 缺省 local、缺省 role 不授权）；v1 additive 优先；破坏性变更走 v2 + `compatibleVersions` + 升级指南 |
| 审计 actor 伪造/枚举 | 共享操作需区分 owner/bot/share actor；错误信息可能成为 share/invite 存在性 oracle | actor 记 `external` + `share:<shareId>`；不存在与无权统一返回；错误 token 恒定时间比较与限流 |

### 12.2 待拍板项（带推荐默认）

| # | 待拍板 | 推荐默认（S8c 草约取的默认） |
|---|---|---|
| 1 | 非 owner principal kind 与身份来源：独立 `bot-share-grantee` vs DSH 未来通用账号 principal vs 复用实验 liveshare `share-viewer` | 等 DSH 提供账号/邀请设施；草约占位独立 kind，不复用已占用的 `matter-member`/`share-viewer`；实现前再映射 |
| 2 | 邀请兑换入口：由 DSH 邀请/账号设施兑换后写 share，还是 `dshBots` 暴露 `acceptBotShareInvite` 受限入口 | 优先 DSH 设施；不把匿名 token 接口暴露为新攻击面 |
| 3 | `read` 角色可见字段（`homeDir`、`soulPreview` 截断、`homeSessionId`、`whoCanAsk`、worker/事件摘要） | 隐藏 `homeDir`/`homeSessionId`/SOUL 全文，保留名称/头像/用途摘要/Activity/Worker 摘要与 `hostId` |
| 4 | `chat` 角色写边界：仅 `answerBlocker`，还是加受控 Home 消息/创建活动；是否允许写 Activity 状态 | 只开放 `answerBlocker`（未绑定）+ 受控 Home 消息；不允许直接写 Activity/Worker/任何管理；创建活动/派工仍由 Bot 自主 |
| 5 | 共享是否覆盖群聊/自动化读写 | 不覆盖；保持 owner-only，未来另评 |
| 6 | 重复创建同 grantee share、撤销已撤销 share、同 token 新 requestId 的幂等/冲突细节 | 同 requestId 幂等；重复同 grantee 返回已有 share 或 `bots/conflict`；同 token 新 requestId 返回 `bots/conflict` 不泄存在性 |
| 7 | 迁移策略：保持 v1 additive 还是升 v2 + compatibleVersions（取决于实现时 storageDomain 对新增表要求） | 优先 v1 可选字段（旧最小样例兼容）；新增表若被要求版本变更再走 v2 并补升级指南 |
| 8 | 阶段 3 跨主机共享/离线暂存的设施归属：等 DSH Relay/Cloud 还是自建；是否真的需要 | 等 DSH 设施与真实需求；无设施时明确降级拒绝，不在本机偷偷暂存 |
| 9 | 是否新增 `bots/share-*` 错误码，or 复用现有 code + details reason | 复用现有 `bots/forbidden`/`bots/conflict`/`bots/not-ready`/`bots/limit-exceeded` + details reason，减少旧客户端分支 |
| 10 | UI 共享入口/被授权人视图的分期与形态 | 不在 S8c；阶段 2 另立 UI 单据，用 `ctx.remoteAccess` Client hooks 隐藏无权项 |

## 13. 参考与证据

- 主规格：[Matter Bots 规格说明](2026-12-24-dsh-orchestration-bot-plugin-design.md)（§16.19 跨设备 Bot 与执行主机、§16.20 工作树 host-qualified 身份、§16.6 表清单、§16.14 错误与幂等、§16.15 保留与迁移、§16.17 非目标、§18.2 S8c 行、§18.4 v1 裁剪线）。
- 现状：[dsh-bots README](../../plugins/dsh-bots/README.md)（S8b 节、存储域、Remote 契约、owner-only 权限说明）、[S8b 审查报告](../../plugins/dsh-bots/audit-2026-12-26-s8b-report.md)（远程执行/状态留 origin/hostId/真实环境限制）。
- 相关契约：[identity.md](../../docs/subsystems/identity.md)（`matter-member` policy 与 `remoteAccess` 使用方式）、[agent-channel.md](../../docs/subsystems/agent-channel.md)、[orca-interop.md](../../docs/subsystems/orca-interop.md)、[docs/AGENTS.md](../../docs/AGENTS.md)（文档规范与预算）。
- DSH 0.4.0-alpha.1 安装版只读核对（本 worktree 不安装插件 `node_modules`，核对来自安装包源码与 README）：`@deepseek-ai/dsh-api-remote-access`（`registerPolicy`/`allows`/`invalidate`/`decide`/snapshot）、`@deepseek-ai/dsh-typert-protocol`（`TypertResourceMap`/`@Remote` `resources`/`principalOf`）、`@deepseek-ai/dsh-experimental-liveshare`（`share-viewer` 非 owner principal 先例，实验包）；`@deepseek-ai/dsh-typert-generator` 0.3.0-rc.2 的 `@Remote` options 解析支持 `resources`，插件依赖锁定 0.4.0-alpha.1，实现前需在已装依赖环境做生成往返验证。
- 当前插件内已核对位置（只列不改）：`src/host/domain.ts`（`bot_shares` 占位）、`src/shared/remote-types.ts`（`sharesCount` 预留）、`src/shared/host-identity.ts`（`botHostKey`/`worktreeIdentityKey`）、`src/host/remote.ts`（`requireOwner` 与无 `resources` 的 `@Remote`）、`src/host/services.ts`（`remoteAccess` 可选观察）、`src/host/index.ts`（服务装配）。
