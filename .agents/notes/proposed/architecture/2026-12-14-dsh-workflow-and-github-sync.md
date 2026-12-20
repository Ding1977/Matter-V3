# Agent Note: DSH 研发流产品化、双源文档树与 GitHub 主权同步

Status: proposed

## Problem

DSH 的日常研发流程已经沉淀出一套带机器门禁的闭环：GitHub Issue（标签 `enhancement` / `bug` / `task`、`area/*`、`priority/p0`–`priority/p3`）→ 仓库 `.agents/notes/{proposed|implemented|rejected|archived}/` 决策笔记 → `AGENTS.md` / `docs/` / 包 `README` 14 层文档 → Agent 会话里的 `timeline` / `tool-todo` → 四段式 PR（含 `Fixes #N` 与 `AI Usage`）→ `dsh-code-review` 与加权审批 → CI 门禁与升级指南 / 事故复盘。

这套流程的产出天然散落在代码仓、GitHub 与 Agent 会话多处，非工程视角很难看清全局进度；但如果 Matter 强行要求把仓库文档搬进自有数据库重写，就会逼 Agent 维护两套文档，很快漂移。同时，对比 Plane 等成熟开源 PM 后确认：「Agent 有身份」和「MCP server」已不是 Matter 独有差异，Matter 真正不可替代的护城河在于**运行时与工作同源**（Agent 就是 DSH 本体，会话、工具、14 层活文档与工单交付物在同一条数据链上）、**Human + Agent 统一授权模型**（不分两套 bot 身份）、以及**块级 `id + rev` 支撑的数据层逐块提案与交付物关单门禁**。

此外，GitHub 的 `assignees` 只能填具备仓库权限的 GitHub 账号，与 Matter「Human + Agent 统一成员」冲突；盲目双向同步也会在编辑冲突与回声事件上死循环。本笔记定义 DSH 研发流如何映射到 Matter 产品能力、如何把仓库活文档与平台托管文档收拢进同一棵文档树，以及 Matter 主源下的 GitHub 同步契约。基础表结构与写路径归 [`2026-12-12-pm-core.md`](2026-12-12-pm-core.md)；正文与文档树规则归 [`2026-12-12-matter-document-model.md`](2026-12-12-matter-document-model.md)；块内协同与 mention 身份归 [`2026-12-13-block-inline-collaboration.md`](2026-12-13-block-inline-collaboration.md)；身份与外部账号表归 [`2026-12-12-identity-permissions.md`](2026-12-12-identity-permissions.md)；会话链接与外部接口归 [`2026-12-12-agent-collaboration-external.md`](2026-12-12-agent-collaboration-external.md)。

## Decision

### D1 · 单真源分工：Agent 保持不变，只写一套文档

```mermaid
flowchart TB
  subgraph AgentSide["Agent 与代码仓（工作方式保持不变）"]
    AG["DSH Agent<br/>/plan · dsh-goal · timeline/todo"]
    GIT["Git 仓库（14 层活文档）<br/>AGENTS.md · docs/ · .agents/notes/ · README"]
    GH["GitHub<br/>Issue 镜像 · PR（四段式 + AI Usage）· CI · 加权审批"]
  end

  subgraph Bridge["无侵入接入层（P6 独立插件）"]
    IDX["@matter/repo-docs<br/>扫描 14 层目录与 Note 生命周期"]
    SYNC["@matter/sync-github<br/>主权出站同步 + PR 事件回推"]
    SES["会话投影桥<br/>只读 timeline / todo / 进度摘要"]
  end

  subgraph Matter["Matter 统一工作台（P3 底座 + P3–P6 渐进呈现）"]
    TREE["双源统一文档树<br/>repo 映射文档 + matter 托管文档"]
    ISS["工单作战室（Issue 主源）<br/>状态机 · 交付物门禁 · PR/CI 卡 · 进度"]
    TL["Matter 活动时间线"]
  end

  AG --> GIT
  AG --> GH
  AG --> SES
  GIT --> IDX
  GH <--> SYNC
  IDX --> TREE
  SYNC --> ISS
  SES --> ISS
  TREE <--> ISS
  ISS --> TL
```

Agent 继续直接按 DSH 规范读写 Git 仓库内的 Markdown 并过仓库门禁（`check:docs`、`doc-sync`），不写第二套私有文档格式。Matter 通过只读索引与链接投影把六处分散信息聚合到统一文档树与工单详情页：

| 信息类 | 权威真源 | Matter 侧形态 |
|---|---|---|
| 代码仓 14 层文档（`AGENTS.md`、`docs/*`、`.agents/notes/*`、包 `README`） | Git 仓库 | `document(source='repo')` 索引节点与原始 `md` 缓存 |
| 产品规划、调研、草稿、跨仓讨论 | Matter | `document(source='matter')`，`blocks_json` 真相 + `md` 投影 |
| 工单定义、扩展字段、交付物链接、关单门禁 | Matter | `issue` + `issue_assignee` + `document_link` |
| PR 状态、Diff、CI 检查、加权审批分、`AI Usage`、Stacked PR 栈 | GitHub | `external_link(kind='pr')` 只读快照（对齐 `dsh-experimental-forge`） |
| Agent 会话执行进度（`timeline` / `tool-todo`） | DSH Session | `session_link` 只读摘要与水位，不复制 transcript |

### D2 · 双源文档树与防断链机制

`document` 表通过 `source = 'matter' | 'repo'` 把两类文档装入同一棵文档树，统一检索、统一挂工单交付物、统一渲染与评论，但严格分流正文契约：

- **`source = 'matter'`**：走 `@matter/blocks` 块模型真源（`inline: RichText` 与 `blockRev`）与 `parseMarkdown` 拒绝清单，支持富文本与块级并发。
- **`source = 'repo'`**：Git 原始 Markdown 即真相，`blocks_json` 保持 `NULL`，**绝不强跑 `parseMarkdown`**（避免 DSH 仓库内 `<details>`、HTML 锚点、注释、嵌套列表触发误拒）；数据库只缓存原始 `md`、`content_hash`、`doc_tier`、`lifecycle`（`proposed / implemented / rejected / archived`）并入 FTS5 索引。

为防止 Agent Note 从 `proposed/` 迁入 `implemented/` 时导致工单 `document_link` 与评论断链，所有内部引用绑定稳定 `DOC-N`，`@matter/repo-docs` 索引器按三级顺序识别搬家并原位更新同一 `DOC-N`：

1. **Git 重命名追踪（首选）**：增量同步用 `git diff --find-renames -M` 直接读取 `old_path → new_path`。
2. **Agent Note 语义键兜底**：对 `.agents/notes/{lifecycle}/{class}/{yyyy-mm-dd-slug}.md`，以 `{class}/{filename}` 作为仓库内稳定匹配键（文件名带首次提出日期，跨生命周期移动不重名）。
3. **内容指纹兜底**：同一轮扫描内「消失路径的 `content_hash` 等于新增路径的 `content_hash`」时原位更新路径。

仓库文档编辑走两段演进，共用同一张表结构：

- **V1**：在 Matter 内只读浏览、全文检索、挂工单交付物与评论批注；需修改时一键派单给 Agent 在代码仓按标准 PR 流程完成。
- **V2**：为有写权限的成员提供「建议修改（Propose Edit）」，在 Matter 改完 Markdown 后由后台自动建分支、提交 Commit、开 PR 并触发仓库 `check:docs` 门禁，合入后刷新索引，绝不绕过 Git 门禁直改主干。

### D3 · Matter 主源的 Issue 模型与 GitHub 严格字段对齐

Matter 是 Issue 的权威主源：日常建单、编辑与扩展字段全部写入 Matter，经 `outbox` 出站同步到 GitHub 形成对齐镜像（回填 `githubRef` 编号 `#N`，让 PR 继续写 `Fixes #N` 并通过 DSH `Issue policy` 校验）。

| 字段 | Matter 侧 | GitHub 侧 | 对齐规则 |
|---|---|---|---|
| `title` | 必填标题 | `issue.title` | Matter 变更出站同步 |
| `md` | 规范 Markdown 正文 | `issue.body` | 同步正文；Matter 关联文档、负责人与交付物摘要写入底部固定锚点块 `<!-- matter:sync:start -->...<!-- matter:sync:end -->` |
| `status` | `backlog / todo / in_progress / in_review / done / canceled / duplicate` | `state` + `state_reason` + Project `Status` | `done`→`closed(completed)`，`canceled`→`closed(not_planned)`，`duplicate`→`closed(duplicate)`，其余→`open`；同时对齐 5 态看板 |
| `issueType` | `feature / bug / task` | 类型标签 `enhancement` / `bug` / `task` | 沿用仓库现有标签，不新增 Label |
| `priority` | `p0 / p1 / p2 / p3 / none` | 标签 `priority/p0`–`priority/p3` + Project `Priority` | 与 DSH 优先级策略一致；标签名沿用仓库现有格式 |
| `kind` / `areas` / `labels` | `kind`（单值）+ `areas` + 其余 `labels` | `issue.labels` | `areas` 投射为 `area/*`、`labels` 透传；仓库暂无 `kind/*` 标签，`kind` 留在 Matter 侧 |
| `milestone` / `startDate` | 里程碑与开始日期 | `milestone` / Project `Start Date` | 首次进入 `in_progress` 或关联 PR 打开时初始化 `startDate` |
| `parentId` | 父工单 ID | GitHub Sub-issues | 对齐父子拆解 |
| `assignees` | `issue_assignee(issue_id, member_id)` | 原生 `assignees` + 正文锚点区 | 见 D4 双通道投射 |

Matter 独占扩展字段（不强塞进 GitHub）：`blocks_json`、`rev`、`content_rev`、`workspace_id`、`project_id`、`sort_key`、`due_date`、`props_json`、`document_link`（10 种 DSH 角色）、`no_deliverable_reason`、`session_link`、`external_link`。

冲突与外部事件处理：

- **PR 执行面事件听 GitHub**：PR 打开（含 `Fixes #N`）→ 工单推 `in_progress`；请求评审 → `in_review`；打回 `CHANGES_REQUESTED` → 退回 `in_progress`；PR 合并 → 触发 Matter 关单交付物与关联 Note 转正检查。
- **外部新建 Issue**：社区或外部在 GitHub 新建的 Issue 自动导入 Matter 建单并挂 `external_link` 纳管。
- **外部修改共享字段**：记入 `activity` 审计并标记冲突告警，默认以 Matter 主源为准，不静默覆盖，提供人工采纳外部变更的显式动作。
- **防死循环**：所有同步记录在 `external_link` 保存 `sync_hash`、`external_updated_at` 与 `outbox_seq`；收到同指纹回声直接忽略。传输支持 Webhook 实时推送与 5–10 分钟增量轮询双保险，本地单机无公网域名也可运行。

### D3.1 · 属性字段统一：DSH 文档 / GitHub Issue / GitHub PR

属性真相保持 Matter `IssueDto`；外部字段只做适配，不把 GitHub / DSH 原字段搬进领域模型。规范键由 `@matter/vocab` 的 `ISSUE_PROPERTY_KEYS` 给出（title / status / issueType / priority / kind / areas / labels / milestone / startDate / dueDate / projectId / parentId / assignees）。

| 统一键 | Matter 规范 | DSH 文档规范 | GitHub Issue | GitHub PR |
|---|---|---|---|---|
| title / body | title + blocks，md 是投影 | issue md 以 H1 开头，正文在 H1 后；14 层 docs 与 Agent Notes 是文档域正文，不当作 issue 属性 | issue.title / issue.body | PR title / 四段式 body（Motivation · Changes · Testing · AI Usage）属于 PR 快照，不覆盖 issue title/body |
| status | backlog/todo/in_progress/in_review/done/canceled/duplicate | frontmatter 无 status；文档生命周期/repo 状态归 document | state + state_reason + Project Status | open / review requested / changes requested / merged 只按工作流事件推动 issue.status；PR 自身 state、draft、merged、mergeable 是 PR 快照字段 |
| issueType | feature / bug / task | frontmatter 无 type；DSH issue labels 可按配置把 bug/feature 映射到 type，无法判定时落 task | 类型标签 enhancement/bug/task | 不映射到 PR；PR 不占 issue type |
| priority | p0–p3 / none | frontmatter priority P0–P3，按大小写不敏感归一为 p0–p3 | 标签 priority/p0–priority/p3 + Project Priority | PR 不写回 issue priority |
| kind / areas / labels | kind 单值 + areas[] + 剩余 labels[] | issue frontmatter labels 必须属于配置分类；kind/area 归一到规范字段，不重复存储 | labels：area/*、其余原样透传；kind 暂不投射 | PR labels 只留 PR 快照 |
| milestone / startDate / dueDate | milestone；startDate 可创建/更新/清空；dueDate 为 Matter 扩展 | 文档规范无这些 frontmatter 字段，不发明 | milestone；Project Start Date；dueDate 按既有决定留在 Matter，不反向写 GitHub | PR milestone / 日期不回写 issue |
| projectId / parentId | Matter 关系（项目、父子单） | 文档树 parent/path 归 document，不混为 parentId | Projects；Sub-issues 对应 parentId | PR base/head branch 不等于 projectId/parentId |
| assignees | issue_assignee 的 member id 列表 | 文档规范无 assignee，身份归 Matter 成员域 | 原生 assignees 只投已绑 GitHub 账号子集 + 正文锚点区 | PR author / reviewers / assignees 是 PR 快照，不等于 issue 负责人 |

**映射家与兼容规则**

- `@matter/vocab` 统一提供 `normalizeIssuePriority`（P0↔p0）、`canonicalPriorityToDsh`、`githubIssueTypeOf` / `issueTypeFromGithub`、`githubIssueStateOf` / `issueStatusFromGithub`、`githubIssueLabelsOf` / `splitGithubIssueLabels`；存储、域和控制器都消费同一规范键。
- GitHub Issue 的 open 无法区分 backlog/todo/in_progress/in_review，默认只回落 todo；需要更细状态时由 Project Status 映射补充。未知的 closed reason 不静默猜测，保留在镜像快照并报冲突。
- PR 不是 Issue 属性容器：PR 的 number、state、draft、merged、base/head、author、reviewers、reviewDecision、CI checks、mergeable、linkedIssues、additions/deletions、mergedAt 等存 `external_link(kind='pr')` 只读快照；PR 事件只按既定工作流推进 issue.status。
- DSH 14 层 docs / Agent Notes 不是 issue 字段来源；通过 `document_link` 角色（proposal/decision/spec/plan/deliverable/review/…）与双源文档树关联。DSH issue md 仅适配 title/body、priority、labels（及可归一的 type）。
- 后端 `startDate`（create/update/read）与 `issueType` update 已补进 storage / domain / issue-controller；客户端属性写端口仍待按同一契约接入。

### D4 · `assignees` 统一设计：Human + Agent 平等与双通道投射

工单负责人的唯一真源是 `issue_assignee(issue_id, member_id, assigned_at)`，彻底与外部账号解耦：

1. **内部零物种、零外绑依赖**：人类、Agent 或「人类 + Agent 结对」都以同一 `member_id` 写入 `issue_assignee`；筛选、权限、通知、四眼原则（实施者不得关闭自己实施的单）全部只看 `member_id`。正文提及同样走自包含 `[@名称](#member/<memberId>)`，与 `issue_assignee` 共享同一身份体系。
2. **对称可选外部账号表**：身份域（P4）提供可选表 `external_identity(member_id, provider, external_id, login, verified_at)`。有 GitHub 账号的人类或独立 Bot 账号（如专属 Agent Bot）均可绑定；未绑定的 Agent 与非研发人类成员在 Matter 内完全正常指派。
3. **GitHub 双通道投射**：
   - 原生 `assignees` 仅填入「已绑 GitHub 账号且具仓库协作者权限」的子集，其余成员不强塞、不报错；
   - 正文底部 `<!-- matter:sync:start -->` 锚点块始终完整列出全部 Matter 负责人（含无 GitHub 账号的 Agent 与人类）。
4. **防反向冲刷**：比对 GitHub 原生 `assignees` 差异时，只针对「已绑 GitHub 账号的成员子集」计算，绝不因 GitHub 列表不含无号成员而误删 Matter 里的 Agent 或人类负责人。
5. **与会话派单解耦**：`issue_assignee` 表达责任归属（跨会话稳定），`session_link`（P6）表达正在执行的会话实例（可交接），互不混淆。

### D5 · 阶段落点与门禁

- **P3（底座预留，不写网络同步）**：落定 `document` 双源列、`issue` 全部对齐字段与复合写 `{ fields, md }`、`issue_assignee`、`document_link` 10 种角色与 `external_link` 表结构。
- **P4（身份域）**：落定 `external_identity` 可选表，并保持仅 `owner` / `admin` 可创建和启停成员（含 Agent 成员）。
- **P6（外部集成）**：交付 `@matter/repo-docs`（仓库索引器 + 三级搬家识别 + V1 批注派单 / V2 建议修改 PR）与 `@matter/sync-github`（对齐 `dsh-experimental-forge` 的 PR 投影 + Issue 主权出站同步 + Webhook / 轮询校准）；MCP 工具面采用「资源 + 动作」二段式并带 `readOnlyHint` / `destructiveHint` 标注。

| 门禁 | 判红 |
|---|---|
| 零重复写 | Agent 在标准 DSH 研发流中被要求调用额外私有文档写接口重复写同一份技术文档 |
| 仓库解析隔离 | `source = 'repo'` 文档触发 `@matter/blocks` 的 `parseMarkdown` 拒绝报错 |
| 搬家断链 | Agent Note 从 `proposed/` 迁到 `implemented/` 后产生重复 `DOC-N` 或工单链接失效 |
| 成员平等 | `issue_assignee` 或同步逻辑按 `memberKind` 分支，或无 GitHub 账号成员指派失败 / 被反向同步误删 |
| 同步防环 | Matter 写入 → GitHub → Webhook 回推触发二次写库或二次 `activity` |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 把仓库 14 层文档全部迁入 Matter 数据库 | 逼 Agent 改写习惯或维护两套文档，绕开仓库的 121 条文档门禁，很快漂移。 |
| 以 GitHub Issue 为绝对主源，Matter 只做只读看板 | 丧失 Matter 对工单扩展字段、交付物门禁与工作流的演进控制权。 |
| 要求每个 Agent 必须绑定真实 GitHub 账号才能当 assignee | 违背 Human + Agent 同等成员原则，且绝大多数 Agent 与非研发成员没有独立 GitHub 账号。 |
| 对 `source = 'repo'` 文档也强制走 `parseMarkdown → blocks` | 仓库真实 Markdown 含 `<details>`、HTML 锚点、注释与嵌套列表，会导致大量合法仓库文档无法入库。 |
| 在 P3 直接实现 GitHub 网络同步与仓库 Git 扫描 | 拖慢 PM 核心存储与正文底座的验收，把外部网络波动带入 P3 门禁；P3 预留表结构、P6 挂插件最稳妥。 |

## Consequences

正向：

- Agent 完全保留 DSH 原生研发习惯，全流程只写一套文档，继续受仓库 121 条门禁保护。
- 人类在 Matter 单一工具内即可全局浏览仓库 14 层文档、平台托管文档、工单交付物、Agent 进度与 GitHub PR/CI 状态。
- Matter 掌握工单主权与扩展能力，同时与 GitHub 字段严格对齐，无缝兼容 `Fixes #N` 与 `Issue policy`。
- `issue_assignee` 与 `external_identity` 解耦，Human 与 Agent 在指派和同步上彻底平等。

代价与风险：

- 需要维护两类正文契约（`matter` 走块真相、`repo` 走 Git 原始 md），渲染器与编辑入口必须显式区分 `source`。
- GitHub 锚点块依赖约定的 HTML 注释标记，若外部手动删掉锚点块，下次同步需在文末安全重建而不破坏正文。
- 仓库文档 V2 在线建议修改依赖 Git 写凭据与分支冲突处理，必须严格放在 V1 稳定后再开启。

验证要求：

- 真实闭环验证：Matter 建单 → 自动在 GitHub 建号 `#N` → Agent 在仓库写 `proposed/` Note 与代码 → 同 PR 转 `implemented/` 并带 `Fixes #N` → Matter 文档树与工单详情自动收齐全部状态与交付物，且 `DOC-N` 不断链。
- 同步防环与反冲刷验证：验证 `sync_hash` 拦截 Webhook 回声；验证「已绑号人类 + 未绑号 Agent」双通道投射，且 GitHub 回传不误删未绑号成员。
