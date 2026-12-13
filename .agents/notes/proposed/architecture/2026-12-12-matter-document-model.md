# Agent Note: 正文契约与文档域

Status: proposed

## Problem

DSH 0.3 没有 blocks、markdown、document、editor 包；npm 上的 `dsh-blocks` / `dsh-markdown` / `dsh-document` / `dsh-editor` 全部不存在。Matter 的正文只能自建。

正文同时服务两类读者：富编辑器需要块树（嵌套、引用、视图、多栏），Agent 与外部系统只方便写 markdown。若只存块，Agent 接入成本高；若只存 md，`view` / `syncedBlock` / 多栏等结构会丢。文档库还需要层级，单的产出物要有落点；当前仓库没有文档域、没有树、没有 issue → document 链接。

## Decision

### D1 · 记录形状与双源真相

文档树按 `source` 严格区分两类正文真相（每类只有一个家，不写两套）：

- **平台托管文档（`source = 'matter'`）与工单正文**：正文真相在 `blocks`（`BlockArray`，28 种块的判别联合，含块级 `rev`），`md` 是由 `blocks` 派生的规范 Markdown 投影。记录形状：`{ props, blocks, md }`；数据库列：`blocks_json`、`md`、`content_rev`。
- **仓库映射文档（`source = 'repo'`）**：Git 仓库里的原始 Markdown 文件即真相（如 `.agents/notes/`、`docs/`、包 `README`）。数据库只缓存原始 `md`、`content_hash`、`repo_path`、`doc_tier`、`lifecycle`，**`blocks_json` 固定为 `NULL`，不强跑 `parseMarkdown`**，避免仓库内合法的 `<details>`、HTML 锚点、注释与嵌套列表触发解析拒绝（详见 [`2026-12-14-dsh-workflow-and-github-sync.md`](2026-12-14-dsh-workflow-and-github-sync.md)）。

块的内联内容用可替换的富文本表示（`inline: RichText`），不用裸字符串：这是将来接入字符级合并的唯一接缝，先在 schema 里留出位置，避免加协同时改全表。

并发边界固定在块边界。块边界以上（增删块、移动块、改块类型、改块属性）一律走事务，按 `rev` / `blockRev` 判冲突；边界以内（同一块的内联文字）才允许字符级自动合并。块内合并不得改变块的数量、顺序或类型；一旦某次合并会改变块结构，必须升级为块操作并重新判冲突。内联表示、Yjs 作用域与升级识别规则归 [`2026-12-13-block-inline-collaboration.md`](2026-12-13-block-inline-collaboration.md)。

正文并发用 `content_rev`，与元数据的 `rev` 分开：改标题不阻塞改正文，改正文的并发才用 `content_rev` 与块 rev。

### D2 · 转换方向

```mermaid
flowchart LR
  B["blocks<br/>正文真相"] -->|exportMarkdown| M["md<br/>契约投影"]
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

五条硬规则：

1. 一次写只走一条通道：整篇 `md`，或块级写。块级写分结构操作与 `inline` 提交两种，同一请求内不得混用；`md` 与块级写同给、或结构操作与 `inline` 混用，一律返回 `validation/ambiguous-content`，不猜哪个赢。
2. md 写必须解析成功才落盘；不支持的结构（`view` 查询、`syncedBlock`、任意 HTML 等）返回 `validation/unsupported-markdown`，列出具体构造与位置；不许静默降级成段落。提及按 `[@x](#member/<id>)` 解析，裸 `@handle` 解析失败返回 `validation/unresolved-mention`，不降级为纯文本。
3. 规范 md 由 blocks 重算；输入的格式可能在往返中被规范化（标题空格、列表符号、代码围栏），响应返回规范 md。
4. md 可重建；提供 `rebuild-md` 管理命令，md 与 blocks 漂移时以 blocks 为准并告警。
5. md 写是整篇替换，块操作是局部写；md 写带 `baseContentRev`，块操作带 `blockId + baseBlockRev`，交叉时后到者按 `content_rev` 判冲突。

### D3 · 转换器归属

`@matter/blocks` 同时拥有 `parseMarkdown(md): Block[]` 与 `exportMarkdown(blocks): string`。两者成对做往返测试：支持的子集 `md → blocks → md` 稳定；不支持的子集在解析入口明确拒绝。

`md` 是有损契约：`view`、`toc`、`syncedBlock`、`embed.html`、附件 mime 等块在导出时只能降级或丢弃。对外返回的 md 是「可读、可检索、可交换」的投影，不是全量结构的可逆存档；需要完整结构时只能走编辑器通道。

新增块类型必须同时提交 `parseMarkdown` / `exportMarkdown` 的往返测试与拒绝清单条目；只加 schema 与编辑器渲染、不交转换对的块不予合入。扩到第 29 种块之前，先证明该块无法用现有块的组合表达。

### D4 · 对外契约

| 通道 | 字段 | 说明 |
|---|---|---|
| Remote `document.get` / `issue.get` | `md` | 外部与 Agent 只读 md |
| Remote `document.getForEditor` | `blocks` + `md` + `contentRev` | 只服务本仓富编辑器 |
| Remote `document.updateContent` | `md` 或 `blocks` 之一 | 解析失败不落盘 |
| HTTP `/api/v1` | `md` | 与 Remote 同域 |
| Agent 工具 `matter_doc` / `matter_issue` | `md` | 不暴露 blocks |

旧字段 `body` 不再出现；新代码、新契约统一用 `md`。

### D5 · 文档树

文档是双源树（`source = matter | repo`），不是平铺列表。`kind = folder | doc`，`parent_id` 指父节点，`path` 是由**稳定节点 ID** 拼接的物化路径（如 `/PRJ-1/DOC-3/DOC-12/`，改标题或中文重名不触发子树路径重写；展示面包屑由读面关联标题生成），`sort_key` 是同级排序键。

| 规则 | 判据 |
|---|---|
| 不成环 | 移动节点时校验目标不是自己或后代 |
| path 一致 | 移动后重算子树稳定 ID `path`；`path` 与 `parent_id` 不一致即红 |
| 深度上限 | 默认 8 层，超出拒绝 |
| 移动双端权限 | 需要源父与目标父的写权限 |
| 权限继承 | 文档继承最近祖先 / 项目的可见性；私有子树可覆盖 |
| 删除 | 删除非空 folder 必须显式选择 `cascade`（连同子节点）或 `reparent`（先移出子节点） |
| 仓库搬家防断链 | `source = 'repo'` 文档移动（如 Agent Note `proposed/ → implemented/`）按「Git rename → Note `{class}/{filename}` 语义键 → 内容指纹」原位更新同一 `DOC-N`，不生成重复记录 |

仓库文档在 Matter 中按两阶段演进：V1 提供统一目录、渲染阅读、全文检索、工单关联与评论批注（修改派单给 Agent 走 Git 流程）；V2 增加在线「建议修改（Propose Edit）」自动建分支开 PR 触发仓库门禁。默认根可配置，不强制所有项目同构。

### D6 · 单的产出物

单的文档型产出物不塞进单的正文；它是一篇文档（平台托管或仓库映射），落在文档树的某个节点下，单里只放链接、摘要与验收引用。代码型产出物（分支 / PR / commit）用 `external_link` 挂在单上，不进文档树。

`document_link(issue_id, document_id, role)` 的 `role` 对齐 DSH 研发流 10 种角色：`proposal / decision / spec / plan / report / reference / deliverable / review / postmortem / upgrade-guide`。单详情有「交付物」区块，按 role 分组显示标题、路径、状态与来源徽章。

单关单（`done`）必须满足其一：至少一个 `deliverable` 链接；或显式填写「无交付物」理由。这把「结论进了哪里」从人工纪律变成门禁。

### D7 · 搜索、导出、时间线

FTS 索引 md；块引用与反查 edges 由 blocks 派生；导出用 md 并标注有损清单；时间线只记录 `document/changed`、`link/created` 等摘要，不复制正文。

### D8 · 门禁

| 门禁 | 判红 |
|---|---|
| 正文契约 | Agent 工具 / 外部 HTTP / `document.get` 出现 `blocks` 字段（编辑器通道除外） |
| 转换成对 | 新增或修改转换器没有往返测试；解析失败返回段落或空内容而不是类型化错误 |
| 单交付物 | `done` 时既无 `deliverable` 链接、又无「无交付物」理由 |
| 文档树 | 成环、超深、移动缺源 / 目标权限、path 与 parent 不一致 |
| 投影可重建 | md 与 blocks 漂移但 `rebuild-md` 不告警；搜索索引与 md 不一致 |
| 并发边界 | 块内合并改变了块的数量、顺序或类型；或块边界以上的写未走事务 |
| 新块准入 | 新增块类型缺少 md 往返测试或拒绝清单条目 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| md 是唯一真相 | 无法无损表达 `view` / `syncedBlock` / 多栏；富编辑器每次读都要解析，结构会丢。 |
| blocks 是唯一契约 | Agent 与外部系统要理解 28 种块；接入成本高，且大多数场景只需要写一段 markdown。 |
| md 与 blocks 双写、互不派生 | 两份真相迟早漂移；谁对谁错没有判据。 |
| 不建文档树，继续平铺 | 单的产出物没有落点；文档库无法按项目 / 规格 / 计划分层。 |
| 把交付物塞进单正文 | 单会变成第二文档库；长文与单状态耦合，关单后内容仍被锁在单里。 |
| 先做纯文本，块后置 | 块 schema 与引用是 Matter 的核心能力；后置会让文档域再返工一次。 |

## Consequences

正向：

- Agent 只写 md，不需要理解块树；富编辑器保留完整结构。
- 正文只有一个真相，md 可随时重建；搜索、导出、外部契约共享同一份投影。
- 单的产出物有明确落点，关单有可核的门禁。
- 文档树让权限继承、面包屑、移动与项目归档有统一结构。

代价与风险：

- 服务端 md → blocks 解析器是本版最大工作量；需要先定支持子集与拒绝清单。
- md 是有损契约；Agent 读不到 `view` / `syncedBlock` 的完整结构，必须在契约里写清。
- 块级并发与 md 整篇写交叉时冲突较多；需要前端提供明确的冲突提示。
- 文档树移动要重算 path；父链、权限与缓存失效要一起处理。
- 单关单门禁会增加填写成本；「无交付物」理由必须可见、可审计。

验证要求：

- 先在 8–10 个高频块上证明 `md → blocks → md` 稳定，再扩到 28 种。
- 用一个真实项目跑「建单 → 写正文 → 建文档 → 挂交付物 → 关单」全链路。
- 用一个跨项目移动与一个私有子树验证权限继承与 path 重算。
