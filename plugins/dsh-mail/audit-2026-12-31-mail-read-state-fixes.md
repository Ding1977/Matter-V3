# @local/dsh-mail 已读链路修复（R1 / R2）报告（2026-12-31）

- 基线：`origin/main` `12f4a537`（含 #211 `bf0afdd2`、#212）。
- 复验依据：iris `/Users/dylan/.orca/bots/iris/memory/mail-ui-audit-2026-12-29/reverify-2026-12-29/report.md`（基线 `c1fac24d`）§2 R1 / R2；上一轮整改报告 `plugins/dsh-mail/audit-2026-12-29-mail-ux-fix-report.md`（本次不回退 #211 的 F1–F7 / F-04 / F-06 / F-07）。
- 改动范围：仅 `plugins/dsh-mail`（未改 `plugins/dsh-bots` fork、未改其他包）。
- 证据目录：`audit-evidence-2026-12-31-mail-read-state/`（`evidence/verify-read-state.json`、`evidence/f-*.png`，脚本 `scripts/{bootstrap.mjs,mock-servers.mjs,verify-read-state.cjs}`）。

## 1. 根因与修法

### R1（P1，一致性）右列「收件箱 N」未读徽标在打开未读后不刷新

- 根因：`listFolders` 返回 `folders` 表缓存的 `unseen`，而 `changeMessages`/`persistFlags` 只更新 `messages.seen`，没有重算 `folders.unseen`；只有 `accounts/sync` 的 `replaceFolders` 写入 IMAP STATUS 值。于是 `bumpRailRefresh()` 触发的 `folders/list` 仍返回旧 `unseen=1`。
- 修法（服务端内部重算，不改变 `folders` 表与 `listFolders` 的数据来源，`replaceFolders` 的 IMAP STATUS 值仍作为每次同步的基线）：
  - `src/storage/port.ts`：新增 `recountFolderUnseen(folderId)`。
  - `src/storage/sqlite.ts`：`UPDATE folders SET unseen = (SELECT count(*) FROM messages WHERE folder_id = folders.id AND present = 1 AND seen = 0) WHERE id = ?`（与 `recountFolderTotal` 同口径）。
  - `src/service/mail-service.ts`：`persistFlags`（确认 flags 后）对该消息所在 folder 调 `recountFolderUnseen`；`changeMessages` 的移动分支在 `recountFolderTotal(destId)` 旁补 `recountFolderUnseen(destId)` 与源 folder 的 `recountFolderTotal`/`recountFolderUnseen`；`applySyncPage` 在 `setFolderTotal` 后同事务重算 `recountFolderUnseen`（使本地消息列表与 IMAP STATUS 的未读数口径一致）。
- 效果：`messages/update {seen:true|false}` 成功后紧接的 `folders/list` 立即返回新的 `unseen`，无需 `accounts/sync`。

### R2（P1，数据一致）标记未读后再次打开同一封，第二次「已读」被幂等重放吞掉

- 根因：`CachedMail.tsx` `openMessage` 的自动已读用确定性 `requestId: \`read-${id}\``；服务端 `changeMessages` 开头 `replay()` 命中同一 `message.change:organize / read-<id>` 后直接返回旧结果，不再调 `ops.updateFlags`，导致第二次打开不落库、刷新后弹回未读。
- 修法（按任务建议的前端择一）：`src/client/views/CachedMail.tsx` `openMessage` 改用 `rid()`（与 `updateMessage` 一致）随机 requestId，每次打开是新的幂等键，真实状态迁移不会被重放；服务端幂等语义保持不变（同 requestId 同 payload 仍重放、不重复 flag/move）。
- 未改服务端 replay 语义：避免破坏既有幂等契约（`test/audit-fixes.test.ts` 的 `message change idempotency replays...`）。

## 2. 自动化测试

- 新增 `test/read-state.test.ts`（服务端）：
  - R1：打开未读→已读、标未读、再次已读、移入 Trash 后，`listFolders` 的 `unseen` 与 DB `messages.seen=0 AND present=1` 即时一致；移动后源/目标 folder 的 `total`/`unseen` 同步重算。
  - R2：同一消息先后用不同 requestId 做 `seen:true → false → true` 会 3 次调用 `ops.updateFlags`（等价于第二条 IMAP `+FLAGS (\Seen)`），第二次打开确实落库；同 requestId 同 payload 仍重放（不重复调用）。
- 新增 `test/client-ui.test.ts` 用例：`openMessage` 发出的 `requestId` 不是 `read-<id>`；两次打开请求 id 不同；「标记为未读」后再次打开会再发 `seen:true`。
- 验证：临时回退 R1/R2 改动确认两条新测试分别失败，恢复后通过。
- `cd plugins/dsh-mail && npm run check`：**全绿**（`tests 220 / pass 220 / fail 0`）。
- 根门禁：`pnpm run typecheck` ok；`verify-css-selectors: ok`、`verify-theme-attributes: ok`、`verify-client-ui-i18n: ok`（本次无 CSS/i18n 改动）。

## 3. 隔离真机验收

- 环境：全新临时 `DSH_HOME`/`HOME` `/tmp/mail-read-state-2026-12-31`（用后已清理）、rc.1 CLI `/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh`、profile `mailtwo`（`dsh-base` + `dsh-web-app` + `@matter/dsh-bots` 两列侧栏 + `@matter/ui-matter` + `@local/dsh-mail`）、回环 mock IMAP/SMTP（假凭据 `owner@example.test`）、headless Chrome 1440×900 暗色。未触碰真实 `~/.dsh` / 邮箱 / 凭据 / 主工作树。
- 命令：`node audit-evidence-2026-12-31-mail-read-state/scripts/bootstrap.mjs` → `node audit-evidence-2026-12-31-mail-read-state/scripts/verify-read-state.cjs`。
- 结果（截图 `evidence/f-01..f-08-*.png`，抓包/DB 事实 `evidence/verify-read-state.json`）：
  - a. 添加 mock 账户后右列「收件箱 1」，列表 1 个未读点。点开未读 Bob 邮件后**不点刷新**：右列变「收件箱」无数字（`railInboxHasBadge:false, railInboxUnread:0`），列表未读点 `0`；`messages/update {seen:true, requestId:<uuid>}` 200；mock IMAP 收到 `UID STORE 2 +FLAGS (\Seen)`；DB `messages.seen=1`、`folders.unseen=0`（`f-01`、`f-02`）。
  - b. 点阅读区「标记为未读」→ 右列回「收件箱 1」、列表未读点回来（`unreadDots:1`）；IMAP 收到 `-FLAGS (\Seen)`；DB `seen=0`、`folders.unseen=1`（`f-03`）。
  - c. 再点开同一封 → 右列立即回无数字、未读点消失（`unreadDots:0`）；请求 `messages/update {seen:true, requestId:<uuid, 非 read-<id>>}` 200；mock IMAP 出现**第二条** `UID STORE 2 +FLAGS (\Seen)`（`imapStores` 共 3 条：`+FLAGS`、`-FLAGS`、`+FLAGS`，`c_seen_add_stores:2`）；DB `messages.seen=1`、`folders.unseen=0`（`f-04`）。
  - d. 点主区「刷新」（`accounts/sync`）后列表未读点不再回弹、右列保持无数字；`folders/list` 返回 `INBOX unseen=0`，DB `folders.unseen=0` 与 `messages` 一致（`f-05`）。
  - 抓包：`folders/list` 的 `INBOX unseen` 依次 1 → 0 → 1 → 0，均出现在对应 `messages/update` 之后的同一次 `bumpRailRefresh` 内；3 次 `messages/update` 的 `requestId` 均为不同 UUID（无 `read-<id>`）。
- 回归冒烟（#211）：
  - 写邮件空收件人自动保存：`drafts/create` 200（`to:[]`），无 400，提示「还需填写收件人；可以先保存草稿，发送前会提醒你。」（`checks.composeBlank`、`f-06`）。
  - 回复：主题 `Re: Quarterly report and invoice`（不重复）；打开即 2 行，quote 行 `data-block-readonly=true`/`textarea.readOnly=true`；「加段落」2→3；提交审核 → 确认入队 → 立即投递 → mock SMTP 收到 `to:[bob@example.net]`、正文含用户输入与引用、主题正确（`checks.replyOpen`/`replyAddParagraph`/`smtp`，`f-07`、`f-08`）。
  - `console error 0`、`pageerror 0`（`errors: []`）；无 `data-panel-list-empty` 空态（`emptyFallback:false`）。

## 4. 未做 / 风险

- 未改服务端 `replay` 语义（仅前端改用随机 `rid()`）；若未来有调用方仍复用确定性 `requestId` 做真实状态迁移，会同样被重放——客户端契约上 `messages/update` 的 `requestId` 应每次动作唯一（与 `annotations/add`、`updateMessage` 一致）。
- `recountFolderUnseen` 在 `applySyncPage` 中按本地已缓存的 `present=1` 消息重算，会把 `replaceFolders` 刚写入的 IMAP STATUS `unseen` 覆盖为本地口径；首个同步页之后两者通常一致（本次实测一致），若服务器存在超出同步页窗口的未读消息，徽标会以本地已缓存消息为准（与列表实际可见范围一致）。
- 未跑真实 IMAP/SMTP（仅回环 mock 假凭据）、未跑 axe、未跑真实 Electron。
