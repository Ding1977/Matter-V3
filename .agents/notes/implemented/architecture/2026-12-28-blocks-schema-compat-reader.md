# Agent Note: 块 schema 兼容读层

Status: implemented

## Problem

`blocks_json` 存的是裸 `Block[]`，28 种块 schema 都是 `z.strictObject`，`parseBlockArray` 遇到多字段或未知块的整篇数据直接拒绝。未来任何块字段语义变化或新块类型都没有版本门槛：旧客户端读到新数据会整篇报错，新客户端读到旧数据也没有统一的容忍入口。

## Decision

- 在 [`@matter/blocks`](../../../../packages/storage/blocks/README.md) 新增 `parseStoredBlocks(value)` 与 `parseStoredBlocksWithReport(value, onDiagnostic?)`（`packages/storage/blocks/src/compat.ts`），读入口兼容 `Block[]` 与 `{ blocksVersion, blocks }` 两种形状；`CURRENT_BLOCKS_VERSION = 1`，更大版本按当前 schema 尽力读并记 `future-version` 诊断，非正整数版本拒绝。
- 已知块上的未知字段剥离并记 `unknown-field`；未知块类型与未知内联类型丢弃并记 `unknown-type`（递归覆盖容器 children、inline、inline link 与 mark）；真正非法结构（字段类型错、缺必需字段、叶子带 `children`、内联里塞块）继续拒绝。`parseBlock`/`parseBlockArray` 保持严格，写路径不变。
- 落库格式不变：`blocks_json` 仍写裸数组，因此回滚到严格读仍能读本版本写出的所有行；带版本包裹只作为未来写格式的读兼容入口。
- 读调用点（controllers 的 `getForEditor` 产出经 `references-controller` 投影/锚点解析、`ui-matter` 的 `parseHostBlocks`/`ProjectOverviewEditor`/`ProjectDetailView`/`document-draft`）改用兼容读。编辑器若收到任何兼容诊断则 `console.warn` 并降级只读，避免把被丢弃/剥离的内容在下次保存时覆盖。

## Alternatives considered

| 备选 | 放弃理由 |
|---|---|
| 立即把 `blocks_json` 写成 `{ blocksVersion, blocks }` | 回滚到旧客户端会拒读带版本包裹的行；本轮不改存储格式与 DB 列，先只加读兼容。 |
| 未知块降级成 `paragraph` 占位 | 改写用户内容、有损且仍可被保存覆盖；丢弃 + 诊断让调用方决定展示。 |
| 在 `Block` 联合里加只读 `unknown` 包装类型 | 改变 `BLOCK_TYPES` 与 28 种块联合，超出本轮范围；也会让写入侧和其他块消费者都要处理新成员。 |
| 读入口放松为 `z.looseObject` | 会放过错字段类型与缺失必需字段；只剥离未知键、其余仍走严格 parse。 |

## Consequences

- 正向：新客户端对旧数据（无版本或带版本）透明读；已知块的额外字段不再整篇失败；未知块不再让整篇文档报错，诊断让丢弃可观察。
- 代价与边界：被丢弃的未知块不参与引用提取与投影，被剥离的字段不会在下次写入保留；编译期字段类型变化（例如已有字段类型改变）仍会整篇拒绝，需要真正的版本迁移。编辑器收到任何漂移只读展示，不自动写回。
