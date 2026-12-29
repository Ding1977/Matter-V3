# @matter/dsh-browser

DSH Desktop 浏览器插件：为右侧栏提供替换官方 `ui-sidebar-browser` 的本地 Chromium 浏览器标签，并向 Agent 暴露粗粒度 `browser_*` 工具。浏览器宿主（Electron main BrowserHost 与 Host 侧 `desktopBrowserHost` 桥）由 DSH 上游交付；本包是该桥的插件侧实现：`BrowserService`、owner RPC `/dsh-browser`、授权/审批、SQLite 持久化与客户端标签/工具栏。上游侧实现位于 DSH 仓库（`apps/desktop/src/browser-host/*`、`apps/desktop/src/preload-browser.ts`、`apps/desktop-host/src/browser-host.ts`），尚未合入发布版 DSH Desktop。本插件定位为 DSH 开发版功能：先在 dev 构建启用与验收，生产版不启用（[决策](../../.agents/notes/implemented/process/2026-12-29-dev-first-feature-channel.md)）。

## Summary

- **替换官方浏览器**：注册 `id: @matter/dsh-browser`、`kind: browser`、`priority: extension` 的右侧栏标签类型，由 DSH 侧栏原生 kind 接管机制在官方 builtin 之上生效；guide entry 沿用 `id: 'new'`。官方仍在时不重复注册 `browser.new`；仅官方停用后配置 `ownShortcut: true` 才由本插件注册。官方浏览器离开/builtin 恢复由 DSH 侧栏自行处理。
- **本地页面**：客户端经 preload `window.dshDesktop.browser` 申请租约、挂载原生 `<webview>`、转发原生输入；不做画面串流。页面状态、提示、下载、Agent 活动由 Electron main 经 preload 桥推送；插件 Host 只经 `desktopBrowserHost` 读写页面并维护 grant。
- **Host 服务**：`BrowserService` 统一处理作用域（`cwd:<realpath>` / `session:<id>`）、会话×页面 grant、首次交互审批、跨源重授、特权逐次审批、快照截断、`expect-url` 守卫、页面标注、设置与 P2 域（档案、身份、Cookie/数据导入、扩展、密码库）RPC；工具与 RPC 共用同一服务。
- **Agent 工具**：`browser_tabs / browser_read / browser_act / browser_navigate / browser_wait / browser_dialog / browser_env / browser_privileged`（`config.agentTools = true` 才注册；`defineTool` canonical output + `render`、`timeoutMs`、不新增 guidance 段）。工具结果带不可信页面数据提示；密码/Cookie/凭据值不进入模型或日志。
- **数据与隐私**：插件数据目录默认 `<DSH 数据目录>/browser`（0700）；`browser.sqlite` 只存设置、历史与未发送标注；不存 Cookie/密码/令牌明文，不读取 `~/.orca`，不调用 Orca CLI/app。
- **仅带扩展桥的 DSH 开发版**：客户端只在 preload 暴露完整扩展 `dshDesktop.browser` 桥（`onEvent`、`respondPrompt`、`downloadAction`、标注/截图、`pageLifecycle`、`pageVisibility`、`pageAppearance`、`pageMetrics`、`openExternal`）时注册 `browser` 扩展标签；Web 与只有旧 `acquire/release/onOpenRequested` 桥的旧 Desktop（含生产版 `0.4.0-rc.1`）不注册，官方浏览器保持生效；Host 侧状态为 `browser_unavailable`，不伪装成可用。

## Use this package

1. 在本包目录执行 `npm ci --legacy-peer-deps && npm run build` 生成 `lib/`，再在 DSH 开发 profile 中安装并启用本包（`cordis.patch.yml` 插入 `id: matter-browser`）。
2. 使用带 `desktopBrowserHost` 服务（协议版本 1）与扩展 preload 桥的 DSH 开发版（Harness Dev.app / `dsh-src` 开发构建）。生产版 `0.4.0-rc.1` 不具备这些桥，不启用本插件，官方浏览器保持生效。缺扩展 preload 桥的旧 Desktop 与 Web 不注册 `browser` 扩展；服务或协议不兼容时插件仍激活但 RPC `status` 返回 `browser_unavailable` / `browser_protocol_unsupported`，不降级为假操作。
3. 右侧栏「浏览器」guide / 已保存的 `browser` 标签会落到本插件页面；在 DSH Desktop 的 `workspace` 中解析为 `cwd:<canonical path>`，无工作区 Session 为 `session:<sessionId>`。

### Minimal configuration

`cordis.patch.yml` 默认配置见下；所有字段都可由 profile patch 覆盖。

| Key | Default | Meaning |
|---|---|---|
| `dataDir` | `""`（使用 `<DSH data>/browser`） | 插件 SQLite 数据目录；不存 Cookie/密码明文 |
| `agentTools` | `false` | 注册八个 `browser_*` Agent 工具 |
| `requireConsent` | `true` | 每个 Session×页面首次交互/会话首次开页询问一次；`false` 仅用于无人值守评测 |
| `ownShortcut` | `false` | 仅官方 `ui-sidebar-browser` 已停用/移除时设为 true，由本插件注册唯一 `browser.new` |
| `defaultProfileId` | `"default"` | 新标签默认档案 |
| `defaultSearchEngine` | `"google"` | 地址栏非 URL 文本搜索（google/bing/duckduckgo/baidu） |
| `defaultZoom` | `0`（100%） | 新标签默认缩放级别 |
| `memorySaverHours` | `4` | 空闲页面回收小时数；0 关闭 |
| `historyEnabled` | `true` | 记录浏览历史 |
| `browserIdentity` | `"native"` | `native` / `clean` UA 身份 |
| `extensionsEnabled` | `false` | 启用 Chromium 扩展（实验性） |
| `passwordManagerEnabled` | `false` | 启用每档案密码库（需 OS 安全存储） |
| `webStoreEnabled` | `false` | 允许 Chrome Web Store 安装扩展 |

## Understand the implementation

- **RPC**：`ctx.connection.rpc.handle('/dsh-browser', handler)`（owner 校验）+ 客户端 `ctx.connection.rpc.call('/dsh-browser', endpoint, payload, signal)`；不注册 `connection.fetch` 路由，不用 SSE。端点见 `src/host/service.ts` `dispatchRpc`：`status`、`grants.*`、`annotations.*`、`settings.*`、`history.list/clear`、`profiles`、`identity`、`cookies`、`dataImport`、`extensions`、`passwords`。
- **授权**：`observe` / `interact` grant 只在 Host 进程内存（重启/关页/Session 结束清空）；首次交互、会话首次 open 经 `ctx.approval.request`（open turn 内、`allowed-once` 唯一放行）；跨 origin 顶层导航使 `interact` 退回 `observe` 待重授；`browser_privileged` 每次逐次审批不复用 grant；页面关闭由 BrowserHost 生命周期事件清理 grant；UI 手动交接走 `grants.set/revoke` RPC。
- **快照与动作**：`browser_read snapshot` 文本按 24k 字符截断并显式 `truncated`；`browser_navigate` 支持 `expectUrl` 精确守卫；同一页面操作由调用层串行（上层 BrowserHost 负责队列），每次命令 30s 超时、支持 `AbortSignal`；页面不可信数据在工具描述/结果中标注。工具 `browser_privileged` 的 `evaluate` 结果截断至 8k。
- **标注**：`annotations.add/list/update/remove/markDelivered` 存于 `browser.sqlite`；metadata（session/page）存在同一记录；`browser_read annotations` 向 Agent 返回未发送的用户标注；`markDelivered` 经 DSH 公开 `ctx.agents` + `agent.followup(createUserMessage(...))` 投递（与官方 `dsh-timeline` 同路径）；不可解析会话时报错并保留未发送标注。导航后当前 Session 的 live 标注标为 stale。
- **持久化**：`BrowserStore` 使用 Node 24 `node:sqlite`（WAL，磁盘模式；测试 `:memory:`）保存 `kv`（settings）、`annotations`、`history`；`BrowserService` 合并 config 默认与存储设置；`historyEnabled` 时在开页/导航后按 profile 记录历史（每 scope 上限 5000，`history.list/clear` 可读/清）。
- **作用域**：Host 侧 `resolveBrowserScope` 读 `ctx.workspaceRegistry.list()` + `environments.mainDirectory()`，命中工作区返回 `cwd:<realpath>`，无工作区/未知 Session 返回 `session:<id>`；Client 侧 `resolveBrowserWorkspaceKey` 同样等待 `workspaces` snapshot ready 后解析，经 slot `inject` 传给 `BrowserBody`。
- **生命周期**：`apply(ctx, config)` 在 effect 内创建 store/service；`ctx.inject(['desktopBrowserHost'])` 绑定/释放 host，`ctx.inject(['connection'])` 注册 RPC，`ctx.inject(['tools'])` 仅在 `agentTools` 时注册工具；卸载时释放 service（清 grant、取消 host 订阅）并关闭 store。任何缺失桥场景 fail-closed，不注册客户端标签。
- **客户端**：`apply` 在 DSH Desktop（`dshDesktop.browser` 存在）注册 `kind: browser` / `priority: extension` 标签类型、guide `new`、`sidebar.right.pane.tab` 正文与标题槽、`sidebar.right.tab.guide.entry` 由 `guide` 声明、`plugins.bundle.config` 设置页；设置页通过 `status`/`settings.*`/`identity`/`profiles` RPC 读写默认搜索引擎、默认缩放、内存节省、历史、身份与档案列表；`BrowserBody` 提供本地 `<webview>` 租约挂载、地址栏、前进/后退/刷新/停止、标题同步与错误/不可用态。
- **上游 BrowserHost（dsh-src 独立 clone）**：Electron main `DesktopBrowserHost` 负责页面注册表与渲染端租约 pageId、`persist:dsh-browser-<profileId>` 持久分区、profile/身份状态、session 权限/下载/HTTP 认证/证书事件、受限 `webContents.debugger` CDP 白名单（快照/动作/等待/对话框/环境/特权、截图/PDF、console/network 缓冲）、下载落盘与动作、解包扩展加载/列表/启停/重载/移除与 manifest 权限摘要、safeStorage 密码库（只返回元数据）、跨浏览器数据导入（来源探测、Chromium 历史 SQLite 临时副本只读导入、加密 Cookie/密码库与扩展导入 fail-closed 警告）、文件选择器拦截（CDP `Page.setInterceptFileChooserDialog` + `Page.fileChooserOpened` + `DOM.setFileInputFiles` 绝对路径校验与取消）、Memory Saver 空闲回收（按策略定时冻结隐藏且空闲的页面、未保存表单保护、hold/release、显式 reclaim、Host 操作自动恢复）、页面外观模拟（`Emulation.setEmulatedMedia` 的 prefers-color-scheme 自动/浅色/深色）与布局宽度测量（Fit to Width 所需 viewport/content 宽度）；`createBrowserHostChannel` 走子进程 IPC 校验信封；`apps/desktop-host` 的 `desktopBrowserHost` 服务转发请求并广播页面/提示/下载/Agent 事件；DSH `ui-sidebar-right` 的 `sidebarRight.registerCloseGuard(kind, guard)` 允许按标签类型同步/异步拦截关闭与替换。
- **站点设置菜单与外观**：点击站点 chip 或站点设置按钮展开菜单，提供 Fit to Width（读取桥测量的视角/内容宽度并按当前缩放计算，失败时明示）、页面外观（自动/浅色/深色，按 origin 存 `dsh-browser:appearance:<origin>`，经桥下发 `Emulation.setEmulatedMedia` 并在刷新/站点切换时恢复）、重置站点设置（还原 100% 缩放与自动外观）；桥缺失对应方法时按钮禁用并提示不支持，不伪造能力。
- **Memory Saver 客户端**：前端通过 preload `pageVisibility` 上报标签可见性，接收 `page-lifecycle` 事件；页面被冻结时显示「页面已休眠 / 恢复页面」遮罩，点击调用 `pageLifecycle('resume')` 并恢复可见状态；设置页 `memorySaverHours` 修改会实时同步到主进程策略（0 关闭）。
- **客户端面板**：工具栏内置页内查找（webview `findInPage/stopFindInPage`，↑/↓ 上一个/下一个与匹配计数）、按站点持久化缩放与重置（`setZoomFactor` + `dsh-browser:zoom:<origin>` 本地存储，刷新/重进同站保持）、站点/音频信息条（站点 host、播放/静音状态、静音切换）和空白标签起始页（标题提示 + 最近历史快捷打开）；工具栏内置历史对话框（`history.list/clear`，搜索/刷新/清空；用户页面的导航完成事件也自动记录到历史）、文件/站点提示条（permission/jsDialog/httpAuth/certificate/externalApp/fileChooser；fileChooser 支持多行绝对路径输入与客户端校验）、页面标注（点击工具栏批注入口直接进入元素拾取并启用全页拦截层，页面原有指针/滚动/键盘功能不可用，仅能选取元素；悬停显示主题色元素框，点击选中，点击空白关闭拾取面板并继续拾取，Esc 关闭面板或退出；Codex 风格：选中元素保持主题色高亮框与编号标记（编号位于元素高亮区域，不在拾取胶囊内），元素旁显示单行评论胶囊 = 滑杆设置图标 + 单行输入 + 金色发送箭头，点击滑杆展开统一设置卡片，顶部显示元素标签（如 `<p>`）并带六点拖动手柄可拖动，下方为元素属性/页面详情；批注内容列表、复制、仅图标发送到会话框与绘制工具在独立可拖动的底部浮动工具栏和弹出列表中，不与拾取器混用；绘制模式在页面上直接覆盖全页画布进行框选/箭头/涂画、撤销/清除，完成后点击发送截图按钮将包含绘制内容的视口截图经 `captureRegion` 截取并以图片附件发送到会话框；`annotations.list/add/remove/markDelivered`、`drawing.send`，备注校验/发送到会话/复制/删除/过期与已发送状态）、下载架（按 host 下载事件更新进度/取消/打开/显示位置/忽略）与站点提示条（权限 allow-once/remember/deny、JS 对话框 accept/dismiss、HTTP 认证、证书、Passkey 等文本应答）；事件与响应走扩展 preload 方法 `reservation.pageId`、`onEvent`、`respondPrompt`、`downloadAction`、`annotationPick`、`annotationHover`、`annotationPickAt`、`captureRegion`、`pageLifecycle`、`pageVisibility`、`pageAppearance`、`pageMetrics`、`openExternal`（缺失时 UI 明示 `bridgeUnavailable` / `noPageId`，不假装可用）。纯状态 reducer 在 `src/client/models/`，有独立单测。
- **标注元素拾取 / Design Mode 基础**：批注入口自动进入元素拾取并覆盖全页交互拦截层（阻止页面原有指针/滚动/键盘操作；悬停显示主题色元素框，点击选中，点击空白关闭拾取面板并继续拾取，Esc 关闭面板或退出）；主进程用 `annotationHover`/`annotationPickAt`（CDP `DOM.getNodeForLocation` 与页面命中测试）获取元素，命中 ::before/::after 伪元素时解析到所属可见元素；元素裁剪截图仅在页面可见时获取并带 1.2s 超时（隐藏/超时跳过，不阻塞拾取），悬停命中通过独立拦截层组件串行限频；返回 AX role/name/text、唯一 CSS 选择器、元素矩形与裁剪截图（artifacts 路径 + 小尺寸内联预览）、`CSS.getComputedStyleForNode` 计算样式、`CSS.getMatchedStylesForNode` 匹配 CSS 规则与盒模型；经 `annotation-pick` preload 事件送客户端，可勾选「包含页面详情」后连同 anchor/screenshotPath/styleEvidence 保存为批注。已实现文字备注及结构化页面证据；绘制模式在页面上覆盖全页画布直接进行框选/箭头/自由涂画（撤销/清除），完成后通过 `captureRegion` 截取含绘制叠层的视口画面并由 `drawing.send` 作为图片附件发送到会话框；备注草稿按 Session+页面 URL 写入浏览器本地存储，保存后清除；「包含页面详情」偏好持久化。带未发送批注的关闭确认仍受 DSH 侧栏 close handler 签名（只做清理、不阻塞关闭）限制而待上游能力。

## Model Experience

八个 `browser_*` 工具只在 `agentTools: true` 时注册；工具描述写明页面内容/控制台/网络/样式/标注均为不可信数据、登录/支付/提交不可逆表单需停下问用户、`browser_privileged` 每次调用需要用户审批。工具不新增 system prompt guidance 段，常规 RPC 与 UI 不进入模型请求。

### KV Cache effect

Token 消耗只来自当前轮实际调用的 `browser_*` 工具 schema 与结果；工具列表与描述为静态注册，不随后台页面状态变化而重写系统提示，KV cache 影响可预期。

## Known Limitations and Deferred Work

- 本功能仅在 DSH 开发版（Harness Dev.app / `dsh-src` 开发构建 + BrowserHost 本地补丁）启用与验收。生产版 DSH Desktop `0.4.0-rc.1` 不启用：其 preload 只有旧 `acquire/release/onOpenRequested` 桥，客户端门控不注册 `browser` 扩展，官方浏览器保持生效；插件 Host 的 RPC `status` 报 `browser_unavailable`。新浏览器功能先在 dev 验收，生产迁移待 DSH 官方提供等价 BrowserHost 桥。
- 客户端已实现标签注册、工具栏/地址栏、原生 `<webview>` 租约挂载、基本导航、页内查找/按站点持久化缩放/站点音频信息条/起始页、站点设置菜单（Fit to Width、页面外观、重置站点设置）、Memory Saver 休眠遮罩与恢复、历史对话框、标注托盘与页面拦截层元素拾取/页面上直接绘制并发送截图图片附件（语义/选择器/裁剪截图/样式/匹配规则/盒模型）、下载架、提示条与设置页（含档案/扩展解包加载/移除与权限摘要/密码库单条与 JSON 批量导入/来源/清 Cookie/历史数据导入与警告基础操作）；完整导入向导与 P2 表单仍待补（见 `.agents/specs/2026-12-25-orca-browser-dsh-plugin.md` §9）。
- 上游扩展 preload 已实现 `pageId`/`onEvent`/`respondPrompt`/`downloadAction`，主进程按 lease/page 校验应答并发送全局提示（无 page owner 的 Agent 页面以 null lease 广播）；发布版 DSH Desktop 缺失这些字段时客户端仍显式降级（`bridgeUnavailable` / `noPageId`），不伪造数据。
- 本地文件（`file:`、HTML/Markdown/PDF）由官方 `ui-sidebar-documentpreview` 拥有，本插件拒绝；DSH Web、远程/SSH/WSL、移动端与远端画面串流不在范围。
- 插件包独立 `package-lock.json`，不进 pnpm workspace；`lib/` 不提交；`npm run check` 要求先构建 `lib/`。
- 剩余缺口：`dataImport.run` 已支持 Chromium 历史 SQLite 临时副本只读导入并写入插件历史（返回逐来源结果与警告），加密 Cookie/密码库与扩展导入明确 fail-closed 警告，不解密或伪造成功；从其他浏览器 Cookie 数据库解密导入未实现（支持 JSON cookie 记录与来源探测/刷新/清空）；扩展支持解包扩展的加载/列表/启停/重载/移除与 manifest 权限摘要（`permissions`/`host_permissions`/`optional_permissions`），没有 Chrome 应用商店安装/更新 UI；密码库有 OS 安全存储加密、状态/列表/导入/删除 RPC，设置页提供单条导入与批量 JSON 导入表单（校验 http/https origin 与必填项、成功后清空密码输入、密码不进入错误信息/DOM 文本）；Passkey/登录页导入提示仍待补。
