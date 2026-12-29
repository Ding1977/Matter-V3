# @local/dsh-mail 两列侧栏 UI 整改 + 功能修复报告（2026-12-29）

- 审查基线：iris `ui-judgment v2`（`/tmp/mail-ui-audit-2026-12-29/report.md`，基线 origin/main `c4bc9e06`）；本次在 origin/main `8c30285f` 上实现。
- 分支：`Ding1977/mail-two-column-ui-fixes`（PR base `main`，不合并）。
- 证据：`audit-evidence-2026-12-29-mail-ux/`（截图 `evidence/m-*.png`、事实 `evidence/verify-{main,extra,official}.json`、脚本 `scripts/{bootstrap.mjs,lib.cjs,mock-servers.mjs,verify-main.cjs,verify-extra.cjs,verify-official.cjs}`）。
- 隔离验收：临时 `DSH_HOME` / `HOME`（`/tmp/mail-verify-2026-12-29`、`/tmp/mail-verify-official`）、rc.1 CLI `/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh`、profile `mailtwo`（dsh-base + dsh-web-app + `@matter/dsh-bots` 两列侧栏 fork + ui-matter + `@local/dsh-mail`）+ 回环 mock IMAP/SMTP（假凭据）+ headless Chrome；未触碰真实 `~/.dsh` / 邮箱 / 模型 / 主 worktree。

## 1. 改了什么（F# → 修法 / 文件）

### A. 新导航布局 / 样式

| # | 结果 | 修法 / 文件 |
|---|---|---|
| F1 邮件接入两列侧栏 | ✅ | `src/client/views/MailRailList.tsx` + `.module.css`：账户选择（多账户）、文件夹树（系统角色 + 自定义文件夹、未读数、`aria-current`、键盘可达按钮）、草稿入口（计数）、发送审核入口（pending 计数）、加载/错误/空三态、刷新。`src/client/apply/index.tsx` 注册 `sidebar.rail.list` keyed `dsh-mail`（官方一列侧栏无此槽位 → inject 静默不注册）。`src/client/domain/rail.ts` 两个槽位实例之间的内存通道（选中文件夹/草稿、账户、刷新、审核入口、generation）。`CachedMail.tsx` 在 rail list 挂载时给 `.threePane` 加 `.twoPane`（隐藏自带 folderPane，主区变列表 + 阅读两栏），卸载时恢复三栏；390 窄屏仍可用自带 folderPane 的 `data-mobile-pane='folders'` 回退（`.twoPane[data-mobile-pane='folders'] .folderPane{display:flex}`）。`send/pending-count` 服务路由 + `countPendingSendRequests`（host/routes/send.ts、host/http.ts、service/mail-service.ts）。 |
| A2 邮件进 rail | ✅ | `plugins/dsh-bots/fork/ui-sidebar/src/client/SidebarRoot.tsx` `RAIL_ENTRY_IDS` 加 `'dsh-mail'`（固定第 6 项；只在面板已注册时列 rail 按钮）。`plugins/dsh-bots/test/client-two-column.test.tsx` 同步：PANELS 加 `dsh-mail`、期望顺序 `[__conversation__, dsh-bots, matter-issues, matter-projects, agent-channels, dsh-mail]`。 |
| F7 空态文案 | ✅ | fork `locales.ts` 8 语 `rail.emptyHint` 改为中性准确文案（「这个入口没有自己的列表；点左侧图标即可打开主面板。」/ "This entry has no list of its own; click the rail icon to open the panel." 等）；`client-two-column.test.tsx` 断言同步。邮件有 rail.list 后不再出现空态。 |
| F4 / A3 Compose 几何 + 两栏宽度 | ✅ | `Compose.module.css`：浮窗 `min(640px, calc(100% - 32px))`、收件人/主题输入 `height: 32px` + `--dsw-radius-md`(12) + hover/focus 边框；工具栏 28px/8px 不变；390 仍全屏。`CachedMail.module.css` `.twoPane` = `minmax(300px, 380px) minmax(0, 1fr)`：1440 下 rail 56 + 右列 224 + 列表 380 + 阅读 780（原阅读 568）。 |
| F6 规范打磨 | ✅ | 5 处 `1px solid` → `0.5px`（`BlockEditor.module.css:6,29,73`、`ui.module.css:612,642`）；`8px` → `--dsw-radius-sm` 1 处、`6px` → `--dsw-radius-xs` 2 处（BlockEditor）；12 处字号字面量改 `--dsw-font-xxs-12` / `--dsw-font-xs-13`（16px 粗指针触控档保留）；`.tooltipWrap:hover` 移入 `@media (hover:hover)`，`:focus-within` 保持同等可见。 |

### B. 功能修复

| # | 结果 | 修法 / 文件 |
|---|---|---|
| F2（P0）空编辑器 + 加段落无效 | ✅ | `Compose.tsx` `editBlocks` 不再 `isBlankBlocks(next) ? [] : next`，保留真实块树；`initialBlocks` 对新/回复打开都给一个空段落（回复/转发由服务端回灌的 quote 追加在其后）；`BlockEditor.tsx` 挂载时把焦点放到首个可编辑段落。`isBlankBlocks` 仅用于 `draftPreview.empty`。 |
| F3（P0）无收件人自动保存 400 + 关不掉 | ✅ | `host/routes/drafts.ts:12` update 的 `to` 去掉 `.min(1)`（与 create 一致）；客户端 `Compose.tsx` 空收件人显示可行动提示 `compose.recipientNeeded`（「还需填写收件人；可以先保存草稿，发送前会提醒你。」，`data-compose-recipient-hint`）；保存失败时显示 `compose.closeFailed` + 「重试保存」/「放弃并关闭」，**再次点关闭或放弃直接关闭**，不清空用户内容；发送审核端 `requestSend` 仍要求至少一位收件人。`Compose.tsx` 头部关闭按钮使用 `flushClose()`。 |
| F5（P1）回复前缀重复 + 引用块输入陷阱 | ✅ | `format.ts` `prefixedSubject`：`Re:`/`回复：`/`Fwd:`/`转发：` 前缀已存在则不再拼（`CachedMail.tsx` `startCompose` 使用）。回复/转发打开即创建草稿（150ms 后 `saver.save`），服务端 quote 回灌后以**只读块**（`BlockEditor readOnlyBlock` → `data-block-readonly`、`textarea.readOnly`、禁改类型/移动/删除）显示在用户段落**下方**；保存时 `preserveQuotedBlocks` 丢弃任何客户端 `quote-*` 块、仅追加服务端 quote，用户块永远保留；草稿阅读区对回复草稿加「继续编辑」（`reopenReplyDraft`，带 `draftId`/`revision`，`DraftSaver` 支持已存在草稿）。实测 mock SMTP 收到 `Re: Quarterly report and invoice`（无重复前缀）且含用户正文 + 引用。 |
| F-06（P1）列表摘要恒空 | ✅ | `mail-service.ts` `messagePreview`（单行、≤160 字）+ `storeHydratedBody` 写入 `preview`（`storage/port.ts` `MessageBodyHeaderPatch.preview`、`storage/sqlite.ts` `updateMessageFromBody` 更新 `preview` 列）；`services` 导出 `MESSAGE_PREVIEW_CHARS`。打开邮件 hydrate 后列表行第三段有摘要。 |
| F-07（P1）打开不标已读 | ✅ | `CachedMail.tsx` `openMessage` 打开未读邮件后：本地立即标 seen（未读点消失）、调用 `messages/update {seen:true}`、刷新文件夹计数并 `bumpRailRefresh()` 让右列未读数同步；失败静默（离线缓存仍可读）。保留「标记为未读」。 |
| F-04（P1）写邮件附件入口 | ✅ | `Compose.tsx` 附件栏：隐藏 file input + 「添加附件」按钮、附件列表（文件名/大小/移除）；保存草稿后走 `drafts/attachment-add`（`saver.adoptRevision` 同步 revision），移除走 `drafts/attachment-remove`；空文件/超 32MB/服务端拒绝给可行动错误；已保存回复草稿带附件可继续编辑。实测 attach 200 并在浮窗/草稿中列出。 |
| F-14 / F-05 / F-13 文案 | ✅ | F-14：`accounts.form.noteAdd` 与 `accounts.notice.added` 改为「添加不会主动测试连接；保存后会开始后台同步」，与 README 行为一致（「添加本身连接邮箱」的旧文案已改）。F-05：`errorText` 读 `detail.reason` → `ai.error.noModel`（引导去 DSH 设置配置模型）/`ai.error.disabled`/`ai.error.tooLong`；`llm-provider.ts`、`ai-service.ts` 打 reason；`AiPanel` noModel 提示带「打开设置」按钮。F-13：`removeAccount` 拒绝时 `detail.reason='pending_delivery'` → `accounts.error.pendingDelivery`（「请先到「发送审核」处理」）。 |

### 顺手修的 P2 / 验证中发现的问题
- BlockEditor 引用块所有权检查用 `latestBlocks` ref，修掉「首次输入后 quote 块短暂可编辑」的竞态。
- `MailRailList` 账户列表/文件夹加载加序号防竞态；账户增删后 mailbox `bumpRailRefresh()` 让右列立即刷新；已删除账户不会触发 `folders/list` 404。
- 草稿阅读区附件/草稿列表摘要已有；`Drafts.tsx` 仍未挂主界面（未做）。

## 2. 验证结果

### 自动化
- `cd plugins/dsh-mail && npm run check`：**全绿**（typecheck + typecheck:client + build + `tests 217 / pass 217 / fail 0`；新增 `test/audit-fixes.test.ts` 6 条、`test/client-ui.test.ts` 5 条）。
- `cd plugins/dsh-bots && npm run typecheck`（需先有 `lib/` 产物；已用 iris worktree 的 typert 产物临时补齐）+ `test/client-two-column.test.tsx`、`test/fork-ui-sidebar.test.ts`：**8/8 通过**。
- 根门禁：`pnpm run typecheck` ok；`verify-css-selectors: ok`、`verify-theme-attributes: ok`、`verify-locale-dictionaries: ok`、`verify-client-ui-i18n: ok`（dsh-mail 0 新增）；`pnpm run check:docs` 全绿（改 README 后）。
- `pnpm run typecheck:packages`：唯一失败是 `packages/test-support/llm-e2e` 找不到 `@matter/ui-llm`（未构建的既有包，非本次改动）。

### 隔离真机验收（`evidence/verify-*.json` + `m-*.png`）
1. **rail + 右列**：rail 顺序 `[__conversation__, dsh-bots, matter-issues, matter-projects, agent-channels, dsh-mail]`（`verify-main.rail`）；点邮件后右列 `data-mail-rail-list data-state=ready`，列出收件箱(1 未读)/草稿/已发送/垃圾邮件/已删除/归档/Projects/发送审核，无空态；主区 `data-mail-layout=two-pane`，folderPane 隐藏，列表 380 + 阅读 780（1440）；点「已发送」→ 右列 `aria-current=true` 且列表标题/内容切到已发送（`afterFolderSwitch`，`m-03`）。
2. **写/回复**：写邮件打开 1 个可编辑段落（`textareas=1, rows=1`），点 2 次「加段落」→ 3 行（`before:1, after:3`）；回复打开即 2 行：用户段落（可编辑）+ quote（`readonly=true, ro=true`），主题 `Re: Quarterly report and invoice`（无 `回复：Re:` 重复）；输入后 quote 仍只读（`afterReplyType`）。
3. **无收件人**：`drafts/create` 200（`to:[]`）→ `drafts/update` 200（`to:[]`），无 400/`invalid_request`；有提示「还需填写收件人…」无红色错误；关闭成功（`closed:true`），草稿保留在草稿箱（无收件人）行。填收件人后提交审核 → 确认入队 → 立即投递排队邮件 → mock SMTP 收到 `to: bob@example.net`，`hasReplyBody:true`、`hasQuote:true`、主题 `Re: Quarterly report and invoice`（`smtpMessages`）。
4. **已读 + 摘要**：打开未读邮件后列表 `unreadDots=0`，`messages/update {seen:true}` 200，IMAP mock `+FLAGS \Seen` UID 2，rail 收件箱未读数 2→1；列表行第三段有摘要（「Welcome to the mock mailbox」等）。
5. **390 / EN / 暗亮 / console**：390 视口 `innerW=390 scrollW=390` 无横溢；EN 文案 `Mail / Compose / Inbox / Send review` 无中文（`enCjk:false`、`enComposeCjk:false`）；亮色 `rgb(255,255,255)` 正常；所有运行 `errors: []`、`slotErrors:0`。
6. **官方一列回退**（`DSH_BOTS_SIDEBAR_SHELL=official`，`verify-official.json`、`m-20`）：`twoColRoot:false`、`official:true`、`fork:false`、`railList:false`；邮件从旧侧栏「邮件」入口打开，`data-mail-layout=three-pane`，三栏 232/360/568，自带文件夹树，写邮件可用 1 行；无 error/alert。
7. **附件**（`verify-extra.json`）：写邮件加 `mail-attach-test.txt` → `drafts/attachment-add` 200，浮窗列出「mail-attach-test.txt 1 KB」，关闭后草稿列表含 Attachment check，草稿阅读区 iframe 预览正常。

## 3. 未做 / 风险 / 说明
- 未做 agent 工具面 F-10..F-12（按任务要求后续单独做）。
- 旧报告其余 P2（如草稿删除 UI、搜索后端、移动/标记菜单、线程视图）未做；`Drafts.tsx` 独立草稿页仍未挂主界面。
- `MailRailList` 的「发送审核」入口通过 `rail.review` 计数打开 `CachedMail` 的审核浮层；若同一浏览器同时出现多个 mailbox 实例，只有各自订阅同一通道，实际 DSH 只有一个 main 实例。
- F3 的修复选择「允许空 `to`（含 update）」，服务端发送审核仍在 `requestSend` 校验至少一位收件人（`invalid_request`）。
- 回退验证：fork `RAIL_ENTRY_IDS` 加 `dsh-mail` 后，官方一列侧栏仍用 `sidebar.panellist` 入口（未改），官方回退不受影响。
- 隔离验收未跑真实 IMAP/SMTP（只用回环 mock 假凭据）、未跑 axe、未跑真实桌面 Electron。
