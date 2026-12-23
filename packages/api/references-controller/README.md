# @matter/references-controller

## Summary

只读引用的 Remote 接口：两个查询 `matterReferences/documentReferences` 与 `matterReferences/issueReferences`，按调用者可见性投影文档或工单正文，并解析它引用谁、谁引用它、以及经 `document_link` 关联的交付物。

## Use this package

```ts
import type { Context } from "@deepseek-ai/cordis"
import type { MatterDb } from "@matter/storage"
import { createRepoReader, identityOf, ReferencesService } from "@matter/references-controller"
import { ReferencesRemoteService } from "@matter/references-controller"
import { apply } from "@matter/references-controller/host"

const owner = { kind: "owner", actorId: "owner", workspaceId: "WS-1" } as const
const service = new ReferencesService(db, createRepoReader({ "matter-v3": "/Users/dylan/projects/matter-v3" }))
const view = service.documentReferences({ actor: owner, role: "owner" }, "DOC-1")
if (view.status === "ok") render(view.nodes, view.outgoing, view.incoming)

const host: (ctx: Context, db: MatterDb) => void = (ctx, db) => {
  ctx.provide("matterDb", db)
  apply(ctx, { workspaceId: "WS-1" })
}
void identityOf
void ReferencesRemoteService
```

## Understand the implementation

`ReferencesService` 只读：每个查询在单个 `db.read` 事务里读记录、判定可见性、组装 DTO，不写任何表，也不缓存结果；每次读取都按当前记录、当前可见性和当前正文重新判定。整页不可读时返回 `{ status: "unavailable" }`，只有这一个字段：无权、记录不存在、跨工作区、调用者身份无法确定或数据库已关闭共用这个形状，不泄漏标题、片段或边计数。单条出边降级不使整页不可读；正文投影失败时页面仍保留关系列表。

正文投影有两套规则。托管文档与工单的 `blocks` 经 `projectBlockBodyWithLocators` 转成只读节点与逐节点定位信息：容器展平，未知块降级为 `unsupported`，`nodeLocators` 与 `nodes` 同序，每项给出源块 id 或仓库 Markdown 节点的起始行号；整棵树解析失败时 `contentStatus` 为 `source-unavailable` 且 `nodes`、`nodeLocators` 为空，旧边表记录不回滚。仓库文档的 Markdown 经 `projectMarkdownBodyWithLocators` 转成同一套节点与定位：只认受支持的子集，未知语法保留作者文字，代码围栏、表格、列表起始序号和标题层级照原样投影；仓库正文由可选的 `DocumentContentReader`（`record => string | undefined`）在读请求时提供，旧行的 `md` 仍优先兼容，未注入 reader、读不到或 reader 抛错都降级为 `contentStatus: "source-unavailable"`；仓库目标锚点解析同样走 reader，不调用托管块解析器。`projectBlockBody` 与 `projectMarkdownBody` 是不带定位信息的同一投影。

引用解析区分「正文引用」与「关联」。正文引用来自存储的边表：托管块是 `docRef`/`issueRef`/链接，仓库 Markdown 只有行内链接，外链按规范化后的 URL 记录。出边在读取时逐条解析目标：目标已删为 `target-deleted`，锚点在目标当前正文中不存在为 `anchor-invalid`，目标正文不可读为 `source-unavailable`，不可见或跨工作区为 `unavailable`；只有可见且未删的目标才带实时 `targetTitle`，其中 `anchor-invalid` 与 `source-unavailable` 仍带标题，`target-deleted`、`unavailable` 与 `ok` 的外链不带 `targetTitle`。入边只保留来源仍可见、未删且位于同一工作区的行，`sourceTitle` 取来源当前标题，不过滤锚点是否仍有效。入边按来源排序，出边按来源、行号与定位排序。`document_link` 单独成列：文档的 `deliverables` 列关联到该文档的全部工单（角色取链接角色，标题与状态取工单实时值），工单的 `linkedDocuments` 列关联到该工单的可见文档（标题、类型与来源取文档实时值），两者都不混入正文引用，并随目标删除、恢复与可见性变化实时过滤。

## Acceptance boundary

本包的验收测试在临时 SQLite 数据库上通过真实的文档、工单与身份域写接口及身份令牌驱动 `ReferencesService` 与 Remote，不经过 HTTP 网关，也不挂载真实浏览器；真实仓库文档只读拷入临时检出目录，正文篡改、reader 缺失/抛错、关闭数据库与跨工作区在测试中直接注入。仓库文档的只读投影不经过严格的 Markdown 解析器。托管源的派生边由域接口写入时刷新，仓库行由同步期候选 md 刷新，清空后重建的幂等性归知识库与仓库文档包的测试所有。

## Remote backend

`apply(ctx, config)` defaults to local mode (resolves `matterDb`). `config.repoRoots` maps `repoId` to an absolute checkout root and constructs the service with `createRepoReader(config.repoRoots)`; the reader accepts only mapped repositories and normalized paths that stay inside the root, returning `undefined` on any read failure. With `config.remote = { url, tokenEnv? }` it opens no database and mounts `ReferencesRemoteBackend` over `@matter/matter-http-client`, forwarding both reference reads to the standalone Matter data service.

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 只读投影，不提供可编辑的客户端块树；写路径仍由文档与工单控制器拥有。
- 外链只做规范化，不抓取、不验证可达。
- 私有文档只对 owner 与 admin 可见；按资源授权需要身份域尚未提供的 grant 表，member 与 viewer 一律看不到私有文档。
- 托管文档的锚点按块 id 解析，仓库文档的锚点按标题 slug 解析；两者不互通。
- 仓库 Markdown 只支持行内链接，目录内链接和相对路径不产生边；托管块只对段落、标题、待办、引用、提示框和列表项提取引用，同步块容器内的引用不计入。
- `contentStatus` 只有 `ok` 与 `source-unavailable` 两档；空正文是 `ok` 且节点为空。
- 托管块只对承载行内文本的块型抽取引用；同步容器自身与只读降级的块不产生边。仓库文档的锚点是标题 slug，托管文档是块 id，两者不互通。
- 验收未覆盖真实 HTTP 网关、真实浏览器渲染、真实网络故障与真实仓库文件的写回；这些边界见上文 Acceptance boundary。
