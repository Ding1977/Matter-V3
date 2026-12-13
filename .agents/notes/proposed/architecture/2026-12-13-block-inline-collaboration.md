# Agent Note: 块内协同边界

Status: proposed

## Problem

P3 的正文并发只到块级：一次写带 `blockId + baseBlockRev`，同块两人同时打字必有一方拿到 `conflict`。Plane 用整篇 CRDT 换掉了这个冲突，代价是结构没有持久身份、合并结果不可归因；Matter 已把「全量 CRDT」列为非目标。

要在不引入全量 CRDT 的前提下补上同段体验，必须先定四件事：内联内容的表示、Yjs 的作用域与生命周期、「块内编辑何时必须升级为块操作」的判定、以及重试与去重的幂等键。这四件不定，schema 与并发模型会各写一套，且 `blocks` 真相会被 Yjs 悄悄取代。

并发边界规则本身归 [`2026-12-12-matter-document-model.md`](2026-12-12-matter-document-model.md) 的 D1；本笔记只拥有机制。

## Decision

### D1 · 内联表示

`inline` 是内联节点数组，不是字符串：

```ts
type Mark =
  | { type: "bold" }
  | { type: "italic" }
  | { type: "underline" }
  | { type: "strike" }
  | { type: "code" }
  | { type: "color"; value: string };

type InlineNode =
  | { type: "text"; text: string; marks?: Mark[] }
  | { type: "mention"; memberId: string; label: string }
  | { type: "link"; href: string; children: InlineNode[] }
  | { type: "code"; text: string }
  | { type: "hardBreak" };

type RichText = InlineNode[];
```

三条硬规则：

1. `RichText` 只表达内联层，**不得出现块级节点**（段落、列表、表格等）。出现即拒绝，返回 `validation/structural-in-inline`。
2. `blocks_json` 里的 `inline` 是权威；`md` 仍由 blocks 经 `exportMarkdown` 派生。
3. 文本不经 HTML 中转；`md` 是唯一对外文本契约。

为什么是节点数组而不是字符串：marks、mention 与嵌套 link 需要结构；冲突检测需要可比较的节点序列；纯字符串无法区分「加粗的五个字」与「普通的五个字」，合并失败时也给不出可读差异。

mention 在 md 里必须自带身份，否则成员改名后历史 md 无法重新解析——而 Agent 的主流用法是「读 md、改一段、整篇写回」，改名一次就打断这个回路。规范形式用标准链接语法携带 ID，不引入自定义语法：

```text
[@张三](#member/mem_example_01)
```

| 规则 | 说明 |
|---|---|
| 导出 | 一律输出规范形式；`label` 取当前显示名，成员已删除时取节点里保存的快照 |
| 解析 1 | `[@任意文本](#member/<id>)` → 按 `id` 建 mention，忽略链接文本 |
| 解析 2 | 裸 `@handle` → 按当前成员解析；解析不到或重名返回 `validation/unresolved-mention`，并列出具体 handle |
| 预留 | `#member/` 前缀的 fragment 归 mention 专用，普通链接不得使用 |

三条取舍理由：

- 不用别名表：别名表只在服务端有效，而 md 是交换格式。导出到外部系统的副本仍带旧 handle，别名解不了它；ID 写在 md 里才是自包含的。别名表还要求 handle 永久不可复用，并为已删除成员维护墓碑指向。
- 不静默降级为纯文本：mention 变普通文字是丢失身份，违反「不支持的结构显式拒绝」。
- 不用自定义 scheme（如 `mention:`）：部分渲染器过滤未知 scheme 会让链接失效；fragment 形式在 CommonMark 渲染器里都安全。

副作用：成员改名后重新导出的 md 会出现 label 变化。这是预期行为，`blocks` 与 `content_rev` 均不变。

### D2 · Yjs 作用域与生命周期

| 项 | 决定 |
|---|---|
| 粒度 | **一个 `blockId` 对应一个 Y.Doc** |
| 容器 | doc 内一个 `Y.XmlFragment("inline")`，节点与 `InlineNode` 一一映射 |
| 是否入库 | **不入库**。Y.Doc 是编辑会话期的瞬态合并引擎，不是持久真相 |
| 持久真相 | `blocks_json` 里的 `inline` |
| 生命周期 | 会话开始建 doc → 客户端推 update → 防抖（默认 500 ms）物化回 `inline` 并 bump `blockRev` → 会话结束落最后一次 |
| 崩溃恢复 | 物化是唯一持久化点；崩溃最多丢一个防抖窗口，不建 Yjs 快照表 |

块的结构不进 Y.Doc。顺序、类型、`attrs`、父子关系只在 `blocks_json`。移动块不触碰任何 Y.Doc（doc 按 `blockId` 键），删除块丢弃对应 doc，新建块用新 `blockId` 开空 doc。

这条是本设计成立的前提：一旦把块顺序放进 `Y.Array`，就等于重建全量 CRDT，非目标被绕过。

为什么 Y.Doc 不入库：入库会把「`md` 可重建」变成「`md` 依赖 Yjs 解码」，并引入二进制快照、压缩与迁移。会话期瞬态物化让 `inline` 始终是可读 JSON，`rebuild-md` 不依赖 Yjs 运行时。

代价是不能离线编辑后再合并。这与「离线优先双向同步」的非目标一致，不是新增限制。

### D3 · 结构性判定与升级规则

判定用结构签名，不猜用户意图。签名 = `(块数量, 按序 blockId 列表, 每块 type)`。一次编辑改动签名中任一项，即为结构性变更，必须走块操作。

| 用户动作 | 通道 | 服务端操作 |
|---|---|---|
| 块内输入、删字符、改 marks、加 mention | inline | `blockRev` 校验 + 物化 |
| Enter（拆块） | 块操作 | `splitBlock(blockId, at, baseBlockRev, requestId)` |
| 段首 Backspace / 段尾 Delete（并块） | 块操作 | `mergeBlocks(srcId, dstId, at, baseBlockRev, requestId)` |
| Tab / Shift-Tab（缩进） | 块操作 | `setIndent` |
| 跨块粘贴、拖拽排序 | 块操作 | `insertBlocks` / `moveBlock` |

编辑器在产生事务时完成分类，并按分类走不同通道；服务端不替客户端猜：

1. 服务端对 inline 通道的提交校验该块的 `type` 与前后邻接未变；变了返回 `validation/structural-in-inline`。
2. 服务端对块操作校验 `blockId + baseBlockRev`，并在同一事务内重算 `content_rev`、`md`、`activity`、`outbox`。
3. 拆块与并块必须在同一个事务里改两块，不允许「先改文本再建块」两步。因此 `splitBlock` 的入参带拆分点，由服务端切 `inline`，而不是客户端切完再传两块。
4. 一次事务只允许一种通道；inline 与块操作混在同一请求里返回 `validation/ambiguous-content`。

归属与规划边界：`splitBlock` / `mergeBlocks` 的纯逻辑归 `@matter/blocks`，与 `parseMarkdown` / `exportMarkdown` 同包；事务、`rev` 校验、`activity` 与 `outbox` 归 `issue` / `document` 域，P3 不新增包。会话期 Y.Doc 服务在真正需要时新增包，命名按交付计划的包规则走；它超出 P0–P8 的范围，接入时必须同时补 `inlineSession.mode = off | on` 回退开关，关闭后退回块级 `conflict`。

### D4 · 幂等键与冲突语义

| 通道 | 幂等键 | 冲突信号 |
|---|---|---|
| 块操作 | `requestId`（客户端 UUID），按 `(docId, requestId)` 去重，重复请求返回首次结果 | `baseBlockRev` 不匹配 → `conflict` + 当前块 |
| inline 提交 | `(sessionId, clientSeq)` | 有活跃会话时由 Yjs 合并，不返回冲突；无会话时 `baseBlockRev` 不匹配 → `conflict` |
| md 整篇写 | `requestId` + `baseContentRev` | 与块操作交叉时按 `content_rev` 判 |

去重记录保留一个发布周期。`requestId` 重放必须返回首次结果而不是重新执行，否则重试会重复拆块。

### D5 · 分期

| 阶段 | 内容 | 验收 |
|---|---|---|
| P3 | `inline` 节点数组 + 块级 `blockRev`，无会话；同块并发即 `conflict` | inline ↔ md 往返稳定；结构性事务被拒绝 |
| P5 | presence + 块级软锁（「某成员正在编辑此块」），不引入 Yjs | 同块第二人看到锁提示；锁超时自动释放 |
| 后置 | 可选 inline 会话（Y.Doc 瞬态合并） | 两人同块同时打字不冲突；物化后 `md` 与 `inline` 一致 |

P3 不实现 Yjs，但 `inline` 的节点数组形状与 `blockRev` 语义必须一次到位，否则后续加会话要迁全表。

### D6 · 门禁

| 门禁 | 判红 |
|---|---|
| 内联纯度 | `inline` 出现块级节点，或服务端接受了类型化错误之外的降级 |
| CRDT 越界 | Y.Doc 中出现块顺序、块类型或 `attrs`；或 Yjs 二进制进入任何持久列 |
| 通道单一 | 一次事务同时含 inline 与块操作 |
| 原子拆并 | 拆块或并块未在同一事务改两块，或分两次请求完成 |
| 幂等 | 同一 `requestId` 执行两次，产生两个块或两次 rev 递增 |
| 物化一致 | 会话结束后 `inline` 与最后一次推流不一致，或 `rebuild-md` 依赖 Yjs 运行时 |
| mention 往返 | 规范形式 `[@x](#member/<id>)` 往返后 `memberId` 变化；或未知 handle 被当成纯文本接受 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| `inline` 存字符串 | 无法表达 marks 与 mention；冲突时给不出可读差异；后续加协同时要迁全表。 |
| 整篇一个 Y.Doc | 块顺序进 `Y.Array` 即等于全量 CRDT，绕过非目标；结构失去事务与审计。 |
| Yjs 二进制入库作真相 | `md` 可重建变成依赖 Yjs 解码；引入快照压缩与迁移；真相从可读 JSON 变不可读二进制。 |
| 纯 OT 自研 | 富内联的 transform 组合爆炸，工作量大于采用 Yjs，且同样要处理 marks。 |
| 块级软锁替代协同 | 体验退一档，第二人不能打字；作为 P5 的过渡手段保留，不作为终态。 |
| 服务端按 diff 自动分类通道 | 需重算两侧结构，带宽翻倍；分类错误时错误信息离用户操作太远，难定位。 |
| `inline` 用 HTML 承载 | HTML 语义弱、节点身份不稳定；与文档模型选 md 作契约的取向冲突。 |
| mention 用裸 `@handle` 作规范形式 | 成员改名后历史 md 无法重新解析，打断 Agent 的「读—改—写回」回路。 |
| mention 用 handle 别名表 | 别名只在服务端有效，导出到外部的 md 副本仍带旧 handle；且要求 handle 永久不可复用、需为已删除成员维护墓碑。 |

## Consequences

正向：

- `blocks` 始终是真相，结构变更全程走事务，可审计、可重放。
- 同段协同可后置接入而不改 schema；Yjs 只在会话期存在，不污染持久层。
- 结构签名判定把「升级为块操作」变成可判红的事实，而不是编辑器实现者的自觉。
- 幂等键让重试安全，重放返回首次结果。

代价与风险：

- 编辑器必须实现事务分类，Enter 与 Backspace 边界要拦截并转成块操作；这是客户端最易出错的地方。
- 防抖物化意味着崩溃最多丢一个窗口的编辑，UI 需明示保存状态。
- 会话期有内存状态（Y.Doc），多进程部署前须先解决会话粘滞；当前单进程不构成问题。
- mention 的 md 往返有损，拒绝清单要随块类型扩张维护。

验证要求：

- P3 用「两人同时改同一块」证明返回 `conflict`，用「Enter 拆块」证明原子性。
- 用同一 `requestId` 重放拆块请求，证明只产生一个块。
- 后置阶段用两个客户端在同一块并发输入，证明物化后 `md` 与 `inline` 一致，且 Yjs 二进制不在任何持久列。
