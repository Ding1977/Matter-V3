# 仓库文档索引

## 职责

把仓库里的 Markdown 与 Agent Note 扫成 `source = repo` 的指针文档行：库中只存元数据与 `contentHash`，正文每次读取都从仓库检出读取。搬家时保持同一个 `DOC-N`；独立服务的定时同步与正文读取边界见[独立数据服务](standalone-server.md)。这一页只写索引器的契约；双源文档树的语义归 [`pm.md`](pm.md)。

## 类型定义

`@matter/repo-docs` 两个入口：

| 导出 | 契约 |
|---|---|
| `discoverRepoDocs(root)` | 扫 `docs/` 与 `.agents/notes/`，返回候选（路径、标题、临时 md、`contentHash`、磁盘 `modifiedAt`、`docTier`、`lifecycle`、`noteKey`） |
| `syncRepoDocs({ db, workspaceId, repoId, root, actor, renames?, now? })` | 把候选对账进库，返回 `RepoSyncReport`：`{ created, updated, moved, removed, unchanged, ids }` |

扫描范围只有仓库根下 `docs/**/*.md` 与 `.agents/notes/**/*.md`；显式排除表冻结为 `docs/dependency-catalog.md`、`docs/module-graph.md`、`docs/dsh-14-tier-doc-architecture.md`、`docs/dsh-gate-parity.md`、`docs/dsh-gates-adoption-plan.md`、`docs/i18n/pair-example.md`、`docs/i18n/pair-example.zh.md`、`docs/AGENTS.md`，以及任意路径的 `AGENTS.md`。当前仓库检出实测为 102 篇候选（`docs/` 40 篇 + `.agents/notes/` 62 篇）。

`docTier` 由路径推断：`docs/subsystems/` 下的文件 → `subsystems`，`docs/` 根的文件 → 去掉 `.md` 的名字，`.agents/notes/<lifecycle>/<class>/` 下的 → `notes/<class>`，`.agents/notes/README.md` 等根笔记 → `notes`。`noteKey` 只在四类生命周期目录（`proposed` / `implemented` / `rejected` / `archived`）下的 Agent Note 上有值，形如 `{class}/{filename}`。`document.status` 随路径派生：`docs/` 为 `implemented`，Agent Note 映射同一 lifecycle。标题取正文首个 `# ` 标题、无 H1 时回退文件名；`.agents/notes/` 下的标题会去掉门禁要求的 `Agent Note:` 前缀（大小写不敏感，去完为空则回退文件名），`docs/` 标题保持原样。

## 语义

**三级搬家识别，按序尝试。** ① 调用方传入的 Git rename（`git diff -M --name-status` 的 rename 对）；② Agent Note 的语义键（`{class}/{filename}`，文件名带日期所以跨生命周期唯一）；③ 内容指纹（本轮里消失路径与新增路径 `contentHash` 相同）。命中任何一级都原位改 `repoPath`，`DOC-N` 不变——工单的 `document_link` 与评论因此不断链。调用方不传 `renames` 时后两级仍能识别跨生命周期搬家与同内容移动。

**指针行不存正文。** `source = repo` 的行只存 `repoId`、`repoPath`、`title`、`contentHash`、`docTier`、`lifecycle` 与派生的 `status`，不写 `md`、不写 `blocks_json`，也不调用 `@matter/blocks` 的 `parseMarkdown`。建行走 `createDocument`（携带的 md 被忽略），更新只走 `updateDocumentMeta` 的差异 patch；`updateDocumentContent` 对仓库行抛错，搜索索引只录标题、正文留空。

**真实修改时间。** 候选的磁盘文件 mtime（毫秒）写入仓库行的 `repoModifiedAt`；内容未变但 mtime 变时 `syncRepoDocs` 仍走 `updateDocumentMeta` 刷新该字段（递增 `rev` 并写差异事件），内容变化时同时刷新 `contentHash` 与 `repoModifiedAt`。`updatedAt` 继续记录同步写库时刻，`createdAt` 保持入库时刻；文档 DTO 暴露 `repoModifiedAt`，界面以其作为仓库文档的更新时间与排序，并以 tooltip 保留同步入库时间。

**正文读盘。** 仓库行的当前正文交给 `@matter/references-controller` 的 `DocumentContentReader` 端口：`createRepoReader(repoRoots)` 按 `repoId → 绝对根目录` 映射读取 `repoPath`，只接受映射内的仓库与不越出根目录的规范化路径，读失败返回 `undefined`。服务端未注入 reader 或读不到文件时，引用视图降级为 `contentStatus: "source-unavailable"`，指向该仓库目标的锚点同样降级，不让整个读取接口失败。

**派生边在同步期写。** 每个新增、搬家或内容/元数据变化的候选，都会在提交对账前用候选 md 校验解析，并在同步中用 `refreshDocumentMarkdownEdges` 原位刷新该行的边；同步末尾 `rebuildWorkspaceEdges` 只重建托管源，跳过仓库行并保留其既有边。因此清空边表后，仓库行的边需要由下一轮同步按磁盘正文恢复，而不是读取或托管写入时重算。

**消失即软删，搬家不删。** 被搬家认领的行不会进删除分支；真正在仓库里消失且没被认领的行走 `deleteDocument`（软删），下一轮扫描不会复活。同步对账按文件逐个提交，不是整轮单事务，最后统一重建派生边。

**报告带 `ids` 映射。** `ids[repoPath] = DOC-N`，调用方挂 `document_link` 时不必再查库。

**唯一内置调用方。** `@matter/matter-server` 在配置了 `--repo-root` 与 `--repo-id` 时启动内置同步 loop：首轮延迟后同步，此后每 5 分钟 tick，每次 tick 前从 `git -C <root> rev-parse HEAD` 与 `git diff -M --name-status <prev> <head>` 取 rename 对；actor 为 `{ kind: "service", actorId: "repo-docs" }`。细节与手动端点见[独立数据服务](standalone-server.md)。

## 已知限制

- 范围只覆盖 `docs/` 与 `.agents/notes/` 减去冻结排除表；`README.md`、`packages/*/README.md` 等不在范围。
- 索引器本身不调 git：`renames` 仍由调用方从 `git diff -M --name-status` 传入。
- 不写 `repoRef`（提交号）；每轮全量扫描对账，靠内容哈希与磁盘 mtime 跳过写。
- 没有把 `proposed` → `implemented` 的搬家写进 `activity` 或通知；状态与元数据差异由领域写入产生。
- 不处理文档层级父子关系：每个仓库文件都是根节点（`parentId` 空）。
- 幂等键 `repo:<repoId>:<repoPath>` 仍按路径缓存建行结果；删行后同路径重新出现时的复用风险留待后续处理。
