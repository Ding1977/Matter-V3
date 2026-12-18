# @matter/references

## Summary

把文档和工单写下的引用算成 `entity_edge` 行：原文指向了哪篇文档、哪个工单、哪个外部网址，以及引用所在的位置和原话。边不是事实，能从存好的块树或仓库 Markdown 重新算出来；本包是唯一写者，读写都只经过 `MatterTransaction`。

## Use this package

调用方不需要自己拼边：写内容的域负责刷新。

```ts
import { createDocument, updateDocumentContent, deleteDocument } from "@matter/document"
import { createIssue, trashIssue, restoreIssue } from "@matter/issue"
import { rebuildWorkspaceEdges } from "@matter/references"

// 域 API 在同一个事务里写好内容后顺手刷新自己的边。
createDocument(db, actor, { requestId, kind: "doc", source: "matter", title: "规范", md: "见 [交付计划](matter://doc/DOC-2#b-2)" })

// 仓库文档同步结算后，整个工作区重建一次兜底。
db.transaction(tx => rebuildWorkspaceEdges(tx, workspaceId))
```

读边用存储端口：`tx.edges.list(workspaceId)`、`tx.edges.listBySource(...)`、`tx.edges.listByTarget(...)`。

## Understand the implementation

源文件三块：`blocks` 侧的判读在 `@matter/blocks`（`extractBlockReferences`、`extractMarkdownReferences`），`url.ts` 归一化外部网址并解锚点，`index.ts` 把判读结果变成边并负责落库。

<details><summary>什么会成为边</summary>

| 来源 | 写法 | `targetKind` | `origin` |
| --- | --- | --- | --- |
| 托管块树 | `docRef` 块 | `document` | `docRef` |
| 托管块树 | `issueRef` 块 | `issue` | `issueRef` |
| 托管块树 | 行内链接 `matter://doc/…` | `document` | `link` |
| 托管块树 | 行内链接 `matter://issue/…` | `issue` | `link` |
| 托管块树 | 其他行内链接 | `url` | `link` |
| 仓库 Markdown | `[字](matter://doc/…)` | `document` | `link` |
| 仓库 Markdown | `[字](matter://issue/…)` | `issue` | `link` |
| 仓库 Markdown | `[字](https://…)` 等绝对网址 | `url` | `link` |

- `syncedBlock` 本身不算边，它里面的子块写下的链接算。
- 页内锚点 `#标题`、仓库相对路径不算边；代码块、行内代码、图片里的链接不算。
- 源不指向自己：文档链到自己、工单链到自己都丢掉。
- 软删的源没有边；删掉或移入回收站时在同一个事务里清掉，全量重建只读没删的源。
- 删掉目标不动边：边记的是源写下了什么，目标还在不在由读者判断。

</details>

<details><summary>位置和原话</summary>

- `locator`：块树里是块 id，`line` 为 0；Markdown 里是从 1 数起的行号文本，`line` 同步记下。
- `ordinal`：同一个 `locator` 里按阅读顺序只数产生边的引用，从 0 起。所以同一段或同一行里重复的链接是两条不同的行，不冲突；丢掉的不占号。
- `authorText` 是链接上显示的字，`snippet` 是所在块或所在行的原文。
- 所以「同一个位置同一序号的边」只有一条，同一份内容算两次结果逐字相同，顺序也相同。

</details>

<details><summary>网址和锚点</summary>

- 外部网址交给 WHATWG URL 解析器：协议和主机名小写，去默认端口，路径规整 `.` 与 `..`，尾巴斜杠按解析器结果处理，去掉片段后作为 `targetId`。
- `anchor` 是第一个 `#` 之后的片段，单独做百分号解码；坏的编码保留原文，比如 `%ZZ`。
- 解析器不接受的字符串原样保留为 `targetId`，`anchor` 为空，不丢这条边。
- `matter://` 链接只取文档号或工单号，锚点同样解码，比如 `#comment%201` 解成 `comment 1`。托管文档的块树里，单独一个托管链接会被存成 `docRef` 或 `issueRef` 块，按块算；夹在文字中间才按行内链接算。

</details>

<details><summary>写在哪、什么时候写</summary>

- `@matter/document`：创建、改正文（Markdown 或块树任一通道）、`rebuildDocumentMd` 重写了 Markdown 时刷新自己的边；`deleteDocument` 清掉被删节点的边，级联删除清后代的边，只摘节点到父级（reparent）时保留直接子节点的边；移动和改元数据不动边。
- `@matter/issue`：创建、改正文时刷新；移入回收站时清掉；恢复时按现有正文重新算。
- `@matter/repo-docs`：每个仓库文件的写入在自己的事务里刷新；整轮同步结算后再调 `rebuildWorkspaceEdges` 重建整个工作区兜底。同步不是一个大事务，所以这一步失败只回滚重建本身：旧边保持原样，刚写好的文件行已经落下，下次同步会重试。
- 所有写入函数收的是事务对象 `tx`，不自己开事务、不发通知、不碰文档和工单的修订号，也不消耗编号序列。
- 刷新某一条源：先算新边（解析失败就在这里抛，旧边还没动），再清掉这条源的旧边，再逐条写入，返回清掉几条。
- 全量重建：先把工作区里所有没删的源算完，再清空该工作区的边、逐条重写，返回边数。只影响自己的 `workspaceId`。

</details>

<details><summary>依赖边界</summary>

- 运行时代码只依赖 `@matter/blocks` 和 `@matter/storage`（类型）。
- `@matter/storage-sqlite` 只在测试里用。
- 反向关系：`@matter/document`、`@matter/issue`、`@matter/repo-docs` 依赖本包。

</details>

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 不抓取、不校验外部网址，也不请求它。
- 不检查目标是否存在或当前读者能不能看见：边记住作者写了什么，可见性过滤、目标不存在时的失败态是只读入口和界面的事。
- `document_link` 是作者显式建立的文档与工单关系，不由本包同步，也不由边推导出来；两者互不覆盖。
- 仓库 Markdown 按行扫描行内链接 `[字](目标)`，不认引用式链接、自动链接和裸写的网址，也不展开 HTML 实体。
- 边表是派生数据，不写 activity 和通知。
