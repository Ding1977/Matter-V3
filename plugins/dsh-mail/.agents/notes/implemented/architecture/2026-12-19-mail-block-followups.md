# Agent Note: 邮件草稿保存协调与引用恢复

Status: implemented

## Problem

草稿保存需要处理在途编辑、自动保存与关闭/提交的并发、幂等 `requestId` 复用、服务端引用回灌与旧式 body-only 回复引用保留、空正文口径与渲染器边界。2026-12-25 审查后编辑器全局样式注入被移除，样式所有权问题已随 `BlockEditor` 替换消失（见 [2026-12-25 审查修复决策](2026-12-25-audit-remediation.md)）。

## Decision

**引用块归服务端所有。** `block-guards.ts` 用 `quote-` 前缀识别引用，`updateDraft` 对非 `new` 草稿先把已存引用块保留在用户内容之后再校验；旧式 `blocks_json='[]'` 的回复/转发草稿从原正文尾部 `On ... wrote:` 标记起恢复引用并生成 `quote-*` 块。客户端更新省略或替换引用不会改变已存原文。`isBlankBlocks` 把空树与单个空段落统一判为空正文，`draftPreview.empty` 与撰写层共用该口径。

**保存集中到 `DraftSaver`。** 同一时间只有一个网络保存在途，内容未变化时不发更新；幂等槽位绑定「请求类型 + 不可变 payload」，同负载重试复用原 id，负载改变换新 id。更新遇 `revision_conflict` 且草稿仍 `open`、修订更高时以最新修订重试一次。创建/更新返回的引用块只合并引用部分，不覆盖编辑器当前内容；关闭前与提交审核前用 `flushDraft` 循环读取最新字段并保存到当前，失败保持窗口打开；未编辑的新窗口关闭不创建空草稿。`Compose` 通过字段 ref 读取最新值，`markEdited` 取消在途 AI 检查。

**渲染器不稳健输入的修正保留。** `heading` 非有限层级回落 1，`pdf` 标签取 URL 文件名；预览模式追加 CSP 与远程图片占位，发送模式保持原图片地址。

## Alternatives considered

- **把样式按 bundle 作用域隔离或保留全局引用计数。** 放弃。2026-12-25 移除 BlockNote 后不再需要全局样式注册表；所有样式由 CSS Modules 类名限定并在 `apply` 的 `ctx.effect` 安装/清理。
- **每次保存都生成新 `requestId` 或固定窗口首个 id。** 放弃。按不可变负载绑定同时保留响应丢失重试与失败后修改重试能力。
- **在客户端丢弃在途编辑或禁用保存期间输入。** 放弃。由保存队列和字段合并吸收编辑，不阻塞输入。

## Consequences

- 保存行为由 `test/draft-save.test.ts` 与 `test/blocks.test.ts` 覆盖（在途编辑、幂等槽位、409 重绑、发送重试、关闭屏障、引用保留与旧回复恢复、空正文、预览隐私）。
- 仍需在真实界面验收关闭竞态与 AI 检查期间编辑的交互表现（已有隔离 DSH 回环验收，真实交互以运行中桌面应用为准）。
