# 浏览器

为 DSH Desktop 提供本地 Chromium 浏览器标签，并用 kind 接管机制替换官方右侧栏浏览器。

## 能做什么

- 右侧栏「浏览器」guide 与已保存的 `browser` 标签落到本插件；`kind: browser`、`priority: extension`，官方 builtin 被接管；官方仍在时沿用其 `browser.new`。
- 本地 `<webview>` 租约挂载与基本地址栏/导航；页面状态、提示、下载由 Electron main 经 preload 桥提供。
- 上游改版（独立 DSH 仓库）：Electron main BrowserHost 提供持久 profile 分区、受限 CDP 代理、权限/JS 对话框/HTTP 认证/证书/下载/上传/剪贴板/身份/基础解包扩展与 safeStorage 密码库；Host 进程提供 `ctx.desktopBrowserHost` 服务桥。
- 设置页通过 `/dsh-browser` RPC 管理默认搜索引擎/缩放/历史/身份、档案列表与默认/创建/删除、扩展解包加载/列表/启停/重载/移除与权限摘要、密码库单条与批量 JSON 导入/状态/列表/删除、浏览器 Cookie 来源探测/摘要/清理、数据来源探测与 `dataImport.run`（历史导入结果/警告；加密 Cookie/密码库与扩展导入 fail-closed 警告）。
- Agent 工具（默认关闭，`agentTools: true` 开启）：`browser_tabs/read/act/navigate/wait/dialog/env/privileged`。
- 会话×页面授权与逐次特权审批；未发送标注的保存与投递。
- 标注 / Design Mode：点击批注入口自动进入元素拾取并启用全页交互拦截层（阻止页面原有指针/滚动/键盘操作，仅允许选取元素；悬停显示主题色元素框，点击空白关闭拾取面板并继续拾取，Esc 关闭面板或退出）；指针悬停/点击经 `annotationHover`/`annotationPickAt` 命中元素（命中 ::before/::after 等伪元素时解析到其所属的可见元素；元素裁剪截图仅在页面可见时获取并带 1.2s 超时/单飞保护（隐藏或超时跳过，不阻塞拾取）；悬停命中由独立拦截层组件串行限频更新，避免整页重渲染卡顿；节点失效或无可见区域时 fail-closed 并给出重试提示）、元素 AX 语义/文本/唯一 CSS 选择器/矩形、裁剪截图与内联预览、计算样式/匹配 CSS 规则/盒模型；勾选是否包含页面详情（偏好持久化）并保存为结构化批注；备注草稿按 Session+页面 URL 本地持久化并在保存成功后清除。页面绘制模式在全页覆盖画布上直接框选/箭头/涂画、撤销/清除，完成后点击发送截图按钮经 `captureRegion` 截取含绘制叠层的视口画面，再由 `drawing.send` 保存为图片附件发送到会话框。
- 历史记录：用户页面导航完成事件与 Agent 开页/导航都写入插件 `browser.sqlite`；设置页与页内托盘通过 RPC 读写。
- 工具栏 P1：页内查找（`findInPage/stopFindInPage`、匹配计数、上一个/下一个、Esc 关闭）、按站点持久化缩放与重置（`setZoomFactor` + 本地存储，刷新保持）、站点/音频信息条（站点 host、播放/静音状态、静音切换）、空白标签起始页（最近历史快捷打开）。
- Memory Saver：主进程按 `memorySaverHours` 策略定时回收隐藏且空闲页面（`Page.setWebLifecycleState` 冻结；未保存表单保护；held 页面跳过；`memory.reclaim` 可显式回收；Host 读取/导航等操作自动恢复）；客户端经 preload `pageVisibility` 上报可见性，收到 `page-lifecycle` 时显示休眠遮罩与「恢复页面」按钮；设置变更实时同步主进程。
- 站点设置菜单：站点 chip/按钮展开，含 Fit to Width（经桥 `pageMetrics` 读取 CSS 像素布局宽度，模型 `fitZoomFactor` 计算并钳制）、页面外观（自动/浅色/深色，按 origin 存 `dsh-browser:appearance:<origin>`，`pageAppearance` 经 CDP `Emulation.setEmulatedMedia` 覆写/清除 prefers-color-scheme）、重置站点设置；桥缺能力时按钮禁用并提示。
- UI/交互层级：浏览器标签采用单行 DSH 官方几何工具栏（28px 图标按钮/38px 行高/8px 圆角），站点信息收进地址栏左侧图标触发的浮层；工具栏仅保留批注入口与更多菜单，其余操作按 Orca 分组放入 `⋯` 菜单（含内联缩放、适应宽度、外观/视口尺寸/配置文件/扩展程序子菜单、硬刷新、DevTools、默认浏览器打开、历史、站点设置等）；查找、历史、提示、下载、错误 toast 均为页面内浮层。批注采用 Codex/Orca 风格：点击批注入口直接进入元素拾取模式（无需再点一次选择按钮）并覆盖全页拦截层，页面原有指针/滚动/键盘操作被阻止，只能选取元素；悬停显示主题色元素框，点击选中，点击空白关闭拾取面板并继续拾取，Esc 关闭面板或退出；选中元素显示主题色高亮框与编号标记（编号位于高亮区域，不在拾取胶囊内），元素旁显示单行评论胶囊（滑杆设置按钮 + 单行输入 + 金色发送箭头），点击滑杆展开统一设置卡片（顶部元素标签 + 六点拖动手柄可拖动卡片，下方可滚动属性、包含页面详情、元素详情折叠、清除所选）；绘制模式直接在页面上覆盖全页画布绘制框选/箭头/涂画（撤销/清除），完成后点击仅图标发送按钮通过 `captureRegion` 截取含绘制叠层的视口画面，经 `drawing.send` 存为图片附件发送到会话框；已保存批注内容列表、复制、仅图标发送到会话框在独立底部浮动工具栏与列表中；界面颜色、字体与圆角全部使用 DSH 主题令牌（warn 语义用于金色强调，背景/分隔/阴影使用层与 elevation 令牌），无硬编码颜色。
- 数据导入：上游 `dataImport.run` 接受 `dataTypes`（history/cookies/passwords/extensions）、`browsers` 过滤、`limit` 与显式 `paths`；Chromium 家浏览器 Profile 的 `History` 以临时副本（含 -wal/-shm 旁文件）只读打开并用 `node:sqlite` 读取 http(s) URL/标题/访问时间（Chrome 时间戳转 Unix ms），不改动源库；Cookie/密码库明确返回 `skipped` + `browser_import_encrypted_store` 警告，扩展导入返回 `unavailable` + `browser_import_extensions_unavailable`，Safari 历史/缺失库/读取失败同样逐项结果与警告；插件 Host 把 `entries` 写入 `browser.sqlite` 的 `data-import` scope（按默认档案、最多 5000 条），响应只回计数、逐来源结果与警告（不回传 entries）。设置页提供导入类型选择、执行导入与结果/警告块，旧桥缺 `run` 时 fail-closed 报 `browser_capability_unavailable`。
- 未发送批注关闭确认：上游 `ui-sidebar-right` 新增 `registerCloseGuard(kind, guard)`（同步/异步 boolean，false 保留标签，允许后校验当前标签仍存在再执行 cleanup 与 commit，替换标签路径同样经过守卫）；插件 `tabClose.ts` 维护每个标签的未发送批注计数、挂载确认订阅与 `window.confirm`/fail-closed 回退，`BrowserBody` 挂载时即加载会话批注并渲染应用内确认框（保留标签/仍然关闭），标签卸载清理计数。
- 文件选择器提示：上游 `ensureDebugger` 启用 CDP `Page.setInterceptFileChooserDialog`，收到 `Page.fileChooserOpened`（mode/backendNodeId）后发出 `fileChooser` 提示；接受时校验 1–5 个绝对存在的文件路径（单文件模式最多 1 个），通过已白名单的 `DOM.setFileInputFiles({files, backendNodeId})` 写入页面文件输入；取消/超时/非法路径用空 files 清空并释放选择器（不使用 Electron 44 不存在的 `Page.handleFileChooser`）。客户端 `PromptBar` 对 fileChooser 渲染多行路径 textarea，`parseFileChooserPaths` 校验绝对路径/数量/去重并在非法时保留提示显示错误。
- 扩展管理：上游 `extensions.add/remove` 支持输入绝对路径加载解包扩展、移除已登记/已加载扩展；`extensions.list` 读取扩展目录 `manifest.json` 返回 description 与 permissions/host_permissions/optional_permissions 摘要（不把任意文件内容透出，仅白名单字段）；设置页展示权限摘要并提供加载路径输入与移除按钮，旧桥缺方法时 fail-closed 报 `browser_capability_unavailable`。
- 密码库导入表单：设置页提供单条表单（origin/username/password/label）与批量 JSON（数组、`entries`/`passwords` 包装或单对象，最多 5000 条），模型校验 http/https origin 与必填项，错误只返回稳定错误码不包含凭据；成功后清空密码/JSON 输入并刷新列表；成功提示通过 `runDomain` 返回消息修复（Cookie 摘要/清空提示同样生效）。
- 其他：查找已修正 Electron `findNext` 语义（首次查询 `findNext:true`，下一个/上一个 `findNext:false`）；新增 owner RPC `viewport` 预设切换与上游 preload `openExternal`（仅凭据-free HTTP(S)）。
- 尚待补：完整导入向导（Cookie 数据库解密等）/Chrome 应用商店安装/Passkey 与登录页导入等。
