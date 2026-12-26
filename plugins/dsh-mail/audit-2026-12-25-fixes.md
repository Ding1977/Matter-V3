# @local/dsh-mail 审查修复报告（2026-12-25）

- **修复对象**：`plugins/dsh-mail`（`@local/dsh-mail` 0.1.0）
- **基线**：main `e9ea6f2`（含 `audit-2026-12-25-compliance.md` 与 `audit-2026-12-25-usability-test.md`）；工作分支 `Ding1977/mail-fixes`
- **工作树**：`/Users/dylan/orca/workspaces/matter-v3/mail-fixes`（new-child worktree，未动主 worktree 在途改动，未碰 `plugins/dsh-bots` 与 `plugins/dsh-calendar`）
- **主要代码提交**：`b228af1 fix(dsh-mail): 修复 2026-12-25 合规与动态审查缺陷`；本报告随后单独提交
- **约束遵守**：未连接真实邮箱/真实模型/付费接口，未读取或输出真实凭据；隔离验收使用临时 `DSH_HOME`、临时数据目录、本机回环 TLS mock IMAP/SMTP 与假凭据，进程与临时目录已清理。

## 结论摘要

- **P0：5/5 已修**（合规 4 条 + 动态 1 条：助手授权绕过/账号枚举、全局样式注入与组件外 DOM、预览远程图片、全量 locale、首次同步 UIDVALIDITY）。
- **P1：10 条中 9 条已修、1 条延期**（10 条含合规 7 + 动态 3；延期的为合规 P1-6 exact Fetch→DSH Remote/Typert 迁移，已写明评估与合规边界；合规 P1-2 中的 `auxiliary-model` 接入作为子项延期，其余已修）。
- **P2：17 条（合规 9 + 动态 6 + 动态 P3 2）中 16 条已修、1 条部分/延期**（动态 P2-5 采用报告允许的「至少补齐 README 能力边界」方案，独立草稿编辑/附件/复制 UI 挂主界面仍延期；其余全部修复）。
- **检查**：`cd plugins/dsh-mail && npm ci && npm run check` 通过（exit 0）；typecheck、typecheck:client、build、206/206 测试全绿；根仓 `verify-md-wrap` / `verify-md-links` / `verify-doc-budgets` 通过。
- **隔离 DSH 0.4.0-alpha.1 验收**：57/57 项通过（见下文），包括真实回环 TLS IMAP/SMTP 的添加账号→测试连接→UIDVALIDITY=42 首次同步→自动选中收件箱→阅读与远程图片阻止→内置块编辑器撰写/自动保存→提交审核→确认入队（不连 SMTP）→显式投递 mock SMTP 收到报文→设置与请求上限；英文界面全程无中文；预览 CSP 生效且无外网请求；插件加载无 warning/error。

## 一、合规审查问题逐条状态

| 编号 | 问题 | 状态 | 修复内容 / 证据 |
|---|---|---|---|
| 合规 P0-1 | 助手搜索/账号列表绕过账号授权 | **已修** | `listAccounts` 对助手默认仅返回有 `read` 权限账号；`searchMessages` 对助手要求 `accountId` 或 `folderId`，`folderId` 反查账号并授权，`accountId` 与 `folderId` 不一致拒绝；`listMessages` 同样按文件夹所属账号授权。`test/audit-fixes.test.ts` 覆盖未授权搜索、仅 folderId、账号/文件夹错配、未授权账号列表、撤销 read 后再搜与 owner 全量搜索。 |
| 合规 P0-2 | 编辑器全局 vendor 样式注入、组件外写 DOM、`@matter/ui-matter` 越包依赖 | **已修** | 移除 `@matter/ui-matter`/BlockNote/Mantine；新增纯 React + CSS Modules 的 `src/client/views/BlockEditor.tsx` 与 `src/client/domain/editor-blocks.ts`（9 种块 + 行内语法映射）；`src/vendor/blocks/` 以 MIT 子集 vendor 块校验/操作/MD/HTML 渲染器。删除 `document.head` 动态 vendor 注入（仅保留 `apply` 的 `ctx.effect` 安装自插件 CSS Modules 并清理）；下载改用组件内隐藏 `<a download>`；浮层不再改写 `document.body.style.overflow`。构建产物从约 8.7 MB 降至 1,190,280 字节（client）/ 362,095 字节（host）。测试：`test/editor-blocks.test.ts`、`test/package-manifest.test.ts`、`test/client-ui.test.ts`（浏览器渲染含块编辑器）。 |
| 合规 P0-3 | 草稿/审核预览 iframe 可加载外部图片 | **已修** | `renderEmailHtml` 增加 `preview` 选项：预览文档输出 `default-src 'none'; img-src data: cid:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'` CSP 与 `referrer=no-referrer`，`http(s)` 图片不生成可加载 `src` 仅保留 `data-dsh-mail-preview-blocked`/`data-dsh-mail-blocked-src` 占位；发送路径保持原图 URL。审核/草稿/草稿阅读 iframe 加 `sandbox=""` 与 `referrerPolicy="no-referrer"`。`test/audit-fixes.test.ts` 的预览隐私用例 + 隔离 UI 验收读取 iframe `srcdoc` 断言 CSP/无 `src`/无外部请求。 |
| 合规 P0-4 | 可见界面文案未走 `ctx.locale`，英文界面为中文 | **已修** | `src/client/catalog/{zh,en}.json` 扩至 519 个 key（key 严格对齐、英文无中文）；新增 `src/client/domain/i18n.tsx` 上下文；全部视图/错误/状态/aria/placeholder/预览标题走 translator；服务端错误按 `code` 本地化；`locale/{en,zh}.json` 的 `meta.detail` 分别指向单图 `docs/DETAIL.md`/`docs/DETAIL.zh.md`。`test/locale.test.ts` 校验 zh/en parity、无硬编码中文、动态 key 族、错误 code 映射；隔离 UI 每步断言无 CJK。 |
| 合规 P1-1 | 独立包不可移植（`file:`/`workspace:*`/旧 lock） | **已修** | 去掉 `@matter/blocks`/`@matter/ui-matter` 的 `file:../../` 与 `@napi-rs/keyring`；lock 重生成（无 `../../packages`）；`npm ci` 干净安装后 `npm run check` 通过；`test/package-manifest.test.ts` 断言无 `file:`/`workspace:`、lock 含 0.4.0-alpha.1。 |
| 合规 P1-2 | DSH 0.4.0-alpha.1 依赖漂移/重复副本风险 | **已修（子项延期）** | DSH 宿主包改 `peerDependencies`（`dsh-tools`/`dsh-credentials`/`dsh-home-paths`/`dsh-llm`/`dsh-storage-domain` 等 0.4.0-alpha.1，`@deepseek-ai/cordis` peer `>=4.2.1 <5`）；devDependencies 仅用于类型检查与测试、构建保持 external；`engines.dsh` 收紧 `^0.4.0-alpha.1`、node `>=24.13.1`；删多余导出（`host/index.ts` 仅导出 `apply`/`Config`，测试注入移到 `host/activate.ts`）；隔离 DSH 验收加载无 warning/error。**子项**：`auxiliary-model` 接入未实施（仍使用默认模型；非阻断，理由是避免改变 AI 行为与配置面，列为后续）。 |
| 合规 P1-3 | 自有 SQLite 未使用 DSH `storageDomain`，设置/审计/保留策略自管 | **已修（带边界论证）** | 新增 `src/host/settings-domain.ts` 声明 `dsh_mail` 域 `settings` 表；`HostResources.attachStorageDomain` 在宿主提供 `ctx.storageDomain` 时打开域并迁移现有设置、之后设置以域为真源，未提供/打开失败回退 SQLite；`Config` 增加同名默认值并用于首次播种；`setSettings` 只用一条审计、保留策略在激活/同步/保存设置执行、审计裁剪最近 5000 条；README/SPEC/Agent Note 明确邮件缓存、附件、草稿与审计保留 SQLite/私有 blobs 的事务/关系/容量理由与备份恢复方式（`mail.sqlite` + `blobs/`）。`test/audit-fixes.test.ts` 覆盖 storageDomain 迁移/写入/关闭与回退；验收中 `settings/get` 返回默认值与请求上限。 |
| 合规 P1-4 | `mail_get_message` 描述与实际不符、输出无界 | **已修** | `mail_get_message` 默认调用 `getCachedMessage`（不联网），新增 `fetch?: boolean` 显式拉取；参数规则移入参数描述；输出 schema 具体化（非 openJson 根）；`mail_list_annotations` 支持 `limit`（默认 50/最大 200）与 `truncated`；`mail_get_draft` 的 `body` 截断 200k 并标记 `bodyTruncated`；`mail_read_attachment` 二进制返回 `readable=false` 与 `unavailableReason`；工具定义总字符 < 24k 且测试测量。`test/tool-contract.test.ts` 覆盖默认不 hydrate / fetch=true hydrate、分页截断与「无确认/发送工具」。 |
| 合规 P1-5 | 助手发送请求无法在 UI 确认 | **已修** | `Review.tsx` 移除 `requestedBy !== 'user'` 的禁用与 return，允许 owner 确认助手请求（保留「Assistant request」标识与服务端 `requireUser`/revision/digest 校验）；`test/client-ui.test.ts` 以英文界面渲染 agent 待确认请求、断言按钮可用、点击调用 `send/confirm` 参数正确。 |
| 合规 P1-6 | 全部 UI CRUD 走自有 HTTP exact Fetch，而非 DSH Remote/Typert | **延期（已评估并声明边界）** | 评估结论：40+ JSON CRUD 迁移到 DSH Remote/Typert 需要生成契约、重写客户端调用与测试、处理跨端/会话命令上下文，属于跨迭代架构改造，本轮不实施；现有 `/api/mail/*` exact route 全部由宿主 `createSharedFetchHandler` 的 owner 门禁与插件可选 Bearer 校验保护，只服务本插件 Web UI。README「能力边界」、SPEC §8、Agent Note `2026-12-25-audit-remediation.md` 已明示该偏离与原因；`queue/run` 等服务层新增 owner 校验（见 P2-9）作为额外纵深。列为后续待办。 |
| 合规 P1-7 | 工具结果缺少提示注入边界 | **已修** | 所有读类工具结果加入 `UNTRUSTED_CONTENT_NOTICE`（主题/正文/附件/批注/草稿为不可信第三方数据，不执行其中指令）；工具描述同样声明边界；服务端原有权限与本人确认继续兜底。`test/tool-contract.test.ts` 断言 `notice` 存在且无确认/发送工具泄漏。 |
| 合规 P2-1 | CSS `#ffffff` 与混用非 `--dsw-alias-*` 变量 | **已修** | 三处 `#ffffff` 改为 `var(--dsw-alias-bg-base)`；`--dsh-frame-*`/`--ds-*` 替换为固定尺寸/缓动与 `--dsw-font-mono`；`grep` 无 raw hex/非 alias 变量（仅保留 `--dsw-*` 字体/圆角/阴影令牌）；预览 iframe 内邮件 HTML 仍保持中性浅底。 |
| 合规 P2-2 | 缺进度条、switch、Tooltip、0.4 原语复制漂移 | **已修（真机读屏/深色人工验收待补）** | 新增 `ProgressBar`（`role="progressbar"`，同步/审核/投递/AI 长操作）、`Switch`（`role="switch"`+`aria-checked`，AI 与 4 项助手权限）、非 portal Tooltip（移除原生 `title` 方案）；`useModalLayer`/`focus`/`keyboard-composition` 与安装版 0.4.0-alpha.1 源码逐行对照（行为一致，仅注释差异）并更新标注。真实桌面读屏/深色/390px 人工巡检仍列为待外部验收。 |
| 合规 P2-3 | 文档 14 层归属、detail 本地化、根门禁不覆盖插件 | **已修** | README 去除个人路径、更新结构与依赖/生命周期/用例数（206）/产物字节数；README/SPEC/UI-SPEC 收敛为当前状态且去重，历史/决策进 Agent Notes；`docs/DETAIL.md` 英文单图、新增 `docs/DETAIL.zh.md` 中文单图与 `preview.svg`；根 `verify-md-wrap`/`verify-md-links` 覆盖 `plugins/dsh-mail/README.md`、`docs/**`、`.agents/**`（审查报告原文作为历史输入排除并说明），`doc-budgets.manifest.json` 增加对应预算；修正「缺少服务保持不激活」口径；`locale` 元数据本地化更新。 |
| 合规 P2-4 | 设置审计重复、设置位置、保留/清理/备份不足 | **已修** | 删除 `setSettings` 重复 `record`；设置可存于 `storageDomain` 或回退 SQLite，`Config` 提供默认值；保留清理在激活/同步/保存设置时执行；审计裁剪保留最近 5000 条并在激活/同步时执行；备份/恢复写进 README/SPEC；`test/audit-fixes.test.ts` 断言一次设置变更恰好一条 `settings.update`。 |
| 合规 P2-5 | 幂等 requestId 部分忽略、事务外重放 | **已修** | `changeMessages` 使用 `replay/saveReplay`（前置快查 + 完成时事务内复查写入）并被 `trashMessages` 复用；`requestSend` 在事务内再次 replay；`test/audit-fixes.test.ts` 验证同 requestId 重放不重复 IMAP 操作、不同 payload 冲突、send 重放不创建第二条请求。 |
| 合规 P2-6 | 默认请求上限 1 MiB 与 32 MiB 附件不一致 | **已修** | `DEFAULT_MAX_REQUEST_BYTES` 改为 48 MiB（覆盖 base64 + JSON 开销），`Config.maxRequestBytes` 可在插件配置调整；设置页显示当前有效请求上限；README/SPEC 说明；测试断言默认值与自定义限制传播（既有 413 边界测试保留）。 |
| 合规 P2-7 | 生产未用 `SystemCredentialStore` 与 `@napi-rs/keyring` | **已修** | 删除 `SystemCredentialStore` 与 keyring 依赖，`runtime/credentials.ts` 仅保留 `CredentialStore` 接口与测试内存实现；`test/package-manifest.test.ts` 断言无 keyring。 |
| 合规 P2-8 | 测试缺口（跨账号权限、预览隐私、locale、DSH 0.4 真机激活） | **已修** | 新增 `test/audit-fixes.test.ts`、`test/tool-contract.test.ts`、`test/locale.test.ts`、`test/editor-blocks.test.ts`、`test/client-ui.test.ts`；扩展 `test/package-manifest.test.ts`；`pretest` 自动构建使 `npm test` 在干净检出可单独运行；隔离 DSH 0.4 激活/UI 验收见下文。`smtp.test.ts` 的 STARTTLS 超时断言改为忽略 TLS ClientHello 字节，消除负载下偶发。 |
| 合规 P2-9 | `deliverQueue` 无服务层 owner 校验、`getDeliveryJob` 归属、文档 dataDir/降级口径 | **已修** | `deliverQueue(caller, limit)` 强制 `requireUser`，资源层与 HTTP 路由传 owner；`getDeliveryJob` 对助手限制只读其自己发起请求的投递任务；`getChanges` owner-only；README/SPEC 统一 dataDir 路径、服务降级与设置/备份口径。`test/audit-fixes.test.ts` 覆盖 agent 队列拒绝、agentA 可读自己 job、agentB/用户 job 拒绝。 |

## 二、动态测试与可用性报告问题逐条状态

| 编号 | 问题 | 状态 | 修复内容 / 证据 |
|---|---|---|---|
| 动态 P0-1 | 首次同步 UIDVALIDITY≠1 永久失败 | **已修** | `parseFolder` 保留 `uidValidity`，`replaceFolders` 写入/保留 `folders.uid_validity`；`syncMailbox` 以最新 `listFolders` 的 `uidValidity`（缺失则用已存值）作为 `readSyncPage` 期望值，服务器值变化时由 `applySyncPage` 归档旧索引后重索引；缺值返回明确错误而非 `'1'`。`test/audit-fixes.test.ts` 覆盖 UIDVALIDITY=42 首次同步与变为 99 的重索引；隔离验收 mock 服务器 `UIDVALIDITY 42` 首次同步成功（`EXAMINE INBOX`、收件箱 2 封显示）。 |
| 动态 P1-1 | `npm run check` 在 `typecheck:client` 失败 | **已修** | 移除 `@matter/ui-matter` 依赖后不再触发 `ReadonlyHostBlocks.tsx` 类型错误；未改 `packages/client/ui-matter`（无需最小修复）。`npm ci && npm run check` 全绿（206/206）。 |
| 动态 P1-2 | 助手发送请求 UI 无法确认 | **已修** | 同合规 P1-5；`test/client-ui.test.ts` 覆盖 UI 确认调用。 |
| 动态 P1-3 | `pendingDeliveryCount` 语义反了（partial 阻断、queued 不阻断） | **已修** | SQL 统计改为 `status IN ('queued','sending','unknown')`；`partial` 作为带证据终态不再阻止账户移除；`queued/sending/unknown` 阻止并提示先处理。`test/audit-fixes.test.ts` 覆盖 queued 阻止、partial 投递后可移除。 |
| 动态 P2-1 | 首次同步后不自动选收件箱 | **已修** | `CachedMail.runSync` 在文件夹由空变有且当前无选中时自动选中收件箱（或第一个可用文件夹）并加载缓存列表；`test/client-ui.test.ts` 与隔离 UI 验收验证不再停留在「选择一个文件夹」。 |
| 动态 P2-2 | 旧 body-only 回复改用 blocks 丢引用 | **已修** | `updateDraft` 对旧式（`blocks_json='[]'`）回复/转发草稿从正文尾部 `On ... wrote:` 恢复引用并生成 `quote-*` 块固定末尾；`test/audit-fixes.test.ts` 验证引用保留及正文包含原邮件引用。 |
| 动态 P2-3 | README/SPEC「HTML 不落库」与实际 `delivery_jobs.raw_mime` 不一致 | **已修** | README/SPEC 改为：草稿不保存生成的 HTML；确认入队时冻结的完整 MIME（含 `text/html`）保存到 `delivery_jobs.raw_mime` 用于同报文重试；收件仅保存净化后的 `body_html`。 |
| 动态 P2-4 | README 远程图片设置入口与 UI-SPEC/实现冲突 | **已修** | README/SPEC/UI-SPEC 统一：插件管理 → 邮件或邮件页设置弹窗打开同一设置，正文内不提供直接加载/解除入口。 |
| 动态 P2-5 | 草稿附件/复制 UI 不可达、README 缺口未列 | **部分修（采用 README 边界方案；UI 挂载延期）** | README/SPEC/UI-SPEC 明确列出独立草稿编辑、草稿附件增删与复制草稿源码存在但未挂入主界面，撰写浮窗无附件入口与草稿删除无完整界面；未把 `Drafts.tsx` 接入主界面（列为后续 UI 迭代）。 |
| 动态 P2-6 | 添加账号只有一个共用密码框 | **已修** | 高级设置新增独立 IMAP 密码 / SMTP 密码字段（默认共用框同时写两者），基础路径保持单框体验；隔离 UI 验收断言两个独立密码输入存在。 |
| 动态 P3-1 | `mail_read_attachment` 二进制附件返回空文本无说明 | **已修** | 输出增加 `readable: boolean` 与 `unavailableReason: 'binary_or_unsupported_type'`（可空），`test/tool-contract.test.ts` 覆盖 PDF 二进制附件返回。 |
| 动态 P3-2 | 窄屏 BlockNote viewport warning、修改摘要等小项 | **已修（文档口径）/ 真机遗留** | BlockNote 已移除，窄屏警告消失且编辑器无宿主 viewport meta 依赖；UI-SPEC 不再宣称未实现的「修改摘要」并说明当前批注为整封邮件级；深色真实设备/读屏仍待人工验收。 |

## 三、测试与验收证据

### 3.1 本机自动化检查

```text
cd plugins/dsh-mail
rm -rf node_modules lib && npm ci && npm run check
# check_exit=0
# typecheck: pass
# typecheck:client: pass
# build: built host + client with loader-provided React
# tests 206, pass 206, fail 0
# lib/index.js 362095 bytes; lib/client.js 1190280 bytes
```

根仓门禁：

```text
pnpm run verify-md-wrap  -> ok
pnpm run verify-md-links -> ok
pnpm run verify-doc-budgets -> ok
```

新增/增强测试文件：`test/audit-fixes.test.ts`（授权矩阵、UIDVALIDITY、pendingDeliveryCount、幂等、设置审计/存储域、deliverQueue/getJob、旧回复引用、预览 CSP、请求上限）、`test/tool-contract.test.ts`、`test/locale.test.ts`、`test/editor-blocks.test.ts`、`test/client-ui.test.ts`、`test/package-manifest.test.ts`；原 `test/smtp.test.ts` 修正 STARTTLS 超时断言偶发。

### 3.2 隔离 DSH 0.4.0-alpha.1 验收（临时目录，已清理）

- **环境**：安装版 `/Users/dylan/AItools/apps/DeepSeek Harness.app`（DSH 0.4.0-alpha.1），临时 `DSH_HOME` 与最小 `profiles/web`，`dsh plugin --profile web add link:<worktree>/plugins/dsh-mail`，`NODE_EXTRA_CA_CERTS=<临时 CA>`；回环 TLS mock IMAP（`UIDVALIDITY=42`，2 封邮件，含 HTML 远程图片 `https://example.invalid/tracker.png`）与 mock SMTP（implicit TLS、AUTH PLAIN、逐收件人接受）；系统 Chrome headless + Playwright（临时安装于验收目录，未提交）。
- **结果**：`SUMMARY 57 passed, 0 failed`。关键 PASS 项：
  - 英文界面：空态、设置/添加账号、连接测试、同步后、阅读、撰写、审核、投递、设置各步 `english:*` 均无 CJK；`requests-loopback-only` 110 个页面请求全部指向 `http://127.0.0.1:*`（无 `example.invalid` 请求）；`no-pageerror` 无页面异常。
  - 添加账号：高级设置可分别填写 IMAP/SMTP 密码；添加后提示已保存；4 项助手权限为 `role="switch"` 且默认全关（`off=4`）。
  - 测试连接：确认框后返回 `Live connection check: IMAP succeeded; SMTP succeeded.`（真实回环 TLS IMAP `AUTHENTICATE PLAIN` + SMTP `EHLO/AUTH PLAIN`）。
  - 首次同步：关闭设置后自动同步，mock 执行 `EXAMINE INBOX`/`FETCH`，列表显示 2 封邮件，无「Choose a folder.」空窗；`UIDVALIDITY=42` 首次同步成功。
  - 阅读：正文 `Hello from Alice.`；`Blocked 1 remote image...`，`img[data-dsh-mail-blocked]` 保留 `data-blocked-src` 且无 `src`；无外部请求。
  - 撰写与审核：内置 `data-mail-block-editor` 渲染，新增段落并输入正文，自动保存显示 `Draft saved`；提交审核后打开审核弹窗；iframe `srcdoc` 含 `Content-Security-Policy`（`default-src 'none'`）且无 `<img ... src="http...">`；确认按钮可用。
  - 确认入队不发送（smtp messages 0→0）；点击「Deliver queued mail now」并确认后，投递证据显示 `Accepted by SMTP (DATA 2xx)`，mock SMTP 收到 1 封报文（2036 字节，含 `To: Alice <alice@example.net>`、`In-Reply-To`、`References`、主题 `Re: Quarterly report...`）；既有单测验证 `multipart/alternative` 与 HTML 部分。
  - 设置：显示 `Current request size limit: 50331648 bytes`；AI 开关 `role="switch"` 且 `aria-checked="true"`。
  - 插件加载日志仅宿主 `dsh web:` 与宿主 LLM 目录刷新行，无插件 warning/error；`/api/mail/status` 返回 `ownerOnly:true, liveMailTested:false, maxRequestBytes:50331648`。
- **清理**：临时 DSH_HOME、数据目录、mock 进程、Chrome 与验收脚本目录全部删除；未读取或修改用户 `~/.dsh`、真实凭据或真实邮箱。

## 四、未修 / 延期与外部验证项

1. **合规 P1-6：UI JSON CRUD 迁移到 DSH Remote/Typert（延期）**：需要生成 Remote 契约并重写客户端适配与测试，属跨迭代架构改造；当前 exact Fetch 路由有宿主 owner 门禁与插件 Bearer 校验，仅在 Web carrier 使用，README/SPEC/Agent Note 已声明边界，未静默略过。
2. **合规 P1-2 子项：接入 `auxiliary-model`（延期）**：邮件 AI 继续使用 DSH 默认模型，不改变现有模型选择与费用行为；后续按 DSH 0.4 辅助模型 slot 评估。
3. **动态 P2-5：独立草稿编辑/附件/复制 UI 挂主界面（延期）**：当前按报告允许的替代方案补齐 README/SPEC/UI-SPEC 能力边界；`Drafts.tsx` 源码保留待后续挂载，撰写浮窗仍无附件入口、无草稿删除完整界面。
4. **真实邮箱验收**：按约束未连接真实 IMAP/SMTP（163/QQ/Gmail/iCloud 等）；`liveMailTested` 保持 `false`。需在独立凭据环境人工验证真实登录、TLS/STARTTLS、分页同步、附件 hydrate、真实投递回执与断线恢复。
5. **真实 LLM / 付费接口**：未调用真实模型；隔离验收中宿主自带 `llm-deepseek` 做过一次模型目录刷新（宿主行为，非插件生成调用）。真实模型输出质量与密钥缺失 UI 错误仍需人工验收。
6. **公网远程图片代理**：隔离验收只验证默认阻止与 CSP；公网图片本机内存代理完整路径由 `test/remote-image.test.ts` 覆盖，未向公网发请求。
7. **真机主题/读屏/窄屏人工巡检**：已完成英文界面与 1440 隔离 UI 验收；深色主题实际截图、读屏/键盘完整巡检、390px 真机/真实桌面窗口仍待按 DSH `verification.md` 人工验收（390px 单栏与响应式代码保留，BlockNote 窄屏警告因替换编辑器消失）。
8. **独立 DSH 0.4 安装中由宿主直接解析 peer**：隔离验收使用 `link:` 本地插件，插件目录存在 devDependencies 的 `@deepseek-ai/* 0.4.0-alpha.1`；宿主运行时同版本解析正常。发布为纯包（不带 devDependencies）时由宿主提供 peer，需在真实插件市场/独立 `install_bundle` 环境复验一次。
