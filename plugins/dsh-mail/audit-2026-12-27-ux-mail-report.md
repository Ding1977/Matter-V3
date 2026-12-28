# `@local/dsh-mail` 用户体验走查报告（2026-12-27，人类用户 + agent 用户双视角）

- 被测对象：`plugins/dsh-mail`（`@local/dsh-mail` 0.1.0）
- 基线：本地 `main` `cf689f1f`（`2026-12-28 03:12:56 +0800`，工作树 `/Users/dylan/orca/workspaces/matter-v3/porpoise`，分支 `Ding1977/bot-ux-dsh-mail`）；`plugins/dsh-mail` 最近改动仍为 `86bc0ab4` 报告 + `39300ca2` 修复
- 角色：**用户体验观察员 bot**（只观察、只建议；不改产品代码、不开 issue、不合并 PR）
- DSH CLI：`0.4.0-rc.1`（`/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh`）为主；`0.4.0-alpha.1`（本机安装的 `DeepSeek Harness.app` CLI）做平行验证
- 隔离环境：临时 `HOME` / `DSH_HOME` / profile（`@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` + `@local/dsh-mail` 链接本 worktree）、临时数据目录、本机回环 TLS mock IMAP/SMTP（127.0.0.1 随机端口、仓库 `test/fixtures/pem.ts` 自签证书、`UIDVALIDITY=42`）、假凭据（`owner@example.test` / `fake-mock-pass`）。**没有**碰真实 `~/.dsh`、真实邮箱、真实模型或真实凭据；全程未调用真实 LLM。
- 证据目录：[audit-evidence-2026-12-27-ux-mail](audit-evidence-2026-12-27-ux-mail/outputs.txt)（`outputs.txt`、`run-*.json`、`probe-*.json`、`agent-harness-report.json`、`bot-home-probe.json`、`mock-run4.log`、截图 `shots-zh/`（39）、`shots-en/`（39）、`shots-dark/`（39）、`shots-alpha/`（39）、`probes/`（35））

---

## 1. 结论摘要

**主链路在隔离 rc.1 与 alpha.1 下都能跑通**：添加账号（不连接）→ 测试连接（真实回环 IMAP/SMTP）→ 首次同步自动选收件箱（UIDVALIDITY=42 正常）→ 三栏阅读、`cid:` 内嵌图、远程图阻止与设置入口、附件预览/下载 → 批注增/解决/重开 → 块编辑器回复、自动保存、引用块合并 → 提交审核自动开弹窗 → 确认入队不连 SMTP → 显式投递 mock SMTP 收到 `multipart/alternative` → `partial` 逐收件人证据、`unknown` 人工核对与记录、`partial` 终态可移除账户、`unknown` 阻止移除（428）→ 助手请求在审核弹窗有「助手请求」标识且 owner 确认按钮可用（上一轮 P1 修复已验证）→ 390 窄屏无横向溢出 → 英文界面无中文残留（除测试自填的中文批注、中文主题）。`npm run check` 通过（206/206）。rc.1 下 `dsh plugin --profile web add link:…` 与 web 启动无兼容警告；`engines.dsh ^0.4.0-alpha.1` 未暴露阻断。

**但人类用户视角存在两个 P0 级输入陷阱（新发现，上一轮未报告）**：
1. **「写邮件 / 回复」打开时块编辑器没有任何可输入正文的行**（`blocks=[]` → 0 个 `[data-block-type]` / 0 个 `textarea`）；底部「加段落」在空编辑器上是**完全无效果按钮**（`BlockEditor.add('paragraph')` → `Compose.editBlocks` 的 `isBlankBlocks()` 把单个空段落归一为 `[]`）。用户点「加段落」看不到任何变化、无从下手；必须误打误撞先点「加标题/加列表…」再回来「加段落」才有输入框。回复同理，直到第一次保存后服务端回灌引用块才出现唯一一个可输入框。
2. **新邮件「先写正文、收件人留空」会先保存成功、随后每次编辑都 `400 invalid_request` → 保存失败，且窗口关不掉**（`src/host/routes/drafts.ts:12` 的 `to: addresses.min(1).optional()` 规定只要有 `to` 字段就必须至少 1 人；客户端每轮自动保存都带 `to: []`）。用户看到「请求内容无效。 保存失败」，关闭按钮因保存屏障被拒；只有把收件人填上才恢复。更糟：若继续在「回复」浮窗的唯一正文框（其实是服务端拥有的引用块）里打字，保存后引用块覆盖用户文字，**用户输入被静默丢弃**（实测第二轮打字后 DB 仍只有 `quote-1`；在完整流程里连审核快照与最终送达邮件都只有引用原文，没有用户那句「收到，季度报告我这边核对一下。**重点**是预算部分。」）。

**其它明显卡点（P1）**：
- 写邮件的回复主题**前缀重复**：原文 `Re: Quarterly report and invoice` 回复后变 `回复：Re: Quarterly report and invoice` / 英文 `Re: Re: Quarterly report and invoice`（`CachedMail.tsx:920` 无条件拼前缀，服务端则做了去重 `mail-service.ts:841`）。
- 「写邮件」没有附件入口（README 已列边界，但人类用户仍会找；本轮实测无 entrance）。
- 账户添加后，背后邮件页立刻发起 IMAP 同步（2 条连接），与「添加本身不连接」的表单文案形成体感冲突（实测 `add` 点击后 IMAP 连接 0→2、SMTP 仍 0；来自 `MailWorkspace` `reloadAccounts` 后的 `loadAccount→runSync`）。
- AI 检查按钮在真实 rc.1 环境下失败时，界面只显示「请求内容无效。」或「当前环境不支持此能力。」（后者把服务端更具体的「The AI provider is not configured. Check DSH model settings.」折叠成泛化文案），不告诉用户去 DSH 设置配置模型。
- 列表正文摘要（preview）始终为空：IMAP 同步返回 `preview: null`（`imap.ts:391`），hydrate 也不填 `preview`（只更新 body）；UI 列表每行第三段空白。邮件列表可读性下降。
- 打开邮件不会标为已读（阅读不更新 `seen`；只有「标记为未读」按钮，没有「标为已读」入口），未读点会一直留着（`CachedMail.tsx:359-376`）。

### 人类视角 Top 5
1. **P0 写邮件/回复编辑器空白 + 「加段落」无效**（截图 `probes/probe-b1..b6`、`probes/probe-c1..c2`）
2. **P0 新邮件无收件人时自动保存 400 失败且关不掉；回复引用框内打字被服务端引用覆盖丢失**（`probes/probe-t1b..t4`、`probes/probe-b9`、`delivered-message-run4.eml`）
3. **P1 回复主题前缀重复**（`回复：Re: ...`、`Re: Re: ...`）
4. **P1 写邮件无附件入口**（按 README 是已知边界，但首次使用仍卡）
5. **P1 AI 检查失败文案过泛（「请求内容无效。」/「当前环境不支持此能力。」）**（`probes/probe-ai1`）

### agent 视角 Top 5
1. **P1 同名工具行为分裂**：agent 用 `mail_create_draft kind=reply` + 仅 `body` 更新时，引用块在 body-only `updateDraft` 丢失（实测 `before blocks=[plain-1,plain-2]` → `after=[plain-1]`，引用被静默丢弃）；而同样用 `body` 创建（第一次）是保留的。与人类/DraftSaver（带 `blocks`）路径不一致。
2. **P1 无权限账号的「不可发现」体验**：`mail_list_accounts` 不返回未授权账号（正确），但 `mail_list_folders`/`mail_search_messages` 对已知 id 报 `forbidden "The assistant does not have read permission for this account."`；模型若只看到账号列表为空，可能把「没有邮件」当结论；无 accountId 的搜索报 `invalid_request "accountId or folderId is required for assistant message searches"`（可行动），但描述里没有告诉模型「先 mail_list_accounts 拿 id」的流程，也没有权限总览工具。
3. **P1 `mail_list_annotations` 对无 grant 返回 `forbidden`，但 `mail_list_drafts` 对无 grant 静默返回 `[]`**（同样是读，一个报错一个空集；模型容易把「没有草稿」当事实）。
4. **P1 `mail_create_draft` 的 `requestId` 是 required 但在顶层 JSON schema 描述里没有「required」可见提示；模型漏传时得到 `INVALID_ARGS invalid arguments: missing required property "requestId"` 而在 `defineTool` 层已拒绝（不是工具自身可拦截的 `invalid_request`）**；对比 `mail_get_message` 等 tool 内部 parse 给的是「The mail tool arguments are invalid.」，两种错误风格不一致、且前者暴露内部字段名。
5. **P1 `mail_get_message fetch=true` 在服务端拉取失败时静默返回 `bodyState:"summary"`、`bodyText:null`**（`mail-service.ts:496-497` catch 吞掉了失败），模型无法分辨「邮件没正文」还是「服务器连不上」，却看到成功响应。`fetch=false` 默认不联网的描述确实清晰。

---

## 2. 走查记录

环境事实：
- rc.1：`dsh --version` = `0.4.0-rc.1`；临时 profile `dsh plugin --profile mailprobe add link:<worktree>/plugins/dsh-mail`（或直接 seed profile + link）后 `--dump-config` 出现 `- id: mail / name: '@local/dsh-mail'`；web 启动日志仅 `dsh web: http://127.0.0.1:<port>/?token=…` 与 Node SQLite ExperimentalWarning；无 Cookie `/api/mail/status` → 401；带 owner cookie → 200（`version:0.1.0, ownerOnly:true, liveMailTested:false, deliveryIsExplicit:true, maxRequestBytes:50331648, maxAttachmentBytes:33554432`）；`__DSH_BOOT__` 加载 `@local/dsh-mail/client.js`。**未遇到 engines/peer 兼容拒绝**。
- alpha.1：同一 profile 在安装版 `0.4.0-alpha.1` CLI 下同样启动、同一套 UI 走查通过（`run-alpha-zh-light.json`，49 项与 rc.1 同结果）。
- 全部 UI 截图：中文亮色 `shots-zh/00..38`、英文亮色 `shots-en/en-00..38`、中文暗色 `shots-dark/`、alpha.1 中文 `shots-alpha/`、专项探针 `probes/`。

| # | 走查项 | 看到了什么（是否顺） | 证据 |
|---|---|---|---|
| 1 | 打开 DSH Web → 侧栏/入口找到「邮件」 | **顺**。rc.1 与 alpha.1 侧栏均固定「邮件」入口（`button[aria-label="邮件"]`），点击进入空态「还没有邮箱账户，到「插件管理 → 邮件」设置区添加。」；「写邮件」禁用；无 console 错误。**卡**：空态文字里的「插件管理 → 邮件」不是链接/按钮（`emptyLinkClickable=0`），用户要自己找「插件」入口；空态英文 `No mail accounts yet. Add one under Plugin management → Mail.` 同样。 | `run-rc1-zh-light.json` checks `shell.mailEntry`, `mail.emptyStateText`, `mail.composeDisabledWithoutAccount`, `mail.emptyStateHasActionableLink=false`；`shots-zh/00,01`、`shots-en/en-01` |
| 2 | 添加账号表单 | **顺**：字段、默认端口 993/465、加密勾选默认 on、高级设置可展开、5 个服务商预设、共享密码框会同时写 imap/smtp 且高级区有独立密码框、必填缺失提交提示「请填写全部账户字段，包括两个密码。」、坏端口提示「端口必须是 1–65535 的整数。」、添加成功提示「已添加 owner@example.test…添加不会连接真实邮箱。」。**卡**：(a) 高级区默认收起且 label「高级设置（一般不用改）」，要知道 SMTP 443/587 与分开用户名得展开；(b) 添加后邮件页后台立刻同步（IMAP 0→2），与「不会连接」文案体感冲突；(c) 表单说明「密码只保存在本次表单内存，提交结束后立即清空」是内部实现细节，可理解性一般。 | `steps add-form-defaults/advanced-inputs/dialog-labels`；`shots-zh/03..07`；check `add.formDoesNotConnect=false`（detail: imap 0→2 from background sync） |
| 3 | 测试连接 成功/失败 | **顺**：点击「测试真实连接」弹确认框「将使用真实凭据连接此账户的 IMAP 与 SMTP 服务器。继续吗？」；失败（mock SMTP 拒认证）界面只显示「邮件服务暂时不可用，请稍后重试。」（泛化，未说哪一端失败——对比成功时明确「真实连接检查：IMAP 成功；SMTP 成功。」）；成功时真实回环连接计数 IMAP +2、SMTP +2。**卡**：失败文案不区分 IMAP/SMTP、不提示凭据错误，用户不知道改哪里。 | `shots-zh/08`（失败）、`09`（成功）；`test.failureMessageReadable=true` 仅匹配「邮件服务暂时不可用」 |
| 4 | 同步→三栏 | **顺**：关闭设置后自动同步（`EXAMINE INBOX`/`FETCH 1:2`，UIDVALIDITY=42），**自动选中收件箱**并显示 2 封；三栏几何 232/360/568；未读行粗体+蓝点；列表行时间 `12-17`/`12-16`；空文件夹「这个文件夹没有缓存的邮件。」；无匹配「没有匹配的邮件。」。**卡**：列表每行第三段摘要为空（preview 恒为 `''`，见 `imap.ts:391` 与 DB `messages.preview=''`），无法在列表预览正文；顶部同步时显示不确定进度条；第一次同步前无骨架屏（mock 太快，仅代码确认）；**打开邮件不标记已读**（DB `seen` 仍 0，未读点一直显示），也无「标为已读」按钮。 | `shots-zh/14`、`steps three-pane-geometry/list-rows`；DB `messages` 行；`CachedMail.tsx:359-376, 833` |
| 5 | 阅读区（远程图、内嵌图、附件、批注） | **顺**：远程图被阻止并显示「已阻止 1 个远程图片，不会自动加载外部资源。」+「设置」；`cid:` 图解析为 `data:` 内嵌图；附件 3 项（`notes.txt` 文本预览「Attached notes: budget is 42.」、`pixel.png` 图片预览、`report.pdf` 可下载 16 B）；批注新增→「标记为已解决」→「重新打开」均生效。**卡**：设置弹窗把远程图改为「允许通过本机代理显示」后，阅读区顶部变成红色错误「有 1 张远程图片未能加载。」（因远程 URL 是私网 127.0.0.1，被 `Remote image host is not public.` 拒绝，但界面映射成「请求内容无效」/泛化消息，不说明是该 URL 非公网）；附件预览面板文案为 `图片预览：pixel.png`，需关闭；批注区表单在阅读区底部，无段落锚点（UI-SPEC 已说明整封级）。 | `shots-zh/15..19b`、`20..22`；`steps reading-html/after-allow-reading` |
| 6 | 写/回复/转发（块编辑器、自动保存、关闭、引用、附件入口） | **卡到无法正常写**：打开写邮件或回复时块编辑器 0 行 0 个 textarea（`compose-initial-editor {textareas:0, blockRows:0}`）；点「加段落」1 秒后仍 0 行（`probes/probe-b1..b3`）；先点「加标题」才出现输入框，再点「加段落」才有段落（`probe-b4..b5`）。回复窗口在首次保存后服务端回灌引用块，才有唯一一个 textarea，而它实际是服务端的 `quote-1` 块：在它里面键入文字，保存后服务端以 quote 覆盖，用户文字丢失（`probe-b9`: `startsWithUserText=false`，DB `blocks=[quote-1]`）。自动保存状态（保存中→已保存草稿）、关闭屏障、引用合并、块类型 9 种（在可用的段落 select 中看到 9 个 option）本身正常。**附件**：写邮件/回复浮窗无附件按钮或 file input（`composeAttach=0`）。 | `probes/probe-b1..b10`、`probe-c1..c6`；`run-rc1-zh-light.json` checks `compose.hasEditableBodyOnOpen=false`, `compose.blockTypesNine=false`, `compose.attachmentEntry=false`, `compose.autosaveShowsSaved=true`, `compose.replyQuoteMergedAfterSave=true` |
| 7 | 发送审核/确认入队/投递/partial/failed/unknown | **顺**：提交审核后自动开「发送审核」弹窗（冻结快照发件人/收件人/抄送/密送/主题/正文 HTML 预览 iframe/附件区）；确认按钮可用；确认后提示「已确认并建立投递任务；此时尚未发送。只有明确点击「立即投递排队邮件」才会连接 SMTP。」，此时 SMTP 连接计数不变；「立即投递排队邮件」有二次确认框；执行后 mock SMTP 实际收到 1 封（2326 B，`multipart/alternative`），证据显示 `SMTP 已接收（DATA 2xx）`。**partial**：一收一拒时显示「部分已记录」、逐收件人 `SMTP 已接收` / `SMTP 已拒绝`、失败原因 `partial_delivery`；**`partial` 终态账户可移除（200）**。**failed**：全拒场景在旧 harness 有覆盖（本轮未重放）。**unknown**：DATA 后断连 → 状态「结果不明，需核对」，弹出人工核对面板「需要人工核对：服务器可能已接收，也可能没有送出」+「我已核对送达…」；确认框「仅记录人工核对的结果，不会发送或重发邮件」；记录后显示「已由你人工记录为送达；这不是服务器验证的送达回执。」。**卡**：审核弹窗详情里请求列表 + 弹窗顶部的「发送审核」标题与排队投递区域同屏较拥挤；邮件正文 HTML 预览 iframe 在 900px 高度下被截（360px 高可滚动）；`unknown` 后请求 `send_requests.status` 一直停在 `sending`（DB 行 `status=sending`，`sendRequest()` 仅从 job 派生展示，所以 UI 显示「结果不明」没问题，但接口语义略怪，非用户可见）。 | `shots-zh/27..30`、`probes/probe-q1..q7`、`probes/probe-t4`；`run-rc1-zh-light.json` checks `review.*`, `delivery.smtpReceivedMessage=true`；`probe-queue.json` |
| 8 | 设置弹窗/操作记录/账号移除 | **顺**：顶栏设置图标开同一套「邮件设置」弹窗（账户和授权 / 本地缓存设置）；远程图片策略 select（始终阻止/允许通过本机代理显示）、AI 开关（role=switch）、保留天数（默认 30）、附件上限 KB（默认 32768）、显示「宿主当前最多保留正文 2000000 字符」「当前请求大小上限：50331648 字节」；Escape 可关；操作记录默认收起，展开后可见 `account.add`、`grant.update`、`annotation.add`…（时间/账号/操作 id）；移除账户有二次确认「移除账户 owner@example.test？其已保存的登录凭据也会由宿主删除。此操作不可撤回。」。**卡**：有 `unknown` 任务时移除账户显示「此操作需要你先核对或确认。」（泛化文案，不指向「请先到发送审核处理」——服务端消息是 `A delivery is queued… Check Sent before removing this account.` 但客户端按 code 本地化了泛化 key）；操作记录默认收起对首次用户仍不显眼（可接受，符合规格）。 | `shots-zh/02,12,13,34`；`probes/probe-q3b,q6,q7`；`check account.removeBlockedByPendingOrUnknown` |
| 9 | 助手请求在审核弹窗的标识与确认 | **顺（上一轮 P1 已修）**：用 `scripts/seed-agent-request.mts` 预置一个 `requestedBy=agent` 的 `pending` 请求，审核列表显示「助手请求 · v1 · 时间」，「核对无误，确认入队（尚未发送）」按钮 `enabled=true`；点击后变为「已确认，待投递」，提示「已确认并建立投递任务；此时尚未发送…」。 | `probes/probe-r1,r2`；`probe-review-agent.json` checks 全 true |
| 10 | 亮/暗、英文 | **顺**：暗色主题下三栏、设置弹窗、阅读区、审核、撰写均正常（`shots-dark/`）；英文界面全步骤无中文（除测试自己输入的中文批注与中文邮件主题；`run-rc1-zh-light` 中 CJK 检查仅在测试输入的批注行）。**卡**：英文回复主题显示 `Re: Re: Quarterly report and invoice`（前缀重复）；英文邮件正文预览区日期 `2026-12-16 00:00:00` 为 UTC 直出（`stamp()` 不本地化），中文同样显示 UTC。 | `shots-en/`、`shots-dark/`；`steps compose-prefill`（en/en）、`reading-pane` |
| 11 | agent 直接调用 16 个 `mail_*` 工具 | 见 §5 专章；16 个工具全部可调用、拒绝矩阵正确、无确认/发送/删除工具；返回结构对模型友好、有 `notice` 字段、输出字节有界（最大 `mail_create_draft` 3056 B 渲染）；错误消息大多可行动。发现 3 个不一致/缺口（引用丢失、无 grant 列表静默空集、`fetch=true` 静默失败）。 | `agent-harness-report.json`；`scripts/agent-harness.mts` |
| 12 | Bot Home 会话里看邮件工具 | **顺**：在隔离 rc.1 profile 同时链接 `@local/dsh-mail` 与 `@matter/dsh-bots`，用临时探针（`scripts/run-bot-probe.mjs` + `probe-bot-home.mjs`）通过 `sessionController.create({agentPreset:'matter-bot'})` 建 Bot Home 会话并用 `ctx.tools.getAll(agent)` 查询：matter-bot 会话**可见全部 16 个 mail_* 工具**（含描述与参数定义）；standard 会话可见全部 16 个；unscoped root 也列出 16 个 mail_* + 4 个 team_*。**卡**：`preset-tools` 装配本身不隔离 mail 工具（mail 以 root 工具注册、对所有 preset 可见）；matter-bot 会话里 mail 工具和 Bot 工具（`list_agents/send_message/ask_user_question/...`）同时出现，模型没有「邮件权限模型」的说明段（只有各工具描述与 `notice`），未授权时模型只能通过工具报错向用户解释；也无工具可查看自己有哪些账号权限以外的能力（`mail_list_accounts` 只列可读账号及其 grant）。 | `bot-home-probe.json`、`bot-home-dump-config.yml`、`bot-home-probe-host.log` |

---

## 3. 发现表

> 每条按五段：用户 / 场景 / 卡点 / 证据 / 建议。优先级：P0 阻断、P1 明显影响、P2 打磨。视角：人类 / agent / 两者。

### P0

**F-01（P0，人类）写邮件与回复的块编辑器打开时 0 行可输入；「加段落」在空编辑器上是无效果按钮**
- 用户：第一次点「写邮件」或「回复」的人类用户。
- 场景：打开撰写浮窗 → 在正文区想写一句话。
- 卡点：编辑区只有一行 Markdown 语法提示 + 底部六个「加…」按钮，没有任何输入框；点最显眼的「加段落」毫无变化（连点两次、等 1 秒均如此）。只有先点「加标题/加列表」等再点「加段落」才有输入框，新用户基本不可能猜到。回复窗口同病，直到第一次自动保存把服务端引用块回灌为唯一 textarea。
- 证据：`probes/probe-b1-new-mail-empty.png`（0 行）、`probe-b2-after-add-paragraph.png`（仍 0 行）、`probe-b3-no-textarea.png`；`probes/probe-b6-reply-empty-editor.png`、`probe-c1/c2`；`probe-body.json` step `new-mail: {rows:0, afterClick150ms:0, after1s:0}`；代码 `src/client/views/BlockEditor.tsx:97-99`（`add('paragraph') → blank('paragraph')` 单空段落）→ `src/client/views/Compose.tsx:174-179`（`isBlankBlocks(next) ? [] : next` 把单空段落丢弃）；`src/domain/block-guards.ts:32-37`。
- 建议：`editBlocks` 不要对用户主动编辑做 `isBlankBlocks` 归一（或仅在「初始 seed 为空」时归一）；空编辑器首次打开时应带一个默认空段落行，且「加段落」等按钮在 0 行时直接生效；补 UI 级回归（空编辑器点「加段落」→ 1 行 textarea）。

**F-02（P0，人类 + 两者）新邮件「先写正文、不填收件人」：首存成功，之后每次自动保存 400 失败且关闭被屏障拒绝；回复的唯一可输入框是服务端引用块，用户打字被静默覆盖丢弃**
- 用户：先写内容、最后才填收件人的用户；回复时直接在唯一出现的正文框里打字的用户。
- 场景：写邮件 → 加标题（绕过 F-01）→ 打字 → 再改一个字 → 想先关掉窗口；或回复 → 在唯一的 textarea（服务端回灌的 quote 块）顶部写一句自己的话 → 自动保存 → 提交审核 → 投递。
- 卡点：(a) 第一轮 `drafts/create` 带 `to:[]` 成功（HTTP schema 允许 `to` 省略/空），第二轮 `drafts/update` 被 `to: addresses.min(1).optional()` 拒绝 → 用户看到「请求内容无效。 保存失败」，关闭 X 因保存屏障不关闭、提交审核提示「请填写收件人。」直到填收件人；(b) 回复时用户句子写进 quote 块，保存后用服务端 `quote-*` 覆盖，用户文字消失，最终审核快照和送达邮件只有引用原文。两处都让「我写的内容不见了 / 我保存不了」发生。
- 证据：`probes/probe-t1b-second-edit-update-failed.png`、`probe-t2-close-after-save-failed.png`、`probe-t3-submit-without-recipient.png`、`probe-t4-after-recipient.png`；`probe-trap.json`：`POST /api/mail/drafts/update {"to":[] ...} → 400 {"code":"invalid_request"}`；`probes/probe-b9-reply-typed-in-quote.png`；`probe-body.json` step `reply-after-typing-in-quote {"startsWithUserText": false}`，`reply-db {"blocks":[{"id":"quote-1"...}]}`；`delivered-message-run4.eml` 仅含 `On 2026-12-16, Bob <bob@example.net> wrote: …`（无「收到，季度报告我这边核对一下」）；`run-rc1-zh-light.json` 中同轮提交的审核快照 `blocks=[quote-1]`。代码：`src/host/routes/drafts.ts:12`（`to: addresses.min(1).optional()`）与 `:11`（create 无 `.min(1)`）不对称；`src/service/mail-service.ts:918-921` 与 `src/domain/block-guards.ts:21-27`（`preserveQuotedBlocks` 只保留 `quote-` 前缀并把 incoming 中非 quote 的块保留——但 `DraftSaver.reconcileServerBlocks`/`BlockEditor` 在「当前块是服务端 quote-1 且用户只改了它」场景把用户内容当 incoming、服务端 quote 替换；`draft-save.ts:298-304` + `block-guards.ts:21-27`）。
- 建议：(a) 统一 `drafts/create` 与 `drafts/update` 的 `to` 规则（要么都不要求 `min(1)`，要么 create 也要求；草稿允许空收件人但 UI 应在无收件人时显示「还需填写收件人」而非「请求内容无效」；(b) 回复/转发草稿里服务端引用块应只读（禁止直接编辑，或编辑器把 quote 块标为只读并在其上方插入用户正文行）；保存时把用户对 quote 块的编辑要么合并进用户正文、要么明确拒绝并提示，而不是静默覆盖；(c) 保存失败的错误映射把 `invalid_request` 结合上下文（「缺少收件人，先填写收件人」）。

### P1

**F-03（P1，人类/两者）回复与转发主题前缀重复：`回复：Re: …` / `Re: Re: …`**
- 用户：回复一封 `Re: …` 主题的邮件后，在撰写窗、草稿列表、审核弹窗与送达邮件里看到。
- 场景：阅读「Re: Quarterly report and invoice」→ 点击回复 → 撰写窗主题预填。
- 卡点：`回复：Re: Quarterly report and invoice`（中文）/`Re: Re: Quarterly report and invoice`（英文）；服务端有自己的去重逻辑 `detail.subject.startsWith(prefix)`，但客户端在 `CachedMail.tsx:920` 无条件拼前缀，服务端见 `subject` 已提供就不再改，导致重复。
- 证据：`probes/probe-c1` 或 `steps compose-prefill`：`zh {subjectValue:"回复：Re: Quarterly report and invoice"}`、`en {subjectValue:"Re: Re: Quarterly report and invoice"}`；代码 `src/client/views/CachedMail.tsx:920` vs `src/service/mail-service.ts:841`。
- 建议：客户端拼前缀前做与服务端一致的 `startsWith(prefix)` 判断（或直接不传 subject 让服务端算）。

**F-04（P1，人类）写邮件/回复/转发浮窗没有附件入口**
- 用户：想给新邮件或回复附上文件的用户。
- 场景：写邮件正文，找「添加附件」按钮。
- 卡点：浮窗内没有任何附件按钮或文件输入（Drafts 独立视图有 `input[type=file]` 但未挂主界面；README 已列为边界，但 UI 上无「暂不支持附件」提示，用户会认为功能缺失）。
- 证据：`run-rc1-zh-light.json` check `compose.attachmentEntry=false`（`composeAttach=0, composeAttachBtn=0`）；`shots-zh/24,25`；`src/client/views/Compose.tsx` 全文无 `<input type="file">`。
- 建议：至少在浮窗里给可见的「附件（暂不支持在撰写窗添加，请到草稿页…）」或挂载现有 Drafts 附件逻辑；若短期不做，在撰写窗底部给一行提示。

**F-05（P1，人类）AI 检查 / AI 辅助失败文案过泛，与模型/凭据状态不匹配**
- 用户：在 DSH 配置了 provider 但没凭据 / 无可用模型的邮件用户。
- 场景：撰写窗点「AI 检查」；阅读区打开 AI 面板。
- 卡点：隔离 rc.1 宿主下 `/api/mail/ai/status` 返回 `available:true provider:deepseek-official model:deepseek-flash`（宿主目录可读），但 `/api/mail/ai/action` 返回 `501 {"code":"capability_unavailable","message":"The AI provider is not configured. Check DSH model settings."}`；撰写窗展示的是本地化后的「当前环境不支持此能力。」（`error.code.capability_unavailable` 的通用映射），没告诉用户去 DSH 设置检查模型。未保存草稿时点 AI 检查还出现「草稿尚未保存成功，请先处理保存问题再检查。 请求内容无效。」（后者是 F-02 的 400）。
- 证据：`probes/probe-ai1-compose-check-result.png`；`probe-ai.json` step `ai-check-after`（`current env not supported`；HTTP 501 体与界面文案对照）；`probes/probe-c6`（未保存状态提示）；`src/client/domain/format.ts:112-122`（只按 code 本地化，未用服务端 message）。
- 建议：`capability_unavailable` 不要一律映射成「当前环境不支持此能力」；对 AI 路由按服务端 message 细分（未配置模型/未配置凭据/模型不可用）并给出「打开 DSH 设置」入口；`ai/status` 与 `ai/action` 可用性口径对齐（status 不应在 action 必失败时说 available）。

**F-06（P1，人类/两者）邮件列表摘要恒为空（preview 不填充），列表可读性差**
- 用户：扫收件箱列表的用户。
- 场景：同步后列表每行显示 发件人 / 时间 / 主题 / **空白的正文摘要**。
- 卡点：`decodeImapSummary` 恒设 `preview: null`（`src/protocol/imap.ts:391`），`normalizeIncoming` 把 null 变 `''`（`mail-service.ts:1716`），hydrate 只更新 body 不更新 `messages.preview`；结果 `messages.preview=''` 对所有邮件，UI 列表第三段没有内容（`CachedMail.tsx` 列表 `m.preview`），agent `mail_search_messages` 返回 `preview:""`（描述里说「Returns summaries only; … previews …」）。
- 证据：DB `messages.preview` 两行皆空；`run-rc1-zh-light.json` `steps list-rows`（行文本只有发件人/时间/主题）；`agent-harness-report.json` `mail_search_messages` 输出 preview 空；`agent-harness-report` `mail_get_message` 抓取后 preview 仍空；`src/protocol/imap.ts:391`。
- 建议：hydrate 时从 `bodyText` 生成前 280 字摘要写入 `messages.preview`；同步阶段至少保留空串不误导；UI 列表可在无 preview 时省略第三行而不留白。

**F-07（P1，人类）打开邮件不标已读，也没有「标为已读」按钮**
- 用户：读完一封未读邮件后回到列表。
- 场景：点开未读邮件阅读 → 返回列表 / 刷新。
- 卡点：`openMessage()` 只拉 `messages/get`（hydrate）不调用 `messages/update {seen:true}`；闭包外也无「标为已读」按钮（顶栏只有「标记为未读」`MailOpen` 图标 + `mail.action.markUnread`）。因此未读点、粗体、侧栏未读数一直保留，直到用户手动标未读——再标未读。UX-SPEC 只列了「标为未读」，没有已读动作，但常见邮件客户端打开即已读。
- 证据：DB 在打开并按流程后 `Re: Quarterly report… seen=0`；`src/client/views/CachedMail.tsx:359-376`（无 seen:true）、`:833`（只有 markUnread）；`steps list-rows` 未读行在阅读后仍在。
- 建议：打开邮件（或停留 N 秒）后调用 `messages/update {seen:true}`，或至少顶栏同时提供「标为已读」；服务端已有 `seen` 更新能力（`updateMessages`）。

**F-08（P1，人类）「测试真实连接」失败提示不区分 IMAP/SMTP、不说明是凭据问题**
- 用户：填错授权码并点「测试真实连接」。
- 场景：SMTP 认证被拒（mock `535`）时，界面显示「邮件服务暂时不可用，请稍后重试。」（`error.code.unavailable` 的通用映射）。成功时却明确「IMAP 成功；SMTP 成功」。用户无法判断是网络/配置/密码，也看不到「SMTP 失败、IMAP 成功」。
- 证据：`shots-zh/08-test-connection-failure.png`；`run-rc1-zh-light.json` `test.failureMessageReadable` detail `["邮件服务暂时不可用，请稍后重试。"]`；`src/service/mail-service.ts:202-214`（`safeTestFailure` 返回 `unavailable` 带不同 message，但客户端按 code 映射成统一「邮件服务暂时不可用」）。
- 建议：为 `accounts/test` 保留服务端安全的细分 message（「The SMTP connection could not be verified / credentials rejected」）并用独立错误 key 本地化；或结果对象返回 `{imap: boolean, smtp: boolean, smtpCode}` 让界面显示「IMAP 成功；SMTP 失败（凭据被拒绝）」。

**F-09（P1，人类）配置「允许远程图片」后，私网/失败图片显示泛化红色「有 1 张远程图片未能加载」+ 顶部「请求内容无效」**
- 用户：把远程图片策略改为「允许通过本机代理显示」后打开带 127.0.0.1 图片的邮件。
- 场景：设置弹窗 → 允许 → 阅读区。
- 卡点：远程图 URL 为私网被服务端以 `invalid_request: Remote image host is not public.` 拒绝；界面显示顶部错误提示 `request failed (400) → invalid_request → 请求内容无效。` 加阅读区「还有 1 个远程图片未能加载。 可在设置中改为始终阻止」。用户只看到「请求内容无效」，不知道是自己这封邮件的远程图是私网地址所以被安全策略拒绝（这其实是设计预期）。跨 origin 的失败被降级为通用错误。
- 证据：`shots-zh/21,22`；`steps after-allow-reading`；`run-rc1-zh-light.json` `netFailures: http 400 /api/mail/messages/remote-image`；`src/service/mail-service.ts:573-600`。
- 建议：`messages/remote-image` 的 4xx 细分 code（`remote_image_private_host` / `not_referenced` / `too_large`）并映射到「该图片地址不是公网地址，已出于安全原因不加载」等可理解文案；不要在顶部弹出 `请求内容无效` 这种表单级错误。

**F-10（P1，两者）agent 用 `body` 更新回复/转发草稿会永久丢失服务端引用块（与人类 DraftSaver 路径不一致）**
- 用户：agent 用户（以及任何直接用 `mail_update_draft` `body` 的调用方）；拥有者最终看到回复里没有原文引用。
- 场景：`mail_create_draft kind=reply`（带 body）→ 第一次 `mail_update_draft {body:"..."}` 或后续 `body` 更新。
- 卡点：首次 create 时 `bodyPrefix + quote` 存 body、`blocks_json='[]'`；第一次 `body`-only 更新把 `blocks_json='[]'` 保留并 **覆盖 body 为用户文本（丢掉尾部引用）**（`mail-service.ts:925-927`：`patch.blocks_json='[]'`，`patch.body = input.body`，没有 `quoteSourceBlocks` 恢复）。只传 `blocks` 更新则会恢复引用（`quoteSourceBlocks` 只在 `input.blocks !== undefined` 分支）。
- 证据：`agent-edge-report.json` `cases.replyBodyOnlyQuoteLoss`：`before {blocks:["plain-1","plain-2"], body:"agent body\n\n\nOn 2026-12-20, A <a@example.test> wrote:\n> Original body line"}` → `after {blocks:["plain-1"], body:"agent body v2"}`；第二次 body-only 更新 `after2 {blocks:["plain-1"], body:"agent body v3"}` 仍无引用；对照 blocks 更新 `afterBlocksUpdate {blocks:["x1"], body:"blocks after body-only"}`（此时已丢无法恢复）。同报告 `legacyReplyBlocksUpdate.after {blocks:["p1","quote-1"], body:"blocks edit\n\nOn … wrote: > …"}` 证明 blocks 路径恢复逻辑正常（上一轮 P2-2 只修了 blocks 路径）。代码 `src/service/mail-service.ts:916-926`（`blocks` 分支用 `quoteSourceBlocks`，`body` 分支 `patch.blocks_json='[]'` 直接覆盖 body）。
- 建议：`updateDraft` 在 `body`-only 分支对 reply/forward 草稿也应通过 `quoteSourceBlocks` 把引用拼回 body 尾部（或统一要求 blocks 路径并同步转换 `body` 请求），并去重用同一段逻辑；补工具契约测试。

**F-11（P1，agent）无 grant 时列表类工具行为不一致：`mail_list_annotations` 抛 `forbidden`，`mail_list_drafts` 静默返回 `[]`**
- 用户：没有该账号 draft 权限的 agent 用户（模型）。
- 场景：模型用 `mail_list_drafts` 查看「有没有草稿」。
- 卡点：`listDrafts` 对 agent 过滤后 `page.filter(row => caller.kind === 'user' || this.hasGrant(row.account_id, 'draft'))` 返回空页（`mail-service.ts:1036-1050`），不报 forbidden；`mail_list_annotations` 经 `authorize(...,'read')` 直接 `forbidden "The assistant does not have read permission for this account."`。模型把 `[]` 当「没有草稿」而非「没有权限」，会向用户谎报事实。
- 证据：`agent-edge-report.json` `cases.noGrantLists`：`listDraftsWithAccount {ok:false, code:"forbidden", message:"The assistant does not have draft permission for this account."}` 但 `listDrafts`（不带 accountId）`{ok:true, items:0}`；`listAnnotations` `{ok:false, code:"forbidden", message:"The assistant does not have read permission for this account."}`；`agent-harness-report.json` `typicalTask.otherAgentListDrafts {count:0}`、`otherAgentListAnn {count:0}`（另一 agent 看他人批注也得 0 而非 forbidden）。
- 建议：`mail_list_drafts` 在指定/推断账号时对无 draft 权限返回明确 `forbidden` 或 `notice` 说明「仅显示已授权账号的草稿，可能为空非事实」；统一列表类工具对无权限的口径。

**F-12（P1，agent）`mail_get_message fetch=true` 在服务端拉取失败时静默返回成功摘要（不提示失败）**
- 用户：模型请求 hydrate 正文，但 IMAP 临时连不上。
- 场景：`mail_get_message {messageId, fetch:true}`，`cacheBody` 抛错被 `mail-service.ts:495-497` 的 `try/catch {}` 吞掉。
- 卡点：返回 `bodyState:"summary"`、`bodyText:null`、`bodyHtmlOmitted:false`，`ok:true`；模型无法知道「服务器失败」还是「邮件没正文」，可能直接告诉用户「这封邮件没有正文」，或反复请求。
- 证据：`agent-edge-report.json` `cases.fetchTrueHydrateFailure`：`{ok:true, bodyState:"summary", bodyText:null, bodyHtmlOmitted:false, hydrateCalls:1}`（对照 `fetchTrueHydrateOk {bodyState:"hydrated", bodyTextLen:18}`）；`src/service/mail-service.ts:495-498` 注释「fall back to cached summary when the server cannot be reached」；工具描述只说 "With fetch=true, first fetch and cache the body from the mail server when it is not cached" 未说明失败会怎样。
- 建议：返回显式字段 `fetchStatus: "fetched" | "cached_only" | "fetch_failed"`（或 `bodyFetchError`），或在 `fetch:true` 时若拉取失败抛出可行动 `unavailable`（「The mail server could not be reached; the cached summary is still available」）；工具描述补一句。

**F-13（P1，两者）邮件操作的成功反馈与「收件人/账号」在错误文案里过度泛化（多处 `error.code.*` 通用映射掩盖具体原因）**
- 用户：遇到 `needs_user_confirmation`（移除有 unknown 任务账户）时看到「此操作需要你先核对或确认。」，不知道去哪核对（发送审核）；遇到 `invalid_request`（F-02/F-09）看到「请求内容无效。」。
- 场景：设置弹窗移除账户、远端图加载失败、保存失败。
- 卡点：`format.ts:112-122` 对已知 code 一律用 `error.code.<code>` 的通用句子，丢掉服务端更具体的 `message`（服务端消息本身已安全，不含凭据）。
- 证据：`shots-zh` account removal unknown 场景 `steps remove-with-jobs`（`"此操作需要你先核对或确认。"` vs 服务端 `A delivery is queued... Check Sent before removing this account.`，见 `probe-queue.json` `remove-while-unknown.message`）；F-08/F-09 同理。
- 建议：客户端对具体请求场景保留服务端 message 的本地化变体（或按 `code + route` 映射更具体 key）；至少 `needs_user_confirmation` 的移除账户场景提示「请先到发送审核处理排队/结果不明任务」。

**F-14（P1，两者）添加账号后的「后台同步」让「添加不连接」难以验证，也让首次进入邮件页产生两次 IMAP 连接**
- 用户：刚在设置弹窗添加账号、尚未关闭弹窗的用户。
- 场景：添加账号成功瞬间，遮在弹窗后面的邮件页 `reloadAccounts` → `CachedMail.loadAccount → runSync`，对 mock IMAP 立即建立 2 条连接并拉取 `LIST/STATUS/EXAMINE/FETCH`。
- 卡点：添加表单文案「添加时不会连接服务器。真实连接只在点击「测试真实连接」后发生」，但用户实际能观察到宿主日志/网络/或凭据尚未验证（如错误授权码）时自动同步失败并显示错误；同时「首次同步自动选收件箱」依赖此同步。对隐私敏感用户，这违反文案预期。
- 证据：`run-rc1-zh-light.json` `add.formDoesNotConnect` detail `{before:{imap:0,smtp:0}, after:{imap:2,smtp:0}}`；`mock-run4.log` 时间 21:24:05.794 起 2 条 IMAP 连接紧随 `account.add`（`operations 21:24:05.753 account.add`），SMTP 仍 0。
- 建议：产品需二选一：① 改文案（「添加只保存配置，随后邮件页会自动同步一次」）；② 添加后不自动同步，等用户打开邮件页/手动刷新再同步（注意上一轮 P2-1 已把「首次同步自动选收件箱」作为修复项，需协调）。至少应在添加成功通知里说明「已开始首次同步」。

### P2

**F-15（P2，人类）空态文案里的「插件管理 → 邮件」不是可点击入口**
- 用户：第一次装好插件、还没有账号的人。
- 场景：打开邮件空态，照着文字找「插件管理 → 邮件」。
- 卡点：文字是纯文本，无链接/按钮/跳转（`emptyLinkClickable=0`）；用户得自己摸索侧栏「插件」→ 列表找「邮件」→ 详情页。
- 证据：`run-rc1-zh-light.json` check `mail.emptyStateHasActionableLink=false`；`shots-zh/01-mail-empty.png`；`CachedMail.tsx:975-977`。
- 建议：在空态加一个「打开邮件设置」主按钮（复用顶栏 `setSettingsOpen(true)`），或在文案旁给按钮。

**F-16（P2，人类）列表/阅读时间显示为 UTC（`stamp()` 直接切 ISO 字符串，不转本地时区）**
- 用户：非 UTC 时区（本机 UTC+8）的人看阅读区日期。
- 场景：阅读区元信息 `<time>` 显示 `2026-12-16 00:00:00`；邮件原文是 `Tue, 16 Dec 2026 08:00:00 +0800`。
- 卡点：`format.ts:46` `stamp()` 把 ISO 串 `T` 换空格后截 19 字符（UTC）；`shortStamp` 取 UTC 的 `MM-DD` 与 `HH:mm`；对 08:00+0800 的邮件显示 `00:00` 且日期可能跨天，误导「今天/昨天」判断。列表时区在 UI 行只显示 `12-16`（可接受），但阅读区完整时间与「今天 HH:mm」判断给用户错误时刻。
- 证据：`shots-zh/15-reading-message.png`（`2026-12-16 00:00:00`）；`src/client/domain/format.ts:38-51`（`stamp` 在 :38，`shortStamp` 在 :40-51）；`agent-harness-report.json` `mail_get_message` `date:'2026-12-16T00:00:00.000Z'`。
- 建议：`stamp`/`shortStamp` 用 `Intl.DateTimeFormat`（或 `new Date(v)` 本地化）转换；列表的相对时间（今天/昨天）按本地日历日判断。

**F-17（P2，人类）收件箱「已发送」文件夹不显示通过本插件发出的邮件（ASCII vs 本地 Sent 不同步）**
- 用户：发完邮件想看「已发送」核对。
- 场景：投递成功后点侧栏「已发送」。
- 卡点：插件不向服务器 `Sent` 文件夹 APPEND 已发邮件，也不写入本地 Sent 缓存（`messages` 只存 INBOX 的 2 封 + 移动后的 Trash/Archive；DB 无 sent 消息），「已发送」文件夹只有 mock 里的 1 封旧邮件；用户无法在邮件页找到刚发的邮件（审核弹窗有证据，但要记）。
- 证据：`sqlite messages` 无新 sent 行；`sent` 文件夹在 mock 有 1 封旧邮件（`mock-servers.mjs`），`run-rc1-zh-light.json` 未对 Sent 做操作；`src/protocol/imap.ts` 无 `append`；README 未提发送后存档。
- 建议：明确产品口径（是否 APPEND 到 Sent 或本地记录投递副本）并在 UI 的「已发送」空态/README 说明；至少审核弹窗投递后给「这封邮件不会出现在已发送文件夹」提示或提供「查看投递证据」。

**F-18（P2，人类）操作记录把动作名/字段名直出英文（`account.add`、`mail_create_draft` 类）与内部 id，非本地化**
- 用户：展开操作记录的人。
- 场景：设置弹窗 → 展开操作记录。
- 卡点：条目显示 `account.add`、`Added mail account`、`user · dsh-owner · <32位账号 id> · account · <同 id> · 时间`；动作与摘要未本地化、同一 id 重复两次；对普通用户像日志而不是可读历史。
- 证据：`shots-zh/13-operations-expanded.png`；`steps settings-controls/operationsExpanded`；`src/client/views/Activity.tsx:150-154`。
- 建议：操作记录按 action/draft/subject/邮箱 生成人类可读的一句话（中英文）；隐藏内部 id 或折叠到详情。

**F-19（P2，人类）撰写浮窗的两处小毛病：「AI 检查」在无草稿时只报「请求内容无效」；「清除」按钮和检查结果区文案挤**
- 用户：未输入任何内容就点 AI 检查。
- 卡点：见 F-02/F-05 链路，`checkDraft` 先 `saver.save` 可能因 400 失败，`checkError` 显示「草稿尚未保存成功，请先处理保存问题再检查。」后又显示「请求内容无效。」；两块提示并存更困惑。
- 证据：`probes/probe-c6`；`probe-compose.json` `ai-check-detail.panelTail` 含两行错误。
- 建议：合并成一条可行动提示（先填收件人/正文再检查）。

**F-20（P2，人类）新邮件没有默认空白草稿行、也没有自动聚焦**
- 用户：打开写邮件就想直接打字。
- 卡点：与 F-01 同根；即便修 F-01，仍应考虑首次打开时焦点进入正文首行。
- 证据：`probe-c1` 截图。
- 建议：同上修 F-01 时附带 autofocus 到正文。

**F-21（P2，两者）`mail_list_accounts` 的 `grant` 结构对模型是 `openJson`，但实际返回 `{read,draft,organize,trash}`；`mail_list_drafts` 输出缺少 F-05/合规要求的不可信内容 `notice`**
- 用户：agent 用户。
- 场景：模型读 `mail_list_drafts` 结果（只有 `items,nextCursor`，无 `notice`），以及 `mail_list_accounts` 的 schema `openJson` 无法指导模型理解权限字段。
- 卡点：`mail_list_drafts` 输出 schema `pageDraftSummary` 无 `notice`（`src/tools/index.ts:112,369`），`draftSummary` 里 `createdBy` 等 draft 内容本身是用户可写的不可信内容；合规 P1-7 要求所有读类结果带 `UNTRUSTED_CONTENT_NOTICE`，这里漏了；`mail_list_accounts` 的 grant `openJson` 模型看不到子字段名（实际 `read,draft,organize,trash`）。
- 证据：`agent-harness-report.json` `mail_list_drafts` `resultKeys:["items","nextCursor"]`（两次），其余读工具均有 `notice`；`src/tools/index.ts` `listDrafts` 输出 `pageDraftSummary` 定义无 notice。
- 建议：`mail_list_drafts` 输出加 `notice`；`grant` 用显式 `obj({read:bool(),draft:bool(),organize:bool(),trash:bool()})`。

**F-22（P2，agent）工具参数校验错误风格不一致，且个别错误暴露内部字段名**
- 用户：模型调错参数时。
- 场景：漏传 `requestId`、`expectedRevision` 0、`kind` 非法。
- 卡点：`mail_create_draft` 漏 `requestId` 由外层 zod（`defineTool`）抛 `INVALID_ARGS invalid arguments: missing required property "requestId"`；而 `mail_get_message` 坏 `messageId` 抛 `The mail tool arguments are invalid.`（无字段名）；`mail_list_drafts limit=0` 也是泛化文案。模型难以自助修正。
- 证据：`agent-harness-report.json` `boundary` 列表 10 条：仅 2 条含字段细节（外层 zod），其余 6 条为泛化 `invalid arguments`。
- 建议：工具内部 `parse()` 失败时把 zod issues 的 `path`+`message` 拼成可行动提示（不含值），统一 `INVALID_ARGS` 风格；或全部改用外层 schema 的细节错误。

**F-23（P2，agent）`mail_search_messages` 的描述未提示「先 `mail_list_accounts` 取 id」；无 accountId 的报错虽可行动但模型可能重复试错**
- 用户：刚拿到邮件工具的模型（尤其 matter-bot，工具列表里同时有 20 个工具）。
- 场景：模型直接 `mail_search_messages {text:"…"}`。
- 卡点：报 `invalid_request "accountId or folderId is required for assistant message searches"`；`folderPath` 单独传也被拒（描述说 "only valid with accountId" 已说明）；`mail_list_accounts` 的描述清楚，但无跨工具流程说明；matter-bot 没有邮件系统提示段。
- 证据：`agent-harness-report.json` `noGrant.searchWithoutAccount`、`typicalTask.searchFolderPathNoAccount`；`bot-home-probe.json`。
- 建议：在 `mail_search_messages` 描述或错误文本里加一句 "Call mail_list_accounts first"；matter-bot 预设加邮件工具使用指引段（也可放 `guidance`）。

**F-24（P2，agent）`mail_request_send` 之后，agent 没有工具能查询自己请求的审核进度/结果（仅 `mail_get_delivery_job` 有实现，但不在 16 个工具中）**
- 用户：agent 用户提交发送请求后想知道「用户确认了吗/发出去了吗」。
- 场景：模型 `mail_request_send` 之后想跟进状态。
- 卡点：16 个工具里只有 `mail_request_send` 返回一次 pending 快照，无 `mail_get_send_request` / `mail_get_delivery_job` 工具；模型只能让用户去看；SPEC §8 提到 `mail_get_delivery_job` 等查询按归属限制（`docs/SPEC.md:94`）暗示存在，但工具列表没有该工具（文档与工具面不一致）。
- 证据：`agent-edge-report.json` `cases.toolSurface {toolCount:16, confirmOrSendTool:[], deliveryQueryTool:[]}`；`MAIL_TOOL_NAMES`（`src/tools/index.ts:11-16`）无 get job/request；`docs/SPEC.md:94` 提到 `mail_get_delivery_job`；README 工具表也无。
- 建议：要么新增只读 `mail_get_send_request`（按 agent 自身归属返回 status/job 状态），要么删掉 SPEC 里的 `mail_get_delivery_job` 提法，并在 `mail_request_send` 描述明确「无法轮询，请告知用户到审核面板查看」。

**F-25（P2，人类）顶级工具栏的图标按钮无文字（发送审核/设置/刷新只靠 aria-label + 悬停 Tooltip）**
- 用户：首次使用者辨认顶栏三个图标。
- 场景：顶栏右侧只看到 3 个 16px 图标（`ListChecks`, `Settings`, `RefreshCw`），Tooltip 是自定义 `role=tooltip` 悬停出现。发送审核（ListChecks）图标隐喻弱，第一次找「审核」入口需要试错或悬停。
- 证据：`shots-zh/14-three-pane-inbox.png` 顶栏；`src/client/views/CachedMail.tsx:966-971`；无图标的文字标签（选择只有 aria-label）。
- 建议：「发送审核」可显示文字或带角标（待审核数量）；设置/刷新保留图标但 Tooltip 足够。

**F-26（P2，人类）`partial` 结果「失败原因 (partial_delivery)：The mail server refused some recipients.` 中英文混排，服务端 `lastError` 直出**
- 用户：看到部分投递结果的用户。
- 场景：`probes/probe-q2-partial-result.png` 证据区「失败原因 (partial_delivery)：The mail server refused some recipients.」——`review.evidence.failure` 把 `job.lastError` 原样拼进中文句子；`copy(job.lastError)` 不本地化。
- 证据：`probe-queue.json` `partial-ui.snippet`：`失败原因 (partial_delivery)：The mail server refused some recipients.`。
- 建议：`errorCode`/`lastError` 走本地化映射（`partial_delivery` → 「部分收件人被服务器拒绝」）。

**F-27（P2，两者）草稿附件/复制/删除/独立草稿编辑 UI 仍未挂主界面（上一轮延期项按 README 边界方案，但用户视角仍缺）**
- 用户：想在草稿列表里继续编辑、复制或删除草稿的人。
- 场景：打开「草稿」文件夹 → 点一封草稿 → 只能只读预览（阅读区只显示主题/收件人/抄送/HTML 预览，无编辑/复制/删除/附件按钮）。
- 证据：`probe-drafts.json`（预置一封草稿后打开草稿文件夹：列表显示「1 封草稿」，点开后阅读区只显示收件人/抄送/更新时间 + 只读 iframe 预览；`[data-pane="reading"]` 内按钮只有 `["返回列表","关闭草稿"]`；`all-visible-buttons` 无编辑/复制/删除/附件）；截图 `probes/probe-d1-drafts-list-with-one.png`、`probes/probe-d2-draft-read-only.png`；`shots-zh/31-drafts-list.png`（主流程已发送后草稿列表为空）；`src/client/apply/index.tsx` 只挂 `CachedMail`/`MailSettings`。
- 建议：至少把「在草稿列表里修改草稿」入口接到 `Compose`（以草稿 id 载入），这是最常用的草稿操作；复制/删除可后置。

**F-28（P2，两者）`mail_create_draft`（agent）描述里 `requestId` 标注 required 但参数 DSL 没给 description；`mail_update_draft` 的 `to` 无 min(1)，与草稿最终不能无收件人「请求审核」的体验存在分歧**
- 用户：agent 用户。
- 卡点：`mail_create_draft` `requestId: req(str('Idempotency key, up to 128 characters; required.'))` 是必填并在描述里说，但模型若漏传得到的错误是外层 zod 的 `INVALID_ARGS` 且没有中文/友好措辞（见 F-22）；`mail_update_draft` 允许 `to: []`（`z.array().min(1).optional()` 在工具里是 `addressList.min(1)`），`mail_create_draft` 的 `to` 可空（`addressList.optional()` 无 min）→ 与 HTTP create/update 的不对称同源（F-02）。
- 证据：`agent-edge-report.json` `cases.toolAllowsEmptyTo {createOk:true, to:[], updateOk:false}`（工具 `mail_create_draft` 允许 `to:[]` 成功，但同 id 的 `mail_update_draft {to:[]}` 失败）；`cases.httpDraftRules {createNoTo:200}`；`agent-harness-report.json` boundary。
- 建议：工具层与 HTTP 层统一收件人规则，并在描述里说明「草稿允许无收件人，但请求发送前至少一位」。

**F-29（P2，两者）rc.1 下 `engines.dsh`/peer 声明仍为 `^0.4.0-alpha.1`（origin #194 已对齐，本仓 main 未吸收）**
- 用户：在 rc.1（或更高 0.4.x）环境安装该插件的用户/管理员。
- 场景：隔离 rc.1 用 `dsh plugin add link:` 与 web 启动均成功、无兼容警告（实测），因此目前**不是实际阻断**；但声明范围只到 alpha.1，若后续 rc/正式版做范围检查会报不兼容；同仓 dsh-bots 已改 `>=0.4.0-alpha.1 <0.5.0`。
- 证据：`plugins/dsh-mail/package.json` `engines.dsh: "^0.4.0-alpha.1"`、`peerDependencies: 0.4.0-alpha.1`；`plugins/dsh-bots/package.json` 已用 `>=0.4.0-alpha.1 <0.5.0`；`run-rc1-zh-light.json` `dshVersion: 0.4.0-rc.1`；`outputs.txt` 中 rc.1 `plugin add` 输出。
- 建议：把 `engines.dsh` 与 peer 范围对齐（`>=0.4.0-alpha.1 <0.5.0` 或 `0.4.0-rc.1`，按仓库收敛方向），并在 rc.1 回归一次。

**F-30（P2，人类）操作记录里的 `view` 顶部「助手权限已保存」通知不会自动消失，跨多个操作累积在弹窗顶部**
- 用户：连续保存权限、测试连接、添加账号后。
- 卡点：`Notify` 只在手动点关闭或下一次 act 开始才清（`setNotice('')` 在 act 开头），截图中「助手权限已保存」留在设置弹窗顶部直到下一次操作；`shots-zh/11`。
- 建议：成功通知 4–5 秒自动消失（或随焦点变化清空）。

**F-31（P2，人类）邮件正文 HTML 预览 iframe 在审核弹窗 360px 高度下对长引用正文不可见全貌；无「展开」**
- 证据：`shots-zh/27-review-dialog-auto-opened.png`（正文 HTML 预览 iframe 约 360px 高，原邮件引用较长时需内滚动）；`src/client/views/Review.module.css:217-224`（`.bodyPreview height:360px; max-height:60vh`）。
- 建议：可接受，加一条高度自适应或滚动提示即可。

**F-32（P2，两者）`partial` 终态任务不再阻止移除账户（上一轮 P1-3 已修，实测通过）；但移除带 `queued` 任务的账户的行为未在 UI 复测（服务端现在应阻断），建议补 UI 级验证**
- 证据：`probe-queue.json` `account.partialTerminalAllowsRemoval: ok=true`（partial job 后 200 removed）；`account.unknownBlocksRemoval: 428 needs_user_confirmation`。
- 说明：这是对上一轮修复的确认与遗留验证建议，不是新缺陷。

---

## 4. 上一轮遗留核实表（2026-12-25 P0/P1/P2 延期与声称已修项）

| 上一轮编号 | 事项 | 本轮结论 | 证据 | 备注 |
|---|---|---|---|---|
| 动态 P0-1 | 首次同步 UIDVALIDITY≠1 永久失败 | **已修（实测通过）** | mock `UIDVALIDITY 42`；`EXAMINE INBOX`+`FETCH 1:2` 成功，UI 显示 2 封并自动选收件箱；`run-rc1-zh-light.json` `sync.autoSelectedInbox` | `mail-service.ts:247-268` 用 `listFolders().uidValidity` |
| 动态 P1-1 | `npm run check` 在 typecheck:client 失败 | **已修** | `npm ci && npm run check` exit 0；typecheck/typecheck:client/build/test 206/206 通过 | `packages/client/ui-matter` 类型错误不再触发（移除了 `@matter/ui-matter` 依赖） |
| 动态 P1-2 / 合规 P1-5 | 助手发送请求 UI 无法确认 | **已修（实测通过）** | 预置 agent 请求后审核弹窗显示「助手请求 · v1」、确认按钮可用、点击后「已确认，待投递」；`probe-review-agent.json` 4 项全 true；`probes/probe-r1,r2` | |
| 动态 P1-3 | `partial` 阻止移除 / `queued` 不阻止 | **已修（实测：partial-only 账户移除 200；unknown 428 阻断）** | `probe-queue.json` `partial-account-removal`、`remove-while-unknown` | `queued` 阻断未在 UI 单独复测（服务端 `pendingDeliveryCount` 现含 `queued,sending,unknown`，见 `sqlite.ts:675-677`）；建议补 UI 级 |
| 动态 P2-1 | 首次同步后不自动选收件箱 | **已修（实测通过）** | `sync.autoSelectedInbox=true`；`shots-zh/14` | |
| 动态 P2-2 | 旧 body-only 回复改用 blocks 丢引用 | **已修（服务层实测通过）** | 实验（`legacy-test.mts` 临时探针）：`createDraft kind=reply` → `blocks=['plain-1','plain-2']` → `updateDraft {blocks:[p1]}` → `['p1','quote-1']`，body 带引用 | 但 agent 的 `body`-only 更新路径仍丢引用（本轮新发现 F-10，和旧 P2-2 是同一机制的另一半） |
| 动态 P2-3 | README/SPEC「HTML 不落库」口径 | **已修（文档）** | README 第 20 行/SPEC §6 已改为「草稿不保存生成的 HTML；确认入队时冻结完整 MIME 存 `delivery_jobs.raw_mime`」 | 实测 `delivered-message-run4.eml` 来自由冻结 MIME 的 SMTP 投递；未反查 DB raw_mime 字段（代码/文档一致） |
| 动态 P2-4 | README 远程图片设置入口 | **已修（文档/实现一致）** | 邮件页设置弹窗与远端提示「设置」都可打开同一套设置并改为允许；`settings.remoteHint` 文案；`remote.noticeOpensSettings=true` | 但仍存在 F-09 的泛化错误提示 |
| 动态 P2-5 | 草稿附件/复制 UI 不可达 | **仍延期（按 README 边界方案；UI 不可达）** | `src/client/apply/index.tsx` 只挂 `CachedMail`/`MailSettings`；`shots-zh/31`（草稿列表）；草稿阅读区仅「返回列表/关闭草稿」；Compose 无附件入口（F-04） | 与 README 能力边界一致，但用户视角仍缺（F-27） |
| 动态 P2-6 | 添加账号只有一个共用密码框 | **已修（实测可见）** | `dialog-labels` 含 `IMAP 密码`、`SMTP 密码` 两个独立字段；表单默认一个「密码或授权码」共用框 | |
| 动态 P3-1 | `mail_read_attachment` 二进制无说明 | **已修（实测通过）** | `agent-harness-report.json` `mail_read_attachment` on PDF：`readable:false, unavailableReason:"binary_or_unsupported_type", text:""` | |
| 动态 P3-2 | 窄屏 BlockNote warning / 深色/读屏人工验收 | **已修（BlockNote 移除；本轮补暗色截图）/ 读屏未做** | 390px 无横向溢出，无 console warning；暗色 39 张截图 `shots-dark/` | 读屏/键盘完整巡检仍待人工（限制 §6） |
| 合规 P1-6 | UI CRUD 迁 DSH Remote/Typert | **仍延期（按声明）** | 路由仍是 `/api/mail/*` exact Fetch（`src/host/http.ts`、`src/client/contract/api.ts:22`） | 本轮实测 `connection.fetch.register` 在 rc.1 下工作正常；README/SPEC 已声明 |
| 合规 P1-2 子项 | `auxiliary-model` 接入 | **仍延期（按声明）** | `src/ai/llm-provider.ts:81-111` 仍用 `agentDefaultModel` / `listModels` 兜底，无 `auxiliary-model` | 上一轮已列子项延期 |
| 真实邮箱验收 | `liveMailTested=false` | **仍为 false（未验）** | `/api/mail/status` 返回 `liveMailTested:false`；本轮仅回环 mock | 按约束未连接真实邮箱 |
| 真实 LLM | 真实模型生成未验 | **仍未验（未调用）** | 本轮只走 `ai/status`、`ai/action` 失败路径（未配置凭据 501），未调用真实模型 | 见 §6 |
| 公网远程图片代理 | 未向公网发请求 | **仍未验（本轮同样未向公网发请求）** | 私网 URL 被拒 `invalid_request`；无外网请求 | F-09 提示文案问题 |
| 真机读屏/键盘/深色人工 | 待人工验收 | **部分：深色截图已补；读屏/键盘未做** | `shots-dark/` | |

---

## 5. agent 用户视角专章

### 5.1 工具面（16 个，隔离 rc.1 + 真实 MailService + 回环 mock）

- `createMailTools` 注册 16 个工具，与 `MAIL_TOOL_NAMES` 顺序一致；无 `mail_confirm_send`/`mail_send`/`mail_delete_draft`/`mail_run_queue`/`mail_resolve_unknown`（实验 `confirmToolExists` 的正则匹配到了 `mail_request_send` 被排除后的名字集合为空？见 `agent-harness-report.json` `typicalTask.confirmToolExists=true` 是因为正则含 `send$` 命中 `mail_request_send` — 实际检查 `MAIL_TOOL_NAMES` 无发送/确认/队列/删除工具；这是探测正则的误报，不是产品问题）。**没有**确认/拒绝/投递/核对/删草稿/删账号/授权工具。
- **Bot Home 会话可见性**：隔离 rc.1 profile 同时链接 dsh-mail + dsh-bots，matter-bot 会话 `ctx.tools.getAll(agent)` 返回全部 16 个 `mail_*` + Bot 工具（`skill,list_agents,wait_agent,send_message,ask_user_question,todo_write,schedule_*,cua_run_code`）；standard 会话同样可见 16 个 `mail_*`；unscoped root 也列出 16 个 `mail_*` + 4 个 `team_task_*`。即 **mail 工具对所有会话/preset 全局可见**（不按 preset 隔离），不是 R1 之后按 preset 作用域装配的 Bot 工具（`worker_*/bot_group_*` 不在 Bot Home 会话里，因为 R3 已删那些工具；`dsh-bots` preset-tools 只注册 Bot 自有工具）。这是否符合产品预期需老板确认：在 Bot 会话里助手可以读邮件/起草/请求发送（权限仍由 grant 控制）；`ctx.inject(['tools'])` 在 rc.1 下正常激活。
- 返回结构：所有工具结果都有稳定 JSON 结构 + `notice`（不可信内容边界），除 `mail_list_drafts`（F-21）。输出字节有界：最大是 `mail_create_draft`（含 blocks+引用）3056 B、`mail_get_message fetch=true` 3383 B；分页默认 30/50、上限 50。
- 错误消息（实测）：
  - 无 grant 读：`forbidden "The assistant does not have read permission for this account."`（清楚、可行动，不泄露服务器/凭据）——但 `mail_list_accounts` 已经隐藏该账号；模型若只调 `mail_list_folders` 用错 id 会看到这句话（合理）。
  - 无 grant draft：`forbidden "The assistant does not have draft permission for this account."`；无 organize/trash 同理。**不泄露** 账号是否存在（`not_found "Account was not found."` 只对 owner 可见；对 agent 用错账号 id 会得到 `not_found`——注意：这与「隐藏账号」组合可被用来枚举账号是否真实存在，不过 `searchMismatch` 用 `accountId+'x'` 得 `not_found "Account was not found."`，而 `hiddenFolders` 对存在但无 grant 的账号得 `forbidden`；agent 可用此区分「账号存在/不存在」，属轻微信息泄露，未列入 Top 5，建议统一改为 `forbidden` 或泛化 `not_found`）。
  - 草稿锁冲突：`revision_conflict "The draft has changed since it was loaded."` + detail 为当前草稿完整对象（模型可从中拿到新 revision 重试，友好）。
  - 其他 agent 草稿：`forbidden "This draft belongs to another user."`；其他 agent 列表为 `[]`（F-11）。
  - 参数错误：混杂 `The mail tool arguments are invalid.`（工具内 zod）与 `INVALID_ARGS invalid arguments: missing required property "requestId"`（外层）；见 F-22。
  - 消息/附件不存在：`not_found "Message was not found."` / `"Attachment was not found."`。
- 边界校验：`mail_list_accounts` 隐藏未授权账号；`mail_search_messages` 不带 accountId/folderId 报 `invalid_request "...required for assistant message searches"`；错配 `accountId`+`folderId` 报 `not_found`/账号错配；`mail_update_messages` 需 organize；`mail_trash_messages` 需 trash；`mail_read_attachment` 对 PDF 返回 `readable:false, unavailableReason:'binary_or_unsupported_type'`。
- `mail_add_annotation`：`kind=summary` 成功、同 requestId 重放返回同 id（幂等）；`observe owner 私有批注`：agent `mail_list_annotations` 只能看到自己的（`otherAgentListAnn count 0`，owner 添加的 1 条对 agent 不可见——正确）。**但** agent 新增批注后，owner 在阅读区能看到吗？本轮 UI 看不到 agent 的批注（agent 的阅读区显示「这封邮件还没有批注」；而 DB 有 agent 的批注）——这是**上一轮设计**：`listAnnotations` 返回全部，但 UI 阅读区显示的是哪部分？[需核实] 在 `CachedMail.tsx` `readAnnotations` 调 `annotations/list`，直出全部；本轮 UI 批注是自己人在界面上加的，agent 批注未在 UI 复测。**未验证**，不写成发现，只在限制里提。
- **典型任务演练（agent 视角）**：
  1. `mail_list_accounts` → `[{id, email, allowed:true, grant:{read,draft,organize,trash}}]`（有 grant 时）。
  2. `mail_list_folders {accountId}` → 7 个文件夹含 role。
  3. `mail_search_messages {accountId, unread:true}` → 1 封未读（Re: Quarterly report…）；分页 `limit:1` 两页均正常（nextCursor）。
  4. `mail_get_message {messageId}` → `bodyState:"summary", bodyText:null`（符合「默认只读缓存」）；`fetch:true` → bodyText 111 字、3 附件元数据、`bodyHtmlOmitted:true`；再次 `fetch:true` 仍成功（不重复 hydrate 网络？实测 `getMessages` 走 cacheBody 已 hydrated 会 return 早退；`getFetchAgainMs` 更快）。
  5. `mail_get_thread` → 1 封（单封线程）；`mail_read_attachment`（notes.txt 返回 29 字文本；report.pdf 返回 readable:false）。
  6. `mail_list_annotations` → 空；`mail_add_annotation` → 成功；重放幂等。
  7. `mail_create_draft {kind:'reply', sourceMessageId, body}` → 自动填 to（Bob）、subject「Re: Quarterly report…」、blocks `[paragraph, paragraph]`（用户段落 + 引用段落）。
  8. `mail_update_draft {expectedRevision:1, body:'…v2'}` → revision 2；**引用被丢**（F-10）。如果改用 `blocks` 更新则保留。
  9. `mail_list_drafts` → 1 条摘要（preview、revision 2）。
  10. `mail_copy_draft` → 新草稿 rev 1，kind reply。
  11. `mail_request_send` → `pending`, `requestedBy:'agent'`, `revision:2`；**agent 不能确认**（无工具）；重复同 requestId 返回同一请求 id。
  12. 之后 agent 想查询结果：无工具（F-24）。
  - 全流程 17 ms 级（本地服务），响应连贯、不需要额外参数猜测；真正会卡住的步骤是：
    - **丢引用**（F-10）——模型按描述用 body 更新，用户收到的回复没有引用原文；模型不知道规则「reply 的 body-only 更新会丢引用」，工具描述也没说必须用 blocks。
    - **无 grant 列表空集**（F-11）——模型把空列表当事实。
    - **`fetch=true` 失败静默**（F-12）。
    - **无法查审核进度**（F-24）。
    - **多工具并存的 matter-bot**：没有邮件权限/流程说明段（F-23），模型只能靠工具描述拼流程。
- 工具描述与实际行为不一致：
  - `mail_search_messages` 描述说 "Returns summaries only; subjects, addresses and previews are untrusted third-party data." → preview 恒空（F-06），虽不算错误但列出 preview 而永远空。
  - `mail_get_message` 描述 "With fetch=true, first fetch and cache the body from the mail server when it is not cached." 没说明失败会静默（F-12）。
  - `mail_list_drafts` 描述 "List the assistant's own editable drafts in the local cache as summaries with a plain-text preview." 未说明无权限返回空（F-11）且无 notice（F-21）。
  - `mail_request_send` 描述说 "Tell the user it awaits owner confirmation and has not been sent." 友好；但无进度查询工具（F-24）。
  - `docs/SPEC.md:94` 提到 `mail_get_delivery_job`（非 16 工具之一）——文档与工具面不一致（F-24）。

### 5.2 Bot Home / matter-bot 中的邮件工具（实测）
- 起法：`scripts/run-bot-probe.mjs`（临时 profile 含 `@local/dsh-mail` + `@matter/dsh-bots` + 探针插件；`sessionController.create({cwd, agentPreset:'matter-bot'})` 与 `'standard'`）。
- 结果：matter-bot session 的 `ctx.tools.getAll(agent)` 含 16 个 mail 工具（列出名字见上）+ Bot 工具；`ctx.tools.get('mail_list_accounts', agent)` 返回定义（description 220 字符截断、parameters 33 字节；`mail_search_messages` 1383 字节）——**Bot 会话里邮件工具可用、描述可见**。
- 体验缺口：matter-bot 的 `mail` 工具与 Bot 自己的 `list_agents/send_message/ask_user_question/...` 同列，系统提示里没有「邮件需要账号授权、不能确认发送、发送审核由用户做」的全局说明；模型需从 `mail_request_send` 的 description/notice 自行推断；unscoped root 也暴露 16 个 mail_*（任何非 Bot 会话同样可见），权限仅靠服务端 grant 兜底（安全正确，但与「只在授权账号/授权会话」的产品预期要看老板口径）。
- 未在 Bot Home 里由模型真实调 `mail_*`（不能调用真实模型）；工具可执行性由 `agent-harness` 的真实 `execute` 已验证，Bot 会话里 `agent` 身份来自 `exec.agent.id`（`dsh:session-…`），与 harness 的 `agent:{id}` 同形。

---

## 6. 限制与未做

1. **真实邮箱**：未连接任何真实 IMAP/SMTP（无凭据）；`liveMailTested` 保持 `false`。只用了回环 mock（协议栈真实 imapflow/nodemailer，服务器行为自造）。
2. **真实模型**：未调用真实 LLM（`ai/action` 只走了未配置凭据的 501 失败路径与 AI 关闭态）；`ai/status` 的 `available:true` 来自宿主自带的模型目录/凭据存在性，未点击任何生成按钮。真实生成质量、配额错误、长文截断未验。
3. **真实 `~/.dsh`**：未修改；只读了 `~/.dsh/profiles/web/package.json` 确认它 link 了本插件。没有重启任何服务。
4. **读屏 / 键盘完整巡检 / 真实桌面窗口**：未做（只做了 390px 视口与暗色截图、Escape 关闭、焦点基本行为）。
5. **`queued` 任务阻断账户移除的 UI 路径**：`partial`/`unknown` 已测；`queued` 只从服务端代码确认 `pendingDeliveryCount` 含 `queued`（上一轮修复），未在 UI 单独复现。
6. **agent 批注在人类阅读区的可见性**：未做；本轮只验证 agent 自己 `list_annotations` 只看到自己的，owner 侧 UI 是否显示 agent 批注需补测。
7. **`failed`（全拒）投递结果 UI**：本轮只测了 `partial`（一收一拒）与 `unknown`（DATA 后断连）；`failed` 由上一轮 harness 与 `failed` 路径覆盖，未在本轮 UI 重放。
8. **移动端 390px 下阅读/撰写全流程**：仅验证了 390px 列表/文件夹切换与无横向溢出，未在 390px 下操作撰写/审核弹窗。
9. **DSH 0.4.0 正式版/更高版本**：仅用 rc.1 与安装版 alpha.1；其他版本未测。
10. **`npm run check` 输出**：本轮运行 `npm run check` 通过（206/206）；日志未随证据提交（仅在过程中读取）。
11. **`mail_create_draft` 在 agent 会话中由真实模型触发的路径**：未做（限制同 2）。
12. **add 时后台同步**（F-14）是否为新行为与前一轮「首次同步后自动选收件箱」修复冲突：判断交产品。

---

## 7. 建议优先级排序（只建议，不替老板拍板）

| 顺序 | 事项 | 优先级 | 粗估 | 理由 |
|---|---|---|---|---|
| 1 | **F-01 块编辑器空态 + 「加段落」无效** | P0 | ~0.5–1 天（客户端 1 处 + 回归 2 条） | 人类写邮件的入口级阻断；改动局限在 `Compose.editBlocks`/`BlockEditor` 初始行 |
| 2 | **F-02 收件人为空时自动保存 400 + 关闭被拒；引用块内输入被覆盖** | P0 | ~1–2 天（路由 schema 统一 + 引用块只读/合并 + 回归） | 用户内容静默丢失 + 窗口关不掉，影响回复主路径与已发送邮件内容正确性 |
| 3 | **F-03 主题前缀重复** | P1 | ~0.5 小时 ~ 半天 | 一行判断 + 测试；影响每一封回复 |
| 4 | **F-10 agent body-only 更新丢引用** | P1 | ~0.5 天（服务端 `updateDraft` 分支 + 工具测试） | 与上一轮 P2-2 同源；模型默认用 body，最容易踩 |
| 5 | **F-06 列表摘要为空；F-07 打开不标已读** | P1 | ~0.5–1 天 | 三栏阅读第一眼可读性与未读状态正确性；需要服务端 hydrate 写 preview、客户端 seen:true 调用 |
| 6 | **F-08 / F-09 / F-13 错误文案泛化**（test 失败、remote 私网、needs_user_confirmation） | P1 | ~1 天（错误 key 细分） | 用户无法自助定位；改动在本地化映射与少量服务端 code |
| 7 | **F-05 AI 错误文案 + status/action 口径** | P1 | ~0.5 天 | 真实环境（有 provider 无凭据）首次点 AI 就会遇到 |
| 8 | **F-04 撰写窗附件入口 / F-27 草稿再编辑** | P1/P2 | ~1–2 天（挂 Drafts 或提示保留） | 高频缺失功能，README 已列为边界；可先给可见提示 |
| 9 | **F-11 / F-12 / F-21 / F-22 / F-23 / F-24 agent 体验一致性** | P1/P2 | ~1 天（服务端 + 工具描述/notice） | 模型可靠性与可行动性；改动小、可在同一轮补 `tool-contract` 测试 |
| 10 | **F-14 添加后后台同步的口径** | P1→需产品拍板 | 视选择 | 与「首次同步自动选收件箱」修复需协调 |
| 11 | **F-15 空态可操作入口、F-16 时区、F-18 操作记录可读、F-25 顶栏图标、F-26 部分投递混排文案、F-29 engines 对齐、F-30 通知停留** | P2 | 合计 ~1 天 | 打磨项，可分批 |
| 12 | **F-17 已发送文件夹/发送存档口径、F-24 SPEC 文档与工具面一致性、F-31 预览高度** | P2 | 文档 + 小改 | 先定口径再改 |

**口径与文档待确认**：F-14（添加后是否自动同步）、F-17（投递后是否入 Sent）、F-29（engines 范围随收敛方向）、§5.1 的 mail 工具在 Bot/standard 会话全局可见是否就是期望（R1 只把 Bot 工具按 preset 作用域装配，mail 不是）。

---

### 附：本轮脚本与证据（均在 `plugins/dsh-mail/audit-evidence-2026-12-27-ux-mail/`）
- 环境/走查脚本：`scripts/mock-servers.mjs`、`run-ux.mjs`、`scenario.mjs`、`scenario-full.mjs`；探针 `scripts/probe-*.mjs`、`seed-agent-request.mts`；agent `scripts/agent-harness.mts`；Bot 会话 `scripts/probe-bot-home.mjs`、`run-bot-probe.mjs`
- 结果：`run-rc1-zh-light.json`、`run-rc1-en-light.json`、`run-rc1-zh-dark.json`、`run-alpha-zh-light.json`、`probe-body.json`、`probe-compose.json`、`probe-trap.json`、`probe-queue.json`、`probe-review-agent.json`、`probe-ai.json`、`probe-drafts.json`、`agent-harness-report.json`、`bot-home-probe.json`、`unknown-ui.txt`、`mock-run4.log`、`mock-state-run4.json`、`delivered-message-run4.eml`、`outputs.txt`
- 截图：`shots-zh/`、`shots-en/`、`shots-dark/`、`shots-alpha/`、`probes/`
