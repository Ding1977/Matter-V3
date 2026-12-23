# @matter/repo-docs

## Summary

扫描仓库的 `docs/` 与 `.agents/notes/`，对账成 `source = repo` 文档行；搬家按 Git rename、Agent Note 语义键、内容指纹三级识别，保持同一个 `DOC-N`。

## Use this package

```ts
import { discoverRepoDocs, syncRepoDocs } from "@matter/repo-docs"

const candidates = discoverRepoDocs("/path/to/checkout")
const report = syncRepoDocs({ db, workspaceId: "WS-1", repoId: "matter-v3", root: "/path/to/checkout", actor })
report.ids["docs/architecture.md"] // DOC-N
```

## Understand the implementation

`discoverRepoDocs` 只读文件系统：`docs/**/*.md` 与 `.agents/notes/{lifecycle}/{class}/*.md`，给出标题（首行 `# ` 或文件名）、原始 md、`sha256` 指纹、tier 与生命周期。

`syncRepoDocs` 按顺序对账：先在库里按 `repoPath` 找；找不到再按 `renames`（Git）、`noteKey`（Agent Note 语义键）、`contentHash`（内容指纹）找可搬家的旧行；都不命中才新建。搬家用 `updateDocumentMeta` 改 `repoPath`，所以 `DOC-N` 不变、工单链接不断。消失且未被认领的行软删。

状态随路径派生并写入 `document.status`：`docs/` 文档为 `implemented`，`.agents/notes/<lifecycle>/` 映射同一 lifecycle 四态；`lifecycle` 列继续作为同步内部值，离开 notes 目录时以 `null` 清空。只有标题、tier、lifecycle、status、内容或路径真的变化才写对应字段，活动由领域写入的真实差异生成。同步不写 `labels_json`。

仓库文档只存 `md` 与 `contentHash`，不写 `blocks_json`，也不调用 `parseMarkdown`。

仓库文档的派生引用边由 [@matter/references](../references/README.md) 负责：同步末尾重建整个工作区的边，兜底对账过程中各文件已提交的写入。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 范围只有 `docs/` 与 `.agents/notes/`。
- 不调用 git：`renames` 由调用方从 `git diff --find-renames` 传入。
- 不写 `repoRef`（提交号），也不把搬家写进 activity / 通知。
- 仓库文件都建为根节点，不还原目录层级。
- 没有增量：每轮都全量对账（文件数量级不大，靠内容哈希跳过写）。
