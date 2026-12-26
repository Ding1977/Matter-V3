# `@local/dsh-mail` 动态测试与可用性验收报告（2026-12-25）

- 被测对象：`plugins/dsh-mail`（`@local/dsh-mail` 0.1.0）
- 基线：main `ec1254a`（worktree `/Users/dylan/orca/workspaces/matter-v3/mail-audit-usability`，分支 `Ding1977/mail-audit-usability`）
- 环境：macOS，Node `v24.13.1`，npm `11.8.0`，安装版 DSH `0.4.0-alpha.1`（`DeepSeek Harness.app`）
- 隔离说明：全部实测都在临时 `DSH_HOME`、临时数据目录、临时目录与本机回环 mock 服务器中完成；没有读取或修改用户 `~/.dsh`，没有连接真实邮箱，没有点击任何真实模型生成动作，没有读取或输出真实凭据。临时 `DSH_HOME`、mock 进程、数据目录与截图目录都在结束前清理。本报告只新增报告文件，不修改产品代码/配置/测试。

---

## 1. 执行摘要

**总体结论：后端服务规则与隔离 DSH 里的界面主链路能跑通，但「真实邮箱首次同步」很可能直接失败，且 `npm run check` 当前不能全绿；离真实邮箱可用还有明确阻断项。**

- 用真实 `HostResources` + 真实 `MailService` + HTTP dispatcher + 16 个 `mail_*` 工具，配合本机回环 TLS mock IMAP/SMTP（真实 `imapflow`/自定义 `SmtpTransport` 协议栈，不是只断言 mock 对象），跑通 **41/41** 项端到端检查：添加账号不连接、真实测试连接、同步/读信/附件/`cid:` 内嵌图、块树草稿、发送审核冻结、确认入队、显式投递 `multipart/alternative`、`partial`/`failed`/`unknown`/重试、人工核对、本地设置与保留期清理、16 个工具及权限拒绝、AI 服务与不写库约束。
- 在隔离 DSH Web 里用真实插件 UI 跑通了：空态 → 添加账号（宿主 credentials 实际保存假凭据）→ 「测试真实连接」（真实回环 IMAP/SMTP 成功）→ 自动同步 → 三栏工作台 → 阅读、远程图片阻止、`cid:` 内嵌图、附件文本/图片预览与下载 → 批注 → AI 面板状态 → 设置弹窗改远程图片策略 → AI 关闭态 → 回复撰写浮窗（BlockNote 编辑器）→ 提交审核自动打开审核弹窗 → 确认入队（不连 SMTP）→ 「立即投递排队邮件」→ mock SMTP 真的收到 `multipart/alternative` 并返回已接收证据 → 插件管理详情页 → 390px 窄屏单栏与文件夹切换。
- 但测试同时暴露了 1 个 P0、3 个 P1、若干 P2/文档一致性问题；真实邮箱验收仍是空白（`liveMailTested=false` 准确）。

### 最关键的缺陷/缺口 Top 5

1. **P0：首次同步把尚未保存的 UIDVALIDITY 当作 `'1'`，服务器 UIDVALIDITY ≠ 1 时永久同步失败。** `mail-service.ts:233` 用 `folder.uid_validity ?? '1'`，而 `replaceFolders` 插入文件夹时 `uid_validity: null`（`:274`），`parseFolder` 丢弃了 `listFolders` 返回的 UIDVALIDITY（`:1646`）。实测 mock 服务器 UIDVALIDITY=42 时连续两次 `syncMailbox` 都报 `unavailable`，库中 `INBOX.uid_validity` 始终为 `null`；把 mock 改成 1 才走通后续全流程。
2. **P1：`npm run check` 失败，README 的「完整检查」口径不成立。** `typecheck:client` 在 `packages/client/ui-matter/src/client/editor/ReadonlyHostBlocks.tsx(76,32)` 报 `TS2322: Type 'string | undefined' is not assignable to type 'string'`；该问题来自被 `@matter/ui-matter/editor` 引入的依赖源码（main `c74a26b`），不是本次邮件代码改动。`typecheck`（宿主）、`build`、`test`（184/184）均通过。
3. **P1：助手提交的发送请求无法在 UI 里被用户确认。** 服务层允许 owner 确认 `requestedBy='agent'` 的请求（实测通过），`mail_request_send` 也按 README 只建立 `pending` 请求；但 `Review.tsx:138` 与 `:250` 用 `requestedBy !== 'user'` 把「核对无误，确认入队」按钮禁用且处理函数直接 return，且当前 UI 没有对同一草稿重新发起用户审核的入口（独立草稿编辑视图未挂载）。结果是助手发送请求闭环在界面上断裂；同时拒信 / 审核列表仍显示「助手请求」。
4. **P1：`partial` 投递任务会让账户永久无法移除；反之 `queued` 任务不阻止移除。** `sqlite.ts:670-672` 的 `pendingDeliveryCount` 统计 `('sending','unknown','partial')`，`removeAccount`（`mail-service.ts:200-201`）据此拒绝；`partial` 是终态且没有像 `unknown` 那样的核对入口，实测带一笔 `partial` 任务的账户永远返回 `needs_user_confirmation`。同一 SQL 未计入 `queued`，实测带一笔已确认但尚未投递任务的另一个账户可以成功移除（任务随账户删除、没有二次确认警示）。
5. **P2：README 与实现/规格的几处口径不一致，以及首轮同步后的界面空窗。**
   - README 称「远程图片…只能在插件管理 → 邮件的设置区解除」；实际邮件页设置弹窗、远程图片提示里的「设置」按钮都能打开同一套设置并改为允许（`UI-SPEC.md:184` 反而明确允许，README 第 22 行口径滞后）。
   - README/`SPEC.md:139,179` 称「HTML 不落库」；实际确认入队时冻结的完整 MIME（含 `renderEmailHtml(blocks)` 生成的 HTML 部分）保存在 `delivery_jobs.raw_mime`，用于同一冻结报文重试。
   - 首次同步成功后，列表区显示「选择一个文件夹。」直到手动点「收件箱」；与 `UI-SPEC.md:21`「打开插件看到收件箱」不一致。
   - 旧式只传 `body` 的回复草稿（`blocks_json=[]`）再改为传 `blocks` 更新时，服务端引用块会被丢掉：派生块 id 是 `plain-*`，`preserveQuotedBlocks` 只识别 `quote-*`（实测 `quote preserved after blocks edit=false`）。
   - 草稿附件增删 UI、草稿复制 UI 未挂载到主界面（`Drafts.tsx:168,193` 有实现，但 `apply/index.tsx` 只挂 `CachedMail` 与 `MailSettings`），README 的已知缺口清单未列出这两项；添加账号 UI 只有一个共用密码框（IMAP/SMTP 用户名可分开，密码不能分开，API 支持）。

---

## 2. 执行过的检查与结果

### 2.1 `plugins/dsh-mail` 检查

（在 worktree 的 `plugins/dsh-mail` 下执行；`node_modules` 与 `lib/` 由 `npm ci`/`npm run build` 生成，均被 `.gitignore` 忽略，工作区保持干净。）

| 命令 | 结果 | 证据 |
|---|---|---|
| `npm ci`（两次） | 通过 | 两次都 `added 144 packages`，2.55s / 2.65s；`package-lock.json` 未被改写 |
| `npm run typecheck` | 通过（exit 0） | 无输出 |
| `npm run typecheck:client` | **失败（exit 2）** | `../../packages/client/ui-matter/src/client/editor/ReadonlyHostBlocks.tsx(76,32): error TS2322: Type 'string | undefined' is not assignable to type 'string'.` |
| `npm run build` | 通过 | 0.87s；`lib/index.js` 318,444 B、`lib/client.js` 8,828,146 B；连续构建两次 SHA-256 完全一致：`index.js 9c205452b07c…`、`client.js 15afec8c8cbf…`（可重复） |
| `npm test` | 通过 | `tests 184, pass 184, fail 0, skipped 0`，7.42–7.81s |
| `npm run check` | **失败（exit 2）** | 在第二步 `typecheck:client` 中止；`typecheck`/`build`/`test` 单独均通过 |

README 第 146 行写的构建产物大小为 `315,446 B` / `8,724,703 B`，当前实际为 `318,444 B` / `8,828,146 B`（文档漂移）。

### 2.2 仓库级文档门禁

| 命令 | 结果 |
|---|---|
| `pnpm run verify-md-wrap` | `verify-md-wrap: ok`（1.68s） |
| `pnpm run verify-md-links` | `verify-md-links: ok`（0.83s） |
| `pnpm run verify-doc-budgets` | `verify-doc-budgets: ok`（0.23s） |

（没有运行全仓 `typecheck` 等与插件无关、且 baseline 存在既有问题的套件。）

### 2.3 隔离 DSH 0.4 加载与 Web 运行

- 建临时 `DSH_HOME` 与最小 `profiles/web`（`cordis.yml=[]`、bundle 含 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`），执行
  `plugin --profile web add link:<worktree>/plugins/dsh-mail`，profile `package.json` 增加 `@local/dsh-mail` 与 dependency。
- 启动：`DSH_HOME=<tmp> NODE_EXTRA_CA_CERTS=<tmp mock CA> ELECTRON_RUN_AS_NODE=1 <DSH_APP> --expose-internals <DSH_BIN> --profile web --no-open --port 0`。
  - 宿主启动日志只有 `dsh web: http://127.0.0.1:<port>/?token=…`；无插件 warning/error。
  - 无 Cookie 访问 `/api/mail/status` → `401`；启动 token 换 Cookie → `303`；带 Cookie 请求 `/api/mail/status` → `200`，返回 `{"name":"dsh-mail","version":"0.1.0","ownerOnly":true,"liveMailTested":false,"deliveryIsExplicit":true,"maxRequestBytes":1048576,"maxAttachmentBytes":33554432}`。
  - Remote 校验 `pluginInventory/list`：244 个条目中 `include:mail` (`@local/dsh-mail`) `enabled=true, fiberPhase=active`，meta 含中英标题「邮件 / Mail」、描述与 icon；`enabled but not active` 为 none。
  - `pluginManager/listBundles`：`@local/dsh-mail` `enabled=true, installed=true, availability=profile, version=0.1.0`，row `mail` → `include:mail`，source 为 worktree `link:` 路径。
  - 页面 `__DSH_BOOT__` 包含 `@local/dsh-mail/client.js&rev=…`；实际请求该客户端组合模块返回 `200`，`8,828,218 B`（与 `lib/client.js` 加上 loader 包装一致）。
  - UI 期间宿主日志另有一行 `[llm-deepseek-api-key] model listing from https://api.deepseek.com/models …`（DSH 宿主自带的 `llm-deepseek` provider 自己的模型目录刷新，并非 dsh-mail 插件日志；详见 §6）。
- 以上隔离 home、临时数据、mock 与截图目录已清理。

---

## 3. 功能完整度矩阵

状态图例：✅ 已实现且实测 / 🟡 部分实现或仅有后端、UI 不可达 / ❌ 未实现 / ⚠️ 实测发现缺陷。
「自动」= 现有 `npm test` 覆盖；「mock」= 本轮真实服务 + 回环 mock 协议/假凭据/假 provider 动态实测；「真实」= 真实邮箱/真实模型。

| 能力 | README 宣称 | 实现状态 | 测试覆盖 | 实测结论 / 备注 |
|---|---|---|---|---|
| 账户与授权：添加多个 IMAP/SMTP 账号、添加不连接 | 可添加多个，添加本身不连接 | ✅ | 自动 + mock（HTTP/UI）+ 隔离 DSH | 添加 1 个（UI）与多个（harness）；添加前后 mock IMAP/SMTP 连接数不变；账户列表/切换代码支持多账号（UI 的账户下拉未实际点）；移除账户级联删除凭据与本地数据 |
| 测试连接（真实访问 IMAP/SMTP） | 会真实访问 | ✅（回环真实协议）/ 真实邮箱未验 | 自动(mock 客户端) + mock(真实 TCP/TLS) + UI | UI 与 harness 均经真实 loopback TLS：`AUTHENTICATE PLAIN` + `LIST/STATUS`、`EHLO` + `AUTH PLAIN` + `QUIT`；错误凭据返回安全错误、无服务器文本/密码泄漏 |
| 助手权限（读/起草/整理/删除，服务端检查） | 每账号授予，服务端每次检查；organize/trash 另开且需 read | ✅ | 自动 + mock + UI | 新账号 4 项权限默认关（UI 勾选框均未选）；`read=false` 时开 organize/trash 被拒；工具在无权限时 `forbidden`（list_folders/create_draft/list_drafts/update_messages/trash_messages），只读不能删；UI 勾选保存仅代码检查/单测，未实际点击 |
| 凭据存储（宿主 credentials，不落配置/DB/日志/浏览器存储） | 只进宿主凭据服务 | ✅ | 自动 + mock + 隔离 DSH | harness 用内存 store；隔离 DSH UI 走真实宿主 `dsh-credentials-local`（文件在临时 `DSH_HOME`，已清理；未走插件自带 `SystemCredentialStore`/`@napi-rs/keyring` 路径）；SQLite 字节不含假密码，accounts/list 响应不回显；`testAccount` 能从存储取回并连接 |
| 草稿：新建/修改/复制 | 新建、修改、复制 | 🟡 后端 + 撰写窗自动保存；独立草稿编辑/复制 UI 未挂载 | 自动 + mock（HTTP/工具）+ UI | blocks 真源、body 派生、`baseRev`/revision 冲突不覆盖、幂等 requestId 均实测；UI 撰写浮窗自动保存草稿并回灌引用块；关闭浮窗后无 UI 再编辑旧草稿，无复制/删除 UI（`Drafts.tsx` 未挂载） |
| 草稿附件增删 | 添加与移除附件 | 🟡 后端 ✅；UI 无入口 | 自动 + mock（HTTP） | `drafts/attachment-add/remove` 严格 revision/base64/大小校验，复制草稿克隆附件字节与新 id，幂等，移除即删 blob 且保留副本（4→3 相对增量校验通过）；附件上限 10/32MB 代码与单测；UI 浮窗无附件入口（`UI-SPEC.md:195` 已列为未做，README 边界清单未列） |
| `blocks` 真源、body 派生、旧 body-only 兼容 | blocks 为准，body 派生，旧调用可用 | ✅（正常路径）/ ⚠️ 旧回复再改 blocks 有缺口 | 自动 + mock | 两段 blocks → `body="Hello\n\nWorld"`；只传 body 仍存并派生 `plain-*` 段落块；同时传以 blocks 为准；**旧式 body-only 回复草稿再传 blocks 更新时引用块丢失（见 P2）** |
| 回复/转发引用块服务端固定 | 固定在末尾，省略/替换以服务端为准 | ✅（块树创建的回复/转发） | 自动 + mock | 回复省略引用、伪造 `quote-fake` 均被恢复/剔除，引用块始终在末尾并重新校验；转发正文附「Original attachments not included: notes.txt, report.pdf, pixel.png」（顺序按存储顺序，不固定） |
| 校验上限（500 块 / 1M JSON / 8 层 / 500K body） | 超出拒绝 | ✅ | 自动 + mock | 501 块、9 层嵌套、>1M JSON（HTTP 层先 413 `payload_too_large`；服务层 `invalid_request`）、派生 body >500K、非法块 shape 全部拒绝且不创建草稿 |
| `drafts/list` 摘要 vs `drafts/get` 完整 | 摘要含 preview，不含 body/blocks；get 含完整 | ✅ | 自动 + mock + 工具 | 摘要 `preview="Hello World"` 且无 `body`/`blocks` 字段；`mail_list_drafts` 同样省略；`drafts/get`/`mail_get_draft` 返回完整块树 |
| 发送审核：撰写提交自动开弹窗、顶栏入口 | 自动打开；顶栏「发送审核」打开 | ✅ | 自动 + mock + UI | 回复浮窗提交审核后自动打开「发送审核」弹窗；顶栏按钮可独立打开已发送请求与证据；拒绝/确认状态与按钮符合预期 |
| 发送审核：冻结快照（发件人/收件人/抄送/密送/主题/HTML/附件/blocks）、正文或 blocks 变化失效 | 冻结 + 修订/摘要匹配 | ✅ | 自动 + mock + UI | 快照含 `blocks`/`body`/附件元信息与 SHA-256；改正文或改 blocks 后旧请求 `superseded`；错误 revision/digest 均被拒；UI 显示收件人/主题/正文沙盒 iframe 预览/附件 |
| 发送审核：确认入队/拒绝/显式投递 | 确认只建任务，不发送；显式投递 | ✅ | 自动 + mock + UI | 确认后立即返回 job `queued`、`attempts=0`，mock SMTP 连接数未变；草稿锁定不可编辑；拒绝后不可确认；显式 `queue/run`/「立即投递排队邮件」才连 SMTP |
| 发送审核：旧无 blocks 快照兼容 | 旧待确认请求沿用旧摘要 | 🟡 仅单测覆盖 | 自动 | 现有单测覆盖；本轮 harness 未构造旧库快照做动态验证 |
| 排队投递：逐收件人结果、`accepted/partial/failed` 语义 | 逐收件人记录，partial/failed 不等同成功 | ✅ | 自动 + mock（回环 SMTP）+ UI | `accepted` 全部接收；`partial` 为一拒一收，证据 `alice accepted / reject rejected`，不重试；全拒 `failed errorCode=rejected`（不发送 DATA）；重试仅 `network/auth`（认证失败 attempt1→显式重跑 attempt2 成功） |
| 排队投递：`multipart/alternative`（text=`snapshot.body`，HTML=`renderEmailHtml(blocks)`），HTML 不落库 | 组成与渲染要求；HTML 不落库 | ✅ 渲染/投递实测；⚠️ 文档口径 | 自动 + mock + UI | 解析实际 mock SMTP 原始报文：`multipart/alternative`、text 含正文与引用、HTML 与 `renderEmailHtml(frozen blocks)` 逐字一致（1,289 B）、含 table/600px、Bcc 不出现在 header、SMTP 侧 raw 长度 2,250 B；**「HTML 不落库」与实际 `delivery_jobs.raw_mime` 落库矛盾（见 P2）** |
| 结果不明 `unknown`：只能人工记录送达/未送达、不重发 | 人工核对，不重发 | ✅ | 自动 + mock | DATA 后断连 → `unknown`、`recipientResults=[]`（不伪造逐人证据）；再次 `queue/run` 不重试；agent 不能核对；owner 记 `sent` 后 `outcomeSource=owner`、逐人仍 `uncertain`；再记录被 `revision_conflict` 拒绝 |
| 只读邮件：按文件夹按需同步、缓存/骨架屏、背景同步 | 按需同步，本地缓存优先 | ✅/⚠️ 首次同步后不自动选中文件夹 | 自动 + mock（真实 IMAP）+ UI | 首次 `accounts/sync` 后 folders=6、stored=2；切文件夹再次触发同步（每次 EXAMINE/FETCH）；先读本地列表再后台同步代码路径已确认；骨架屏仅代码/样式确认，mock 太快未观察到持续态；**首次同步后列表区停在「选择一个文件夹。」需要手动点收件箱（见 P2）** |
| 宿主净化 HTML / 纯文本正文、脚本不执行 | 净化显示，不执行脚本 | ✅ | 自动 + mock + UI | 阅读区正文为净化 HTML：`<img data-blocked-src=… data-dsh-mail-blocked="image">` 无 `src`，原远程 URL 不在 `src=`；脚本/标签白名单由 sanitize 单测覆盖 |
| 图片/文本附件预览、已缓存附件下载 | 文本/图片可预览，已缓存可下载 | ✅ | 自动 + mock + UI | notes.txt 文本预览「Attached notes: budget is 42.」；pixel.png 图片预览 data URL；report.pdf 无内嵌预览（readable=0），下载得到 19 B、文件头 `%PDF-`；附件面板 3 项 |
| `cid:` 内嵌图片本地解析 | 从本地缓存解析 | ✅ | 自动 + mock + UI | `messages/inline-images` 返回 `inline-1` PNG（69 B，PNG 魔数校验）；UI 阅读区 `<img data-dsh-mail-inline="true" src="data:image/png;base64,…">`；远程图仍阻止 |
| 远程图片始终阻止；只能在插件管理设置中允许本机内存代理 | 默认阻止；设置区允许代理 | ✅ 实现 / ⚠️ README 口径 | 自动 + mock + UI | 默认 `messages/remote-image` → 403 `forbidden`「blocked by settings」；提示「已阻止 1 个远程图片，不会自动加载外部资源。」；allow 后未引用 URL 仍拒绝（防开放代理）；allow 后引用私网 URL 被拒「Remote image host is not public.」不发起网络，UI 显示「还有 1 个远程图片未能加载。」与顶部错误提示；**邮件页设置弹窗与提示内「设置」按钮也能改策略（与 UI-SPEC 一致、与 README 第 22 行不一致）**；公网图片内存代理真实拉取未验（见 §6） |
| 旗标、标为未读、移入废纸篓、整封批注 | 支持 | ✅ | 自动 + mock + UI | UI：旗标按钮点击后变「取消旗标」；标未读后列表行出现未读标记且清空阅读区；删除后 mock `Trash=1`、列表移出该行；批注新增成功、DB `annotations.status=resolved`（核对后点击「标记为已解决」真实落库），只允许作者改状态（agent 改用户批注被拒） |
| AI 辅助：摘要/翻译/起草回复/提问；回复草稿只能用户确认后在浮窗打开；发送前检查只给问题建议 | 点击时调用 DSH 默认模型；结果只展示 | 🟡 逻辑/UI 状态实测；真实模型生成未验 | 自动 + mock(假 provider) + UI 状态 | 软件逻辑：假 provider 下 5 个动作（summary/translate/draft_reply/ask/review_send）输出与校验正确，调用前后操作记录/草稿数不变，review 不改草稿 revision；prompt 含缓存正文与附件元信息、不含假密码/附件字节 base64/原始 MIME/远程 URL；UI：AI 面板在隔离宿主显示「当前模型：deepseek-official · deepseek-flash」、按钮可用但**未点击**；AI 关闭时面板显示「AI 辅助已在邮件插件设置中关闭。打开设置」，撰写「AI 检查」返回明确错误「AI assistance is disabled in mail settings.」；AI 无模型/无服务路径由 harness 验证（`capability_unavailable`，未调用 prepareCall/stream）；「在草稿中打开」只代码/单测确认，未点真实生成结果 |
| 本地设置：远程图片策略、AI 开关、保留天数、附件上限；操作记录栏默认收起/展开/刷新 | 设置区调整；操作记录单独成栏默认收起 | ✅ | 自动 + mock + UI | 设置读写一致；`aiEnabled=false` 时 AI 路由 403 且 provider 调用数为 0；`retentionDays=0` 立即清理缓存正文与附件（`getCachedMessage` 回到 `summary`、附件 0）；UI 操作记录默认收起，展开后加载 `account.add` 等记录，含刷新/加载后续记录按钮（刷新仅代码/未点）；附件上限/KB 校验与 32MB 边界代码/单测 |
| 16 个 `mail_*` 助手工具：全部注册、可调用、权限生效、只读不能删/不能确认发送、共用服务 | 16 个、服务端权限、无确认发送/彻底删除工具 | ✅ | 自动 + mock（真实工具 `execute`） | `createMailTools` 返回 16 个且与 `MAIL_TOOL_NAMES` 顺序一致；无 `mail_confirm_send`/`mail_send`/`mail_delete_draft`/`mail_run_queue`/`mail_resolve_unknown` 等；新账号全拒；只读可读+批注但 create/list drafts、update/trash 均 `forbidden`；organize 可标旗标/移动（mock IMAP STORE/MOVE 成功），trash 可进废纸篓且只读后拒绝；agent 仅见/改自己草稿、仅见自己批注；`mail_request_send` 只产生 `pending`，agent `confirmSend` 被拒；agent 写草稿/批注后立刻经 HTTP 服务可见 |
| 能力边界：草稿删除 | 尚未有完整界面 | ❌ 未实现（无 service/HTTP/工具删除草稿） | 代码检索 | 只存在 `deleteDraftAttachment`；无草稿删除 API |
| 能力边界：邮件搜索 | 尚无完整界面 | 🟡 后端已实现；UI 仅本地过滤 | 自动 + mock + 代码/UI | `messages/search` 支持 text/from/to/subject/时间/未读/旗标/附件/游标分页（代码与单测覆盖；本轮动态验证 text、subject、unread 与游标分页）；UI 搜索框只对当前已加载列表（最多 30 条）做前端过滤（`CachedMail.tsx:720-724`），无服务端搜索界面；`UI-SPEC.md:188` 明确为「搜索过滤已加载邮件」 |
| 能力边界：标记与移动 | 尚无完整界面 | 🟡 后端已实现；UI 仅旗标/未读/废纸篓 | 自动 + mock + UI | `messages/update` 支持 `moveToFolderId`（工具实测移入 Archive）；UI 无「移动到…/归档」操作按钮，只有旗标/未读/删除；文件夹列表显示归档等文件夹仅用于查看 |
| 能力边界：线程视图 | 尚无完整界面 | 🟡 后端已实现；UI 无 | 自动 + mock | `messages/thread`/`mail_get_thread` 返回 2 封同线程（limit=1 时 truncated）；`messages/get` 响应含 thread，但 `CachedMail` 只用 `message`，无会话视图 |
| 能力边界：操作变更增量列表 | 尚无完整界面 | 🟡 后端 `changes/list` 已实现；UI 无 | 自动 + mock | `changes/list` 返回 78 条变更、owner-only（agent 被拒）；UI `Activity.tsx` 只调用 `operations/list` |
| 能力边界：独立草稿编辑视图/草稿附件/复制 UI | 源码保留未挂主界面 | 🟡 源码存在、不可达 | 代码检索 | `apply/index.tsx` 只渲染 `CachedMail` 与 `MailSettings`，`CachedMail.tsx` 未导入 `Drafts`；`Drafts.tsx:168,193` 的附件增删与复制入口用户不可达；草稿列表点开只读预览 |
| 能力边界：POP3/OAuth/Exchange 本地部署/统一收件箱/移动端原生 | 不支持 | ❌（按设计） | 代码检索 | 代码中无对应实现；README 已声明 |
| `liveMailTested=false` | 真实邮箱未验收，状态标 false | ✅ 准确 | 代码/状态/文档检索 + 本轮 | `/api/mail/status` 返回 `liveMailTested:false`；仓库只有 `scripts/e2e-real.mjs`/`check-163-permission.mjs` 需要环境变量 `T_USER/T_PASS`，无验收记录与凭据；现有 IMAP 单测是 fake client（非真实 TCP），SMTP 单测是回环 mock；本轮同样只做了回环 mock，没有真实邮箱 |

---

## 4. 可用性 / 端到端实测记录

### 4.1 后端/服务闭环（真实服务 + 回环 mock 协议）

- 方式：临时目录中写 TypeScript harness（不进仓库），直接导入插件源码：`createHostResources`（真实 `MailService`/`Store`/`Blobs`）+ `dispatchMail`（与宿主路由同一 HTTP dispatcher）+ `createMailTools`（真实 16 工具 `execute`），注入：`MemoryCredentialStore`（假凭据）、真实 `ImapFlowAdapter`（仅将 TLS CA 指向仓库测试用回环证书，主机 `localhost`）、真实 `SmtpTransport({ca})`、假 AI provider（记录 prompt，返回固定结构化结果）。本机起最小 TLS mock IMAP（支持 AUTHENTICATE PLAIN、LIST/STATUS/EXAMINE、FETCH ENVELOPE/BODYSTRUCTURE/BODY[]、UID STORE/MOVE、6 文件夹）与 mock SMTP（EHLO/AUTH PLAIN/MAIL/RCPT/DATA/QUIT，可配置 RCPT 拒绝、认证拒绝、DATA 后断连）。
- 命令结果：**`E2E SUMMARY: 41/41 passed, 0 failed`**（完整日志输出 41 条 PASS + 3 条 OBS 观察项；因测试脚本放在临时目录，已清理）。
- 实测通过的关键闭环与证据摘录：
  - 账户：`accounts/add` 后 mock 连接数不变；`accounts/test` 后 `IMAP connections 0→1; SMTP 0→1`，IMAP 命令 `AUTHENTICATE PLAIN | CAPABILITY | NAMESPACE | LIST "" "*" | LOGOUT`；错凭据 → `unavailable "The mail server rejected the account credentials."` 且无泄漏。
  - 同步与读取：`syncMailbox → folders=6, stored=2`；IMAP 真实执行 EXAMINE/FETCH 头部，`messages/get` 触发 `FETCH BODY.PEEK[]` 后得到 HTML/纯文本/3 附件；`inline-images` 返回 69 B PNG；远程图片默认 403，allow 下未引用 URL→`invalid_request`，引用私网 URL→`invalid_request: Remote image host is not public.`。
  - 草稿：blocks 派生、legacy 兼容、校验上限、乐观锁、幂等、复制含附件、附件增删与 blob 清理（`blobs 5→4`）、回复/转发引用固定均通过；输出 `OBS legacy body-only reply: blocks=2, quote-* blocks=0, quote preserved after blocks edit=false`。
  - 发送与投递：审核冻结摘要 `7251879e290d…`；修改草稿/块后旧审核 `superseded`；确认只建 queued 任务且不连 SMTP；显式 `queue/run` 后 mock SMTP 实收 1 封（`text=185b html=1289b`，`multipart/alternative`，Bcc header 不存在，HTML 等于 `renderEmailHtml(blocks)`）；`partial`（accepted+rejected）、`failed(rejected)` 全拒不发正文、认证失败重试成功、`unknown` 人工核对且不伪造证据/不重发；全部通过。
  - 设置与记录：`operations total=78, actions=22; changes=78`；`aiEnabled=false` 下 AI 路由 403 且 provider 调用 0；`retentionDays=0` 清理缓存正文/附件成功。
  - 工具：16 个全部可调用，权限拒绝/放行矩阵通过；`mail_read_attachment` 对不可读 PDF 返回 `text="", truncated=false`（`OBS`，见 P3）。
  - AI：假 provider 下 5 个动作全部通过，`prompts=5`，操作记录/草稿数不变，prompt 未包含假密码、附件 base64、`Content-Type: multipart`、远程 URL 或 blocked HTML；无 LLM 服务/无 provider 时 `capability_unavailable` 且 `prepareCall=0`。
  - 账户移除：`OBS remove account with queued job: {"ok":true,…}`；`OBS remove account with terminal partial job: {"ok":false,"code":"needs_user_confirmation",…}`。

**UIDVALIDITY 缺陷单独复现**（mock 服务器 INBOX `uid_validity=42`）：

```text
attempt 1: sync FAILED code=unavailable message="The mail server could not complete this operation."
attempt 2: sync FAILED code=unavailable message="The mail server could not complete this operation."
DB folder INBOX row: {"path":"INBOX","uid_validity":null}
IMAP commands tail: ["6 EXAMINE INBOX","6 EXAMINE INBOX"]
folders cached: 6
```

即服务器返回的 UIDVALIDITY=42 与本地 `folder.uid_validity ?? '1'` 传出的 `'1'` 不匹配，`ImapFlowAdapter.readSyncPage` 在 `EXAMINE` 后校验失败，`syncMailbox` 抛 `unavailable`，且失败路径不保存 UIDVALIDITY；后续重试永远以 `'1'` 再失败。其余 41 项测试把 mock UIDVALIDITY 设为 `1` 才走通。

### 4.2 隔离 DSH Web 界面实测

- 环境：`NODE_EXTRA_CA_CERTS=<临时 mock CA>` 让真实插件对回环 mock 的 TLS 证书通过校验（此环境变量只在本隔离进程设，未写任何配置）；mock 凭据为假值（`imap-user` / `sender` 用户名 + 共享假密码），账号邮箱 `owner@example.test`，host `localhost`，端口来自临时 mock。
- 工具：Playwright（`playwright-core` + 系统 Chrome headless）驱动隔离 DSH Web，真实点击与填写；全程记录 console/pageerror/失败 HTTP；临时 `shots/` 目录共 41 个文件（40 张 PNG 截图 + `downloaded-report.pdf`，**均已随临时目录清理**），关键截图包括：
  `01-mail-empty.png`、`02-add-account-form-filled.png`、`03-account-added.png`、`04-test-connection-success.png`、`05-grant-defaults.png`、`06-operations-expanded.png`、`08-three-pane-list.png`、`09-reading-message.png`、`10-attachment-text-preview.png`、`11-attachment-image-preview.png`、`12-annotations.png`、`14-ai-panel.png`、`15-settings-remote-allow-saved.png`、`16-remote-allow-failed.png`、`17-ai-panel-disabled.png`、`18-compose-reply.png`、`19-compose-ai-check-disabled.png`、`20-review-dialog-auto-opened.png`、`21-review-confirmed-queued.png`、`22-review-delivered-evidence.png`、`24-plugin-mail-detail.png`、`25-mobile-390-mail.png`、`x-after-trash.png`、`x-topbar-review-sent.png`、`x-mobile-folders.png`。
- 实际跑通（`UI-PASS`）：
  1. **空态与入口**：侧栏「邮件」进入，空态文案「还没有邮箱账户，到「插件管理 → 邮件」设置区添加。」，「写邮件」禁用，写邮件/顶栏按钮位置正确；无 console/page 报错。
  2. **添加账号（不连接）**：设置弹窗 → 添加邮箱账户 → 展开高级设置填 IMAP/SMTP 主机、端口、分开的用户名与共用假密码 → 保存；提示「已添加 owner@example.test。登录凭据保存在宿主凭据提供方；添加不会连接真实邮箱。」；账号卡片显示 Owner Tester、`localhost:ports · 加密`；密码框清空；4 项助手权限默认全未勾选；本地设置默认值显示「宿主当前最多保留正文 2000000 字符」；操作记录默认收起，展开显示 `account.add`。
  3. **测试真实连接**：点击后先出现确认框「将使用真实凭据连接此账户的 IMAP 与 SMTP 服务器。继续吗？」→ 确认 → 提示「真实连接检查：IMAP 成功；SMTP 成功。」；mock 计数 `imapConnections=3, smtpConnections=1`。
  4. **首次同步观察**：关闭设置弹窗后账户自动同步（mock inbox 2 封，IMAP 执行 `LIST/STATUS/EXAMINE INBOX/FETCH 1:2/LOGOUT`），但列表区此时显示「选择一个文件夹。」（`UI-FAIL first sync auto-select folder` 记录，见 P2）；文件夹栏「收件箱」显示未读计数 `1`，手动点击后出现「收件箱 2 封邮件」两行。
  5. **三栏布局**：1440×900 视口下三栏几何 `folders x=280 w=232, list x=512 w=360, reading x=872 w=568`，总宽 1160；两封邮件按时间倒序，未读行有粗体/未读点。
  6. **阅读与净化/图片策略**：打开「Re: Quarterly report and invoice」：HTML 正文显示；远程图片 `<img data-blocked-src="https://127.0.0.1:9/logo.png" data-dsh-mail-blocked="image">` 无 `src`；`cid:inline-1` 被解析为 `data:image/png;base64,…` 且带 `data-dsh-mail-inline="true"`；提示条显示「已阻止 1 个远程图片，不会自动加载外部资源。」带「设置」；附件区 3 项。
  7. **附件预览/下载**：notes.txt「预览」显示文本「Attached notes: budget is 42.」；pixel.png「图片」显示 data URL 预览；report.pdf「下载」触发浏览器下载 `report.pdf`（19 B，`%PDF-` 头）；PDF 不显示内嵌预览按钮。
  8. **批注**：输入「季度报告已核对」添加后出现在列表中；点击「标记为已解决」后数据库 `annotations.status='resolved'`（UI 的即时截图/文本抓取时机早于刷新，已用数据库复核，非功能失败）。
  9. **AI 面板与设置**：AI 面板显示「当前模型：deepseek-official · deepseek-flash」，摘要/翻译/翻译目标语言/语气/起草回复/提问按钮可用（**没有点击任何生成按钮**）；设置弹窗把远程图片改为「允许通过本机代理显示」并保存 → 关闭后阅读区转为「还有 1 个远程图片未能加载。」且远程 `<img>` 仍无 `src`、顶部错误提示（私网拒绝、无外网连接）；随后改回「始终阻止」，取消勾选「启用邮件 AI 辅助」保存；重开 AI 面板显示「AI 辅助已在邮件插件设置中关闭。打开设置」。
  10. **回复撰写与 AI 检查**：阅读区「回复」打开浮窗，收件人预填 `Bob <bob@example.net>`、主题「回复：Re: Quarterly report and invoice」、BlockNote 编辑器 `contenteditable` 存在；AI 关闭态点「AI 检查」先保存草稿并把服务端引用块回灌编辑器（编辑器文本出现 `On 2026-12-17, Bob <bob@example.net> wrote: > Hello Dylan…`），随后「发送前检查」区域显示明确错误「AI assistance is disabled in mail settings.」。
  11. **提交审核与投递**：点「提交审核」后自动打开「发送审核」弹窗；请求列表显示 `回复：Re: Quarterly report and invoice / Bob <bob@example.net> / 待审核 / 你的请求 · v1`；确认按钮可用；点击「核对无误，确认入队（尚未发送）」→ 提示「已确认并建立投递任务；此时尚未发送。只有明确点击「立即投递排队邮件」才会连接 SMTP。」，mock SMTP 消息数 `0→0`；点「立即投递排队邮件」→ 确认框「真实连接并投递」→ 投递后「投递证据」显示 `SMTP 已接收（DATA 2xx）`，mock SMTP `0→1`，报文 `from=owner@example.test, rcpt=[bob@example.net], bytes=2250, hasMultipartAlt=true`。
  12. **插件管理 → 邮件详情页**：侧栏「插件」→ 插件列表含「邮件 v0.1.0」→ 进入详情页，页面主体出现插件配置 `MailSettings`（文本含「账户和授权」「本地缓存设置」），说明 `plugins.bundle.config` 槽位真实渲染。
  13. **窄屏 390px**：邮件页宽度 `390`、无横向溢出（`scrollW=390=innerW`），仅 `list` 面板可见，`邮箱文件夹` 按钮可见；点击后仅 `folders` 面板可见（单栏切换正常）。BlockNote 在窄屏输出一条 console warning：宿主页面 viewport meta 缺少 `interactive-widget=resizes-content`（非阻断）。
- 补充一轮 UI 交互（同一隔离实例）：
  - 旗标按钮点击后变为「取消旗标」；标为未读后列表对应行出现未读标记且阅读区收起；删除后 mock 状态 `imapTrash=1, imapInbox=1`、列表移出被删邮件（脚本对 `.first()` 行匹配与状态文件快照时机有两次误报，已以最终 mock 状态和界面变化复核为成功，不是产品失败）。
  - 顶栏「发送审核」按钮可独立打开审核弹窗，显示已发送请求及 `SMTP 已接收（DATA 2xx）` 证据。
- 全程页面未捕获异常（pageerror）为 0；console warnings/errors 共 5 条，其中 4 条来自**故意触发的失败路径**（远程图片 400、AI 关闭时 AI action 403 的 HTTP/资源加载错误），1 条是上述 BlockNote 窄屏 viewport meta warning。宿主日志只有 `dsh web:` 与宿主 LLM 模型目录刷新行。

---

## 5. 缺陷清单

### P0

**P0-1 首次同步在服务器 UIDVALIDITY ≠ 1 时永久失败（真实邮箱高风险）**
- 证据：
  - `src/service/mail-service.ts:233`：`const page = await ops.readSyncPage(account, secrets, target, folder.uid_validity ?? '1', 1)`；
  - `src/service/mail-service.ts:274`：新文件夹 `uid_validity: null`；`:261` 调用 `parseFolder`，`:1646` 的 `parseFolder` 返回值不含 `uidValidity`（`listFolders` 明明返回 `uidValidity`，`imap.ts:203`）；
  - 复现输出（§4.1）：UIDVALIDITY=42 时两次同步均 `unavailable`，DB `INBOX.uid_validity` 保持 `null`，IMAP 只收到 `EXAMINE INBOX`。
- 影响：真实邮箱 UIDVALIDITY 通常不是 1（常见为时间戳等），首次同步（以及首次选中任何文件夹）会一直失败；README 的「真实邮箱尚未验收」与此吻合。
- 建议：`replaceFolders` 持久化 `listFolders` 返回的 `uidValidity`（或首次 `syncMailbox` 在 `listFolders` 后直接用返回的 `uidValidity` 作为 `expectedValidity`，写到 folder 行），并加「UIDVALIDITY=非 1 的服务器首次同步」回归测试（现有单测只分别测了 `listFolders`/`readSyncPage` 的假客户端，没有串起 `syncMailbox` 首次路径）。

### P1

**P1-1 `npm run check` 在 `typecheck:client` 失败，README 所描述的验证入口不可用**
- 证据：`npm run check` exit 2；`typecheck:client` 报 `packages/client/ui-matter/src/client/editor/ReadonlyHostBlocks.tsx(76,32): error TS2322`（main `c74a26b` 的 `headingProps` 返回 `tag: string`，动态 JSX 标签类型不满足）；`npm run typecheck`、`npm run build`、`npm test` 单独通过。
- 影响：插件 README「开发验证」的实现无法一键通过；CI/交接会将其当作回归；同时 README 构建产物大小已漂移（315,446/8,724,703 vs 实际 318,444/8,828,146）。
- 建议：在 `ui-matter` 修复动态 heading 类型（如 `const Tag = tag as keyof JSX.IntrinsicElements` 或显式 union `'h1'|…|'h6'`），并更新 README 产物字节数；在 `dsh-mail` 提交前跑真 `npm run check`。

**P1-2 助手发送请求在 UI 中无法由用户确认（闭环断裂）**
- 证据：`src/client/views/Review.tsx:138` `if (… || value.requestedBy !== 'user') return`；`:250` 确认按钮 `disabled={!!busy || !snap || selected.requestedBy !== 'user'}`；README 第 33/67 行「助手可以…提交待确认的发送请求；不能确认或发送，确认只由本人完成」；`docs/SPEC.md:119,158,174-175` 也写明由助手提待确认单、用户确认。
- 动态佐证：harness D9 中 agent `requestSend` 产生 `requestedBy='agent'` 的 `pending` 请求，agent `confirmSend` 被服务拒绝（正确），owner 在服务层/HTTP 层可确认并得到 job；也就是 UI 这一层把 owner 的合法确认也挡住了。UI 目前没有「用这份草稿由我发起审核」的入口（独立草稿编辑视图未挂载；Drafts 只读预览；新建 Compose 不会复用已有草稿对象）。
- 影响：用户在界面上看到「助手请求」请求，却无法确认入队（只能拒绝或查看原草稿），导致 `mail_request_send` 的实际价值失效；与 README/规格承诺不一致。
- 建议：Review 对 `requestedBy='agent'` 的请求允许 owner 确认（保留清晰的「助手请求」标识并在确认前校验 revision/digest/当前草稿 snapshot 一致），或提供一个明确的「由我重新审核此草稿」动作生成 `requestedBy='user'` 请求；补一条 UI 级测试。

**P1-3 `pendingDeliveryCount` 口径错误：`partial` 永久阻止移除账户，`queued` 反而不阻止**
- 证据：`src/storage/sqlite.ts:670-672` `SELECT count(*) … WHERE account_id = ? AND status IN ('sending','unknown','partial')`；`src/service/mail-service.ts:200-201` 据此抛 `needs_user_confirmation`。动态观察：`partial` 终态任务无 reconciliation 路径，账户移除永远被拒（`OBS remove account with terminal partial job: {"ok":false,"code":"needs_user_confirmation",…}`）；带已确认未投递 `queued` 任务的账户移除成功（`OBS remove account with queued job: {"ok":true,…}`），本地队列任务被一并删除且无提示。
- 影响：有部分送达历史后无法正常移除账户（只能改库）；反之用户在确认入队后误删账户会静默丢失待投递任务。
- 建议：把 `partial` 从阻断集合移除（它是终态、有证据）；把 `queued`（以及必要时 `sending`）纳入移除前阻断或要求先显式取消/处理；给 `partial/unknown` 之外的终态提供清晰状态文案；补对应存储/服务测试。

### P2

**P2-1 首次同步成功后列表区仍停在「选择一个文件夹。」**
- 证据：`CachedMail.tsx:274-286` 首次 folders 为空时 `first` 不存在 → `runSync(next)`（无 folderPath）→ 同步后只 `setFolders(nextFolders)`，只有 `folderRef.current` 有值才 `reloadFolderQuietly`；UI 实测首轮同步后列表区文本为「选择一个文件夹。」直到点击「收件箱」（`07-after-first-sync.png`）。与 `UI-SPEC.md:21`「打开插件看到收件箱」及自动同步预期有落差。
- 建议：无选中文件夹且同步返回 folders 后默认选中 `inbox`（或第一个可用文件夹）并加载其本地缓存；同步后再触发该文件夹同步。

**P2-2 旧式 body-only 回复草稿在改用 `blocks` 更新时丢失服务端引用**
- 证据：`mail-service.ts:836-848`（body-only 草稿 `blocks_json='[]'`，更新只传 `blocks` 时 `resolveDraftBlocks` 从正文派生 `plain-*` 块）；`block-guards.ts:21-27` 只保护 `id` 以 `quote-` 开头的块；实测 `OBS legacy body-only reply: blocks=2, quote-* blocks=0, quote preserved after blocks edit=false`。
- 建议：回复/转发草稿的引用块识别不应只依赖 `quote-` 前缀（可按尾部块内容/保存元数据识别，或初始化时把旧 body 的尾部引用转成 `quote-*` 块）；补测「body-only 创建回复 → 用 blocks 更新」保留引用；另注意 `mail_create_draft` 同时传 `body`/`blocks` 时引用块被追加到 blocks，行为一致。

**P2-3 README/SPEC 的「HTML 不落库」与实际持久化不一致**
- 证据：`README.md:20`、`docs/SPEC.md:139,179`；`src/service/mail-service.ts:1131-1137` 在 `confirmSend` 时把 `raw: raw`（`DraftMimeComposer.compose` 生成，包含 `renderEmailHtml(blocks)` 的 `text/html` 部分）写入 `delivery_jobs.raw_mime`（用于同一冻结报文重试）；另外收件正文的净化 HTML 也存在本地 `body_html`。
- 建议：明确文档口径，例如「草稿不保存 HTML；确认入队时冻结的待发 MIME（含生成的 HTML 部分）会保存到 `delivery_jobs.raw_mime` 以支持同报文重试；收件 HTML 仅保存净化结果」。若确实要求 HTML 不落库，则需要改投递重试设计，不建议只改文档掩盖。

**P2-4 README 对「远程图片只能插件管理设置区解除」的口径与实现/UI-SPEC 冲突**
- 证据：`README.md:22`；`UI-SPEC.md:184` 明确邮件顶栏设置图标、远程图片提示和 AI 面板都打开同一套设置内容并可调整；实现 `CachedMail.tsx:831-842,974-991` 与实测一致（提示条「设置」→ 弹窗改 allow → 阅读区立即按新策略请求/失败）。
- 建议：更新 README（推荐，与 UI-SPEC 和实际交互一致），或若产品坚持「只能在插件管理」，则移除邮件页策略编辑能力并更新 UI-SPEC；另注意「正文内不能解除」仍成立（只打开统一设置，不在正文内直接加载）。

**P2-5 草稿附件/复制 UI 不可达，README 已知边界清单未列全**
- 证据：`src/client/apply/index.tsx` 只挂 `CachedMail` 与 `MailSettings`；`src/client/views/Drafts.tsx:168,193` 有附件删除/添加调用但无挂载；Compose 无附件按钮；README 第 37 行只列草稿删除、搜索、标记与移动、线程视图、操作增量；`UI-SPEC.md:195` 自己列了「附件撰写：浮窗内无附件入口」。
- 建议：挂载独立草稿编辑视图（或至少在 README 能力边界补齐草稿附件/复制/再编辑 UI 缺口），并同步 UI-SPEC 已完成清单。

**P2-6 添加账号表单只有一个共用密码框，IMAP/SMTP 密码不同的账号无法通过 UI 添加**
- 证据：`Accounts.tsx:210-212` 一个 `密码或授权码` 输入同时写 `imapPassword` 与 `smtpPassword`；高级设置只有 IMAP/SMTP 用户名（`:223-224`），无独立密码字段；HTTP `accounts/add`/`update` 支持分开的 `imapPassword`、`smtpPassword`（本轮 harness 用不同假凭据添加即通过）。
- 建议：高级设置中拆分「IMAP 密码」与「SMTP 密码」（默认同步填写，可改），保持非高级路径的简易体验。

### P3

**P3-1 `mail_read_attachment` 对不可读二进制附件返回空文本且不做非文本说明**
- 证据：`src/tools/index.ts:197-210`；`src/service/mail-service.ts:487` `if (att.readable === 0) return { bytes: Buffer.alloc(0), truncated: false }`；实测输出 `OBS mail_read_attachment on binary unreadable PDF returns text="" truncated=false`（`contentType: application/pdf` 仍能提示有类型，但没有 `readable=false`/原因字段）。
- 建议：输出增加 `readable`/`reason` 或 `textUnavailable` 字段，避免模型把二进制附件误当成空文本附件。

**P3-2 窄屏 BlockNote console warning 与若干文档/UI-SPEC 未落地小项**
- 证据：390px 视口下 BlockNote 警告宿主页面 viewport meta 缺 `interactive-widget=resizes-content`（由宿主页面提供，非插件控制）；`UI-SPEC.md:140` 提到的「自上次保存的修改摘要」在 `Review.tsx` 未展示；界面深色主题只按代码/样式令牌确认，未做实际暗色截图验收。
- 建议：需要移动端键盘体验时在宿主模板补 viewport meta；评审是否补修改摘要或更新 UI-SPEC。

---

## 6. 未能验证项及原因

1. **真实邮箱（163/QQ/Gmail 等）的 IMAP 登录、收信、附件、SMTP 投递、服务端拒绝与断线恢复**：按要求未使用真实凭据/未连接真实邮箱；本轮只做了本机 TLS 回环 mock（协议栈真实，但非真实服务商行为）。`liveMailTested=false` 保持准确。`scripts/e2e-real.mjs` / `check-163-permission.mjs` 需要真实 `T_USER/T_PASS`，未运行。
2. **真实 DSH 默认模型的 AI 生成**：为了避免真实/付费模型调用，未点击 AI 面板任何生成按钮；仅验证了假 provider 逻辑、AI 关闭态、无模型/无服务的错误路径。需要说明：隔离 DSH 宿主自带的 `llm-deepseek` provider 在运行期间做过模型目录刷新（宿主日志出现 `[llm-deepseek-api-key] model listing from https://api.deepseek.com/models …`，一次曾失败回退 bundled catalog、另一次显示 `loaded 2 model(s)`），并据此让 `ai/status` 报出 `deepseek-official · deepseek-flash`。这是宿主 LLM 服务行为，不是 dsh-mail 发起生成调用，也不是插件日志；真实模型输出质量、密钥缺失时的界面错误未在 UI 实测（由 harness 的无服务/无 provider 分支覆盖）。
3. **公网远程图片「允许本机代理」真实拉取**：为安全未向公网地址发请求；仅验证默认阻止、未引用 URL 拒绝、引用私网 URL 被 `Remote image host is not public.` 拒绝（无网络请求）。公网图片的完整代理路径由现有 `remote-image.test.ts` 单测覆盖。
4. **旧无 blocks 待确认快照兼容**：只有单测，未在动态 harness 中构造旧数据库快照。
5. **UI 的缓慢骨架屏、深色主题、读屏/键盘完整巡检、修改摘要**：mock 本地响应太快未观察到持续骨架屏；没有暗色切换入口的实测截图；未做读屏/axe 审计；`UI-SPEC.md:140` 的修改摘要未实现。390px 单栏切换与焦点基本行为已实测。
6. **多账号切换 UI、账号修改/清理缓存 UI、权限勾选保存 UI、操作记录刷新/加载后续页 UI、审核「拒绝」按钮 UI**：对应服务/HTTP 路径已实测或代码/单测覆盖，但未在隔离 UI 中逐一点击。
7. **真实系统 Keychain**：隔离宿主 `dsh-credentials-local` 是临时 `DSH_HOME` 下的本地文件 provider，已随临时目录清理；插件的 `SystemCredentialStore`（`@napi-rs/keyring`）路径没有被本轮触发，也未检查或修改用户钥匙串。
8. **所有 16 个工具的 UI/模型集成路径**：工具自身 16 个执行/权限已在 harness 实测；真实 DSH 会话中由模型自动选择调用工具（需模型生成）未验证，仅验证了 `tools.register` 的装配代码与 DSH 加载（插件 active）以及工具定义一致性。

---

## 7. 结论与建议

`@local/dsh-mail` 的**服务层规则完整度和隔离 DSH 集成度明显高于「未验收」阶段的一般水平**：在 UIDVALIDITY=1 的回环条件下，从真实 UI 到真实协议 mock 再到投递证据的主链路完整可复现；权限、乐观锁、冻结审核、`unknown` 人工核对、AI 隔离约束都做得扎实。当前不建议直接宣称「真实邮箱可用」或「check 全绿」，建议按以下顺序处理：

1. **先修 P0-1（UIDVALIDITY）**：这是唯一会让真实邮箱「第一次同步就失败且无法自愈」的阻断；修完后用真实/多值 UIDVALIDITY 回环用例回归，再安排真实邮箱验收（可先选一个测试邮箱走 `liveMailTested` 升级流程）。
2. **修 P1-1（`npm run check` 的 ui-matter 类型错误）**：让验证入口可信，同时更新 README 产物大小。
3. **修 P1-2（助手请求 UI 确认）**：这是 README 明示能力与产品的实际使用闭环，改动小但影响大；确认为 owner 确认加清晰标识与同样严格的 revision/digest/snapshot 校验。
4. **修 P1-3（pendingDeliveryCount 口径）**：`partial` 放行移除、`queued` 明确阻断/取消流程，避免账户无法移除或静默丢发送任务。
5. **修 P2 一致性与体验**：首次同步自动选中收件箱、旧 body-only 回复引用保留、README/SPEC 的 HTML 落库与远程图片设置口径、草稿附件/复制 UI 缺口、账号双密码表单；随后补 `mail_read_attachment` 非文本说明与 UI 完整性测试。
6. **真实环境验收清单**：在修完 P0/P1 后，用测试邮箱实际验证 IMAP 登录/收信/附件/发送以及 `UIDVALIDITY` 变化重索引；用真实 DSH 默认模型用一个明确可计费的测试请求验证 AI 面板（当前隔离环境只能证明「状态可见、关闭态报错、逻辑与隐私约束」）；补一次深色主题与窄屏/读屏的 UI 巡检。
