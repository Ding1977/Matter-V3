# 仓库文档索引

## 职责

把仓库里的 Markdown 与 Agent Note 扫成 `source = repo` 的文档行，并在搬家时保持同一个 `DOC-N`。这一页只写索引器的契约；双源文档树的语义归 [`pm.md`](pm.md)。

## 类型定义

`@matter/repo-docs` 两个入口：

| 导出 | 契约 |
|---|---|
| `discoverRepoDocs(root)` | 扫 `docs/**/*.md` 与 `.agents/notes/{lifecycle}/{class}/*.md`，返回候选（路径、标题、原始 md、`contentHash`、`docTier`、`lifecycle`、`noteKey`） |
| `syncRepoDocs({ db, workspaceId, repoId, root, actor, renames?, now? })` | 把候选对账进库，返回 `{ created, updated, moved, removed, unchanged, ids }` |

`docTier` 由路径推断：`docs/subsystems/` 下的文件 → `subsystems`，`docs/` 根的文件 → 去掉 `.md` 的名字，`.agents/notes/<lifecycle>/<class>/` 下的 → `notes/<class>`。`noteKey` 只在 Agent Note 上有值，形如 `{class}/{filename}`。

## 语义

**三级搬家识别，按序尝试。** ① 调用方传入的 Git rename（`git diff --find-renames`）；② Agent Note 的语义键（`{class}/{filename}`，文件名带日期所以跨生命周期唯一）；③ 内容指纹（本轮里消失路径与新增路径 `contentHash` 相同）。命中任何一级都原位改 `repoPath`，`DOC-N` 不变——工单的 `document_link` 与评论因此不断链。

**内容原样存。** `source = repo` 的行只存 `md` 与 `contentHash`，`blocks_json` 保持空；索引器**不调用** `@matter/blocks` 的 `parseMarkdown`——DSH 文档里的 `<details>`、HTML 锚点、注释会被解析器正确地拒绝，仓库文档不该走那条路。

**消失即软删，搬家不删。** 被搬家认领的行不会进删除分支；真正在仓库里消失且没被认领的行走 `deleteDocument`（软删），下一轮扫描不会复活。

**报告带 `ids` 映射。** `ids[repoPath] = DOC-N`，调用方挂 `document_link` 时不必再查库。

## 已知限制

- 只索引 `docs/` 与 `.agents/notes/`；其它目录（`README.md`、`packages/*/README.md`）不在范围。
- `renames` 需要调用方先跑 `git diff --find-renames`；索引器本身不调 git。
- 没有把 `proposed` → `implemented` 的搬家写进 `activity` 或通知；审计留给同步层。
- 不处理文档层级父子关系：每个仓库文件都是根节点（`parentId` 空）。
- `repoRef`（提交号）尚未写入：扫描只读工作区文件。
