# @matter/repo-docs

## Summary

扫描仓库的 `docs/` 与 `.agents/notes/`，对账成 `source = repo` 的指针文档行（库里不存正文，只存元数据、`contentHash` 与磁盘修改时间 `repoModifiedAt`）；搬家按 Git rename、Agent Note 语义键、内容指纹三级识别，保持同一个 `DOC-N`。

## Use this package

```ts
import { discoverRepoDocs, syncRepoDocs } from "@matter/repo-docs"

const candidates = discoverRepoDocs("/path/to/checkout")
const report = syncRepoDocs({ db, workspaceId: "WS-1", repoId: "matter-v3", root: "/path/to/checkout", actor })
report.ids["docs/architecture.md"] // DOC-N
```

## Understand the implementation

`discoverRepoDocs` 只读文件系统：仓库根下 `docs/**/*.md` 与 `.agents/notes/**/*.md`，排除冻结表中的 8 个路径（生成目录、退役架构文档、双语样例与 `docs/AGENTS.md`）以及任意 `AGENTS.md`；给出标题（首行 `# ` 或文件名；`.agents/notes/` 下的笔记会去掉门禁前缀 `Agent Note:`，去完为空则回退文件名，`docs/` 保持原样）、候选原始 md（仅本次同步临时使用）、`sha256` 指纹、磁盘文件修改时间 `modifiedAt`（毫秒）、`docTier`、`lifecycle` 与 `noteKey`。`.agents/notes/README.md` 等根笔记的 `docTier` 为 `notes`。

`syncRepoDocs` 按顺序对账：先在库里按 `repoPath` 找；找不到再按 `renames`（Git）、`noteKey`（Agent Note 语义键）、`contentHash`（内容指纹）找可搬家的旧行；都不命中才新建。搬家用 `updateDocumentMeta` 改 `repoPath`，所以 `DOC-N` 不变、工单链接不断。消失且未被认领的行软删。

状态随路径派生并写入 `document.status`：`docs/` 文档为 `implemented`，`.agents/notes/<lifecycle>/` 映射同一 lifecycle 四态；`lifecycle` 列继续作为同步内部值，离开 notes 目录时以 `null` 清空。只有标题、tier、lifecycle、status、内容、路径或文件 mtime 真的变化才写对应字段，活动由领域写入的真实差异生成。内容未变而文件 mtime 变化时仍刷新 `repoModifiedAt`（递增元数据 `rev` 并写 `document/changed`，界面随之刷新）；`createdAt` 与 `updatedAt` 继续记录入库与同步写库时刻。同步不写 `labels_json`。

仓库行是指针：只存 `contentHash`、`repoModifiedAt` 与元数据，不存 `md`、不写 `blocks_json`，也不调用 `parseMarkdown`；建行走 `createDocument`（传入的 md 被忽略），更新只走 `updateDocumentMeta`，不调用 `updateDocumentContent`（该函数对 repo 行抛错），搜索索引只写标题、body 留空。

仓库文档的派生引用边由 [@matter/references](../references/README.md) 负责：每个新建、搬家或内容/元数据变化的候选都用临时 md 经 `refreshDocumentMarkdownEdges` 刷新该行的边并先校验解析；同步末尾 `rebuildWorkspaceEdges` 只重建托管源并跳过仓库行、保留既有边。正文本身不存库，由 `@matter/references-controller` 的 reader 在读请求时从仓库检出读取；读不到时视图降级为 `source-unavailable`。内置定时调用方是 `@matter/matter-server` 的 repo-docs loop。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 范围只有 `docs/` 与 `.agents/notes/`，并受冻结排除表与任意 `AGENTS.md` 排除限制；其它目录（`README.md`、`packages/*/README.md`）不在范围。
- 正文不存储：库里的 repo 行只有元数据、`contentHash` 与 `repoModifiedAt`；没有注入 reader 或检出不可读的客户端只能看到 `source-unavailable`。
- 不调用 git：`renames` 仍由调用方从 `git diff -M --name-status` 传入；索引器自身只读工作区文件。
- 不写 `repoRef`（提交号），也不把搬家写进 activity / 通知。
- 仓库文件都建为根节点，不还原目录层级。
- 没有增量：每轮都全量对账（文件数量级不大，靠内容哈希与文件 mtime 跳过写）。
- 建行幂等键为 `repo:<repoId>:<repoPath>`；删行后同一路径再出现时复用旧幂等记录的风险留待后续处理。
