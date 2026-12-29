# @matter/dsh-calendar

DSH 的本地日历插件。它在侧栏提供“日历”入口和主面板：本地规划器支持月、周、日、年四种主视图以及新建、编辑、删除和放弃修改单次日程，议程和月历/颜色筛选放在右侧栏标签；插件页面中该插件自己的设置页可只读查看本机日历的日程，并在“本机提醒”子页显式读取提醒清单、完成状态与备注。界面使用 React、Lucide 图标和私有作用域 CSS 自绘，中英文文案随宿主语言即时切换，配色跟随宿主明暗主题。

## 页面布局与页面切换

页面布局使用可复用的三栏框架（`src/ui/layout/`），类名统一 `dsh-calendar-` 前缀，面板图标使用内联 SVG，不引用宿主图标 sprite；框架本身不读写 `localStorage`。工具栏按“周期标题 → 视图标签 → 今天翻页 + 关闭右侧栏 + ＋新建主按钮”排列；自定义右侧栏保留“所选日期 / 接下来 / 议程”三个标签（标签下划线样式带完整 `title`/`aria-label`），可展开/收起、鼠标拖拽或键盘调整宽度，支持分栏、分屏分隔线拖动和全屏，窄屏变为覆盖层；布局宽度、展开状态、活动标签和分栏状态保存在 Host 存储的 `layout` 记录中（见下文）。接入两列侧栏宿主的 `sidebar.rail.list` 槽位时，日历改为注册 key `dsh-calendar` 的右列列表（迷你月历、色点筛选、选中日期段与 ＋新建、接下来 14 天），主区不再渲染自带右侧栏。

页面顶部已不再渲染“日历｜自动化任务”页签胶囊（自动化任务由侧边栏/更多菜单进入）；`onOpenAutomation` 属性保留签名但界面不渲染。插件只注册自己的 `sidebar.panellist`、`main`、`sidebar.rail.list`（key `dsh-calendar`，仅当宿主声明该槽位时注册）和 `plugins.bundle.config` 槽位，不包装官方侧栏、不改写用户 pin 状态、不隐藏官方或第三方入口。新建入口包括：工具栏常驻“＋新建”主按钮（所有视图与宽度）、月视图点日期格空白处（09:00–10:00，今天已过 09:00 取下一整点）、月格悬停/聚焦出现的 ＋ 按钮、周/日时间槽（所点整点起 1 小时）、周/日全天行（全天开启）；日期数字圆点只选中日期；双击入口已全部删除。新建/编辑弹窗一层为标题大输入（Enter 提交、IME 安全）、日期与全天开关、开始/结束时间与时长及 3 个快捷时长；「更多选项」折叠结束日期、地点、备注与 6 个带名字色点。

## 安装与兼容

在 DSH 的“插件 → 添加插件”中输入仓库内本目录的路径（例如 `<repo>/plugins/dsh-calendar`），安装并启用。安装由官方插件管理完成，不需要编辑宿主配置。仓库不提交 `lib/`、`node_modules/`；检出源码后先在插件目录运行 `pnpm install --frozen-lockfile && pnpm run build` 生成 `lib/index.js` 和 `lib/client.js`，再安装或重新加载插件。发布包包含 `lib/`、`locale/`、`cordis.patch.yml`、`icon.svg` 和 `README.md`，React 由宿主提供。

`package.json` 声明 `engines.dsh` 为 `^0.4.0-alpha.1`（已验证 DSH 0.4.0-alpha.1，含 prerelease 语义、上限 0.5.0），`engines.node` 对齐 DSH 0.4 的 `^24.22.3 || >=26.13.1`；`dsh.client.immediately` 未启用。Host/Client 入口只导出 Loader 契约：Host 为 `name`/`inject`/`Config`/`apply`，Client 为 `name`/`inject`/`apply`（无 default 导出），不 import DSH 私有模块。

## 配置

Host 插件在 `cordis.patch.yml` 的同名行下接受可选 `config`（由导出的 Standard Schema `Config` 校验并填默认值）；全部字段是整数，超范围或类型错误会让插件激活失败并在配置界面报错：

```yaml
- id: dsh-calendar
  name: '@matter/dsh-calendar'
  config:
    nativeReadTimeoutMs: 12000
    nativeReminderSpinMs: 9000
    nativeMaxOutputBytes: 6291456
    nativeMinIntervalMs: 200
    nativeMaxConcurrent: 4
    nativeMaxConcurrentPerPeer: 2
    storeMaxRecordBytes: 4194304
```

- `nativeReadTimeoutMs`（100–120000 ms，默认 12000）：一次 `osascript` 读取的截止时间。
- `nativeReminderSpinMs`（25–20000 ms，默认 9000，且始终小于读取截止时间 500 ms 以上）：EventKit 提醒回调的轮询上限。
- `nativeMaxOutputBytes`（64 KiB–32 MiB，默认 6 MiB）：单次原生读取的 stdout 上限。
- `nativeMinIntervalMs`（0–60000，默认 200）：同一 owner Peer 两次原生读取的最小开始间隔。
- `nativeMaxConcurrent`（1–16，默认 4）与 `nativeMaxConcurrentPerPeer`（1–8，默认 2）：全局/单 Peer 的并发上限。
- `storeMaxRecordBytes`（1 KiB–16 MiB，默认 4 MiB）：单条日程或布局记录的序列化上限。

## 使用与数据存储

- 网格或年视图的事件列表可打开已有日程；标题不能为空。表单支持标题、地点、备注、起止日期与时间、全天（`role="switch"` + `aria-checked`）和颜色。全天开关会记住切换前的时间，切回时恢复。
- 保存后显示确认提示。删除已保存日程需要二次确认；取消删除回到已保存内容；已修改草稿在关闭或删除前单独确认，放弃的修改不写入存储。
- 日程与布局通过 Host 的 `ctx.storageDomain` 保存到名为 `dsh_calendar` 的存储域（`records` 表的 `events`/`layout` 两条记录），Client 经 owner-only Connection RPC `/dsh-calendar-store/store` 读写；Host 不可用时只显示明确不可用状态并允许重试，不回退写浏览器 `localStorage`。两条记录带版本与严格字段校验，遇到损坏或不支持版本时保留原始记录不覆盖。旧版 localStorage 键 `matter.dsh-calendar:events:v1` 与 `matter.dsh-calendar:layout:v2` 在首次成功连接 Host 存储且 Host 记录缺失时迁移一次，写入成功后删除旧键；损坏的旧数据不会被覆盖。
- 首次打开且 Host 无记录时展示三条示例日程，直到保存自己的日程（自动移除示例）或点击“清空示例”；示例写入失败时仍保留在页面并显示未保存说明与重试。写入失败时保留界面状态并提供重试入口，不把失败提示当作保存成功。
- 数据只保存在这台设备的 DSH profile 存储中，不跨设备同步，也不是备份；清理或迁移 DSH profile 会丢失数据。布局偏好损坏时使用默认布局并显示非阻塞提示。
- 一周从周一开始。日期和时间以表单填写的日期与钟点保存，显示时不转换为其他时区；本地规划器不读取或写入系统日历。

## 本机日历与提醒（只读）

- 在 DSH 的“插件”页面打开本插件（`@matter/dsh-calendar`）详情页，设置区显示本地存储说明和“本机日历”只读面板；没有可用连接时只显示不可用提示，不伪造清单、提醒或日程。日历主界面不重复这些入口。
- 面板先列出系统返回的日历名称和可编辑标记；只有选择可写日历后才读取其单次日程；不可写日历只显示系统基本信息。一次只读一个日历，不合并列表、不展开重复日程。确认空结果仅在可写日历完整读取且计数为零时成立；不完整结果标明未展开/不可用/截断数量；刷新失败保留原内容并标未确认；切换日历丢弃旧列表；取消或新选择作废未完成读取。
- “本机提醒”子页只有在用户点击读取按钮后才请求提醒；打开面板、切子页或切换语言不会自动读取。首次失败显示原因与重试，不显示零条；已有数据时刷新中保留并等待，失败或取消保留并标未确认，迟到响应不覆盖；清单与完成状态筛选只作用于内存快照，不追加请求、不改系统；最多显示前 200 条匹配提醒，计数和筛选覆盖完整快照；无清单、无提醒、筛选无匹配分别提示。提醒卡片以纯文本显示真实字段，缺失字段不补造；日期按原生线格式以 UTC 展示，重复 UTC 不发。
- 原生标题、地点、备注只作为纯文本展示；原生写入（事件创建/编辑/删除、提醒完成）返回 `native/write-disabled`。桥接处理日历元数据、单日历事件和提醒读取请求；JXA 脚本固定文本，用户数据只通过 `argv` 传入。
- **权限与敏感数据边界**：原生读取 RPC `/dsh-calendar/native` 与存储 RPC `/dsh-calendar-store/store` 都只对 `peer.principal.kind === 'owner'` 的 owner Peer 开放，其他已认证 Peer 返回稳定 `native/forbidden`/`store/forbidden`，不暴露数据或错误细节；读取受单 Peer/全局并发与最小间隔限制（见配置）。返回内容可能包含日历标题与颜色、日程标题/地点/备注、提醒标题/备注/截止/完成时间/优先级，仅发送给当前 owner 浏览器连接。插件不注册模型工具、不注入 system prompt/agent context、不写 session 事件，模型看不到这些数据；桥接不访问网络。
- EventKit 提醒脚本在授权状态为未决定时请求访问，拒绝或回调错误映射为 `native/permission-denied`；提醒轮询上限严格小于子进程截止时间；`osascript` 子进程只继承最小环境变量；非 macOS 平台返回 `native/unsupported-platform`。真实 macOS 授权、提醒语义与系统时区行为仍需在真实数据上验收。

## Model Experience

插件不注册任何模型工具、不注入系统提示词或 agent 上下文、不追加 session 事件、不向模型提供日历或提醒数据；对模型的 token 影响为零，KV Cache 独立。原生日历和提醒只通过 owner 的插件设置页对用户显示。

## 能力边界

这是单次日程的本地规划器和只读本机日历/提醒面板，不是日历同步服务。规划器不改动系统数据；原生读取的真实 macOS 行为与正式 DSH GUI 提醒布局仍需验收。原生写入未开放。不支持重复日程展开或规则编辑、提醒通知/系统通知、参会人、邀请、资源预定、CalDAV、云同步、OAuth、导入导出或跨设备共享。自动化任务通过官方主面板导航进入，不嵌入日历页面。

## 开发验证

在插件目录使用 Node.js 与 pnpm：

```sh
pnpm install --frozen-lockfile
pnpm run typecheck
pnpm run build
pnpm test
pnpm run check:docs
```

`build` 生成 Host 入口与供 DSH 客户端模块加载器加载的 `lib/client.js`；`test` 先校验构建/文档脚本、重新构建再运行 vitest（避免依赖陈旧构建产物）。`typecheck` 使用 `tsconfig.json` 检查源码与测试。`check:docs` 是插件内等效文档门禁：检查本目录 Markdown 的段落换行、相对链接和字数预算。`test` 覆盖领域模型、存储域/RPC/迁移与损坏保护、控制器、布局（含指针拖拽）、原生协议/桥/平台与配置、JXA 隔离 VM 中的 EventKit 授权逻辑；jsdom 覆盖 React 交互、焦点、中英文、提醒取消重试与未确认旧数据、客户端槽生命周期和模块装载。合成测试不请求系统日历/提醒、不执行 `osascript`，不代表正式 DSH GUI 或真实 macOS 数据已核验。最新审查修复记录与未验证项见 [`audit-2026-12-25-fixes.md`](audit-2026-12-25-fixes.md)；动态与合规模拟审查分别见同目录 `audit-2026-12-25-usability-test.md`、`audit-2026-12-25-compliance.md`（两份报告描述修复前基线）。
