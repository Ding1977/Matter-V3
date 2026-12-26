# Agent Note: 2026-12-25 合规与动态审查修复决策

Status: implemented

## Problem

DSH 0.4.0-alpha.1 合规审查与动态可用性报告列出阻断项：助手搜索/账号列表绕过账号授权、编辑器向文档 head 注入全局样式并在组件外写 DOM、草稿/审核预览可加载远程图片、界面文案基本为中文硬编码、首次同步用伪造的 UIDVALIDITY `'1'`；同时依赖不可移植、设置未走宿主存储、工具契约与实现不符、助手请求无法在界面确认、投递计数的 `partial`/`queued` 口径相反、exact Fetch 与 Remote 架构偏离以及多项 UI/文档治理缺口。

## Decision

**账号授权在服务层闭环。** `listAccounts` 对助手默认只返回有 `read` 权限的账号；`searchMessages`/`listMessages` 对助手要求 `accountId` 或 `folderId`，`folderId` 反查所属账号并授权，`accountId` 与 `folderId` 不一致时拒绝；撤销 `read` 后立即失效。多账号矩阵由 `test/audit-fixes.test.ts` 覆盖。

**首次同步使用服务器 UIDVALIDITY。** `listFolders` 返回的 `uidValidity` 写入 `folders.uid_validity`、更新时保留已存值；`syncMailbox` 把最新服务器值作为 `readSyncPage` 的期望值，值变化由 `applySyncPage` 归档旧索引后重索引。服务器缺值时返回明确错误，不伪造 `'1'`。

**编辑器改用插件自有轻量块编辑器。** `src/client/views/BlockEditor.tsx` 是纯 React + CSS Modules 的块编辑器，支持段落、标题、列表、待办、引用、分隔线、代码块与图片，行内格式用紧凑 Markdown 风格语法并在 `src/client/domain/editor-blocks.ts` 双向映射；不支持的块降级为只读 HTML 预览。`@matter/blocks` 的校验、操作、Markdown 投影与邮件 HTML 渲染器以 MIT 子集 vendor 到 `src/vendor/blocks/`，去掉 `@matter/ui-matter`/`@matter/blocks` 的 `file:` 依赖与 BlockNote/Mantine 约 8.7 MB 产物，也不再向 `document.head` 注入全局 vendor 样式或保留全局 `Symbol.for` 注册表。下载改用组件内隐藏 `<a download>`；浮层不再改写 `document.body.style.overflow`。

**预览默认阻断外部请求。** `renderEmailHtml` 增加 `preview` 选项：预览文档输出 `default-src 'none'; img-src data: cid:; style-src 'unsafe-inline'` CSP 与 `referrer=no-referrer`，`http(s)` 图片不生成可加载 `src`，只保留 `data-dsh-mail-preview-blocked`/`data-dsh-mail-blocked-src` 占位；发送路径保持不变。审核/草稿/草稿阅读 iframe 均加 `sandbox=""`、`referrerPolicy="no-referrer"`。

**可见文案走 `ctx.locale`。** `src/client/catalog/{zh,en}.json` 扩为覆盖全部屏幕的 500+ key 字典（`src/client/domain/i18n.tsx` 提供上下文与 translator）；客户端源码无中文字符串字面量，服务端错误按稳定 `code` 在 `errorText` 映射为本地化文案；`locale/{en,zh}.json` 的 `meta.detail` 分别指向单图 `docs/DETAIL.md` 与 `docs/DETAIL.zh.md`。

**依赖与宿主契约对齐 0.4.0-alpha.1。** DSH 宿主包改为 `peerDependencies`（`@deepseek-ai/cordis` 范围 `>=4.2.1 <5`，其余 DSH 包固定 `0.4.0-alpha.1`），开发依赖仅用于类型检查与测试，构建保持 external；`engines.dsh` 收紧为 `^0.4.0-alpha.1`，Node `>=24.13.1`；`@deepseek-ai/dsh-llm`、`dsh-storage-domain` 等补齐，删掉生产未用的 `SystemCredentialStore` 与 `@napi-rs/keyring`；锁文件重生成，`.npmrc` 设 `legacy-peer-deps=true` 让镜像缺 4.2.2-alpha.3 时 `npm ci` 仍可用。

**设置迁入 `storageDomain`，邮件数据保留 SQLite 并写明边界。** 宿主提供 `ctx.storageDomain` 时，打开 `dsh_mail` 域并把用户设置存入 `settings` 表（首次从 SQLite 迁移）；`Config` 增加同名默认值与 `maxRequestBytes`，默认请求上限改为 48 MiB 以覆盖 32 MiB 附件 base64。邮件缓存、附件、草稿与审计保留 SQLite/私有 `blobs/`：它们需要关系查询、大容量二进制和状态写入与 `operations`/`changes` 审计同事务提交，KV 域不满足该事务边界；保留策略在激活、同步与保存设置时执行，审计裁剪保留最近 5000 条；备份/恢复以 `mail.sqlite` 与 `blobs/` 为整体。`setSettings` 不再重复写审计。

**工具契约、幂等与投递边界加固。** `mail_get_message` 默认调用 `getCachedMessage` 不联网，`fetch=true` 才显式 hydrate；输出 schema 具体化、结果带不可信内容提示、参数规则进入参数描述；批注列表分页上限、草稿正文截断、二进制附件返回 `readable=false` 与原因；`changeMessages` 与 `requestSend` 的幂等检查覆盖事务/重放；`deliverQueue(caller, limit)` 要求 owner；`getDeliveryJob` 限制助手只读自己请求的任务；`pendingDeliveryCount` 统计 `queued/sending/unknown`，`partial` 放行移除；助手提交的待确认请求在 `Review` 界面允许本人确认。

**界面原语向 0.4 对齐。** 原生 `title` 改为非 portal Tooltip；AI 与授权开关改为 `role="switch"` + `aria-checked`；同步/投递/AI 长操作增加 `role="progressbar"`；`useModalLayer`/`focus`/`keyboard-composition` 与安装版 0.4.0-alpha.1 源码逐行对照（行为一致，仅注释差异）；CSS 中 `#ffffff` 与非 `--dsw-alias-*` 令牌替换为语义令牌/本地缓动值。

**exact Fetch 暂保留并明确边界。** `/api/mail/*` 40+ 路由仍经 `connection.fetch.register`，全部由宿主 `createSharedFetchHandler` 的 owner 门禁与插件可选 Bearer 校验保护；完整迁移到 DSH Remote/Typert 需要生成契约与重做客户端/测试，属于跨迭代架构改造，本次记录为延期并只在 README/SPEC 与修复报告声明边界，不移除现有 owner 门禁。`getOperations`/`getChanges` 仅 owner 可见。

## Alternatives considered

- **继续用 `@matter/ui-matter` 的 `BlockBodyEditor`，只把样式移到 `ctx.effect`。** 放弃。仍会打包 BlockNote/Mantine 全量 vendor CSS 并依赖仓库外 `file:` 包，无法满足独立安装与组件外样式规则；轻量编辑器与 vendor 子集保持块契约且消除全局副作用。
- **把全部邮件数据迁到 `storageDomain`。** 放弃。KV 域没有关系查询、大容量 blob 与同步事务/审计同提交能力；强行迁移会破坏 `unknown` 不重发与审计回滚保证。设置是唯一适合迁移的小型 schema 记录。
- **预览只加 CSP、不改写图片 `src`。** 放弃。CSP 已能阻止网络请求，同时去掉可加载 `src` 让测试与人工检查可明确断言预览不含外部图片地址加载；发送 HTML 保持原地址。
- **先实现 Remote/Typert 再修其它项。** 放弃。工作量与生成契约/跨端改造超出本次审查修复周期，现有 exact route 有 owner 门禁且仅 Web UI 使用；先修阻断安全/隐私/可移植问题并记录边界。
- **让助手请求在 UI 只能拒绝，或新增「由我重新发起审核」。** 放弃。服务端 `confirmSend` 已 `requireUser` 并校验修订/摘要/快照；允许 owner 直接确认助手请求并保留清晰的「助手请求」标识最窄且与 README 承诺一致。

## Consequences

- 修复与验收证据见 `plugins/dsh-mail/audit-2026-12-25-fixes.md`；旧笔记中关于 BlockNote/`@matter/ui-matter` 样式注入、全局样式所有权与 0.3 原语的描述已被本笔记取代。
- 客户端产物不再包含 BlockNote/Mantine；编辑器是文本语法式的块编辑（非 WYSIWYG），复杂块降级为预览。
- 依赖开发环境中固定为 `@deepseek-ai/cordis` 4.2.1（镜像未发布 4.2.2-alpha.3）；运行时由宿主提供。真实 DSH 0.4 隔离环境的激活与主链路验收见修复报告。
- exact Fetch→Remote/Typert 迁移与真实邮箱/真实模型验收仍待后续执行。
