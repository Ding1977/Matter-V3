# Matter 架构 v3：服务端为真相、前后分离、多人协作

> **性质**：调研 + 架构规划。v2 只作参考，不作为 v3 的约束。
> **调研基线**：`dsh-forge` main `4c95c0a1`（2026-12-10）；DSH `0.2.3-alpha.4`。
> **结论口径**：先给判断，再给证据；数字均可在附录命令复核。

---

## 0. 结论先行

| # | 结论 |
|---|---|
| 1 | **v2 的后端分层已经成立，但 v2 的部署前提已经过时。** v2 假设「单机、单写者、本机浏览器」；v3 要面对「多客户端、多用户、一个服务端」。 |
| 2 | **v3 的第一原则：服务端是唯一真相与唯一写者。** 客户端不持有域规则、不直接读存储、不把本地文件当真相。 |
| 3 | **数据层从「一条记录一个 JSON」转为「SQLite 事务库」。** JSON 退为导入/导出格式；活动流、搜索、边表继续留在 SQLite，并与业务表同库同事务。 |
| 4 | **多人协作不是加一个「用户表」，而是加三件事：身份与权限、实时事件、并发控制。** 三者缺一，协作都会退化成「互相覆盖」。 |
| 5 | **协作第一版不做 CRDT。** 用「服务端权威 + 行 revision + 块级操作 + 事件流」覆盖绝大多数协作；只有「同一段落同时输入」成为真实需求时，才在文档正文引入 Yjs。 |
| 6 | **前后分离是构建与部署的分离，不是把 Cordis 拆掉。** 客户端仍是 Cordis client 插件树，但独立构建、独立部署、只通过生成的 RPC 契约与事件流访问服务端。 |
| 7 | **单部署 = 单工作区，多成员。** 先不做多租户 SaaS；schema 预留 `workspace_id`，未来加隔离不必重写业务表。 |
| 8 | **v3 保留 v2 的四条铁律（R1–R4），并补 R5–R21。** 客户端越界、控制器绕过鉴权、实时事件越权、绕过存储层写库、md/blocks 转换失真、按物种授权、会话冒充真相、外部入口越权，都必须能被门禁判红。 |
| 9 | **正文契约取 md，块是真相。** 对外与 Agent 读写正文用 markdown；存储与富编辑器以块树为准，md 是同一份正文的物化投影。 |
| 10 | **单的产出物落到有层的家里。** 长产出物是文档树中的文档；单只放链接、摘要与验收引用，不再承载长文。 |
| 11 | **Agent 与 Human 同等身份。** 权限只看角色、资源与令牌 scope，不按「人 / Agent」分支。 |
| 12 | **不建自有评审域。** REV / Run / verdict 全部取消；代码评审接入 DSH 的评审技能与流程，Matter 只保存评审产出的文档与链接。 |
| 13 | **Agent 协作不是聊天，是五个面的链接。** session、document、issue、timeline、todo 各有真相与投影；外部通过 MCP/HTTP/ACP/Webhook/Plugin 接入，全部映射为成员与 scope。 |

---

## 1. v2 回顾：规划了什么，实际做到什么

### 1.1 v2 的两份规划

| 文档 | 主张 | 性质 |
|---|---|---|
| `specs/matter-refactor-architecture-2026-11-15.md`（DOC-512） | 后端重写：Cordis、seam 三角色、JSON per-record、SQLite 活动流/搜索、zod schema、28 种块、BlockNote | 后端总规划 |
| `docs/memory/matter-architecture-v2-2026-12-03.md` | 后端已建成 L1–L3；客户端必须继承后端契约；`ui-matter` 收口；R1–R4 | 后端 + Client 合并规划 |
| `specs/matter-p0-skeleton-plan` / `p2-entity-domain` / `p3-blocks-editor` | P0 骨架、P2 实体域、P3 块引擎的执行计划 | 执行计划，多数已落地 |
| `specs/matter-product-maturity-plan.md` | 产品成熟度六阶段：块级同步、格式门禁、状态门禁、Agent 可见、文档生命周期、记忆 | 产品能力规划，部分落地 |
| `specs/matter-review-orchestration-plan.md` | 评审体系：Run 与 REV 分离、分级 flag、verdict 门禁 | **已取消**；评审接入 DSH 代码评审，不建自有评审域 |

另有一份不可演绎的输入：`docs/memory/matter-product-definition-2026-11-15.md` 记录了老板口述的产品定义——「Matter 是数字世界与物理世界的连接器，是人类和 agent 协作的工具」。v3 不重新定义产品，只让架构服务这句话；「人类和 agent 协作」正是 v3 多用户与 Agent 身份的来源。

v2 的核心贡献不是某张表，而是三条原则：

1. **seam 三角色**：Definition / Provider / Consumer，缺一角不算接上。
2. **域规则只有一个家**：状态词表、字段 schema、排序规则都在业务包。
3. **Client 只做渲染、交互、装配**：类型从后端 `import type`，数据走 `ctx.remote.*`。

### 1.2 现状核对（2026-12-10）

| 项 | v2 计划 | 现状 | 证据 |
|---|---|---|---|
| 包数量 | v2 计划约 28 个包 | **31 个**（含 canvas/code 等既有域） | `ls packages/*/*/package.json` |
| 存储接缝 | storage / -json / -domain / -journal / -media | 前四件已建，**`storage-media` 仍缺** | `ls packages/storage` |
| 业务域 | issue / project / document | 三域 Store 已建 | `packages/pm`、`packages/kb` |
| 接口层 | issue / document / project / llm controller | **project-controller 仍缺**；issue 13 个 `@Remote`，document 4 个 | `ls packages/api` |
| 工具面 | tool-issue / tool-doc | **仍缺**；现有 `tool/canvas`、`tool/codegraph` | `ls packages/tool` |
| 用户系统 | identity/authorize + orgs | **整组未建** | `ls packages/identity` → none |
| 信息系统 | interaction/events + mailbox + subscriptions | **整组未建** | `ls packages/interaction` → none |
| Client 收口 | `ui-matter` 一个入口 | 已合并；issue/document 两个 kind 在真机 | `packages/client/ui-matter/src/client/apply.ts` |
| Client 继承 | 从 `@matter/issue` / `@matter/document` 取类型 | **已修**：client 已 `import type` 后端，文档状态走 `@matter/vocab` | `issue/contract/issue.ts`、`document/detail/property-defs.ts` |
| 数据真相 | JSON per-record + SQLite 活动流/搜索 | 已按此实现 | `packages/storage/storage-json`、`packages/storage/storage-journal` |
| 运行形态 | 本机 Host，单写者 | `apps/host` 只监听 `127.0.0.1`；启动 token → 签名 Cookie；principal 缺省 `owner` | `apps/host/src/server.ts:96`、`auth-provider.ts`、`assembly.ts:246` |
| 新树浏览器 UI | v2 删 `apps/web` 后未重建 | **新树没有可独立启动的 Web UI**；`apps/` 只有 `host`。生产入口仍是旧树 3210（据 `.agents/notes/pending-two-machine-setup.md`，2026-12-10） | `ls apps`；`apps/host` 仅 `/api` |
| 正文模型 | blocks 单槽 → **md + blocks 槽** | issue 记录 `{props, blocks}`，另有 `props.body` md 镜像；document `{props, blocks}`；blocks→md 有损导出，**服务端 md→blocks 解析器不存在**（客户端只有按空行切段的展示转换） | `packages/pm/issue/src/spec.ts:156`、`packages/kb/document/src/spec.ts:161`、`packages/storage/blocks/src/export-md.ts`、`packages/client/ui-matter/src/client/issue/contract/body-bridge.ts` |
| 鉴权 | owner / agent / system | `IssuePrincipal` 有 `agent` 档，且存在 agent 专用拒绝规则（`status→done`、trash、purge） | `packages/pm/issue/src/capability/decide.ts:61` |
| 文档层级 | 文档库 | `DocProps` 无 parent/folder 字段；文档是平铺列表 | `packages/kb/document/src/spec.ts:74` |
| 产出物规则 | 长产出物进文档库，单里贴引用 | 规则已写在流程文档，但**文档库没有层级，也没有 issue→doc 链接实体** | `docs/project-linmo-rules.md:65` |
| Agent 协作面 | session / timeline / todo | 新树无 session / timeline / todo controller；旧树有 `dispatch_link`、session projection（含 `todos`）与 `todo/update` 归一 | `forge-pm/lib/dispatch-link.js`、`forge-pm/lib/session-projection-bridge.js`、`forge-agents/lib/run-events.todo.test.js` |
| 外部接口 | MCP / HTTP / ACP / Webhook | 旧树 `matter-mcp.mjs` 只有 issue / doc / auth / watch 四个工具；新树无 MCP server | `forge-pm/mcp/matter-mcp.mjs` |

**判断**：v2 的「后端分层 + Client 继承」已经兑现；v2 的「单机单用户 + 本机浏览器」没有兑现成产品形态。v3 要解决的不是再分一次层，而是把已经分好的层放到一个真正的服务端部署里。

**「blocks 变更为 md + blocks 槽」怎么读**：记录同时保留 md 与 blocks 两个面，但方向必须定死——**md 是对外契约，blocks 是正文真相**。v3 不再让 md 与 blocks 各自当真相，也不允许两套写路径静默互相覆盖；详见 §5.4。

### 1.3 v2 的五个前提在 v3 不再成立

| # | v2 前提 | v3 现实 | 后果 |
|---|---|---|---|
| 1 | 单机、单写者、本机浏览器 | 多设备、多浏览器、未来多用户 | 启动 token 与 `owner` 单身份不够 |
| 2 | 一条记录一个 JSON，单进程内存表 | 多请求并发、跨实体事务 | 文件级原子写无法保证「工单 + 评论 + 通知」同成同败 |
| 3 | Client 是 Host 注入的附属 UI | 前端要独立构建、独立部署 | 需要稳定的网络契约与客户端数据层 |
| 4 | 身份只有 owner / agent / system | 需要用户、成员、角色、邀请、令牌 | 需要真正的身份域与权限判定 |
| 5 | 明确不做多人实时协作 | 评论、通知、指派、同时编辑 | 需要事件流、presence、并发控制 |

**v2 明确写过的「不为以后可能的多用户预留抽象层」，在 v3 作废。** 这不是推翻 v2 的判断，而是 v2 的服务对象变了。

### 1.4 v3 已拍输入（本轮）

| # | 决策 | 含义 | 对 v2 的处置 |
|---|---|---|---|
| 1 | **正文契约取 md，块是真相** | 对外与 Agent 读写正文用 markdown；存储与富编辑器以块树为准 | 取代 v2「blocks 单槽 + body 镜像」的临时形态，md 成为正式契约 |
| 2 | **单的产出物落到有层的家里** | 长产出物是文档树中的文档；单只放链接、摘要与验收引用 | 文档域新增层级与 issue→doc 链接；单不再承载长文 |
| 3 | **Agent 与 Human 同等身份** | 权限只看角色、资源与令牌 scope，不按物种分支 | 作废 v2 `IssuePrincipal(agent)` 的专用拒绝规则 |
| 4 | **评审取消，接入 DSH 代码评审** | 代码评审由 DSH 的评审技能/流程执行；Matter 只存输出文档与链接 | 不建 REV / Run / verdict / 分级 flag；旧 REV 只读归档 |
| 5 | **Agent 协作接五个面** | session / document / issue / timeline / todo 全部打通，并开放外部扩展接口 | 不另建 agent runtime；复用 DSH Session、工具面与事件 |

这五条是 v3 的固定输入，不再作为待拍项。下文的数据模型、接口、迁移与门禁都按它们展开。

---

## 2. v3 目标与边界

### 2.1 目标

| # | 目标 | 可观察结果 |
|---|---|---|
| 1 | **服务端真相** | 任何客户端刷新后看到同一份数据；关掉浏览器不丢数据 |
| 2 | **前后分离** | 前端静态产物可独立构建；服务端只提供 API、事件流与静态入口 |
| 3 | **多人协作** | 两个不同账号可同时工作；指派、评论、通知、@ 提及可用 |
| 4 | **并发不丢数据** | 两人改同一条记录，冲突被明确拒绝并给出当前值，不静默覆盖 |
| 5 | **权限在服务端执行** | 改前端隐藏按钮不等于有权限；越权请求返回结构化拒绝 |
| 6 | **可运维** | 登录、备份、恢复、审计、限流、健康检查有明确入口 |
| 7 | **产出物有家** | 长产出物是文档树中的文档；单只放链接、摘要与验收引用 |
| 8 | **Agent 可协作** | session / document / issue / timeline / todo 可链接；外部经 MCP/HTTP/ACP/Webhook/Plugin 接入 |

### 2.2 非目标（本版不做）

| 不做 | 理由 | 何时再做 |
|---|---|---|
| 多租户 SaaS（一个部署多个组织） | 隔离、计费、配额、跨租户运维都是另一条产品线 | 有第二个组织真实入驻时 |
| 跨地域多活 / 读写分离 | 单节点 SQLite 足够当前规模 | 单节点写入成为瓶颈时 |
| 全量 CRDT | 工单字段、权限、审计不适合 CRDT | 同段落实时共编成为真实需求时，只用于文档正文 |
| 离线优先双向同步 | 冲突模型与权限模型会翻倍 | 移动端离线成为主场景时 |
| SSO / SCIM / 审计导出平台 | 先做账号密码 + 邀请 + PAT | 企业客户要求时 |
| 自建计费、套餐、席位 | 与协作无关 | 商业化立项后 |
| 自有评审域（REV / Run / verdict / 分级 flag） | 评审取消，接入 DSH 代码评审 | 不排期 |
| 自建 Agent runtime / 会话日志 | Agent 本体是 DSH；Matter 只做 session 链接、timeline、todo 与外部适配 | 不排期 |

### 2.3 一条硬边界

**服务端是唯一写者。** 客户端可以缓存、可以乐观更新，但最终值只能由服务端在事务里写入并分配 revision。任何「客户端直接写文件 / 直连数据库 / 本地先提交再同步」的方案，v3 不接受。

---

## 3. 总体架构

```mermaid
flowchart TB
  subgraph C["客户端（可独立部署）"]
    WEB["Web SPA<br/>Cordis client 插件树"]
    DESK["桌面壳<br/>Electron（可选）"]
    CLI["CLI / MCP / Agent"]
  end

  subgraph E["边缘"]
    TLS["TLS 反向代理<br/>同源 /api + /events"]
  end

  subgraph S["Matter 服务端（单进程 Cordis 树）"]
    GW["API Gateway<br/>Remote RPC + HTTP"]
    AUTH["身份与鉴权<br/>Session / PAT / Principal"]
    RT["实时协作<br/>事件流 + presence"]
    CTL["域 Controller<br/>issue / project / document / comment / identity / session / timeline"]
    DOM["业务域<br/>@matter/issue · project · document · comment"]
    ID["身份域<br/>users · members · roles · invites"]
    AG["Agent 协作<br/>session 链接 · timeline · todo"]
    ST["存储接缝<br/>storage → storage-sqlite → storage-domain"]
    JOB["后台任务<br/>通知投递 · 搜索投影 · 备份"]
  end

  DB[("SQLite<br/>业务表 + 活动流 + FTS5 + outbox")]
  OBJ[("对象存储<br/>附件 / 图片 / 视频")]

  WEB --> TLS
  DESK --> TLS
  CLI --> TLS
  TLS --> GW
  GW --> AUTH
  GW --> CTL
  CTL --> DOM
  CTL --> ID
  CTL --> AG
  CTL --> ST
  RT --> ST
  RT --> AG
  AG --> ST
  DOM --> ST
  ID --> ST
  ST --> DB
  JOB --> DB
  JOB --> OBJ
```

### 3.1 分层职责

| 层 | 职责 | 不做什么 |
|---|---|---|
| 客户端 | 渲染、交互、装配、缓存、乐观更新 | 不定义域词表、不校验业务规则、不直接读库 |
| 边缘 | TLS、同源、限流、请求大小限制 | 不承载业务判断 |
| Gateway | RPC 分发、参数校验、principal 解析、错误映射 | 不写业务规则 |
| Controller | 一个域的远程面：鉴权、调用域服务、序列化 | 不直接操作存储 |
| 业务域 | 状态机、字段规则、写路径、活动流 | 不处理 HTTP / Cookie |
| 身份域 | 账号、成员、角色、邀请、令牌、策略 | 不写业务内容 |
| Agent 协作 | session 链接、timeline 投影、todo 投影、外部入口适配 | 不复制 transcript、不把会话当真相 |
| 存储 | 事务、查询、迁移、投影、备份 | 不懂业务语义 |
| 实时 | 事件分发、ACL 过滤、presence | 不产生业务事件 |

### 3.2 与 DSH 架构的对应

| DSH 机制 | v3 用法 |
|---|---|
| Cordis 插件树 | 服务端、客户端各自一棵树；注册即副作用，卸载即回收 |
| seam 三角色 | 存储、身份、实时、通知都按 Definition / Provider / Consumer 建 |
| Profile / Bundle | `matter-server` 与 `matter-web` 两个 profile；部署只选 profile |
| `@Remote` + Typert | 前端唯一 RPC 面；生成 host/client 描述符，禁止手写第二份 |
| `PrincipalMap` + `ctx.remoteAccess` | 多用户权限的唯一判定点；资源种类由拥有方声明 |
| `ctx.tools` | Agent 工具面；与服务端同一套域服务与权限 |
| 客户端模块系统 | 独立 Web 构建仍由 boot graph 装配，不绕过 Cordis |

**不照抄 DSH 的部分**：DSH 的 `owner` 是「本机唯一用户」；Matter 保留它作为部署所有者/破窗账号，普通成员是 `member` principal，Agent 也是 `member`。两者通过 `PrincipalMap` 声明合并，不私造第二套身份。

### 3.3 评审不在 Matter 内

- Matter **不建** `review` 域、`REV` 实体、`ReviewRun` 表、verdict 字段、分级 flag 表。
- 代码评审由 DSH 的 `dsh-code-review` 技能/流程在代码变更上执行；结论落在 PR 评论、评审报告文档或 DSH 会话里。
- Matter 只做两件事：把评审报告作为文档存进文档树；把文档链接到相关 issue（`document_link.role = review`）。
- 因此 v3 没有 review controller、没有 review 工具面、没有 review 状态机；`in_review` 若保留，只是 issue 的普通状态，不驱动评审系统。

---

## 4. 前后分离

### 4.1 分离的四个面

| 面 | v3 做法 | 判据 |
|---|---|---|
| **契约分离** | 服务端导出 `./remote`（Typert）与 `./vocab`（浏览器安全词表）；客户端只 import 类型与生成描述符 | 客户端不 import 服务端实现包 |
| **构建分离** | `apps/web` 独立 Vite 构建；`apps/host` 独立 Node 构建（现有目录原地扩展，不改名） | 两个产物可分别打版本、分别回滚 |
| **部署分离** | 默认同源：服务端托管静态产物；也可把静态产物放 CDN，API 仍同源反代 | 跨域不是第一版目标 |
| **运行分离** | 客户端无 Node API、无 SQLite、无文件系统；服务端无 DOM | 客户端 bundle 扫描 `node:` / `better-sqlite3` 零命中 |

### 4.2 客户端数据层（新增）

v3 不允许每个页面各自 `fetch`。新增一个客户端数据包 `@matter/client-data`，统一四件事：

| 能力 | 说明 |
|---|---|
| RPC 调用 | 包装 `ctx.remote.<域>.*`，统一错误映射、取消、重试策略 |
| 查询缓存 | 按 `(资源, 参数)` 缓存；事件到达时按实体键失效，不整页刷新 |
| 乐观更新 | 只允许「可回滚的字段更新」；失败回滚并提示，不做本地真相 |
| 事件订阅 | 一条连接订阅工作区事件；断线按 `since` 续传；过期则全量刷新 |

页面只消费 `client-data` 的查询与 mutation，不直接拼 RPC。

### 4.3 客户端插件结构

```
packages/client/
├── shared/          通用组件、图标、人员头像、槽声明
├── data/            RPC + 查询缓存 + 事件订阅（新增）
├── ui-matter/       issue / project / document 三个 kind
├── ui-agent/        会话卡、todo、timeline、交接（新增）
├── ui-identity/     登录、邀请、成员与角色设置（新增）
├── ui-notifications/ 收件箱、未读、@ 提及（新增）
├── ui-model/        模型选择器（保留）
└── ui-canvas/ ...   独立插件
```

**规则**：`ui-*` 之间不互相 runtime-import；跨包行为走注入服务，UI 走 slot。这条沿用 v2 与 DSH `client/AGENTS.md`。

### 4.4 `apps/web` 为什么不是 v2 的回头路

v2 删 `apps/web`，理由是「自建 Vite 壳绕过 Cordis boot」。v3 的 `apps/web` 不是那个壳：

- 它仍然消费服务端渲染的 boot graph，按官方模块系统装配 client 插件；
- 它不含任何域实现、存储访问或业务判断；
- 它的职责只有「加载客户端插件树 + 挂载根组件 + 路由」。

判据：`apps/web` 的源码里出现 `@matter/storage*`、`node:`、SQL 任一字样即红。

### 4.5 桌面壳的定位

桌面壳只做两件事：窗口与本地服务进程管理。

- **团队模式**：壳加载远程 URL，不持有数据；
- **本地模式**：壳拉起同一个 `apps/host`，数据落本机 SQLite，单用户；
- 两种模式共用同一套服务端代码与 schema，不做第二套存储逻辑。

---

## 5. 服务端数据

### 5.1 为什么从 JSON per-record 转 SQLite

| 需求 | JSON per-record | SQLite |
|---|---|---|
| 跨实体事务（工单 + 评论 + 通知 + outbox） | 做不到，只能各自原子写 | 一个事务 |
| 多请求并发 | 单进程内存表 + 串行写链，扩展困难 | WAL + 事务 + 行级读写 |
| 分页 / 过滤 / 排序 | 全量加载后在内存算 | SQL 下推，索引可建 |
| 版本与冲突 | 需要额外文件或侧车 | `rev` 列 + `WHERE rev = ?` |
| 权限查询 | 每次读文件或全量 | 成员/角色表 join |
| 备份 | 文件树 + 侧车 + git | `VACUUM INTO` / `.backup` 单文件 |
| 审计与事件 | 活动流已在 SQLite，但与业务写不同事务 | 同库同事务，outbox 可靠 |

**判断**：v2 的 JSON 方案适合「单机、可 grep、可手修」；v3 的「多人、事务、并发」要求 SQLite。JSON 不作废，降为**导入/导出格式**。

### 5.2 存储接缝

```
@matter/storage             Definition：KvFacet / 事务 / 查询接口（零介质）
        ↑
@matter/storage-sqlite      Provider：SQLite 实现（WAL、迁移、prepared statements）
        ↑
@matter/storage-domain      Data form：zod 校验、domain/changed、unit 生命周期
        ↑
@matter/issue · project …   Consumer：业务规则与写路径
```

- `storage-json` 保留，只用于迁移导入、导出、测试夹具；不作为运行时真相。
- `storage-journal` 继续拥有活动流、FTS5、edges，但**与业务表同库**，共享事务；迁移时合并库文件并重新分配 `application_id` / 版本轴，派生层可重建。
- `storage-media` 新增：媒体元数据在 SQLite，二进制在对象存储；本地模式的对象存储就是本机目录。

**接缝要补的一层**：现有 `StorageBackend` 只有 KV facet，不足以表达事务与查询。v3 在 `@matter/storage` 增加 `DbFacet`（`transaction(fn)`、`query(spec)`、`migrate()`），由 `storage-sqlite` 实现；业务包只调用域 Store 方法，不拼 SQL。`storage-journal` 改为消费同一个 `DbFacet` 连接，不再自己开库。SQL 仍只允许出现在 Provider 内（R8）。

### 5.3 数据模型（核心表）

```mermaid
erDiagram
  WORKSPACE ||--o{ MEMBER : has
  USER ||--o{ MEMBER : joins
  WORKSPACE ||--o{ PROJECT : contains
  PROJECT ||--o{ ISSUE : contains
  WORKSPACE ||--o{ DOCUMENT : contains
  DOCUMENT ||--o{ DOCUMENT : parent
  ISSUE ||--o{ DOCUMENT_LINK : has
  DOCUMENT ||--o{ DOCUMENT_LINK : linked
  ISSUE ||--o{ COMMENT : has
  DOCUMENT ||--o{ COMMENT : has
  USER ||--o{ COMMENT : writes
  USER ||--o{ NOTIFICATION : receives
  USER ||--o{ AUTH_SESSION : owns
  USER ||--o{ PERSONAL_TOKEN : owns
  USER ||--o{ AGENT_SESSION : runs
  AGENT_SESSION ||--o{ SESSION_LINK : links
  ISSUE ||--o{ SESSION_LINK : has
  DOCUMENT ||--o{ SESSION_LINK : has
  WORKSPACE ||--o{ TIMELINE_ENTRY : logs
  WORKSPACE ||--o{ WEBHOOK_SUBSCRIPTION : configures
  WORKSPACE ||--o{ ACTIVITY : logs
  WORKSPACE ||--o{ OUTBOX : emits
```

| 表 | 关键列 | 说明 |
|---|---|---|
| `workspace` | `id, name, slug, settings_json` | 单部署单工作区；schema 预留多工作区 |
| `user` | `id, email, name, password_hash, status, kind` | 人类与 Agent 共用账号表；`kind` 只用于显示与审计 |
| `member` | `workspace_id, user_id, role` | 成员关系与角色；**不按 kind 分权限** |
| `invite` | `workspace_id, email, role, token_hash, expires_at` | 邀请链接；人类与 Agent 同一流程 |
| `auth_session` | `user_id, token_hash, expires_at, revoked_at` | 服务端会话 |
| `personal_token` | `user_id, name, scopes_json, token_hash, expires_at` | CLI / MCP / Agent；scope 是约束，不是身份 |
| `project` | `workspace_id, key, name, status, lead_id, rev, props_json` | 项目 |
| `issue` | `workspace_id, project_id, status, priority, assignee_id, created_by, due, parent_id, rev, content_rev, props_json, md, blocks_json` | 工单；`md` 是契约投影，`blocks_json` 是正文真相 |
| `document` | `workspace_id, project_id, parent_id, kind, path, sort, title, status, visibility, created_by, rev, content_rev, props_json, md, blocks_json` | 文档树节点；`kind = folder \| doc` |
| `document_link` | `workspace_id, issue_id, document_id, role, created_by, created_at` | 单的产出物链接；`role = spec \| plan \| report \| reference \| deliverable \| review` |
| `session_link` | `session_id, entity_kind, entity_id, role, created_at` | 会话与 issue/document 的链接；`role = primary \| participant \| reviewer \| observer` |
| `agent_session` | `session_id, workspace_id, member_id, provider, model, status, title, started_at, ended_at, last_seq, summary, todo_json, todo_rev` | 会话的只读链接/摘要；不存 transcript |
| `timeline_entry` | `seq, workspace_id, subject_kind, subject_id, kind, actor_id, session_id, at, payload_json, visibility, source_kind, source_id` | 可重建的时间线投影 |
| `webhook_subscription` | `id, workspace_id, url, secret_ref, events_json, active, created_by, created_at` | 出站 webhook 配置；secret 存 `ctx.credentials`，表里只存引用 |
| `comment` | `workspace_id, entity_kind, entity_id, block_id, parent_id, author_id, body_json, resolved_at, rev` | 评论/回复；可锚定块 |
| `watch` | `workspace_id, user_id, entity_kind, entity_id` | 关注/订阅 |
| `notification` | `workspace_id, user_id, kind, entity_kind, entity_id, actor_id, payload_json, read_at` | 站内通知 |
| `activity` | `seq, workspace_id, entity_kind, entity_id, event, actor_id, at, payload_json, uid` | 活动流/审计，只追加 |
| `outbox` | `seq, workspace_id, type, entity_kind, entity_id, rev, actor_id, at, payload_json` | 事务内产生，事务后分发 |
| `media` | `workspace_id, owner_id, name, mime, size, storage_key` | 附件元数据 |
| `doc_update` / `doc_snapshot` | `document_id, seq, blob` | 仅 Yjs 阶段使用；之前不建 |

**三个设计点**：

1. **显式列 + JSON 残量**：只把「筛选、排序、权限、关联」需要的字段建列，其余进 `props_json`。不为未来可能查询的每个字段建列。
2. **`rev` 与 `content_rev` 分开**：`rev` 管元数据与冲突；`content_rev` 管正文。改标题不应与改正文互相冲突，改正文的并发才用 `content_rev` + 块 rev。
3. **`md` 是投影列，不是第二真相**：它由 `blocks_json` 派生，可随时重建；写 md 时必须先解析成 blocks，再回写规范 md。

**没有 review 表**：评审输出是文档（`role = review`）或外部 PR 评论链接；Matter 不存「评审结论」作为独立实体，也不维护 verdict 状态机。

### 5.4 正文模型：md 契约、块真相

**一条记录的正文只有一个家：`blocks`。** `md` 是同一份正文的物化投影，不是第二真相。

```mermaid
flowchart LR
  B["blocks_json<br/>正文真相"] -->|exportMarkdown| M["md<br/>契约投影"]
  M --> S["搜索 / 导出 / Agent / 外部 API"]
  M -->|parseMarkdown| B2["blocks（新 revision）"]
  B2 -->|exportMarkdown| M2["规范 md"]
  E["富编辑器"] <-->|blocks / 块操作| B
```

| 场景 | 入 | 出 | 规则 |
|---|---|---|---|
| 富编辑器读 | — | `blocks` | 走编辑器通道，不进外部契约 |
| 富编辑器写 | `blocks` / 块操作 | 新 `content_rev` + 规范 `md` | blocks 直接落盘，md 重算 |
| Agent / 外部读 | — | `md` | 只读契约字段 |
| Agent / 外部写 | `md` | `blocks` + 规范 `md` | 服务端解析；不支持的结构拒绝 |
| 搜索 | — | `md` | FTS 索引 md |
| 导出 | — | `md` | 有损导出，不是可逆存档 |
| 块引用 / 反查 | — | `blocks` | edges 由 blocks 派生 |

**五条硬规则**：

1. **一次写只给 `md` 或 `blocks` 之一。** 两样同时给 ⇒ `validation/ambiguous-content`，不猜哪个赢。
2. **md 写必须解析成功才落盘。** 解析器不支持的构造（例如 `view` 查询、`syncedBlock`、任意 HTML）返回 `validation/unsupported-markdown`，列出具体构造与位置；⛔ 不许静默降级成段落。
3. **规范 md 由 blocks 重算。** 调用方输入的格式可能在往返中被规范化（标题空格、列表符号、代码围栏）；响应返回的是规范 md。编辑者要知道「md 是契约，不是逐字节存档」。
4. **md 可重建。** 提供 `rebuild-md` 管理命令：从 blocks 全量重算 md；发现 md 与 blocks 漂移时以 blocks 为准并告警。
5. **md 写是整篇替换，块操作是局部写。** 两者的并发控制不同：md 写带 `baseContentRev`；块操作带 `blockId + baseBlockRev`。整篇写与块操作交叉时，后到者按 `content_rev` 判冲突。

**md 是有损契约**：`view`、`toc`、`syncedBlock`、`embed.html`、附件 mime 等块在 `exportMarkdown` 中只能降级或丢弃（清单归 `@matter/blocks` 的导出器）。因此对外返回的 `md` 是「可读、可检索、可交换」的投影，不是全量结构的可逆存档；需要完整结构时只能走编辑器通道。Agent 不应假设 md 能还原全部块类型。

**转换器归属**：新增 `@matter/blocks/markdown`（或在 blocks 包内的 `parse-md` 子路径），同时拥有 `parseMarkdown(md): Block[]` 与 `exportMarkdown(blocks): string`。两者必须成对做往返测试：支持的子集 `md → blocks → md` 稳定；不支持的子集在解析入口明确拒绝。`exportMarkdown` 现有的有损清单继续有效，不能把 md 当无损存档。

**契约字段**：对外 RPC / HTTP / Agent 工具的正文参数与返回值统一叫 `md`。`blocks` 只出现在编辑器专用通道（`getForEditor` / `applyBlockOps`），不出现在 Agent 工具与外部 API。旧字段 `body` 在过渡期只读映射到 `md`，不新增第二字段；新代码只用 `md`。

### 5.5 文档域：有层的家

**规则**：单的产出物不塞进单的正文；它是一篇文档，落在文档树的某个节点下，单里只放链接、摘要与验收引用。

**产出物分两类**：文档型（规格 / 计划 / 报告 / 评审）进文档树；代码型（分支 / PR / commit）用链接字段挂在单上，不塞进文档树。

```
工作区
└── 项目 / 知识库
    ├── 规格（folder）
    │   ├── 架构.md
    │   └── 接口.md
    ├── 计划（folder）
    └── 报告（folder）
```

**数据模型**：

| 字段 | 含义 |
|---|---|
| `parent_id` | 父节点；`NULL` = 根节点 |
| `kind` | `folder` / `doc`；folder 不承载正文 |
| `path` | 物化路径（如 `/PRJ-1/specs/`），用于排序、面包屑与权限继承 |
| `sort` | 同级排序键 |
| `project_id` | 所属项目；可空（工作区级知识库） |

**issue → document 链接**：

- `document_link(issue_id, document_id, role)`，`role ∈ {spec, plan, report, reference, deliverable, review}`。
- 单的详情页有「交付物」区块：按 role 分组显示文档标题、路径、状态。
- 单关单（`done`）时必须满足其一：至少一个 `deliverable` 链接；或显式填写「无交付物」理由。这把 v2 的「结论进了哪里」从人工纪律变成门禁。

**文档树规则**：

| 规则 | 判据 |
|---|---|
| 不成环 | 移动节点时校验目标不是自己或后代 |
| path 一致 | 移动后重算子树 `path`；`path` 与 `parent_id` 不一致 ⇒ 红 |
| 深度上限 | 默认 8 层，超出拒绝 |
| 移动双端权限 | 需要源父与目标父的写权限 |
| 权限继承 | 文档继承最近祖先/项目的可见性；私有子树可覆盖 |
| 删除 | 删除 folder 必须显式选择「连同子节点」或「先移出子节点」 |

**UI**：文档库左侧是树，右侧是文档；单详情是「链接 + 摘要」，不是长文编辑器。树的第一版只做展开/折叠、创建、重命名、移动；拖拽排序后置。

**迁移**：为每个项目建默认根（如「文档」），现有文档先放入「未归档」，再按 `project` / `relations` 能推断的归位；推断不出的保持「未归档」，不强行编造层级。现有 `issue.relations` 能识别的文档引用转成 `document_link`，其余留给人工补。根节点名称与层级可配置，不强制所有项目同构。

### 5.6 事务与 outbox

一次业务写必须在**同一事务**里完成：

```
BEGIN IMMEDIATE
  UPDATE issue SET ... , rev = rev + 1 WHERE id = ? AND rev = ?
  INSERT INTO activity ...
  INSERT INTO outbox ...
  INSERT INTO notification ...        -- 需要通知时
COMMIT
```

事务提交后，分发器读 outbox 推给实时层。**不在事务里做网络推送**；推送失败可重放，因为 outbox 已落盘。

派生投影（FTS、edges、timeline_entry）由 outbox 事件异步更新；会话 todo 快照由 `session/*` 事件更新。两者都可重建、可重放。

### 5.7 备份、导出与迁移

| 项 | 做法 |
|---|---|
| 在线备份 | 每小时 `VACUUM INTO` 到备份目录；保留 24 小时 + 每日 30 天 |
| 媒体备份 | 对象存储同步或目录 rsync；与数据库备份同一批次 |
| 恢复演练 | 每月一次：恢复到临时目录，跑 `integrity_check` + 抽样 100 条 |
| 导出 | 工作区级 JSON / Markdown 导出；`storage-json` 负责格式 |
| 迁移 | 前向迁移脚本 + `schema_version`；每次迁移前自动备份；失败即停，不半迁移 |
| 回滚 | 保留上一版本二进制与迁移前备份；不支持自动降级 schema |

### 5.8 Postgres 的边界

现在不建 Postgres 实现。触发条件写死：

- 单节点 CPU 持续 > 70% 或写延迟 p95 > 200ms；
- 需要多实例读写；
- 备份窗口无法接受。

到那时新增 `@matter/storage-postgres`，实现同一个 `StorageBackend` 接口；业务包不改。**SQL 只允许出现在 `storage-sqlite` / `storage-postgres` 内部**，这是门禁 R8。

---

## 6. 身份、组织与权限

### 6.1 身份模型

| Principal | 谁 | 权限来源 |
|---|---|---|
| `owner` | 部署所有者 / 破窗管理员 | DSH 保留，绕过策略 |
| `member` | 人类或 Agent 成员：`{ kind: "member", id, memberKind }` | 工作区角色 + 项目成员 + 令牌 scope |
| `service` | 内部后台任务 | 内部固定权限，不暴露到网络 |

**`memberKind` 只用于显示与审计，不参与授权。** 人类成员与 Agent 成员走同一张成员表、同一套邀请、同一套角色；「Agent 不能做什么」不再由身份种类决定，而由角色、项目策略或令牌 scope 决定。

普通成员**不**使用 `owner`。`owner` 只在「首次部署、恢复、紧急运维」使用；日常管理员用 `member` + `admin` 角色。

**v2 的处置**：v2 的 `IssuePrincipal` 有 `owner / agent / system` 三档，并对 `agent` 硬编码拒绝 `status→done`、trash、purge、写系统字段。v3 作废这套按物种的拒绝规则；若产品仍需要「某些动作只允许某些角色」，写成角色/项目策略，作用对象同时包括人和 Agent。

### 6.2 组织实体

```
workspace
  ├── members（memberKind: human / agent）
  ├── teams（可选，先不做）
  ├── projects（可设置项目成员）
  └── invites
```

第一版不做 team；成员直接挂工作区，项目可加 `project_member` 做更细的可见性。没有真实需求前不建 team 表。

### 6.3 角色与权限矩阵

| 动作 | owner | admin | member | viewer |
|---|---|---|---|---|
| 改工作区设置 | ✅ | ✅ | ❌ | ❌ |
| 邀请/移除成员 | ✅ | ✅ | ❌ | ❌ |
| 建/归档项目 | ✅ | ✅ | ✅ | ❌ |
| 建/改工单、文档 | ✅ | ✅ | ✅ | ❌ |
| 删除/彻底删除 | ✅ | ✅ | 仅自己创建 | ❌ |
| 评论 / @ 提及 | ✅ | ✅ | ✅ | ✅ |
| 查看私有文档 | ✅ | ✅ | 被授权时 | 被授权时 |
| 管理令牌 | ✅ | ✅ | 仅自己 | 仅自己 |

**同一角色对人类与 Agent 完全等价。** 上表没有「agent」列，是刻意的：Agent 被邀请为 `member` 就拥有 `member` 的全部权限；被授予 `admin` 就拥有 `admin` 的全部权限。需要收窄时用令牌 scope（如 `issues:read`、`docs:write`、`projects:read`、`sessions:read`、`timeline:read`），scope 对人也同样适用。

**执行点**：

1. Gateway：`ctx.remoteAccess.decide()`，非 owner 的每个 Remote 调用都过。
2. Controller：进程内入口再问同一个策略（Agent 工具不经过 Gateway）。
3. 实时流：每个事件按订阅者的资源权限过滤；撤权后下一次事件即不可见。
4. 查询：列表结果按可见资源过滤，不能只在 UI 隐藏。

### 6.4 资源种类声明

由拥有身份的包向 `TypertResourceMap` 声明：

```ts
// @matter/identity/src/resources.ts
declare module "@deepseek-ai/dsh-typert-protocol" {
  interface TypertResourceMap {
    workspace: WorkspaceId
    project: ProjectId
    issue: IssueId
    document: DocId
    session: SessionId
  }
}
```

Controller 用 `@Remote({ resources })` 指定一次调用触达哪些资源；Gateway 负责读取与判定。这样权限不是每个方法里手写 if。

**性能约束**：策略判定不能每次查库。`authorize` 持有工作区角色与项目成员的内存快照，成员/角色变更时 `ctx.remoteAccess.invalidate(principal)` 重算；判定只读快照。长连接的事件流在每次事件上重新检查，撤权后下一次事件即被过滤。

### 6.5 认证流程

| 场景 | 流程 |
|---|---|
| 首次部署 | 访问 `/setup` → 创建 owner 账号与工作区 → 签发会话 |
| 邀请成员 | admin 生成邀请链接 → 被邀请人（人或 Agent）设置密码或领取令牌 → 加入工作区 |
| 日常登录 | 邮箱 + 密码 → 服务端会话 Cookie（HttpOnly、Secure、SameSite=Lax） |
| Agent / CLI | 个人访问令牌（Bearer）→ `member` principal + scopes；与人类同一账号体系，不建单独 agent 表 |
| 桌面本地模式 | 保留启动 token 换取 Cookie，仅回环可用 |
| 登出/撤销 | 删除会话；撤销令牌立即生效（每次请求查会话状态或短 TTL 缓存） |

### 6.6 安全基线

| 项 | 要求 |
|---|---|
| 密码 | Argon2id；最小长度 10；登录失败限流与延迟 |
| 会话 | 随机 256-bit；数据库存哈希；30 天滑动过期；可撤销 |
| CSRF | 同源 + SameSite + mutation 双提交 token；Origin 校验 |
| 令牌 | 只显示一次；存哈希；scope 最小化；可设过期 |
| 媒体 | 类型白名单、大小限制、路径不可穿越；下载鉴权 |
| 审计 | 登录、邀请、角色变更、删除、令牌创建都进活动流；`actor_kind` 只用于显示 |
| Agent 权限 | 与同角色人类完全一致；高风险动作靠 scope、二次确认与审计，不靠「Agent 一律禁止」 |
| 越权 | 默认拒绝；拒绝必须带 reason 与资源 id，不静默 |

---

## 7. 多人协作

### 7.1 三种协作，三种机制

| 协作形态 | 例子 | 机制 |
|---|---|---|
| **异步协作** | 指派、评论、@ 提及、状态变更 | 事务写 + 通知 + 活动流 |
| **实时感知** | 谁在线、谁在看这条、列表自动刷新 | 事件流 + presence |
| **同时编辑** | 两人改同一文档的不同段 | 块级 revision + 服务端排序；同块冲突显式提示 |
| **Agent 协作** | 人派单、Agent 执行、交接、验收 | session 链接 + todo 投影 + timeline + 交付物链接 |

### 7.2 实时事件流

```
写事务 → outbox(seq) → 分发器 → 按 workspace/资源过滤 → 每个订阅者的 stream
```

事件形状：

```ts
type MatterEvent = {
  seq: number
  type: "issue/changed" | "issue/created" | "document/changed" |
        "comment/created" | "notification/created" | "presence/changed" |
        "session/started" | "session/ended" | "session/todo" | "timeline/created"
  entity: { kind: "issue" | "document" | "project" | "comment" | "session"; id: string }
  rev?: number
  actorId?: string
  at: number
  patch?: Record<string, unknown>   // 只带客户端需要的字段
}
```

规则：

- 客户端带 `since` 订阅；服务端从 outbox/activity 续传；游标过期则回 `reset`，客户端全量刷新。
- 事件不带完整敏感记录；只带失效键与最小 patch。
- 每个事件发送前按订阅者权限过滤；不是「先广播再前端隐藏」。
- 单节点用进程内分发；未来多实例换 Redis/NATS，接口不变。

### 7.3 评论、提及、关注、通知

| 能力 | 设计 |
|---|---|
| 评论 | 独立 `comment` 实体；锚定 `(entityKind, entityId, blockId?)`；支持一层回复 |
| 提及 | 正文中的成员引用解析为 `user_id`；被提及者自动关注该实体 |
| 关注 | `watch` 表；创建、被指派、评论、@ 时自动关注；可手动取消 |
| 通知 | 事务内写 `notification`；实时推送 + 未读计数；已读按用户 |
| 会话提醒 | `session/needs-approval`、`session/failed`、交接完成进通知；Agent 停等时人能看见 |
| 通知偏好 | 第一版只有「站内开/关」；邮件/Webhook 后置 |

**活动流与通知分开**：活动流回答「这条记录发生过什么」；通知回答「我需要处理什么」。不要把两者塞进一张表。

### 7.4 并发控制

| 场景 | 规则 |
|---|---|
| 工单/项目字段更新 | 请求带 `baseRev`；`UPDATE ... WHERE rev = ?`；不匹配返回 `conflict` + 当前记录 |
| 不同字段并发 | 服务端可做字段级合并：patch 不相交则合并并 `rev+1`；相交则冲突 |
| 同一字段并发 | 拒绝，返回当前值与操作者；不静默覆盖 |
| 创建 | `requestId` 幂等；重复请求返回同一结果 |
| 删除 | 软删 `deleted_at` + `rev`；彻底删除需 owner/admin 且二次确认 |

### 7.5 文档同时编辑：第一版不做 CRDT

**方案**：块级操作。

- 每个块有 `id` 与 `rev`，`rev` 存在 `blocks_json` 内；文档行另有文档级 `rev`，只管元数据与顺序。
- 客户端提交 `insert / update / delete / move` 操作：`update` / `delete` 带 `blockId + baseBlockRev`；`insert` / `move` 带 `docRev` 与相邻块 id。
- 服务端串行应用，成功后广播 `document/blocks-changed`，带受影响块 id 与 rev；
- 不同块并发：都成功；
- 同一块并发：后到者收到 `block-conflict` + 当前块内容，客户端展示「该段已被 X 修改」并提供刷新/覆盖选择。
- **md 写是整篇写**：Agent / 外部写 `md` 带 `baseContentRev`；任一块操作已推进 `content_rev` ⇒ `content-conflict`，返回当前 md 与受影响块。服务端解析 md → blocks 成功后才落盘，并重算规范 md。
- **元数据与正文分开**：改标题用 `rev`，改正文用 `content_rev`；两者不互相阻塞。

**为什么先不做 Yjs**：

- 块级冲突已覆盖「多人写同一篇文档的不同部分」这一主场景；
- CRDT 会引入第二份正文真相（Yjs 状态 vs blocks），搜索、导出、权限、审计都要重新对齐；
- 同段落逐字共编是更强需求，等有真实使用数据再开。

**升级触发条件**（写死，避免拍脑袋）：

- 同一文档同一块的双人并发冲突每周 > 10 次，且有用户明确要求实时共编；
- 或产品决定把「文档协作」作为核心卖点。

满足后再引入 Yjs：正文真相变为 Yjs 文档状态，`blocks` 与 `md` 都降为派生投影；`doc_update` / `doc_snapshot` 落库；权限仍在文档级校验。这是一次显式的正文真相迁移，不与第一版并存。

### 7.6 活动流与审计

- 所有写动作在事务内写 `activity`：`actor_id`、`entity`、`event`、`at`、`payload`。
- `actor_id` 来自 principal，不接受客户端自报。
- 活动流只追加，不更新、不删除；保留期默认无限，后续可配置。
- 审计查询按工作区/实体/actor/时间过滤；普通成员只能看自己有权限的实体。

### 7.7 Agent 协作面：session / document / issue / timeline / todo

**五个面，五个家**。Agent 不是外挂，它是成员；协作不是聊天，它是五个面之间的链接。

| 面 | 真相 | Matter 存什么 | 谁读 |
|---|---|---|---|
| **issue** | Matter issue 域 | 记录、状态、交付物链接 | 人 / Agent |
| **document** | Matter document 域 | 正文、文档树、issue 链接 | 人 / Agent |
| **session** | DSH Session 日志 / 外部 Agent run | `agent_session` 链接、摘要、光标；**不复制 transcript** | 人 / Agent |
| **timeline** | Matter 投影 | `timeline_entry`，可从 activity + session 摘要重建 | 人 / Agent |
| **todo** | 会话投影（DSH `todo_write` / 外部 provider） | `agent_session.todo_json` 最新快照 | 人 / Agent |

```mermaid
flowchart LR
  AG["Agent 成员<br/>memberKind=agent"] --> SS["Session"]
  SS -->|session_link role=primary| ISS["Issue"]
  SS -->|session_link role=author| DOC["Document"]
  SS --> TODO["Todo 投影"]
  SS --> TL["Timeline 投影"]
  ISS -->|document_link role=deliverable| DOC
  DOC --> TL
  ISS --> TL
```

**session 的数据形状**：

| 表 | 关键列 | 说明 |
|---|---|---|
| `agent_session` | `session_id, workspace_id, member_id, provider, model, status, title, started_at, ended_at, last_seq, summary, todo_json, todo_rev` | 一条会话的 Matter 侧链接与只读摘要；`session_id` 是 DSH SessionId 或外部 provider 的会话 id |
| `session_link` | `session_id, entity_kind, entity_id, role` | `role ∈ {primary, participant, author, reviewer, observer}`；一个会话可挂多张单（续派/跨单），一张单可有多个历史会话（交接） |

- `status` 复用当前派单状态并补终态：`running / idle / waiting / need_approval / stalled / ended / failed`。
- `session_id` 以 provider 为前缀（`dsh:<id>` / `acp:<id>` / `mcp:<id>`），避免跨 provider 撞号。
- `provider` 区分 `dsh`、`acp`、`mcp`、`cli`、`http`；`model` 供冷 resume 还原，避免回落到部署默认模型。
- `last_seq` 是已投影的会话事件水位；**不是** Matter 事件 seq。
- `summary` 是 Agent 或宿主写的交接摘要；不是 transcript 的副本。
- **事件来源**：DSH 的 `session/event` 与官方 projection（`title` / `todos` / `turnOutline`）；外部 provider 由 ACP/CLI 适配器归一化为同一组 `session/*` 事件。

**绑定规则**：

1. 派单 = `session_link(role=primary)`，不是把会话内容写进 issue。
2. 交接 = 旧会话 `ended` + 新会话 `primary`；旧链接保留，timeline 可回看。
3. 多 Agent 协作 = 一个 `assignee` + 多个 `participant` 会话；不设隐藏锁，并发靠 `rev` 与 `content_rev`。
4. 会话全文不进 Matter 数据库；需要看全文时跳 DSH 会话或 provider 控制台，权限单独判定。
5. **四眼原则按关系执行，不按物种**：实施者（人或 Agent）不得关闭自己实施的单，除非有显式豁免；Agent 若被授予 Lead 角色，可以履行 Lead 的关单动作。
6. **Agent 间不建私聊总线**：协作通过同一张单的 participant 会话、评论与 timeline；跨会话消息走 DSH subagent/agent-team 或外部信道，Matter 只存摘要与链接。

**todo 的两层**：

| 层 | 谁拥有 | 存哪 | 用途 |
|---|---|---|---|
| 会话 todo | DSH `todo_write` / provider | `agent_session.todo_json` 快照 | Agent 当前执行计划；随会话推进整体替换 |
| 持久待办 | Matter issue 正文的 `todo` 块 | `blocks_json` | 项目/验收清单；跨会话保留 |

- 会话 todo **不自动**变成持久待办；需要时由人或 Agent 显式 `todo.promote`（建 issue 或写正文 todo 块）。
- 会话结束后 todo 快照保留为「最后计划」，标记 stale；新会话重新开始，不继承旧列表。
- timeline 记 `session/todo` 事件，payload 只放变更摘要与未完成项数量，不放整份列表。

**timeline 的数据形状**：

| 列 | 说明 |
|---|---|
| `seq` | 工作区级递增游标 |
| `subject_kind / subject_id` | `issue` / `document` / `project` |
| `kind` | `issue/*`、`document/*`、`session/started`、`session/todo`、`session/waiting`、`session/ended`、`session/failed`、`comment/created`、`note/created`、`link/created` |
| `actor_id` | 人或 Agent 成员 |
| `session_id` | 会话来源；域事件为空 |
| `at` | 发生时刻 |
| `payload_json` | 最小摘要：from/to、标题、链接、未完成数 |
| `visibility` | `workspace / project / private`；默认继承 subject |
| `source_kind / source_id` | `activity` / `session` / `external` 与来源 id，保证可重建 |

- timeline 是**投影**，不是第二真相：从 `activity` + 会话投影 + 链接关系重建；坏了可重建。
- 不写 transcript、不写工具参数、不写模型思考；只写可展示的摘要与链接。
- `timeline.list(subject, since)` 返回可见条目；`timeline.follow` 走实时流。

**一次 Agent 协作的完整链路**：

```mermaid
sequenceDiagram
  participant H as 人
  participant S as Server
  participant A as Agent 会话
  participant T as Timeline
  H->>S: assign(issue, agentMember)
  A->>S: session.link(issue, role=primary)
  S->>T: session/started
  A->>S: todo.update(items)
  S->>T: session/todo（未完成数）
  A->>S: document.create(...) + issue.linkDocument(deliverable)
  S->>T: document/created + link/created
  A->>S: comment / note
  S->>T: comment/created
  A->>S: session.end(summary)
  S->>T: session/ended
```

**完成判据**：单 `done` 时必须有 `deliverable` 文档链接或显式「无交付物」理由；会话摘要可选，但 timeline 必须能回答「哪个会话、做了什么、产出在哪」。这把「Agent 说做完了」变成可核的结构，而不是聊天里的一句话。

**可见性**：项目成员看摘要与 timeline；完整会话需要 `sessions:read` + 项目成员；外部 provider 不提供 transcript 时，只显示 `summary` 与状态，不伪装成有全文。

### 7.8 外部扩展接口

外部扩展只允许五个入口，全部走同一套 domain、权限与审计；**没有直连数据库、没有直写文件、没有绕过 controller 的后门**。

| 入口 | 给谁 | 形态 | 鉴权 | 能力 |
|---|---|---|---|---|
| **MCP** | 外部 Agent / CLI / IDE | stdio + Streamable HTTP | PAT（Bearer）→ `member` | tools + resources；主入口 |
| **HTTP API** | 脚本 / 集成 | `/api/v1` REST + SSE | PAT / session cookie | CRUD、timeline、webhook 管理 |
| **ACP / CLI 适配** | 外部 Agent runtime | 进程/协议适配 | 一次性配对码 → PAT | 会话注册、事件回传、命令执行结果 |
| **Webhook** | 外部系统 | 出站 HMAC 签名 + 重试；入站交给 DSH `webhookRuntime` / provider 适配器 | `secret` / provider 签名 | 事件推送、外部事件触发会话 |
| **Plugin / Bundle** | Matter/DSH 扩展 | Cordis 插件 + `dsh.bundle` | 部署者安装 | tools、Remote、slots、事件订阅 |

**MCP 工具面（第一版）**：

| 工具 | 动作 | 说明 |
|---|---|---|
| `matter_issue` | list / get / create / update / status / comment / note / deliverables | 与 RPC 同一域，不另写业务 |
| `matter_project` | list / get / create / update / archive / members | 项目域；交付物的容器 |
| `matter_doc` | tree / list / read / create / update / import / linkIssue | 正文契约 `md`；不暴露 blocks |
| `matter_comment` | list / create / update / resolve | issue/document 共用评论域 |
| `matter_session` | list / get / link / unlink / summary / end | 会话链接与摘要；不返回 transcript |
| `matter_timeline` | list / follow | 按 subject 取可见时间线 |
| `matter_todo` | get / promote | 读会话 todo；显式提升为 issue/正文块 |
| `matter_watch` | poll / follow | 增量事件；兼容现有 `since` 游标语义 |
| `matter_auth` | request / poll / whoami / logout | 设备配对换 PAT；身份由凭证决定，不由 clientName 自报 |

**资源 URI**：`matter://issue/{id}`、`matter://doc/{id}`、`matter://timeline/{kind}/{id}`、`matter://session/{id}`；资源读取同样过权限与可见性。

**配置归属**：MCP server 的连接配置归 DSH profile（`dsh.mcp` 一类），Matter 只存 webhook 订阅与 PAT；不在 Matter 数据库里复制一份 MCP 服务器清单。

**Webhook 事件**：`issue.created`、`issue.changed`、`issue.status`、`comment.created`、`document.created`、`document.linked`、`session.started`、`session.ended`。payload 只带 id、摘要与链接，不带正文全文；HMAC + 时间戳 + 幂等键，失败按 15s / 5m / 1h / 6h 重试，耗尽进死信并有可见告警。

**插件扩展点**：工具注册（`ctx.tools`）、Remote（`@Remote`）、事件订阅（`ctx.on`）、UI slot、Webhook 规则。第三方插件只能通过公开服务与 domain 交互；需要新能力时先加 domain/controller，不允许插件直接写存储。

**兼容**：现有 `forge-pm/mcp/matter-mcp.mjs` 是旧树 HTTP 代理；v3 用同名的 `matter_issue` / `matter_doc` / `matter_watch` / `matter_auth` 动作保持过渡兼容，新增 `matter_session` / `matter_timeline` / `matter_todo`。旧客户端不改动作名也能继续读；写路径逐步切到新 MCP server。

---

## 8. 接口面

### 8.1 Remote RPC（前端唯一数据面）

| 域 | 方法（第一版） |
|---|---|
| `issue` | `list`（过滤/排序/分页）、`get`、`create`、`update`、`field`、`move`、`reorder`、`trash`、`restore`、`purge`、`note`、`activity`、`deliverables`、`linkDocument`、`unlinkDocument` |
| `project` | `list`、`get`、`create`、`update`、`archive`、`members` |
| `document` | `tree`、`list`、`get`（返回 md 契约）、`getForEditor`（返回 blocks + md + contentRev）、`create`、`update`、`move`、`delete`、`restore`、`history`、`updateContent`（md 或 blocks）、`applyBlockOps` |
| `comment` | `list`、`create`、`update`、`delete`、`resolve` |
| `identity` | `me`、`login`、`logout`、`members`、`invite`、`updateRole`、`removeMember`、`tokens` |
| `notification` | `list`、`unreadCount`、`markRead`、`markAllRead` |
| `session` | `list`、`get`、`link`、`unlink`、`summary`、`end` |
| `timeline` | `list(subject, since)`、`follow(subject)`（stream） |
| `todo` | `get(sessionId)`、`promote(sessionId, index, target)` |
| `extension` | `webhooks.list/create/update/remove`、`mcp.status`（管理面） |
| `realtime` | `events(since)`（stream）、`presence(scope)`（stream） |
| `media` | `upload`、`attach`、`remove` |

**正文契约**：

- `get` / 外部 HTTP / Agent 工具返回正文一律叫 `md`；**不返回 blocks**。
- `getForEditor` 只服务本仓富编辑器，返回 `{ blocks, md, contentRev }`；blocks 是真相，md 是同一份的规范投影。
- `updateContent` 接受 `md` 或 `blocks` 之一；两者同给拒绝（`validation/ambiguous-content`）。md 解析失败返回 `validation/unsupported-markdown`。

**约束**：

- 列表接口必须服务端分页/过滤/排序；禁止「全量拉回前端再筛」。
- 所有写方法带幂等键或 `baseRev`；正文写带 `baseContentRev` 或 `baseBlockRev`。
- 错误用类型化 code：`auth/required`、`access/denied`、`conflict`、`not-found`、`validation`、`rate-limited`。

### 8.2 HTTP Gateway

给外部程序与 Webhook 用，不替代 RPC：

- `/api/v1/*`：REST 风格，Bearer PAT；覆盖 issue / document / session / timeline / todo / webhooks；
- `/api/v1/events`：SSE（可选，供非 Cordis 客户端）；
- MCP 走独立 server（stdio / Streamable HTTP），不混入 REST 路由；
- `/healthz`、`/readyz`：健康检查；
- 限流按 token/IP；请求体大小限制。

### 8.3 Agent 工具面

- `matter_issue`、`matter_doc`、`matter_project`、`matter_comment`、`matter_session`、`matter_timeline`、`matter_todo` 工具；
- 走同一套业务域与权限，不绕过 controller；
- Agent 与人类同一 `member` principal；scope 只收窄能力（可读项目、可写哪些域、能否删除），不改变身份；
- 正文参数与返回值只出现 `md`；Agent 不直接写 blocks；
- 工具结果只返回该成员有权限的字段。

### 8.4 评审接口：没有

- 没有 review controller、review Remote 命名空间、review 工具。
- DSH 代码评审的产出以文档形式进入 `document.create` / `import`，再通过 `issue.linkDocument(role="review")` 关联。
- Matter 不存 verdict、不驱动评审状态机。

### 8.5 版本与兼容

- Web 客户端与服务端同版本发布；boot graph 带 release，版本不匹配拒绝启动并提示刷新。
- 外部 HTTP API 用 `/api/v1` 前缀；破坏性变更升 v2。
- 正文从 `body` 迁到 `md`：过渡期 `body` 只读映射，新契约不再写 `body`；移除前至少保留一个发布周期。
- 生成的 Typert 契约进构建门禁；客户端不得手写 DTO。

---

## 9. 目标包结构

```
packages/
├── storage/
│   ├── storage/                 Definition（事务 + KV + 查询接口）
│   ├── storage-sqlite/          Provider（系统真相）
│   ├── storage-domain/          Data form（zod + domain/changed）
│   ├── storage-journal/         活动流 + FTS5 + edges
│   ├── storage-media/           媒体元数据 + 对象存储适配
│   ├── storage-json/            导入/导出（非运行时真相）
│   ├── blocks/                  块 schema + 算法 + md 双向转换（parseMarkdown / exportMarkdown）
│   └── vocab/                   浏览器安全词表
├── identity/
│   ├── accounts/                用户、密码、会话、PAT
│   ├── workspaces/              工作区、成员、邀请、项目成员
│   └── authorize/               角色 → 权限；注册 remote-access policy
├── pm/
│   ├── issue/                   工单域
│   ├── project/                 项目域
│   └── tool-issue/              Agent 工具面
├── kb/
│   ├── document/                文档域
│   └── tool-doc/                Agent 工具面
├── interaction/
│   ├── comment/                 评论与回复
│   ├── subscription/            关注
│   ├── notification/            通知与未读
│   └── presence/                在线状态
├── agent/
│   ├── session-link/            @matter/session-link（agent_session + session_link）
│   ├── timeline/                @matter/timeline（时间线投影）
│   ├── todo/                    @matter/agent-todo（会话 todo 投影 + promote）
│   ├── tool-session/            @matter/tool-session
│   ├── tool-timeline/           @matter/tool-timeline
│   ├── tool-todo/               @matter/tool-todo
│   └── mcp/                     @matter/mcp（MCP server：tools + resources）
├── api/
│   ├── gateway/                 HTTP + RPC 入口
│   ├── remotes/                 Typert 装配
│   ├── issue-controller/
│   ├── project-controller/
│   ├── document-controller/
│   ├── comment-controller/
│   ├── identity-controller/
│   ├── notification-controller/
│   ├── session-controller/
│   ├── timeline-controller/
│   ├── extension-controller/
│   ├── media-controller/
│   └── realtime-controller/
├── client/
│   ├── shared/
│   ├── data/                    RPC + 缓存 + 事件订阅
│   ├── ui-matter/
│   ├── ui-agent/                会话卡、todo、timeline、交接
│   ├── ui-identity/
│   ├── ui-notifications/
│   └── ui-model/ ...
└── code/ canvas/ llm/           现有域不动

apps/
├── host/                        Cordis host 树 + 启动 + 配置（现有目录扩展）
└── web/                         独立客户端构建与入口
```

**包的存在条件**：每个包必须有当前消费者。`project-controller` 在项目 UI 落地前不建；`presence` 在没有实时协作页面之前不建。规划不是提前建空包。

**没有 review 包**：评审不建域。`@matter/blocks` 同时拥有 `parseMarkdown` / `exportMarkdown`；文档域只消费它，不自己写第二套转换。

**不建 agent runtime**：Agent 本体是 DSH；Matter 只建 session / timeline / todo 的链接与投影，外加 MCP/HTTP/ACP 适配。

---

## 10. 关键流程

### 10.1 登录与启动

```mermaid
sequenceDiagram
  participant B as 浏览器
  participant S as Server
  participant D as SQLite
  B->>S: GET /setup 或 /login
  S-->>B: 登录页（静态）
  B->>S: POST /api/auth/login
  S->>D: 校验 password_hash，创建 session
  S-->>B: Set-Cookie（HttpOnly, Secure, SameSite）
  B->>S: GET /（带 Cookie）
  S-->>B: index + boot graph
  B->>S: /api/remote.mux（WebSocket）
  S->>D: 查会话 → principal=member
  S-->>B: 建立 Peer，按角色下发权限快照
```

### 10.2 更新冲突

```mermaid
sequenceDiagram
  participant A as 用户 A
  participant S as Server
  participant D as SQLite
  participant B as 用户 B
  A->>S: update(issue, baseRev=7, patch)
  S->>D: BEGIN · UPDATE ... WHERE rev=7
  alt rev 匹配
    D-->>S: 1 row, rev=8
    S->>D: activity + outbox · COMMIT
    S-->>A: 新记录 rev=8
    S-->>B: issue/changed rev=8
  else rev 不匹配
    S-->>A: conflict + 当前记录 rev=9
    Note over A: 展示差异，用户选择合并/放弃
  end
```

### 10.3 评论到通知

```mermaid
sequenceDiagram
  participant A as 用户 A
  participant S as Server
  participant D as SQLite
  participant B as 用户 B
  A->>S: comment.create(issue, body, mentions=[B])
  S->>D: BEGIN · insert comment · insert watch · insert notification · insert outbox · COMMIT
  S-->>A: comment
  S-->>B: notification/created（按权限过滤）
  B->>S: notification.markRead
```

### 10.4 文档块并发

```mermaid
sequenceDiagram
  participant A as 用户 A
  participant S as Server
  participant B as 用户 B
  A->>S: applyBlockOps(doc, block b1, baseBlockRev=3)
  S-->>A: ok, b1 rev=4
  S-->>B: document/blocks-changed [b1]
  B->>S: applyBlockOps(doc, block b2, baseBlockRev=1)
  S-->>B: ok, b2 rev=2
  S-->>A: document/blocks-changed [b2]
  Note over A,B: 不同块并发成功；同块后到者收到 block-conflict
```

**md 写**走同一内容 revision：Agent 调 `updateContent({ md, baseContentRev })`；服务端 `parseMarkdown` 成功后写 blocks + 规范 md，失败则返回 `validation/unsupported-markdown`，盘上不动。

---

## 11. 迁移计划

> 每个阶段独立可部署、可回滚；不做大爆炸切换。工期是量级估计，不是承诺。

### 阶段 0 · 基线与护栏（1–2 天）

- 冻结 v2 契约清单：controller 方法、字段、事件、错误码。
- 建双客户端 E2E 夹具（两个浏览器上下文）。
- 加迁移对账脚本：JSON 记录数、id 集合、字段 checksum。

**出门判据**：对当前 31 包与 4 个 controller 生成一份可重复的清单；两个浏览器能同时打开当前生产 UI（3210）；新树 API 侧用两个客户端跑 RPC 并发夹具。

### 阶段 1 · SQLite 成为真相 + 正文双面（1–2 周）

- 新增 `storage-sqlite` Provider 与业务表 schema。
- 导入现有 JSON 记录（issue / project / document），校验 id 与字段 checksum。
- issue 的 `props.body` 迁到 `md` 列；`props` 不再保留 body；旧字段 `body` 在过渡期只读映射到 `md`。
- 新增 `@matter/blocks/markdown` 的 `parseMarkdown` / `exportMarkdown`；blocks 为真相，md 为投影。
- document 由 blocks 派生 md；解析失败的记录标 `content_state = md-only`（仅迁移期，收敛到零后删除该状态），只读展示并出清单，不静默降级。
- 活动流、FTS5、edges 迁入同库；FTS 索引 md。

**出门判据**：全量导入零丢失；每条记录 `blocks` 是正文真相、`md` 可重建；`md-only` 记录有清单且可逐条修复；支持子集的 `md → blocks → md` 往返稳定；旧 JSON 只读保留；回滚可回到阶段 0。

### 阶段 2 · 身份、权限与文档树（1–2 周）

- `identity/accounts`、`workspaces`、`authorize`。
- 首次部署 setup、邀请、登录、登出、PAT。
- 把 `PrincipalMap` 扩到 `member`（`memberKind: human | agent`，授权不分支）；注册 remote-access policy。
- 文档加 `parent_id / kind / path / sort`；建 `document_link` 与 issue「交付物」区块。
- 迁移旧 `dispatch_link` / actor 映射到 `agent_session` + `session_link`；只导入会话摘要与状态，不导入 transcript。
- 业务 controller 全部接策略；活动流写真实 `actor_id`。

**出门判据**：两个账号、四种角色跑权限矩阵；同一角色的人类与 Agent 结果完全一致；越权请求全部拒绝；Agent 令牌只能访问授权项目；文档树不成环；单 `done` 必须有 `deliverable` 链接或显式「无交付物」理由；旧 `REV` 记录只读，不再新建。

### 阶段 3 · 独立前端（1–2 周）

- 建 `apps/web` 与 `client/data`。
- 列表改服务端分页/过滤；页面只消费查询与 mutation。
- 文档库左侧树 + 右侧文档；单详情显示交付物链接与摘要。
- 单详情显示关联会话、当前 todo、时间线；`ui-agent` 只读消费 `session` / `timeline` / `todo`。
- 外部/Agent 正文契约走 `md`；富编辑器走 `getForEditor` 的 blocks 通道。
- 服务端托管静态产物；TLS 反代；不再依赖 SSH 隧道。

**出门判据**：两台机器浏览器直接访问服务端；刷新/换浏览器数据一致；客户端 bundle 无 `node:` / SQL / 服务端实现 import；Agent 写 md 后读回的是规范 md，blocks 可重建；树移动与交付物链接可用。

### 阶段 4 · 实时协作（1–2 周）

- outbox 分发器 + `realtime.events` 流。
- presence、评论、@、关注、通知、未读。
- `timeline_entry` 投影 + `timeline.follow`；会话 started/todo/ended 事件进时间线。
- 事件按权限过滤；断线续传。

**出门判据**：A 评论 → B 2 秒内收到通知；A 改状态 → B 列表自动更新；Agent 会话 started/todo/ended → B 的时间线 2 秒内可见；撤权后 B 不再收到该实体事件；断网重连不丢事件。

### 阶段 5 · 并发控制（1 周）

- `rev` + `baseRev` + 冲突错误；字段级合并。
- `content_rev` + `baseContentRev`；md 整篇写与块操作的交叉冲突。
- 创建幂等键。
- 块级操作与 `block-conflict`。

**出门判据**：并发改同一字段必冲突且不丢数据；并发改不同字段自动合并；md 写与块操作交叉必冲突并返回当前正文；重复提交只产生一条记录。

### 阶段 6 · 增强（按需）

| 项 | 触发 |
|---|---|
| Yjs 文档共编 | 同块冲突频率达标或产品要求 |
| 媒体上传 | 文档/工单需要图片附件 |
| Postgres | 单节点瓶颈出现 |
| SSO / SCIM | 企业客户要求 |
| 多工作区 | 第二个组织真实入驻 |
| 旧评审数据归档 | 阶段 2 起只读；不新建 REV |
| MCP server / webhook | 外部 Agent 或系统接入成为真实需求；先做 `matter_issue`/`matter_doc`/`matter_watch` 兼容 |

---

## 12. 门禁

| # | 规则 | 判红条件 |
|---|---|---|
| **R1** | Client 不定义域枚举/字段 schema | client 出现 `backlog` / `in_progress` 等字面量 |
| **R2** | 域契约必须 import 自后端 | client 未 import 对应 `@matter/<域>` 或 `@matter/vocab` |
| **R3** | Client 不直接读存储 | client import `@matter/storage*` |
| **R4** | Client 只消费 RPC/事件流 | client 出现裸 `fetch` 或 `@matter/tool-*` |
| **R5** | Client 不 import 服务端实现 | client bundle 出现 `node:`、`better-sqlite3`、`@matter/storage-sqlite` |
| **R6** | 每个写入口必须过策略 | controller 写方法未调用 `authorize` / `remoteAccess` |
| **R7** | 实时事件必须按订阅者过滤 | 事件分发路径出现「无条件 broadcast 到工作区」 |
| **R8** | SQL 只在存储 Provider 内 | `storage-sqlite` 之外出现 SQL 字符串或 `db.prepare` |
| **R9** | 事务外不得写活动流/outbox | 业务包直接 `journal.append` 而不在同一事务 |
| **R10** | 契约生成物必须新鲜 | `typert` / `vocab` / schema 生成物与源码不一致 |
| **R11** | 正文契约只有 md | Agent 工具 / 外部 HTTP / `document.get` 出现 `blocks` 字段（编辑器专用通道除外） |
| **R12** | md ↔ blocks 转换成对且不静默降级 | 新增/修改转换器无往返测试；解析失败返回段落或空内容而不是类型化错误 |
| **R13** | 单关单必须有交付物落点 | `done` 时既无 `deliverable` 链接、又无「无交付物」理由 |
| **R14** | 授权不得按 memberKind 分支 | 授权路径出现 `memberKind`、`kind === "agent"` 等物种判断 |
| **R15** | 文档树不变量 | 成环、超深、移动缺源/目标权限任一不满足 |
| **R16** | 不新建自有评审域 | 出现 `review` 表、`REV-` 实体、review controller 或 verdict 状态机 |
| **R17** | 会话不是业务真相 | 从 session 文本/摘要推导 issue 状态，或把 transcript 写入 Matter 表 |
| **R18** | timeline 必须可重建且不复制 transcript | timeline 条目缺 `source_kind/source_id`，或 payload 含完整会话正文/工具参数 |
| **R19** | 外部入口必须映射到 member + scope | MCP/HTTP/ACP/Webhook 出现匿名写、自报 actor 或 owner 令牌 |
| **R20** | todo 两层不得自动互转 | 会话 todo 自动写成持久待办，或持久待办反向覆盖会话计划 |
| **R21** | 外部契约必须版本化且可回放 | webhook 无签名/幂等键；HTTP 无 `/v1`；MCP 工具 schema / 资源 URI 无版本策略 |

门禁要能判红，不是只写文档：每条至少一个必失败夹具；新增判据带 owner、scope、since。

---

## 13. 风险与待拍

### 13.1 已拍（不再讨论）

| # | 决策 | 落点 |
|---|---|---|
| 1 | 正文契约取 md，块是真相 | §5.4、§7.5、§8.1 |
| 2 | 单的产出物落到有层的家里 | §5.5、§8.1、R13 |
| 3 | Agent 与 Human 同等身份 | §6、R14 |
| 4 | 评审取消，接入 DSH 代码评审 | §3.3、§8.4、R16 |
| 5 | Agent 协作接五个面 + 外部扩展 | §7.7、§7.8、§8.1、R17–R21 |

### 13.2 风险

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| 1 | SQLite 单节点写瓶颈 | 高峰期写延迟 | WAL、短事务、索引下推；提前定义 Postgres 触发条件 |
| 2 | 实时事件越权 | 数据泄漏 | 事件发送前按资源过滤；撤权测试；R7 |
| 3 | 迁移丢数据 | 不可逆 | checksum 对账；只读保留旧数据；回滚演练 |
| 4 | 权限模型过度复杂 | 交付拖延 | 第一版只有工作区角色 + 项目成员；不做 per-item ACL |
| 5 | DSH 上游变更 | RPC/boot 契约漂移 | 锁版本；契约生成门禁；升级跑对账 |
| 6 | CRDT 过早引入 | 两套真相 | 块级方案先行；Yjs 只在触发条件满足后 |
| 7 | 客户端缓存与真相不一致 | 用户看到旧值 | 事件失效 + `rev` 校验；冲突显式提示 |
| 8 | 成员令牌权限过大（人/Agent 同理） | 越权写入 | scope 最小化；审计；默认只读 |
| 9 | md 解析器覆盖不足 | Agent 写入被拒或正文变形 | 先支持高频子集；解析失败给具体构造；不静默降级 |
| 10 | 会话全文泄漏 | 越权读 transcript | timeline 只存摘要；全文需 `sessions:read` + 项目成员；外部 provider 不伪装全文 |
| 11 | 两套 todo 混淆 | 用户不知道哪份是准 | 会话 todo 标「执行计划」，正文 todo 标「持久待办」；promote 显式 |
| 12 | 外部 Agent 信任边界 | 伪造 actor / 越权写 | PAT 绑定 member；scope 最小化；所有写入口过策略；审计 actor_id |
| 13 | 会话日志无限增长 | 存储与查询变慢 | Matter 只存摘要与水位；transcript 留在 DSH/provider；保留策略由 DSH 管 |

### 13.3 待拍（≤3）

| # | 事项 | 选项 | 推荐 | 代价 |
|---|---|---|---|---|
| 1 | 工作区模型 | 甲：单部署单工作区；乙：现在就多租户 | **甲** | 乙会让权限、备份、计费、运维全部翻倍 |
| 2 | 文档共编 | 甲：块级 revision 先行；乙：直接 Yjs | **甲** | 乙引入两套正文真相，搜索/导出/审计要重做 |
| 3 | 数据真相 | 甲：SQLite；乙：继续 JSON per-record | **甲** | 乙无法做跨实体事务与并发控制 |

---

## 14. 附录：现状证据

```sh
cd ~/dsh-forge
git rev-parse --short HEAD                 # 4c95c0a1
ls packages/*/*/package.json | wc -l       # 31
ls packages/api                            # document/issue/llm-accounting/llm-controller
ls packages/identity                       # none
ls packages/interaction                    # none
ls packages/storage                        # blocks storage storage-domain storage-journal storage-json vocab
ls apps                                    # host（无 web）
ls packages/tool                           # canvas codegraph
grep -n "@Remote" packages/api/issue-controller/src/index.ts
grep -n "@Remote" packages/api/document-controller/src/index.ts
grep -n "127.0.0.1" apps/host/src/server.ts
grep -n "kind: \"owner\"" apps/host/src/assembly.ts
grep -n "IssueRecord = \|IssueProps = " packages/pm/issue/src/spec.ts
grep -n "DocRecord = \|DocProps = " packages/kb/document/src/spec.ts
grep -rn "parseMarkdown" packages --include="*.ts" | grep -v node_modules   # 0（服务端解析器不存在；客户端 markdownToBlocks 仅切段）
grep -n "IssuePrincipal\|ISSUE_STATUS_DONE_ACTION" packages/pm/issue/src/capability/decide.ts
grep -n "parent\|folder" packages/kb/document/src/spec.ts                # 0（无层级字段）
ls ~/dsh-src/.agents/skills/dsh-code-review
grep -n "status:" specs/matter-review-orchestration-plan.md               # draft（已取消，不进入 v3）
grep -n "DDL_DISPATCH_LINK\|session_id" forge-pm/lib/dispatch-link.js
grep -n "SESSION_PROJECTION_KEYS\|todos" forge-pm/lib/session-projection-bridge.js
grep -n "name: \"matter_" forge-pm/mcp/matter-mcp.mjs
grep -n "todo/update" forge-agents/lib/run-events.todo.test.js | head
```

**复核要点**：

- v2 的 Client 继承已修：`packages/client/ui-matter/src/client/issue/contract/issue.ts` 从 `@matter/issue` 取类型；文档状态从 `@matter/vocab` 取。
- v2 的 R1–R4 已基本落地；v3 继续沿用，并新增 R5–R21。
- v2 的 `storage-media`、`project-controller`、`tool-*`、identity、interaction 仍是缺口；v3 按阶段补，不提前建空包。
- v2 的评审体系（REV/Run/verdict）不进入 v3；DSH 代码评审技能在 `~/dsh-src/.agents/skills/dsh-code-review/SKILL.md`，评审产出以文档/PR 评论回链。
- 当前正文模型是「blocks 真相 + `props.body` md 镜像」，且没有服务端 md→blocks 解析器；v3 把它升级成「md 契约 + blocks 真相 + 双向转换」，见 §5.4。
- 当前 Host 是单机单写者：`127.0.0.1` + 启动 token + `owner` principal。v3 的身份与实时层从这里开始替换。
