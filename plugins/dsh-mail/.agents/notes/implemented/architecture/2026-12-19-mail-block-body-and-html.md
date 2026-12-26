# Agent Note: 邮件正文块树与编辑器

Status: implemented

## Problem

`@local/dsh-mail` 的草稿正文需要支持排版、块级结构和 HTML 发送，同时兼容只传纯文本 `body` 的旧调用与旧草稿；还要决定 HTML 由谁生成、是否落库、审核如何感知块树变化，以及编辑器是否复用 Matter 的 BlockNote 实现。2026-12-25 审查后，编辑器方案改为插件自有的轻量实现（见 [2026-12-25 审查修复决策](2026-12-25-audit-remediation.md)）。

## Decision

**正文以块树为真源，纯文本 `body` 是派生投影。** `Draft`、`DraftCreateInput`、`DraftUpdateInput` 与 `SendSnapshot` 带 `blocks: Block[]`；SQLite 迁移 `user_version=4` 给 `drafts` 加 `blocks_json TEXT NOT NULL DEFAULT '[]'`。`blocks` 优先于 `body`；只传 `body` 的旧调用原样存文本并令 `blocks_json='[]'`，旧草稿与旧调用在读取、展示、发送时由 `src/domain/plain-blocks.ts` 按空行分段转成段落块（段内换行转 `hardBreak`），不批量迁移。服务层校验块树并限制最多 500 块、块 JSON 不超过 1,000,000 字符、嵌套深度不超过 8、派生 `body` 不超过 500,000 字符；派生 `body` 复用 `exportMarkdown(blocks)`。`src/vendor/blocks/` 以 MIT 子集 vendor 了 Matter 的块 schema、纯操作、Markdown 投影与邮件 HTML 渲染器，避免仓库外包依赖。

**出站 HTML 发送时现场生成，不进草稿库。** `DraftMimeComposer` 以 `text: snapshot.body` 与 `html: renderEmailHtml(snapshot.blocks)` 生成 `multipart/alternative`；旧快照块树为空时用 `body` 转段落块再渲染。确认入队时冻结的完整 MIME（含生成的 HTML 部分）保存到 `delivery_jobs.raw_mime` 用于同报文重试；草稿不保存生成的 HTML。预览通过 `preview: true` 选项加 CSP 并阻止远程图片。

**发送快照冻结块树并对块树改动敏感。** `requestSend` 冻结 `blocks` 与 `body`；`contentDigest` 纳入 `blocks`，任一变化都使旧审核失效。没有 `blocks` 属性的旧待确认快照沿用原摘要输入与匹配规则。

**编辑用插件自有轻量块编辑器。** `src/client/views/BlockEditor.tsx` + `src/client/domain/editor-blocks.ts` 实现 9 种可编辑块与行内语法映射，纯 React + CSS Modules，无全局样式注入、无组件外 DOM 写入、无跨插件全局注册表。`Compose.tsx` 通过 `DraftSaver` 串行保存；回复/转发草稿引用块由服务端保留在末尾，旧 body-only 回复改为传 `blocks` 时从原正文恢复引用；关闭与提交审核前用保存屏障等当前修改落盘。`src/domain/preview.ts` 的 `draftPreview(blocksRaw, body, title)` 供审核弹窗、当前草稿与草稿阅读区共用，经 `sandbox=""` iframe 显示带 CSP 的 HTML 预览。

## Alternatives considered

- **继续复用 `@matter/ui-matter` 的 BlockNote 编辑器。** 放弃。它通过 `file:` 依赖跨包引用、打包约 8.7 MB vendor CSS 并在挂载时注入文档 head，违反 DSH 0.4 UI 规则且破坏独立安装。
- **把 HTML 存进数据库或让编辑器写 HTML。** 放弃。HTML 是块树的派生投影，落库会引入同步失效；预览与实发使用同一纯函数。
- **把旧纯文本草稿批量迁移成块树。** 放弃。工具、AI 与旧待确认请求都按 `body` 工作；按需确定性派生更小。
- **新增 CTA/模板或让出站 HTML 跟随深色主题。** 放弃。出站 HTML 使用邮件标准的内联样式与中性浅色；不扩大块 schema。

## Consequences

- 修改块 schema 或渲染规则需要同步 `src/vendor/blocks/` 与预览/发送/编辑器测试。
- 编辑器是紧凑语法式块编辑而非 WYSIWYG；不支持的块（表格、callout 等）在撰写窗降级为只读 HTML 预览。
- 客户端产物不再包含 BlockNote/Mantine，体积以 `npm run build` 输出为准。
