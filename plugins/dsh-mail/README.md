# @local/dsh-mail

DSH 的邮件插件。它在侧栏提供「邮件」入口和邮件工作台：账户与授权、草稿、发送审核、排队投递、只读缓存、本地设置与 AI 辅助。宿主负责登录、窗口、模型调用与插件挂载；邮箱协议、本地库和界面都由本插件自己负责。

## 安装

在 DSH 的「插件 → 添加插件」中输入本包的绝对路径（例如你本机仓库里的 `<repo>/plugins/dsh-mail`），然后安装并启用。安装通过官方插件管理完成，不需要手改宿主配置。

本包要求 DSH `^0.4.0-alpha.1`（`engines.dsh`）与 Node `>=24.13.1`。源码检出后先运行 `npm ci && npm run build` 生成 `lib/index.js` 与 `lib/client.js`；`lib/` 不纳入版本库。修改源码后需重新构建并由宿主重新加载插件。`.npmrc` 设置 `legacy-peer-deps=true`：DSH 宿主包在本包中以 `peerDependencies` 声明、开发依赖仅用于类型检查与测试（`@deepseek-ai/cordis` 开发依赖固定 4.2.1，因为 4.2.2-alpha.3 未发布到当前镜像；`peerDependencies` 接受 `>=4.2.1 <5`，运行时由宿主提供 0.4 的 Cordis 与 DSH 包）。`@deepseek-ai/dsh-tools` 保持宿主侧并由构建保留为 external，不进入客户端或宿主 bundle。`@deepseek-ai/dsh-client-ui-primitives` 固定开发依赖 `0.4.0-rc.1`，客户端构建只把它的 `./client` 设为 external（运行由宿主模块表提供），其余 `@deepseek-ai/*` 客户端模块被构建拒绝。发布包包含 `lib/`、`locale/`、`docs/`、`icon.svg`、`cordis.patch.yml`、`LICENSE`、`README.md` 与 `.npmrc`，React 与 React DOM 由宿主加载器提供。

## 使用与数据

- **账户与授权**：添加多个 IMAP / SMTP 邮箱，分别填写 IMAP 与 SMTP 用户名和密码（基础表单一个共用密码框，高级设置可分别填写），测试连接，设置助手的读、起草、整理、删除权限。添加本身不连接邮箱；测试连接会真实访问 IMAP 与 SMTP。助手只能看到有读取权限的账号；刚添加的账号助手没有权限。
- **草稿**：新建、修改、复制草稿，添加与移除附件。撰写浮窗与回复都可添加/移除草稿附件，无收件人时可保存草稿（发送审核仍要求至少一位收件人）；保存失败不阻塞关闭，可重试或放弃后关闭。正文以块树 `blocks`（Matter `Block[]` 契约的插件内 vendor 子集）为真源，`body` 由 `exportMarkdown(blocks)` 派生纯文本；只传 `body` 的旧调用与旧草稿继续可用，读取/展示/发送时按空行分段派生段落块。`blocks` 与 `body` 同时传入时以 `blocks` 为准。校验拒绝非法块树、超过 500 块、块 JSON 超过 1,000,000 字符、嵌套超过 8 层或派生 `body` 超过 500,000 字符。更新携带实际版本，冲突时提示重新载入。回复/转发草稿的原文引用块由服务端拥有并固定在末尾，客户端提交的 `quote-*` 块会被丢弃、以服务端保存为准；引用块在撰写浮窗中只读，用户块始终保留在引用块上方；旧式只传 `body` 的回复草稿在改用 `blocks` 更新时也会恢复并保留引用块。`drafts/list` 与 `mail_list_drafts` 返回摘要投影（含折叠截断的 `preview`，不含完整 `body` 与 `blocks`）。
- **发送审核**：撰写浮窗提交审核后自动打开发送审核弹窗，也可从邮件顶栏「发送审核」打开；查看宿主冻结的快照（发件人、收件人、抄送、密送、主题、正文 HTML 预览、附件元信息），确认入队或拒绝，并按需显式投递排队邮件。确认只建立投递任务，不是送达。助手提交的待确认请求同样由本人在审核界面确认（服务端 `confirmSend` 只允许 owner）。快照同时冻结 `blocks` 与 `body`；任一变化都会让旧审核失效。
- **排队投递**：显式点击后真实连接 SMTP，逐收件人记录结果。`accepted` 是服务器接收证据；`partial` 与 `failed` 不能统称成功。邮件以 `multipart/alternative` 发出：纯文本为 `snapshot.body`，HTML 由插件内 `renderEmailHtml(blocks)` 现场生成（table 布局、全内联样式、600px 居中容器、链接仅 `http`/`https`/`mailto`/`tel`，图片仅 `http`/`https`/`cid:`）。草稿不保存生成的 HTML；确认入队时冻结的待发 MIME（含 `text/html` 部分）保存到 `delivery_jobs.raw_mime`，用于同一冻结报文重试；收件正文只保存宿主净化后的 `body_html`。
- **结果不明**：到真实邮箱或服务商查证后，人工记录送达或未送达。只允许处理 `unknown` 的记录，不重发。`partial` 是带逐收件人证据的终态，不阻止账户移除；`queued`、`sending` 与 `unknown` 任务会阻止账户移除并提示先处理。
- **只读邮件**：邮件工作台。两列侧栏（`sidebar.rail.list` keyed `dsh-mail`）生效时，文件夹树、草稿入口与发送审核放右列，主区为列表 + 阅读两栏；官方一列侧栏等没有该槽位时保留自带文件夹列的三栏布局。按文件夹按需同步（首次同步后自动打开收件箱，先显示本地缓存与骨架屏，服务器同步在后台进行）；打开邮件即标记已读，列表摘要由服务端在 hydrate 时从正文生成；查看宿主净化的 HTML 或纯文本正文，图片/文本附件可预览，任意已缓存附件可下载原件，`cid:` 内嵌图片从本地缓存解析显示。远程图片始终阻止，不能在邮件正文内直接加载，也不能在正文内解除；可在「插件管理 → 邮件」设置区或邮件页设置弹窗改为通过本机内存代理解析显示（不在正文直接加载）。支持旗标、标为未读、移入废纸篓与整封邮件级批注。不执行脚本。
- **AI 辅助**：阅读区顶栏的 AI 按钮打开浮动 AI 面板，提供摘要、翻译、起草回复和针对当前邮件的提问；回复草稿只能由用户确认后在撰写浮窗中打开，界面不会自动写入或发送。撰写浮窗提供发送前检查。AI 只在点击时调用 DSH 当前配置的模型，使用缓存的正文与附件元信息，不传附件字节、原始 MIME、远程图片或凭据，不保存 AI 结果，也不注册为助手工具。
- **本地设置**：在「插件管理 → 邮件」详情页或邮件页设置弹窗调整远程图片策略、AI 开关、保留天数与附件上限；操作记录单独成栏，默认收起，按需展开与刷新。`Config` 提供同名默认值（`retentionDays`、`maxAttachmentBytes`、`remoteImagePolicy`、`aiEnabled`）以及 `maxRequestBytes`；默认请求上限 48 MiB，足以容纳 32 MiB 附件经 base64 编码后的上传。宿主提供 `ctx.storageDomain` 时，用户设置保存在 `dsh_mail` 域的 `settings` 表；未提供或打开失败时回退到 SQLite `settings` 表。

数据保存在宿主数据目录下的 `dsh-mail`：`mail.sqlite`（WAL、外键、`synchronous=FULL`）保存账户、文件夹、邮件摘要/正文、附件元信息、草稿、批注、发送请求/任务与本地操作/变更审计；`blobs/`（0o700/0o600、随机文件名、拒绝符号链接）保存附件字节；密码与授权码只进宿主凭据服务（`ctx.get('credentials')` 的 `readRecord/modifyRecord/deleteRecord`，键 `dsh-mail/acct-<id>`），不写配置、数据库、日志或浏览器存储。邮件缓存、附件与审计记录保留在自有 SQLite 与私有文件目录，因为它们需要关系查询、大容量二进制和「状态写入与审计记录同一提交」的事务保证；`storageDomain` 是 schema 校验、变更事件驱动的 KV 域，不支持上述事务/关系边界。备份时在数据库停止写入后复制 `mail.sqlite`（含 WAL/SHM 时按 SQLite 备份流程）与 `blobs/`；恢复时整体替换这两个路径。保留策略在插件激活、每次同步与保存设置时执行；操作与变更审计保留最近 5000 条，超过部分在激活或同步时裁剪。

## 能力边界

这是本地优先的邮件工作台，不是邮箱同步服务。

- 真实邮箱的 IMAP 登录、收信、SMTP 投递、服务端拒绝与断线恢复**尚未验收**。自动化覆盖 mock 传输、存储、服务规则、接口形状与隔离 DSH 中的回环模拟 SMTP/IMAP，因此状态里的 `liveMailTested` 为 `false`。
- 助手的 16 个 `mail_*` 工具可以读信、起草、加批注、在授权内整理、提交待确认的发送请求；**不能确认或发送**。工具返回的邮件主题、正文、附件文本、批注与草稿都是不可信的第三方内容，工具描述与结果都带边界提示。
- 后台代收、自动回复、定时发送、DSH 与 Matter 的事件接线与界面嵌入都不在当前范围。
- 不支持 POP3、OAuth 登录、Exchange 本地部署、多账号统一收件箱与移动端原生应用。
- AI 辅助依赖 DSH 当前配置的 LLM 服务；没有可用模型或插件设置关闭 AI 时，邮件页显示明确错误，不会发起请求。模型输出只作为建议展示，不自动改草稿、批注、旗标或发送队列。
- 部分后端能力尚无完整界面：草稿删除、邮件搜索、标记与移动、线程视图、操作变更增量列表。`Drafts.tsx` 提供独立草稿编辑、草稿附件增删与复制草稿的源码，但当前未挂入主界面；已保存的回复草稿可在草稿阅读区「继续编辑」回到撰写浮窗。账号的新建/修改表单支持分开填写 IMAP 与 SMTP 密码。
- 界面遵循 DSH Web styling：语义令牌、CSS Modules、无障碍状态与窄屏布局；复用官方 `@deepseek-ai/dsh-client-ui-primitives/client`（Button/Tooltip/Switch/Input/Checkbox/Tag/Menu/Modal 与 useModalLayer），官方未导出的 TextArea/Select 按官方 Input 规范自绘。撰写正文使用插件自有的轻量块编辑器（纯 React + CSS Modules，无第三方组件库、跟随宿主主题与语言；添加块菜单用官方 Menu）；草稿、审核与草稿阅读的正文预览用带严格 CSP 与远程图片占位的 `sandbox=""` iframe（`default-src 'none'; img-src data: cid:; style-src 'unsafe-inline'`），预览不会发起外部网络请求。页面提供 `role="progressbar"` 进度条、`role="switch"` 开关和官方 Tooltip（portal 到 body、视口夹紧与换行、触屏不显示）；确认框与宽设置弹窗使用官方 `Modal` 的模态焦点原语。
- 界面文案全部通过 `ctx.locale` 的 `mail` 命名空间字典（`src/client/catalog/{zh,en}.json`），中英文齐全；服务端错误由稳定 `code` 映射为本地化文案。`locale/{en,zh}.json` 的 `meta.title/description/detail` 与 `docs/DETAIL.md`/`docs/DETAIL.zh.md` 单图本地化符合 DSH 插件展示约定。
- 宿主界面 CRUD 当前通过 `connection.fetch.register` 的 owner-only exact route（`/api/mail/*`）提供；未迁移到 DSH Remote/Typert。全部路由由宿主 `createSharedFetchHandler` 的 owner 门禁与插件可选 Bearer 校验保护，exact route 仅服务本插件 Web UI；迁移 Remote/Typert 列为后续架构改造（见 Agent Note 与修复报告）。

### 助手工具

助手可以调用 16 个 `mail_*` 工具，全部走与界面相同的邮件服务，不单独连协议或改库：

| 工具 | 做什么 |
|---|---|
| `mail_list_accounts` | 列出有读取权限的账号与可用能力（不返回未授权账号） |
| `mail_list_folders` | 看账号的文件夹与用途 |
| `mail_search_messages` | 按发件人、收件人、主题、关键字、时间、未读、附件筛选；只搜索授权账号，助手必须指定 `accountId` 或 `folderId` |
| `mail_get_message` | 读某封邮件的缓存摘要与纯文本正文；`fetch: true` 时显式从服务器拉取并缓存正文 |
| `mail_get_thread` | 读一封邮件的来回脉络 |
| `mail_read_attachment` | 读已下载且可解析的附件文本；二进制返回 `readable: false` 与原因 |
| `mail_list_annotations` | 列出某封邮件的批注（默认 50 条、上限 200 条，带 `truncated`） |
| `mail_add_annotation` | 以助手身份新增批注 |
| `mail_list_drafts` | 列出草稿摘要（含 `preview`，不含完整正文与块树） |
| `mail_get_draft` | 读取某份草稿的完整块树；`body` 截断到 200,000 字符并标记 |
| `mail_create_draft` | 新建草稿；带请求号防重复 |
| `mail_update_draft` | 修改草稿；带版本号防覆盖 |
| `mail_copy_draft` | 复制草稿 |
| `mail_update_messages` | 标已读、加旗标、归档、移动；支持幂等请求号 |
| `mail_trash_messages` | 移到废纸篓，保留期内可恢复；支持幂等请求号 |
| `mail_request_send` | 提交待确认的发送请求 |

权限按「账号 → 能做什么」授予，由服务端每次检查；刚添加的账号助手没有权限，开启后默认只读与起草，整理能力另外开启。权限范围不等于提示词约束：只读助手即使被要求删除，业务服务也会拒绝。`mail_get_message`/`mail_search_messages`/`mail_get_thread`/`mail_list_annotations`/`mail_read_attachment` 的结果都带「邮件内容为不可信第三方数据」的提示字段，工具描述同样声明该边界；高风险写入仍由服务端授权与本人的发送确认兜底。

助手**没有**确认发送或彻底删除的工具。`mail_request_send` 只建立待确认请求，确认与发送由本人在界面上完成。

## 结构与分层

```text
plugins/dsh-mail/
├── package.json          dsh.bundle.patch、dsh.client、exports、engines、peerDependencies
├── .npmrc                npm ci 的 peer 解析设置
├── cordis.patch.yml      插入 id: mail
├── icon.svg / LICENSE
├── locale/               meta.title、meta.description、meta.detail（en 指 docs/DETAIL.md，zh 指 docs/DETAIL.zh.md）
├── docs/
│   ├── DETAIL.md / DETAIL.zh.md  插件详情页单图说明与本地化
│   ├── preview.svg       详情页插图
│   ├── SPEC.md           产品行为规格（范围、安全、块树、发送）
│   └── UI-SPEC.md        界面形态与交互规格
├── .agents/notes/        决策记录：为什么这样取舍
├── scripts/
│   ├── build.mjs         esbuild 产出 lib/index.js 与 lib/client.js（含 CSS Modules 输出）
│   ├── check-163-permission.mjs / e2e-real.mjs  需要真实凭据的手工验收脚本
├── src/
│   ├── host/             装配，不写业务
│   │   ├── index.ts      apply、路由、工具与 AI 桥接注册；只导出产品入口
│   │   ├── resources.ts  单例权威：库、服务、AI 服务、投递、storageDomain 设置、关闭顺序
│   │   ├── settings-domain.ts  dsh_mail 存储域声明（settings 表）
│   │   ├── credentials.ts 宿主凭据服务适配
│   │   └── routes/       按资源拆分的路由与入参 schema
│   ├── ai/               AI provider 接缝、DSH LLM 适配与邮件提示词
│   ├── domain/           纯契约：类型、校验、错误、块树辅助、预览投影
│   ├── vendor/blocks/    插件内 Matter 块树拷贝（schema、校验、Markdown 投影、邮件 HTML 渲染器）；与 `@matter/blocks` 逐字一致，由 `verify-blocks-vendor-drift` 门禁守护；有意不含 Markdown 解析、引用抽取与块版本兼容读层
│   ├── storage/
│   │   ├── port.ts       仓储接口；业务只依赖它
│   │   └── sqlite.ts     语句、迁移（含 user_version=4 块树列）、附件文件；唯一写 SQL 的地方
│   ├── protocol/         IMAP / SMTP / MIME / 解析 / 净化
│   ├── service/          业务编排：账号、同步、草稿、发送确认、批注、AI 辅助
│   ├── tools/            16 个 mail_* 工具
│   └── client/
│       ├── contract/     接口契约，不含 React 视图
│       ├── domain/       纯格式化、词典、i18n 上下文、编辑器映射、草稿保存协调
│       ├── apply/        装配：主题外壳、槽位、语言注册与样式安装
│       └── views/        React 视图、各自私有 CSS Modules、轻量块编辑器与确认框浮层
├── test/                 *.test.ts 用例与协议夹具（含浏览器 UI、locale、编辑器、存储域测试）
└── tsconfig.json / tsconfig.client.json
```

依赖只朝一个方向走：

```text
host ──► service ──► storage/port ◄── storage/sqlite
          │   └────► protocol、domain、ai/provider

client/views ──► client/domain ──► client/contract
client/apply ──► contract + domain + views
```

- `domain/` 不 import `host/`、`storage/`、`protocol/`、`service/`。
- `service/` 只依赖 `storage/port.ts` 的接口，不 import `storage/sqlite.ts`，也不写 SQL；SQL 与 `node:sqlite` 只在 `storage/sqlite.ts` 出现。
- `ai/` 的提示词与输出校验不依赖宿主或存储；`ai/provider.ts` 是领域无关的 provider 接缝，`ai/llm-provider.ts` 只做 DSH LLM 的流式适配。
- `client/contract/` 零依赖；`client/domain/` 只依赖 `contract/` 与插件内纯函数；`client/views/` 不 import `@matter/ui-matter` 或除 `@deepseek-ai/dsh-client-ui-primitives/client` 之外的 Harness Client 包，也不使用第三方组件库；编辑器与预览只依赖插件内 vendor 块树。宿主侧与浏览器侧共用 `src/vendor/blocks/`。

### 接缝

| 能力 | 从宿主取 | 用途 |
|---|---|---|
| 凭据 | `ctx.get('credentials')` | 密码与授权码交给宿主凭据服务 |
| 设置存储 | `ctx.get('storageDomain')`（可选） | 用户设置写入 `dsh_mail` 域；未提供时回退 SQLite |
| 模型 | `ctx.get('llm')`、`ctx.get('agentDefaultModel')` | AI 辅助使用 DSH 默认模型与凭据；通过结构化适配器调用 |
| HTTP 路由 | `ctx.get('connection').fetch.register` | 挂 `/api/mail/*`，返回注销函数 |
| 助手工具 | `ctx.inject(['tools'])` | 注册 16 个 `mail_*`，随 fiber 卸载 |
| 导航入口 | `ctx.slots.inject('sidebar.panellist')` | 侧栏导航里的「邮件」项，带图标与标签 |
| 两列侧栏右列 | `ctx.slots.inject('sidebar.rail.list')`（key `dsh-mail`） | 两列侧栏 fork 存在时的文件夹树、草稿与发送审核入口；官方一列侧栏没有该槽位时静默不注册 |
| 页面主体 | `ctx.slots.inject('main')` | 邮件页面本身，渲染在应用主区域内 |
| 插件设置 | `ctx.slots.inject('plugins.bundle.config')` | 账户、授权、本地设置、远程图片策略与 AI 开关，渲染在插件管理 → 邮件详情页 |
| 界面语言 | `ctx.locale` | 注册 `mail` 命名空间中英文字典 |

以上都在 `apply` 内用 `ctx.effect` / `ctx.inject` 注册并返回清理。插件总是激活；缺少 `connection`/`tools`/`credentials`/`llm`/`storageDomain` 等可选服务时对应能力不可用或降级（例如没有 `connection` 不挂界面路由，没有 `storageDomain` 设置回退 SQLite，没有 `credentials` 时账号操作报缺失凭据服务），不会让整个插件抛错。

导航入口、两列侧栏右列与页面主体共用同一个 panel id：两列侧栏 fork 用 `sidebar.rail.list` 右列放文件夹树（主区随之改为列表 + 阅读两栏），没有该槽位时邮件保留自带文件夹列的三栏布局；主区域负责渲染页面，邮件因此住在应用框架里而不是盖在上面。界面只用 DSH 语义令牌与 CSS Modules；所有可见文案来自 `ctx.locale`。对话框与焦点层复用官方 `Modal`/`useModalLayer`（portal 到 body，同一层栈只让最上层处理 Escape 与 Tab，关闭归还焦点），确认框与宽设置弹窗共用该外壳。为什么这样选，见 [.agents/notes](.agents/notes/README.md) 与 [2026-12-25 审查修复决策](.agents/notes/implemented/architecture/2026-12-25-audit-remediation.md)。

## 开发验证

```sh
npm ci                     # 干净安装（.npmrc 允许宿主 peer 依赖不满足时仍安装开发包）
npm run build              # esbuild 产出 lib/index.js 与 lib/client.js
npm run typecheck          # 宿主侧 tsc --noEmit
npm run typecheck:client   # 客户端 tsc --noEmit -p tsconfig.client.json
npm run test               # 237 个 node:test 用例：服务、协议、存储、工具、UI、locale 与编辑器
npm run check              # 依次跑 typecheck、typecheck:client、build、test
```

`npm run build` 打包客户端时使用 esbuild 的 CSS Modules (`local-css`)，并把编译后的样式文本随 `lib/client.js` 一起交给插件在自身 fiber 生命周期内安装；样式类名由 CSS Modules 哈希限定，不向 `document.head` 写全局规则。当前实测产物为 `lib/index.js` 362,095 字节、`lib/client.js` 1,190,280 字节（未 gzip；旧版 BlockNote/Mantine 方案约 8.7 MB）。

单元测试与真实宿主验收不是同一件事：测试通过不代表插件在运行中的 DSH 里显示正确，安装与真实交互以运行中的桌面应用为准。本包在隔离的临时 `DSH_HOME` 与回环 mock IMAP/SMTP 中验收主链路；真实邮箱登录与投递仍需真实凭据人工验收，`liveMailTested` 保持 `false`。修复与验收证据见 `audit-2026-12-25-fixes.md`。
