# DSH 官方右侧栏调研

日期：2026-12-17
运行时：DSH `0.3.0-rc.3`（运行中进程 `Runtime.getVersion`）
范围：只调研官方右侧栏的职责、功能、样式、布局、结构和扩展契约；不改主页实现，本文件是主页右栏组件设计的依据。

后续决定（2026-12-17）：用户确认方向是 **Matter 可复用的前端组件**，其他 Matter 功能共用；开关放在主面板 header，与官方落点对齐。设计见 [Matter 可复用右侧栏组件设计](./2026-12-17-matter-right-rail-design.md)。

## 1. 结论先行

1. **官方右侧栏不是通用摘要侧栏，而是每个 Session 一份的停靠式工作区。** 它承载文件、终端、浏览器、文档预览、Timeline、评审和计划等“做事的工具”；布局状态按 Session 隔离持久化。主页若只展示选中会话的概览、工作树和活动，直接照搬整套 dockkit 的复杂度不值得。
2. **主页激活时，官方右侧栏根组件不会显示。** `RightbarRoot` 用 `usePanelInfo(info => info.activePanelId === null)` 决定 `visible`，`ctx.sidebarRight.mounted` 在“global panel 取代 main”时也是 `undefined`。`ctx.sidebarRight` 的命令只服务屏幕上的 Session，无 Session 时应调用会抛错，因此主页当前不能用官方 controller 或 `rightbar` 单槽来挂载自己的右栏。
3. **官方能够被第三方复用的是 tab 类型注册协议和操作面，不是可以直接放进别处的 React 组件。** 第三方可用 `ctx.sidebarRightTabs.register` 加 tab definition，再注册 `sidebar.right.pane.tab` 的 keyed 槽；这仍然要求官方 Rightbar 在该 Session 的 conversation 画面中显示。
4. **官方右栏的视觉非常克制：** 没有单独的 header 行，顶部就是 38px 的 tab strip；面板使用页面的 `bg-base`，不铺高一层卡片背景；用左侧 0.5px 边线、28px tab chip、少量 hover 填充和 4px 间距形成层次。宽度拖拽、fullscreen、窄屏自动全屏都是整套布局的一部分。
5. **已确认的后续方向：** 做 Matter 可复用的 `RightRail` 组件，主页与以后其他 Matter 主面板共用，自建状态与 React 组件；结构、间距和状态参照官方右栏，但不复制 dockkit 引擎，v1 不支持 floating/split。官方真正的文件、终端、浏览器 tab 仍回到会话中打开。若产品要求主页里直接操作官方文件/终端标签，需要先改上游契约或接受复制整套右栏的高维护成本。详见[设计文档](./2026-12-17-matter-right-rail-design.md)。

## 2. 调研材料

主要来源（均来自安装包 `/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/`）：

- `dsh-client-ui-sidebar-right/README.md`：职责、表现形态、状态、扩展 seat、`ctx.sidebarRight`、Tab domain、guide、已知限制。
- `dsh-client-ui-sidebar-right/src/client/index.ts`：注册、on-screen Session 选择、`rightbar` / `rightbar.session` seats。
- `.../shell/RightbarRoot.tsx`、`.../shell/SidebarRight.tsx`、`.../shell/SidebarRight.module.css`：显示条件、DOM 属性、控制条、样式。
- `.../service.ts`、`.../stores.ts`、`.../tab-domain.ts`、`.../tab-registry.ts`：操作面、状态、持久化、类型注册。
- `dsh-client-ui-layout/src/client/columns.ts`、`AppFrame.tsx`：列宽计算和 rightbar 轨道。
- `dsh-client-ui-dockkit/README.md`、`.../components/dockkit.module.css`：pane/tab/split/float 交互和样式。README 明确称它为 **Internal engine**，导出可能随版本改变。
- 以下包的 definition、slot 注册与 README：`dsh-client-ui-sidebar-files`、`dsh-client-ui-sidebar-terminal`、`dsh-client-ui-sidebar-browser`、`dsh-client-ui-sidebar-documentpreview`、`dsh-client-ui-plan`、`dsh-client-ui-deliverables`、`dsh-client-ui-schedule`、`dsh-client-ui-subagent`、`dsh-timeline`、`dsh-experimental-session-inspector`、`dsh-experimental-client-ui-forge`。

## 3. 功能

### 3.1 一个 Session 一份右侧工作区

- 官方 README：右侧栏是“where the docking kit meets this product”，布局本身归 dockkit，这一包负责文案、tab kind 含义、默认页、挂载点和插件接口。
- 每个 Session 独立 `SurfaceState`：dock 的 layout、history、minted 计数，和当前选择、展开模式、split 比例、浮动面板矩形一起保存。跨 Session 切换不共享布局。
- 初开时是收起且空的。展开时 pane 始终有至少一个 tab（默认页或 guide）；最后一张 docked tab 关闭时整个右栏收起；空 pane 会被合并；没有独立的“关闭 pane”手势。浮动面板不受 docked 根收起影响。
- 官方没有右侧栏全局设置页或 Config。偏好/状态存在于：每 Session 的布局存储、快捷键、guide 的进程内 pin 选择、页面 tab 自己的内容恢复。设计主页右栏时不应假设有一个可读写全局 sidebar 配置的地方。

### 3.2 用户能做什么

| 能力 | 官方行为 |
|---|---|
| 展开/收起 | 会话 header 的 corner seat 有展开按钮；展开后顶部右侧 pane 的 strip 末尾有收起按钮。收起后右列不占宽度，只有 header 按钮能重新进入 |
| tab 管理 | 点击 chip 激活；关闭按钮、中间键、右键菜单；菜单含关闭当前/其他/右侧（同一 pane） |
| 新建标签 | strip 末尾的 add 控制在 pane 没有 guide 时画出；打开该 pane 的 guide。页面也可经 guide 条目或 `openTab(kind)` 打开 |
| 调整宽度 | 普通（push）模式的右栏左边有拖拽手柄；拖拽改变共享的右栏宽度偏好；全屏/收起时不显示 |
| 拖动与移动 | 拖动 tab 可调序、移到另一个 pane、拆出一个 pane，或拖出为浮层 |
| 拆分 | 最多两个横向 pane，初始等宽，分隔可在 20%–80% 之间调整；宽度不足或已达两个时，split 返回 disabled 并给出可聚焦原因 |
| 浮动面板 | 拖动后浮层有自己的矩形、z 序、标题和 tab；可 dock 回 docked 列；关闭浮动 tab 不影响 docked 列 |
| 全屏 | panel 控制可切换 fullscreen；同一 content tree 换 presentation 不重挂 tab；窗口视口小于 768px 时自动 fullscreen；窄屏退出 fullscreen 会关闭面板，变宽不会自动重开 |
| 快捷键 | 官方注册 toggle、split、fullscreen、page close/refresh 等命令；同一有效绑定显示为 tooltip/aria 提示。split/fullscreen 需焦点在可见 dock pane |
| guide | guide 是“入口页”，不是固定菜单：条目来自各 tab 类型的 `guide` 声明；当前 pane 只一个 guide，add 控制只在没有 guide 时出现 |
| 关闭保护 | tab 类型可按 kind 注册关闭处理器；关闭或替换时同步保留资源清理所需信息；处理抛错则保留 tab。收起、切换 presentation、插件卸载不会触发 close handler |
| 后台生命周期 | `openTabs` 发布所有已保存/已采纳 Session 的打开 tab 元数据；`keepMounted` 可把访问过的 tab body 跨收起、Session 切换和 docking 保持挂载；浮层在 foreground 且 Screen 允许时可保持 |

### 3.3 导航与去重

`ctx.sidebarRight` 的公开入口分四组：

- 内容：`openResource(address, options)` 打开 `dsh-resource://…`，由注册的 patterns/priority/canOpen 选中类型；`openTab(kind, options)` 由 kind 打开 page；`openContent(kind, content, options)` 传递临时 navigation 参数。打开 docked tab 会展开右栏；打开到 float 保持列的展开状态。
- 控制：`close(tabId)`、`hide(tabId)`、`toggleExpanded()`、`enterFullscreen()`、`exitFullscreen()`、`focus(tabId)`、`split(paneId?)`、`float(tabId, rect?)`、`dock(paneId)`。多数修改进入 linear history，一个用户意图一条记录。
- 查询：`active()`、`isExpanded()`、`isFullscreen()`、`mounted`、`openTabs`、`focusedTarget(element?)`、`commandTarget(element?)`、`isTargetCurrent(target)`、`tabsIn(sessionId)` 等；没有公开的 layout snapshot、可持久化 mutation 或按地址查询。
- 所有权：`registerCloseHandler(kind, handler)` 和 `tabDomain` 给 tab body 使用；tab 的 `actions` 总指向它所属的 Session，所以切 Session 后仍落回原处。`openTabs` 的启动发现只读存储，不打开内容、不激活 Agent。

去重规则：同一 Session、同一 kind 和 contentId 的资源已在任意 host 时聚焦已有标签（`revealIfOpened:false` 可取消 reveal）；普通 page 在目标 pane 内按 kind 去重；`replaceTab` 优先于 `paneId` / `preferNewPane`，`destination: 'sidebar' | 'float'` 优先于 placement。`preferNewPane` 先尝试 split，失败才回原 pane。

### 3.4 内置 tab 类型（本机安装源码统计）

其他包共 11 个包、13 个 `sidebarRightTabs.register` 声明；再加上 sidebar-right 自己经同一 registry 注册的 `guide`，合计 12 个包、14 个类型。下表包含 guide 作为上下文；具体是否激活取决于 profile 的 bundle。

| 包 | kind / 入口 | 做什么 |
|---|---|---|
| sidebar-right | `guide` | 起始页；由 guide entries 组成，本身没有自己的文案；零个或两个以上 guide entry 时作为默认页 |
| sidebar-files | `files`（有 guide entry，order 10） | 浏览 Session 工作区文件树、搜索、文件跳转；可为 pane 内预览提供树 |
| sidebar-terminal | `terminal`（multiple，guide entry order 20） | 在 Session cwd 中选择 shell、运行命令、重启后恢复进程、重命名 tab；关闭 tab 请求终止进程 |
| sidebar-browser | `browser`（multiple，guide entry order 30） | Web 用 iframe + 应用历史，Desktop 用 Electron webview；不注入 Node/Electron 权限 |
| sidebar-documentpreview | `text`（resource fallback）、`compaction-summary`（builtin） | 文本/代码/图片/PDF/表格等预览、渲染器选择、wrap、刷新；有 header/empty 扩展槽 |
| plan | `plan`（resource pattern `dsh-resource://plan/**` 等） | 审批前审阅计划；从对话自动打开或从已完成 Turn 的卡片重开 |
| deliverables | `changes-review`（resource pattern） | 完成 Turn 的改动文件卡片 / 显式交付；打开该 Turn 的 review tab |
| schedule | `scheduleTask` | 与自动化任务页共用任务编辑、已保存投递、删除和会话跳转 |
| timeline | `timeline`（extension，guide entry order 50） | 当前 Session 的任务树、进度和 timed reports |
| experimental session inspector | `session-inspector-log`（guide entry order 60） | 原始 Session log / Chat group；开发工具 optional |
| subagent | `subagentchat`（resource pattern） | 在右栏阅读本地子智能体对话 |
| experimental forge | `forge-changes`、`forge-review`（resource pattern） | 改动请求/评审的 diff、评论、提交、审查；支持 keepMounted |

已确认的 guide entries 来自 files（order 10）、terminal（20）、browser（30）、timeline（50）、session-inspector（60）五个 provider；当前 profile 实际装上哪些取决于 bundle。

因此右栏不是“聊天详情”的另一种排版，而是 **多类型、可路由的 Session 工具容器**。设计主页右栏时应明确：是只做主页自己的少量概览 tab，还是要承载上述官方类型。

## 4. 样式

### 4.1 视觉结构

- 没有单独 header。右栏顶部整个是一条 tab strip；从左到右为：tab chips → add（仅该 pane 无 guide 时）→ split → 顶部右 pane 的 fullscreen ↔ 收起。控件在窄 pane 里不压缩、不裁切；只有 chips 先让位。
- 右栏本身是“页面的一列”，不是卡片：取页面 `--dsw-alias-bg-base`，不是 `bg-layer-1` 或带阴影的 enrichment surface。只有 float 使用 `--dsh-dockkit-float-*`、`--dsw-elevation-prominent` 等 elevation。
- 使用左侧 0.5px 边框 `--dsw-alias-border-l4` 与主区隔开。pane body 直接贴到 strip 下缘，由内容管理自己的内边距；滚动条是主题内 scrollbar token，不画一条自设轨道。
- tab chip：高 28px，最小宽 80px、最大 170px，padding 0 10px，radius `--dsw-radius-sm`，普通文字 `label-secondary`，active 文字 `label-primary` + `--dsw-alias-markdown-tag` 背景；hover 是 `interactive-bg-hover`。strip 高 38px（28px 内容 + top 10px），左右 10/6px，gap 4px。
- 控制按钮是 28px 方块，radius sm，透明底，hover interactive；有 focus ring、tooltip 和 shortcut aria 文本。折叠后 docked 项 `aria-hidden`，浮层若存在仍可达。
- float 面板整体用 radius-panel、prominent elevation、hairline border，有独立的浮动矩形/层叠；docked surface 不用这些“浮起来”的样式。
- 简洁的 guide 用每个 provider 的图标 + 标题；条目多时自动省略 description。

### 4.2 设计 token 与可复用边界

官方右栏使用的 token 类别（不是完整清单）：

- 文字：`--dsw-alias-label-primary/secondary/tertiary/caption`
- 表面：`--dsw-alias-bg-base`（docked pane body）、`--dsw-alias-markdown-tag`（active tab）、`--dsw-alias-interactive-bg-hover`、floating 用 `--dsw-alias-bg-layer-2` 和 elevation
- 边框：`--dsw-alias-border-l4`（rightbar 边）、`l2/l3`（菜单/分隔/边框）
- 圆角：`--dsw-radius-sm`（tab/按钮）、`md/lg/panel`（浮层、卡片、面板）
- 品牌/状态：`--dsw-alias-brand-primary`、`--dsw-alias-state-warning...` 等；右栏自己的 reveal 用 `--dsw-specific-sidebar-right-flash`，guide 用 `--dsw-specific-guide-hero`
- 文字尺寸：`--dsh-content-font-size-secondary` 或 `--dsw-font-*` 组合；spacing 多数是字面 px（26/28/32/80–170 等）与少量布局变量。
- 平台：原生 fullscreen 用 `--dsh-windows-titlebar-height`、`--dsh-windows-content-radius` 和 macOS `--dsh-dockkit-strip-inline-start` 避让；未读要保留同样变量就不能硬编码窗口内缩。

官方 `dsh-client-ui-primitives`（`StateDot`、Tooltip 等）、`dsh-client-ui-dockkit` 与 sidebar-right 都明确要求其它 Client 包不要直接 import。可照官方样式复制小型 CSS/geometry；`dsh-client-ui-dockkit` 的 README 更把导出标为 Internal engine，不应作为稳定依赖。

## 5. 布局

### 5.1 框架级的三列

`dsh-client-ui-layout/src/client/columns.ts`：

- `SIDEBAR_DEFAULT = 280`、`SIDEBAR_MIN = 264`、`SIDEBAR_MAX = 420`，窗口宽度 < 1024 自动收起到 56px rail（另有抽屉断点 768）。
- rightbar：`RIGHTBAR_MIN = 300`，初次偏好 `0.45 * viewport`，拖拽上限 `0.7 * viewport`；同时保留 `CENTER_MIN = 400`。可用空间不够 300 时 rightbar 列直接消失，而不是继续挤压中心。
- 普通（push）模式右栏宽由 `--dsh-sidebar-right-panel-width` 驱动；`layout.openRightbar(track, fullscreen)` / `closeRightbar()` 由右栏 seat 上报给 layout，AppFrame 才有对应列。全屏时内容覆盖 viewport、左侧仍保留正常轨道。
- 视口 < 768 自动 fullscreen；manual fullscreen 与自动态分开，退出 auto fullscreen 会关闭 panel。
- 这些是 JS 常量，不是设计 token；主页自己有三栏时不能原样套用 0.45 宽度：在 1470px 窗口里，官方左栏 280 + rightbar 661 只剩约 529 给中栏，已经没有项目栏和会话卡片列的空间。

### 5.2 槽层级与所有权

实时 `Slots.listSubTree` + 源码对应的层级：

```text
root
└─ rightbar                         single / root / occupied by RightbarRoot (sidebar-right)
   └─ rightbar.session              single / session / occupied by RightbarSeat
      ├─ sidebar.right.pane.tab     keyed / session   (one tab body by type id)
      └─ sidebar.right.pane.tab.title keyed / session (optional custom title)
```

另有 `sidebar.right.tab.guide.actions`（root list）、`sidebar.right.tab.guide.entry`（session keyed）、`sidebar.right.tab.guide`（session chain）、`sidebar.right.tab.menu.item`（session list）作为扩展 seat。README 明确说目前没有 pane-level actions 或 collapsed state controls 的 seat。

`RightbarRoot` 为每个 Session 保留独立 subtree，只给“当前 foreground 且 `activePanelId === null`”的 Session `active=true`；它用 `SessionProvider` 包住处再 `renderSlot('rightbar.session', ownerProps)`。`rightbar` 是 single 槽，已有 RightbarRoot，占用为第二个 OCCUPANT 不是扩展路径。`conversation.session` 是 Session 正文，`dsh-client-ui-session-panel` 并不占用右栏，不能拿它替代。

### 5.3 源码级的显示条件（主页的关键限制）

- `RightbarRoot.tsx:35`：`const visible = usePanelInfo(info => info.activePanelId === null)`；第 22 行 `active = visible && view.selected`。
- `index.ts:171-182`：只有 `layout.panelInfo...activePanelId === null` 时才把 selected Session 交给 `show()`；否则 `show(undefined)`。
- `service.ts:224-234`：`mounted` 的文档明确说 global panel 替换 main column 时是 `undefined`；命令基于 adopted store 和 on-screen Session，无 Session 时抛错。
- 因此只要主页仍以 `main` 的 `workspace-hub` 面板显示，官方 `RightbarRoot` 就不绘制右栏，不能通过 `ctx.sidebarRight.openTab` 让它出现。

### 5.4 响应式/无障碍要点

- 全屏/窄屏期间右边 panel 宽 `calc(100vw + 1px)`，让左 divider 落在视口外；normal 重新进入时恢复右栏轨道。
- 窄屏自动 fullscreen 不改变手动 mode；回到宽屏只恢复普通轨道，不自动重开用户已关闭的面板。
- 拖拽是 pointer 语义；tab strip 遵循 WAI-ARIA tabs with manual activation：左右箭头在 chips 间移动焦点不激活，Enter/Space 激活，Home/End 两端；右键菜单是 tab chip 的 secondary press，Escape 关闭且焦点回到原 chip。
- 收起时 docked 面板 `aria-hidden`；focus 保留/恢复规则覆盖关闭、切换、iframe、模态阻止。有 focus-visible 环和带快捷键的 Tooltip。

## 6. 结构/扩展契约

### 6.1 两阶段注册

```text
1) ctx.sidebarRightTabs.register(definition) -> disposer
   { id, kind, multiple?, keepMounted?, patterns?, priority?, canOpen?, title(address), guide? }
2) ctx.slots.register({ name: 'sidebar.right.pane.tab', key: definition.id }, Body)
   optional title: { name: 'sidebar.right.pane.tab.title', key: definition.id }
```

- `id` 是 implementation identity，必须全局唯一；`kind` 是 tab type discriminator。同 kind 只能有最多一个 builtin + 一个 extension，extension 覆盖 builtin；fallback 独立。`id` 是 body/title slot 的 key，所以覆盖不会共享错误 body。
- resource 类型声明 `patterns`（`dsh-resource://…` 整串或 path glob）；同地址候选按 `priority` band（extension > builtin > fallback）→ pattern 长度 → 注册顺序投票，`canOpen(address)` 可否决。page 类型省略 patterns，由 kind 打开。
- `multiple` 每个 open 生 distinct content address（终端/浏览器）。`keepMounted` 让访问过的 body 在隐藏、切 Session、dock 后保持挂载（forge、desktop browser 等用）。
- `guide` 数组提供 `id/order/title()/description?/icon?/commandId?`；卡片或 More tools 行可替换为自定义组件（`sidebar.right.tab.guide.entry` 按定义 id keyed）。
- body/title 通过 `useTabInfo()` 收到 `{ sidebar, panel, tab }`：`sidebar` 的展开/全屏状态；`panel.id`/`isFloating` 随拖拽改变而 tab id 不变；`tab.visible`、`navigation`、`signal`、`actions`（open/close 等）是框架注入的，不要当 owner props 自己重造。
- tab 自己的设置通过 store（`defineStore`）、API 或 `tab.actions` 管理；provider 负责资源恢复，导航参数/连接内容不属于 layout 状态。

### 6.2 状态、持久化和生命周期

- 每 Session store 在 `rightbar.session` registration 声明；store action 调用 dockkit 纯 planner，按意图记录整棵 surface。`history` 是运行期内存，刷新清空；`minted` 在 surface 内以保证重放。
- localStorage key：`dsh.sidebar-right.v1.<sessionId>`，保存 layout、tab identities、selection、split ratio、float rectangles、mode 和 mint counter。读取有结构校验，坏数据只清该 Session key；写入失败仍保留内存可用。同源窗口共用最近保存的布局，当前窗口改动不互相覆写 live membership。
- `ctx.sidebarRight.openTabs` 是给其它插件恢复资源生存期的“所有已打开 tab 元数据”流；`tabDomain` 给每个 (Session, tab id) 一个 occurrence、abort signal 和 navigation；卸载插件或删 record 时 abort。
- 类型/body/title 的注册必须放在 `ctx.effect` / `ctx.slots.inject` 里，随插件卸载回收；tab body 命名的 owner props 不应替代 standard hooks。

### 6.3 没有设置页

`sidebar-right` 的 package manifest 没有自定义 DSH Config；源码中也没有通用 settings store。用户能调的只有布局（展开/宽度/拆分/浮层/全屏）与快捷键；guide 的 unpin 是内存偏好，不持久。页面 tab 自己可以有自己的选择（preview 的 wrap、renderer 等），不属于右栏设置。

## 7. 主页右栏的设计选项

### 7.1 四条路径

| 路径 | 可行性 | 代价/风险 | 判断 |
|---|---|---|---|
| A. 直接复用官方 `rightbar` / `ctx.sidebarRight` | 当前不可行。`activePanelId` 必须是 null；改它意味着主页不再以 main 面板显示 | 需要上游支持“非 conversation 面板也能显示 sidepanel 并指定 session” | 不选；可作为上游需求提出 |
| B. 替换/占用官方 `rightbar` 单槽，成为 Home 专用右栏 | `rightbar` single 已被 RightbarRoot 占用；替换会影响 conversation 的整个官方右栏 | 高耦合、需补所有官方标签、持久化、键盘和焦点 | 不选 |
| C. 完整复制 sidebar-right + dockkit + tab 实现 | 技术上能，能复用外观/行为 | `dsh-client-ui-dockkit` 自己标 Internal engine；代码/状态/拖拽/浮层/持久化/焦点/窄屏全要维护；官方 tab providers 仍依赖官方 `ctx.sidebarRight`，不能直接带入 | 仅当产品硬性要求主页直接操作文件/终端/浏览器时评估 |
| D. 自建 `HomeRightRail`，参照官方 token/几何/交互（推荐） | 和当前主页会话选择天然一致；可用自有插槽做 tab 扩展 | 只拥有主页需要的能力；不是官方工具标签 | 推荐做 v1：报告/活动/工作树的小型右栏 |

### 7.2 推荐组件的草图（还没定稿）

- **位置**：三栏最右；视觉上用 `bg-base`、左侧 0.5px `border-l4`、顶部 38px strip，不用 rising card；与主页中栏之间不画一块高对比面板。
- **顶部结构**：`<aside>` 里直接是 `div role=tablist`（tab chips，可键盘切换）和 `button` 控件；不是另设一行标题栏。初始无选中会话时，可显示和 guide 同类的居中引导（icon 的 neutral circle + 一行标题 + 一行说明）。
- **tab 范围**：首版建议一个 `概览` tab（计划、用量、活动、工作树）；后续可加入 `工作树详情`、`活动` 等主页自有 tab，或把 Timeline / Forge tab 做成 Home 专用插页。不要把“files/terminal/browser”这些官方 kind 假装成可工作——除非走 C 路径。
- **状态与接口**：
  - `HomeRightRail({ session, tab, onTabChange, onClose })`
  - tab descriptor：`{ id, kind, title, render }`；Home 自己维护活跃 tab 与关闭状态；可为未来第三方扩展声明 `workspaceHub.rightRail.tab` keyed slot，而不是直接依赖官方 `sidebar.right.pane.tab`。
  - 无 session 时不启动 Forge follow/retain；选中 session 时才建立会话详情数据流。这与现有 `startWorktreeCheck` 的按需策略一致。
  - 宽度不采用官方的 45% 默认；主页已有项目栏和卡片列，应在主页自己的 container query 里定宽（例如当前 280–340px 范围候选），并保留 `CENTER_MIN` 的可用性约束。精确数值需要根据 1470/1280/1024 设计稿敲定。
- **首版不复制**：dockkit split、floating、drag reorder、fullscreen、`history` undo、多 pane；这些是官方“工具工作区”的能力，对主页概览/工作树 tab 的价值低。若需要“最大化右栏”，可用自己一个 boolean，而不是完整 dockkit mode。
- **可复制的小件**：StateDot（已做）、StatsPills geometry、tab chip/strip geometry、caret/chevron icon、focus ring 和 reduced-motion 行为。不要 import `@deepseek-ai/dsh-client-ui-dockkit` / `primitives` / sidebar-right 的 React 模块；README 明确不建议跨 Client 包 module import。
- **可访问性**：右栏 tab 的 `role=tablist/tab/tabpanel` 与 aria-controls；键盘左右箭头移动焦点、Enter/Space 激活；关闭按钮有 label；收起/关闭后焦点回到卡片选择按钮（现实现要注意）；aria-hidden 的折叠 panel 不保留可聚焦子节点。
- **状态文案**：使用现有 locale 命名空间，不复制官方全量 `sidebarRight` 字典；复制的按钮/工具命名可与官方词表语义对齐（例如 close/toggle）。

### 7.3 还需产品确认的问题

1. 主页右栏是**只做主页概览**，还是必须能直接打开官方文件/终端/浏览器 tab？后者基本要求上游可复用的 public 组件/能挂在非 conversation main 的官方右栏。
2. 首版是否需要 tabs 切换？还是先把当前单 body 的概览做稳，留出 keyed slot 结构以后再装 tab？
3. 是否要官方同款宽度拖拽和多 pane split？还是固定宽度/容器响应式、保持单 pane 概览。
4. 没有选中会话时右栏要不要常驻空态？还是只在选择后出现，避免占掉中栏宽度？
5. 是否沿用官方默认的“粗指针/touch 隐藏 disabled split 并保留空间”等细节，还是首版只做桌面非触屏形态？至少 390 宽要退回当前的单列方案。

## 8. 后续（等确认后再做）

若确认走 D 方案：先写 `HomeRightRail` 的接口与状态规格（tab descriptor、选中/关闭、focus、container query、slot 名字），再落代码、补 SSR/真实页面截图、对比题中 OpenCode 三栏布局。若确认要 A/C：需先设计上游 `rightbar` 在新 main panel 下的挂载契约或接受 dockkit vendoring 的维护成本。
