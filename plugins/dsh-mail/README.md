# @local/dsh-mail

DSH 的邮件插件。它在侧栏提供「邮件」入口和邮件工作台：账户与授权、草稿、发送审核、排队投递、只读缓存、本地设置与 AI 辅助。宿主负责登录、窗口、模型调用与插件挂载；邮箱协议、本地库和界面都由本插件自己负责。

## 安装

在 DSH 的「插件 → 添加插件」中输入本包的绝对路径，然后安装并启用：

```text
/Users/dingshaopeng/Projects/Matter-V3/plugins/dsh-mail
```

安装通过官方插件管理完成，不需要手改宿主配置。源码检出后先在仓库根目录运行 `pnpm install`，再在本目录运行 `pnpm install`；`prepare` 会构建 `lib/index.js` 与 `lib/client.js`。`lib/` 不纳入版本库。修改源码后需重新构建并由宿主重新加载插件。发布包包含 `lib/`、`locale/`、`docs/`、`icon.svg`、`cordis.patch.yml`、`LICENSE` 与 `README.md`，React 与 React DOM 由宿主加载器提供。

## 使用与数据

- **账户与授权**：添加多个 IMAP / SMTP 邮箱，测试连接，设置助手的读、起草、整理、删除权限。添加本身不连接邮箱；测试连接会真实访问 IMAP 与 SMTP。
- **草稿**：新建、修改、复制草稿，添加与移除附件。正文以块树 `blocks`（与 Matter 文档同一套 `Block[]` 契约）为真源，`body` 由 `exportMarkdown(blocks)` 派生纯文本；只传 `body` 的旧调用与旧草稿继续可用，读取/展示/发送时按空行分段派生段落块（段内换行转 `hardBreak`）。`blocks` 与 `body` 同时传入时以 `blocks` 为准。校验拒绝非法块树、超过 500 块、块 JSON 超过 1,000,000 字符、嵌套超过 8 层或派生 `body` 超过 500,000 字符。更新携带实际版本，冲突时提示重新载入，不静默覆盖。回复/转发草稿的原文引用块由服务端拥有并固定在末尾，更新省略或替换引用块时以服务端保存的为准；创建追加引用、更新保留引用后都会重新校验上述限制。`drafts/list` 与 `mail_list_drafts` 返回摘要投影：保留列表/预览字段与折叠截断的纯文本 `preview`，不含完整 `body` 与 `blocks`；打开、编辑、审核与发送通过 `drafts/get` 或完整草稿读取块树。
- **发送审核**：撰写浮窗提交审核后自动打开发送审核弹窗，也可从邮件顶栏「发送审核」打开；查看宿主冻结的快照（发件人、收件人、抄送、密送、主题、正文 HTML 预览、附件元信息），确认入队或拒绝，并按需显式投递排队邮件。确认只建立投递任务，不是送达。快照同时冻结 `blocks` 与 `body`，新快照摘要纳入 `blocks`；正文或块树任一变化都会让旧审核失效；没有 `blocks` 的旧待确认请求沿用原摘要与匹配规则。
- **排队投递**：显式点击后真实连接 SMTP，逐收件人记录结果。`accepted` 是服务器接收证据；`partial` 与 `failed` 不能统称成功。邮件以 `multipart/alternative` 发出：纯文本为 `snapshot.body`，HTML 由 `@matter/blocks/render-html` 的 `renderEmailHtml(blocks)` 现场生成（table 布局、全内联样式、600px 居中容器、绝对链接、所有文本/属性/URL 转义，链接仅 `http`/`https`/`mailto`/`tel`，图片仅 `http`/`https`/`cid:`）。HTML 不落库。
- **结果不明**：到真实邮箱或服务商查证后，人工记录送达或未送达。只允许处理 `unknown` 的记录，不重发。
- **只读邮件**：三栏邮件工作台。按文件夹按需同步，先显示本地缓存与骨架屏，服务器同步在后台进行；查看宿主净化的 HTML 或纯文本正文，图片/文本附件可预览，任意已缓存附件可下载原件，`cid:` 内嵌图片从本地缓存解析显示；远程图片始终阻止，不能从邮件正文内解除，只能在“插件管理 → 邮件”的设置区选择是否允许通过本机内存代理显示；支持旗标、标为未读、移入废纸篓与整封邮件级批注。不执行脚本。
- **AI 辅助**：阅读区顶栏的 AI 按钮打开浮动的 AI 面板，提供摘要、翻译、起草回复和针对当前邮件的提问；回复草稿只能由用户确认后在撰写浮窗中打开，界面不会自动写入或发送。撰写浮窗提供发送前检查，只返回问题与建议。AI 只在点击时调用 DSH 默认模型，使用缓存的正文与附件元信息，不传附件字节、原始 MIME、远程图片或凭据，不保存 AI 结果，也不注册为助手工具。
- **本地设置**：在插件管理 → 邮件详情页调整远程图片显示策略、AI 开关、保留天数与附件上限；操作记录单独成栏，默认收起，按需展开与刷新。

数据保存在宿主数据目录下的 `dsh-mail`：`mail.sqlite`（WAL）、`blobs/`（附件字节）与宿主凭据记录。密码与授权码只进宿主凭据服务，不写配置、数据库、日志或浏览器存储。

## 能力边界

这是本地优先的邮件工作台，不是邮箱同步服务。

- 真实邮箱的 IMAP 登录、收信、SMTP 投递、服务端拒绝与断线恢复**尚未验收**。自动化只覆盖 mock 传输、存储、服务规则与接口形状，因此状态里的 `liveMailTested` 为 `false`。
- 助手的 16 个 `mail_*` 工具可以读信、起草、加批注、在授权内整理、提交待确认的发送请求；**不能确认或发送**，确认只由本人完成。
- 后台代收、自动回复、定时发送、DSH 与 Matter 的事件接线与界面嵌入都不在一期范围。
- 不支持 POP3、OAuth 登录、Exchange 本地部署、多账号统一收件箱与移动端原生应用。
- AI 辅助依赖 DSH 当前配置的 LLM 服务；没有可用模型或插件设置关闭 AI 时，邮件页显示明确错误，不会发起请求。模型输出只作为建议展示，不自动改草稿、批注、旗标或发送队列。
- 部分后端能力尚无完整界面：草稿删除、邮件搜索、标记与移动、线程视图、操作变更增量列表。
- 界面遵循 DSH Web styling：语义令牌、CSS Modules、无障碍状态与窄屏布局；撰写正文是例外，直接复用 `@matter/ui-matter/editor` 的通用 `BlockBodyEditor`（BlockNote 0.57.0 + Mantine，与 Matter 文档同版本、同块映射、同主题桥接），vendor 样式随编辑器挂载注入文档 head（按引用计数在最后一个编辑器卸载时移除），只有局部适配规则限定在编辑器容器内。界面结构参考 Apple Mail、Gmail 与 Outlook 的三栏邮件形态；邮件页提供邮箱视图、撰写浮窗与发送审核弹窗，独立的草稿编辑视图源码保留但尚未挂入主界面。

### 助手工具

助手可以调用 16 个 `mail_*` 工具，全部走与界面相同的邮件服务，不单独连协议或改库：

| 工具 | 做什么 |
|---|---|
| `mail_list_accounts` | 列出授权账号与可用能力 |
| `mail_list_folders` | 看账号的文件夹与用途 |
| `mail_search_messages` | 按发件人、收件人、主题、关键字、时间、未读、附件筛选 |
| `mail_get_message` | 读某封邮件的正文分段与附件清单 |
| `mail_get_thread` | 读一封邮件的来回脉络 |
| `mail_read_attachment` | 读已下载且可解析的附件文本 |
| `mail_list_annotations` | 列出某封邮件的批注 |
| `mail_add_annotation` | 以助手身份新增批注 |
| `mail_list_drafts` | 列出草稿摘要（含 `preview`，不含完整正文与块树） |
| `mail_get_draft` | 读取某份草稿的完整正文与块树 |
| `mail_create_draft` | 新建草稿；带请求号防重复 |
| `mail_update_draft` | 修改草稿；带版本号防覆盖 |
| `mail_copy_draft` | 复制草稿 |
| `mail_update_messages` | 标已读、加旗标、归档、移动 |
| `mail_trash_messages` | 移到废纸篓，保留期内可恢复 |
| `mail_request_send` | 提交待确认的发送请求 |

权限按「账号 → 能做什么」授予，由服务端每次检查；刚添加的账号助手没有权限，开启后默认只读与起草，整理能力另外开启。权限范围不等于提示词约束：只读助手即使被要求删除，业务服务也会拒绝。

`mail_create_draft`、`mail_update_draft` 接受可选 `blocks` 数组（与 `body` 同时传入时以 `blocks` 为准），`mail_get_draft` 返回完整 `blocks` 与 `body`；`mail_list_drafts` 返回含 `preview` 的摘要列表项，不含 `blocks` 与完整 `body`，需要完整内容时调用 `mail_get_draft`。只传 `body` 的旧调用保持原行为。AI 检查与 AI 起草仍只读写 `body` 纯文本。

助手**没有**确认发送或彻底删除的工具。`mail_request_send` 只建立待确认请求，确认与发送由本人在界面上完成。

## 结构与分层

```text
plugins/dsh-mail/
├── package.json          dsh.bundle.patch、dsh.client、exports、engines
├── cordis.patch.yml      插入 id: mail
├── icon.svg / LICENSE
├── locale/               meta.title、meta.description、meta.detail（中英各一份）
├── docs/DETAIL.md        插件详情页，meta.detail 指向它
├── .agents/notes/        决策记录：为什么这样取舍
├── scripts/
│   └── build.mjs         esbuild 产出 lib/index.js 与 lib/client.js（含 CSS Modules 输出）
├── src/
│   ├── host/             装配，不写业务
│   │   ├── index.ts      apply(ctx, config)、路由、工具与 AI 桥接注册
│   │   ├── resources.ts  单例权威：库、服务、AI 服务、投递、关闭顺序
│   │   ├── credentials.ts 宿主凭据服务适配
│   │   └── routes/       按资源拆分的路由与入参 schema
│   ├── ai/               领域无关的 AI provider 接缝、DSH LLM 适配与邮件提示词
│   ├── domain/           纯契约：类型、校验、错误、块树辅助与预览投影，不碰 IO
│   ├── storage/
│   │   ├── port.ts       仓储接口；业务只依赖它
│   │   └── sqlite.ts     语句、迁移（含 user_version=4 块树列）、附件文件；唯一写 SQL 的地方
│   ├── protocol/         IMAP / SMTP / MIME / 解析 / 净化
│   ├── service/          业务编排：账号、同步、草稿、发送确认、批注、AI 辅助
│   ├── tools/            16 个 mail_* 工具
│   └── client/
│       ├── contract/     接口契约，不含 React 视图
│       ├── domain/       纯格式化与字典
│       ├── apply/        装配：主题外壳、槽位、语言注册与样式安装
│       └── views/        React 视图、各自私有 CSS Modules 与确认框浮层
├── test/                 *.test.ts 用例与协议夹具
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
- `ai/` 的提示词与输出校验不依赖宿主或存储；`ai/provider.ts` 是领域无关的 provider 接缝，`ai/llm-provider.ts` 只做 DSH LLM 的流式适配，供未来跨文档/工单/项目的共享 AI 工具复用。
- `client/contract/` 零依赖；`client/domain/` 只依赖 `contract/`；`client/views/` 只依赖 `contract/`、`domain/`、`@matter/ui-matter/editor` 与同目录组件；只有 `client/apply/` 能看到全部四层并装配主题外壳。宿主侧与浏览器侧共用 `@matter/blocks` 的块校验与 `render-html` 渲染器。

### 接缝

| 能力 | 从宿主取 | 用途 |
|---|---|---|
| 凭据 | `ctx.get('credentials')` | 密码与授权码交给宿主凭据服务 |
| 模型 | `ctx.get('llm')`、`ctx.get('agentDefaultModel')` | AI 辅助使用 DSH 默认模型与凭据；通过结构化适配器调用，不强制插件依赖模型包 |
| HTTP 路由 | `ctx.get('connection').fetch.register` | 挂 `/api/mail/*`，返回注销函数 |
| 助手工具 | `ctx.inject(['tools'])` | 注册 16 个 `mail_*`，随 fiber 卸载 |
| 导航入口 | `ctx.slots.inject('sidebar.panellist')` | 侧栏导航里的「邮件」项，带图标与标签 |
| 页面主体 | `ctx.slots.inject('main')` | 邮件页面本身，渲染在应用主区域内 |
| 插件设置 | `ctx.slots.inject('plugins.bundle.config')` | 账户、授权、本地设置、远程图片策略与 AI 开关，渲染在插件管理 → 邮件详情页；邮件页内也提供设置弹窗入口 |
| 界面语言 | `ctx.locale` | 注册 `mail` 命名空间字典 |

以上都在 `apply` 内用 `ctx.effect` 注册并返回清理函数。缺少某个服务时插件保持不激活，不抛错。

导航入口与页面主体是两个槽位、同一个 panel id：侧栏负责列出「邮件」，主区域负责渲染页面，邮件因此住在应用框架里而不是盖在上面。界面只用 DSH 语义令牌与 CSS Modules；唯一例外是撰写/审核正文复用 `@matter/ui-matter/editor` 的 `BlockBodyEditor`，其 BlockNote/Mantine vendor 样式随编辑器挂载注入文档 head（跨打包副本按引用计数，最后一个编辑器卸载时移除），局部适配规则限定在编辑器容器，不引入其它组件库，也不为邮件其它视图写样式。确认框的浮层复制官方 `useModalLayer`，只有最上层处理 Escape 与 Tab。为什么这样选，见 [.agents/notes](.agents/notes/implemented/architecture/2026-12-17-package-shape-and-ui-foundation.md) 与[正文块树与编辑器复用](.agents/notes/implemented/architecture/2026-12-19-mail-block-body-and-html.md)。

## 开发验证

```sh
pnpm run build      # esbuild 产出 lib/index.js 与 lib/client.js
pnpm run typecheck  # 宿主侧 tsc --noEmit
pnpm run typecheck:client  # 客户端 tsc --noEmit -p tsconfig.client.json
pnpm run test       # node --test，184 个用例
pnpm run check      # 依次跑上面四项
```

`pnpm run build` 打包客户端时使用 esbuild 的 CSS Modules (`local-css`)，并把编译后的样式文本随 `lib/client.js` 一起交给插件在自身 fiber 生命周期内安装。`@matter/ui-matter/editor` 指向 TSX 源码入口，由 `scripts/build.mjs` 直接打包（无需先构建 ui-matter）；宿主入口会把 `@matter/blocks` 一并打包，因此安装后的包不依赖仓库内的包。当前实测产物为 `lib/index.js` 343,757 字节、`lib/client.js` 8,817,804 字节（约 8.7 MB，未 gzip；基线约 306 KB 客户端产物，增量来自 BlockNote/Mantine）。

单元测试与真实宿主验收不是同一件事：测试通过不代表插件在运行中的 DSH 里显示正确，安装与真实交互以运行中的桌面应用为准。
