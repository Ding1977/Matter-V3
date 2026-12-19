# Agent Note: 邮件正文块树与编辑器复用

Status: implemented

## Problem

`@local/dsh-mail` 的草稿正文原本只存纯文本 `body`，发出时只有 `text/plain`。要补齐邮件内的渲染排版和格式，必须决定：正文真源与旧纯文本路径怎么共存；HTML 由谁在什么时候生成、是否落库；发送审核如何让块树改动使旧审核失效；以及怎样复用 Matter 的块编辑器而不复制一套 BlockNote 映射。项目约定核心包提供零依赖的块树工具，`@matter/ui-matter` 已持有 BlockNote/Mantine 编辑器实现，但它的编辑器与工单领域 contract 耦合。

## Decision

**正文以块树为真源，纯文本 `body` 是派生投影。** `Draft`、`DraftCreateInput`、`DraftUpdateInput` 与 `SendSnapshot` 增加 `blocks: Block[]`；SQLite 迁移 `user_version=4` 给 `drafts` 加 `blocks_json TEXT NOT NULL DEFAULT '[]'`，`DraftRow` 读写与 `copyDraft` 都复制该列。`blocks` 优先于 `body`；只传 `body` 的旧调用原样存文本并令 `blocks_json='[]'`，旧草稿与旧调用在读取、展示、发送时由 `src/domain/plain-blocks.ts` 把纯文本按空行分段转成段落块（段内换行转 `hardBreak`），不批量迁移。服务层用 `parseBlockArray` 校验并执行草案限制（最多 500 块、块 JSON 不超过 1,000,000 字符、嵌套深度不超过 8、派生 `body` 不超过 500,000 字符），非法返回 `invalid_request`；派生 `body` 复用 `exportMarkdown(blocks)`。HTTP 路由与助手工具增加可选 `blocks` 透传：`mail_create_draft` / `mail_update_draft` 接受 `blocks`，`mail_get_draft` 返回完整 `blocks` 与 `body`，`mail_list_drafts` 返回含 `preview` 的摘要（不含 `blocks` 与完整 `body`，见 [草稿列表摘要载荷](2026-12-19-drafts-list-summary.md)）；AI 检查与 AI 起草继续只读写 `body`。

**出站 HTML 在发送时由核心渲染器现场生成，不落库。** `src/protocol/mime.ts` 的 `DraftMimeComposer` 传 `text: snapshot.body` 与 `html: renderEmailHtml(snapshot.blocks)`，生成 `multipart/alternative`；旧快照块树为空时用 `body` 转段落块再渲染。渲染器契约与安全规则归核心子路径，见 [块树的邮件 HTML 渲染子路径](../../../../../../.agents/notes/implemented/architecture/2026-12-19-blocks-email-html-renderer.md)。

**发送快照冻结块树并对块树改动敏感。** `requestSend` 冻结 `blocks` 与 `body`；新快照的 `contentDigest` 纳入 `blocks`，`body` 或块树任一变化都使旧审核失效。没有 `blocks` 属性的旧待确认快照沿用原摘要输入与匹配规则，仍可确认或拒绝。

**编辑与预览复用 `@matter/ui-matter` 的通用编辑器。** `packages/client/ui-matter` 新增 `./editor` 子路径（`exports` 指向源码入口 `src/client/editor/index.ts`，包发布白名单包含 `src/client/editor`），导出受控组件 `BlockBodyEditor`（`blocks`、`onChange`、`locale`，可选 `editable` 等）及映射、样式、词典辅助；组件只依赖 `@blocknote/*`、`@matter/blocks`、React 与本地映射/样式/词典，不依赖 `@deepseek-ai/*` 私有模块或 ui-matter 的 issue 领域 contract。`editor-styles.ts` 在编辑器挂载时向 `document.head` 注入 BlockNote/React、Mantine 组件、主题桥接与局部适配样式（保留旧 `#matter-issue-body-editor` 兼容），只有局部适配与主题规则限定在编辑器容器内；引用计数与已注入标签挂在 `globalThis` 的 `Symbol.for` 注册表上、跨打包副本共享，最后一个编辑器卸载时移除。`BlockBodyEditor` 的 BlockNote 词典在创建时固定，空树与单个空段落视为同一空文档；切换 `locale` 由调用方重新挂载组件，不重建遗留实例。`plugins/dsh-mail` 以 `"@matter/ui-matter": "file:../../packages/client/ui-matter"` 引用并用 esbuild 直接打包源码；`Compose.tsx` 用 `BlockBodyEditor` 编辑正文，`DraftSaver` 串行保存并跳过无变化更新；回复/转发草稿的原文引用块由服务端保留在末尾，客户端回灌只合并引用块、不覆盖在途编辑，关闭与提交审核前用保存屏障等当前修改落盘。客户端保存与样式生命周期细节见 [保存协调与样式所有权后续修复](2026-12-19-mail-block-followups.md)。`src/domain/preview.ts` 的 `draftPreview(blocksRaw, body, title)` 供审核弹窗、当前草稿与草稿阅读区共用，经 `sandbox=""` iframe 显示与发送同一渲染器的 HTML 预览（旧快照按 `body` 派生，空树或单个空段落按空正文处理）。这是「界面以 DSH 语义令牌与 CSS Modules 为准、不引入组件库」决策在正文编辑器上的唯一例外，边界见 [邮件插件的包形态与界面基础](2026-12-17-package-shape-and-ui-foundation.md)。

**实测体积已记录。** 构建产物 `lib/index.js` 315,446 字节，`lib/client.js` 8,724,703 字节（基线 306,526 字节，增量来自 BlockNote/Mantine，未 gzip）。

## Alternatives considered

- **把 HTML 存进数据库或让编辑器自己写 HTML。** 放弃。HTML 是块树的派生投影，落库会引入同步失效；渲染器每次由同一纯函数生成，预览与实发一致。
- **在 `dsh-mail` 复制一套 BlockNote 映射或另装一套编辑器。** 放弃。会形成与 Matter 不同的块映射、词典与主题桥接，长期必然漂移；复用 `BlockBodyEditor` 保证同版本（BlockNote 0.57.0）、同映射、同主题桥接。
- **把旧纯文本草稿批量迁移成块树。** 放弃。16 个助手工具、AI 检查/起草与旧待确认请求都按 `body` 工作；按需确定性派生段落块即可兼容，迁移反而扩大升级风险。
- **让编辑器直接读写邮件 HTML，或让邮件 HTML 跟随 DSH 深色主题。** 放弃。阅读侧净化不属于本次范围，出站 HTML 必须使用邮件行业标准的内联样式与中性浅色配色；编辑器本身再跟随宿主主题。
- **新增 CTA 按钮块、模板或其他块类型。** 放弃。邮件格式只在渲染层表达，不扩大 `@matter/blocks` 的块 schema，也不做拖拽模板搭建。

## Consequences

- 新增测试：`plugins/dsh-mail/test/blocks.test.ts`（覆盖 v4 迁移与派生、创建/更新/复制/优先级、回复与转发引用合并与服务端保留、追加引用后超限拒绝、非法与超限拒绝、旧摘要兼容、快照冻结与篡改失效、旧待确认请求确认/拒绝、MIME `multipart/alternative`、`draftPreview` 空段落判定、HTTP 路由、工具入参/出参）、`plugins/dsh-mail/test/draft-save.test.ts`（保存队列、在途编辑保留、幂等槽位、409 重绑、发送重试与关闭屏障）与 `packages/client/ui-matter/tests/block-body-editor.spec.tsx`（组件、映射、跨模块样式所有权、词典固定与空文档等价）。插件测试总计 181 个用例通过，`npm run check`（宿主类型检查、客户端类型检查、构建、全部测试）通过。
- 改块 schema 或渲染规则时，需要同时更新 `@matter/blocks/render-html`、`ui-matter/editor` 映射与插件预览/发送测试。
- 客户端产物因 BlockNote/Mantine 从约 300 KB 增至约 8.7 MB；当前接受该体积，若影响使用体验再另做按需加载，不降低编辑器复用度。
- 旧纯文本路径、旧草稿与旧待确认请求保持可用；新的块树摘要规则只作用于携带 `blocks` 的新快照。
