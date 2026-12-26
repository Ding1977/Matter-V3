# @matter/dsh-calendar 动态可用性实测报告（2026-12-25）

> 测试对象：`plugins/dsh-calendar`（`@matter/dsh-calendar`，基线提交 `28613f9`，分支 `Ding1977/calendar-audit-usability`）。DSH 安装版：`/Users/dylan/AItools/apps/DeepSeek Harness.app`（`0.4.0-alpha.1`）。实测在隔离临时 `DSH_HOME`、隔离 `web` profile、独立 Chrome headless 临时 user-data 目录中进行；未修改产品代码、配置或测试。临时证据目录：`/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/cal-audit-75445`（验收后已清理）。

## 1. 执行摘要

**总体结论：核心本地日程、右栏标签、视图切换、中英文与明暗主题、插件设置页只读面板（合成 mock 数据）、自动化任务页切换与手动创建面板均可在真实 DSH Web 0.4.0-alpha.1 中加载并使用；规划 #113 验收项大部分通过。但右侧栏宽度“鼠标拖拽调整”实测失效（P1），另有若干 P2 文案/响应式/示例数据问题；真实 macOS 日历/提醒读写、真实桌面端顶栏避让与正式桌面 GUI 未做真机验证。**

已完成的关键检查：插件目录 `pnpm install --frozen-lockfile`、`pnpm run typecheck`、`pnpm run build`、`pnpm test`（15 个测试文件、182 个用例全部通过）；仓库 `verify-md-wrap`、`verify-md-links`、`verify-doc-budgets`、`pnpm run check:docs`、根 `pnpm run typecheck` 全部通过；隔离 DSH Web 真实加载插件（`__DSH_BOOT__` 含 `@matter/dsh-calendar`，Plugins 页显示 `v0.1.0`、`运行中`）并完成浏览器级交互实测。

### 关键问题/缺口 Top 5

1. **P1 右侧栏宽度鼠标拖拽失效**：真实浏览器中拖动分隔线后右栏宽度不变（352px → 352px），`data-dragging` 在按下后立即回落为 `null`；键盘调整宽度正常。根因在 `src/ui/layout/LayoutFrame.tsx:56-61` 的 effect 清理依赖 `onDraggingChange`，而父组件在第 237/262 行每次渲染都传入新的内联函数，按下后 `setDragging(true)` 触发重渲染 → effect 清理重置 `drag.current` 并调用 `onDraggingChange(false)`，拖拽被立即取消。
2. **P2 英文分栏模式下右栏标签严重截断**：英文界面 + 右栏分栏（总宽约 500px、每栏约 250px）时，四个标签都显示为 `Selected…`、`Comin…`、`Age…`、`Cale…`，无 `title` 提示；中文同宽可读。
3. **P2 提醒完成时间重复显示 “UTC UTC”**：原生提醒卡片显示“完成时间记录为 2026-12-25 10:00 UTC UTC”（英文同样重复）；`wireTime` 已带 ` UTC`，而 `native.completedUtc` 文案又追加 ` UTC`（`src/ui/NativeCalendarView.tsx:25/227`、`src/locales/zh.ts:182`、`src/locales/en.ts:182`）。
4. **P2 示例日程在首次保存自己的日程后仍保留，且“清空示例”入口消失**：与 README“首次打开展示三条示例日程，直到保存自己的日程或手动清空”的表述不一致；保存自己的日程后示例横幅和“清空示例”按钮消失，但三条示例仍作为普通日程留在存储与视图中，只能逐条删除。另外首次打开时示例写入失败，提示“示例尚未保存”缺少说明正文（`src/ui/Calendar.tsx:572` 仅在 `!storageError` 时输出 body）。
5. **缺口（未验证）**：真实 macOS 日历/提醒的 AppleEvent/EventKit 读取与权限、真实完成标记/优先级/时区语义、真实桌面窗口的 `data-window-drag` 与 `--dsh-frame-top-clearance` 避让、真实无连接时的不可用降级、第三方 `dshmarket` 侧栏条目去重，以及插件完全卸载（而非停用）后的行为仍缺真机证据。

## 2. 执行过的检查与结果

| 检查 | 命令 | 结果 | 备注 |
|---|---|---|---|
| 依赖安装/锁文件 | `cd plugins/dsh-calendar && pnpm install --frozen-lockfile` | 通过（约 2.1s） | `pnpm-lock.yaml` 已入库，`node_modules/`、`lib/` 被 `.gitignore` 忽略；仓库跟踪插件文件共 56 个 |
| 类型检查 | `pnpm run typecheck` | 通过（约 1.6s，无输出） | `tsc --noEmit -p tsconfig.json` |
| 构建 | `pnpm run build` | 通过（约 0.47s） | 产出 `lib/index.js`（28,652 B）、`lib/client.js`（247,807 B）；日志 `built host + client (242 KiB; self-contained scoped stylesheet)` |
| 单元/jsdom 测试 | `pnpm test` | **15 files / 182 tests 全部通过**（vitest 运行 2.07s，命令约 3.0s） | 覆盖领域、存储、控制器、原生协议/桥/JXA 隔离 VM、React 交互与布局、侧栏清理、主题 token |
| 仓库文档门禁 | `pnpm run verify-md-wrap`、`pnpm run verify-md-links`、`pnpm run verify-doc-budgets` | 全部 `ok` | — |
| 文档快速门禁 | `pnpm run check:docs` | 全部通过（`doc-quick` 9 项：markdown-wrap、markdown-links、doc-budgets、doc-refs、concrete-terms、doc-reachability、subsystem-pages、agent-note-format、agent-note-classification；archived-agent-notes 跳过） | — |
| 根类型检查 | `pnpm run typecheck`（仓库根） | 通过（exit 0，无输出） | 当前 worktree 未复现 S0 记录中的 llm-gateway 报错 |
| 隔离 DSH 0.4 加载 | 临时 `DSH_HOME` + `dsh plugin --profile web add link:<插件目录>` + `ELECTRON_RUN_AS_NODE=1 <DSH_APP> <dsh bin> --profile web --no-open --port 43123` | 通过 | `dsh plugin add` 成功；`__DSH_BOOT__` 99 个条目中包含 `@matter/dsh-calendar`；Plugins 页“已安装 → 日历”可见，详情显示 `v0.1.0`、`运行中`；宿主日志仅 `llm-deepseek-api-key` 模型列表一行，无 warning/error；浏览器刷新与交互期间 console/log/exception 捕获为空 |
| 浏览器实测环境 | Chrome headless `159.0.8154.113`（CDP，`--user-data-dir` 临时目录，窗口 1440×900；窄屏用 CDP Emulation 800×900 初始加载） | 可用 | 另启动一个隔离 `control` profile（不含日历插件，含官方插件市场 bundle）作为侧栏对照 |

### 2.1 基线说明

- 本 worktree 基线为 `28613f9`；本地 `main` 上的 `9f2decd`（`fix(dsh): 兼容 DSH 0.4 alpha 的插件 engines 与 llm-agent 依赖`）将 `plugins/dsh-calendar/package.json` 的 `engines.dsh` 从 `>=0.3.0-rc.2 <0.4.0` 改为 `>=0.4.0-alpha.1`，但当前 worktree 仍为旧 `engines`。实测 DSH 0.4.0-alpha.1 对 link 插件的加载与激活未因该字段报错或告警；按任务约束未在 worktree 内修改产品代码。
- 测试期间未修改用户正常 DSH profile（`~/.dsh`）：隔离 DSH_HOME 位于临时目录；未读取或写入真实系统日历/提醒数据、未执行系统写入、未使用 Keychain。原生面板验证在浏览器内用 fetch 层 mock 拦截 `dsh-calendar/native`（合成日历/日程/提醒数据），宿主侧只额外验证了写动作的 `native/write-disabled` 拒绝（不会调用 `osascript`）。
- 隔离边界披露：在最后停用插件前打开插件详情页的瞬间，因页面重载后 mock 未重新注入，设置区曾自动发起一次 `calendars` 元数据读取请求；本轮未查看、未记录任何真实返回内容，未请求真实日程或提醒，也未执行任何写入，随后立即停用插件。此项不计为功能验证证据。

## 3. 规划 #113 逐条验收矩阵

| 规划范围/验收项 | 状态 | 实测证据/文件 |
|---|---|---|
| 本地日程：月/周/日/年主视图 | 已实现并实测 | 真实 DSH Web 点击四个胶囊标签：月视图 6 行周网格；周视图标题“第 52 周”、2026-12-21 至 12-27（周一开头）；日视图有列表与时间网格；年视图 12 个迷你月；截图 `08-view-week.png`、`08-view-day.png`、`08-view-year.png` |
| 本地日程：新建/编辑/删除/放弃修改 | 已实现并实测 | 真实新建“审计测试日程”、空标题保存校验、编辑标题/时间保存、取消删除回到已保存内容（标题仍是原值、焦点回标题）、脏状态删除二次确认、Esc 脏状态放弃确认且存储不变、二次确认删除成功；截图 `05-after-save-month.png`；代码 `src/ui/calendarController.ts`、`src/ui/EventDialog.tsx`；测试 `ui-smoke.test.tsx`、`controller.test.tsx`、`domain.test.ts` |
| 本地日程：示例数据 | 部分符合（有偏差） | 真实首次打开生成 3 条示例并写入；清空示例后持久化为空且刷新不再回填；**但保存自己的日程后示例仍保留，仅横幅与“清空示例”入口消失**（见 P2-3） |
| 本地日程：本地存储失败提示与重试 | 部分符合（有次要文案问题） | 真实注入写入失败：保存后错误提示“日程还没有保存”+“重试保存”、无成功 toast、新日程留在界面但不入存储；失败时重试仍失败；恢复后重试成功写入且提示消失；首次示例写入失败显示“示例尚未保存”但正文为空（见 P2-4）。截图 `06-storage-failure.png`、`23-seed-write-failure.png`；测试 `ui-smoke.test.tsx`、`controller.test.ts` |
| 中英文文案与 DSH 主题 tokens | 已实现并实测 | 真实 DSH 设置切换为 English：标题/视图胶囊/页面胶囊/右栏标签/星期/月份即时变英文，`html lang="en"`、根节点 `lang="en"`；切回中文恢复。真实切换 `浅色`/`深色`：根节点 `data-scheme` 变 `light`/`dark`，背景 `rgb(255,255,255)`/深色，文本 `rgb(15,17,21)`；截图 `20-calendar-light-theme.png`、`21-calendar-light-full.png`、`22-calendar-en-light.png`；测试 `calendar-theme.test.ts`、`model.test.ts`、`ui-smoke.test.tsx` |
| 布局：主栏 + 右侧栏（宽度拖拽/键盘调整、分屏、全屏、窄屏覆盖层、布局持久化） | **部分通过（P1 拖拽失效）** | 键盘调整分隔线：ArrowLeft/Right 步进 16、Home/End 到 320/560、写回 `matter.dsh-calendar:layout:v2`；分屏：两栏切换标签、分隔线键盘 ArrowRight 改比例 0.5→0.55、窄于 500 分屏自动增至 500、取消分屏恢复 352；全屏：`data-right-mode=fullscreen`、主栏 `inert`+`aria-hidden`、退出恢复；收起/展开：右栏隐藏、主栏恢复宽度、展开焦点回活动标签；初始窄屏 800px 加载为 `overlay`，主栏 inert、右栏覆盖、收起释放；刷新后恢复宽度/活动标签/分屏/分屏比例/展开状态。**真实鼠标拖拽分隔线宽度不变（352→352）**；宽→窄实时调整自动收起因 headless Emulation 不触发 ResizeObserver 未能实测（jsdom `layout.test.tsx` 覆盖）。截图 `09-rail-split.png`、`10-rail-fullscreen.png`、`11-persisted-split.png`、`18-narrow-overlay.png`、`19-narrow-reopen.png` |
| 布局：左栏迷你月历与颜色筛选移入右栏“日历”标签；“议程”移入右栏标签；下划线样式 | 已实现并实测 | 真实右栏四个标签 `所选日期/接下来/议程/日历`；“日历”标签含迷你月历 + 6 色筛选（隐藏玫瑰色后月视图与所选日期列表同步隐藏，显示全部颜色恢复）；“议程”标签展示 14 天分组；“接下来”展示 14 天列表；活动标签 `::after` 为 2px 当前强调色下划线；截图 `07-rail-calendar-tab.png`；测试 `layout.test.tsx`、`ui-smoke.test.tsx` |
| 视图切换：主视图“月/周/日/年”胶囊分段标签 | 已实现并实测 | 真实 DOM `role=tablist`、4 个 `role=tab`、`aria-selected` 与指示条随切换更新，键盘左右/Home/End 逻辑在代码与测试中覆盖；截图月/周/日/年 |
| 头部工具栏左中右顺序 | 已实现并实测 | 1440px 实测几何：日期标题区块 x=312、视图胶囊 x=617.5（居中）、今天/翻页 x=951（右侧）；截图 `01-calendar-month-light.png` |
| 桌面头部 `data-window-drag` 与 `--dsh-frame-top-clearance` 避让 | 部分（仅 Web 侧验证属性/CSS） | `.cal-head` 与自动化页 `.cal-head` 均带 `data-window-drag=""`；CSS 在 `[data-platform='darwin']` 下使用 `calc(24px + var(--dsh-frame-top-clearance, 0px))`（`src/calendar.css:91-93`、`615-617`）。Web 根节点无 `data-platform=darwin`，`--dsh-frame-top-clearance` 为空、`padding-top=24px`；真实桌面 Electron 窗口避让未验证 |
| 插件设置：本地存储说明 + 只读本机日历/提醒读取放 `plugins.bundle.config`，不用系统设置页 | 已实现并实测（原生数据用合成 mock） | 真实 Plugins 页打开“已安装 → 日历”详情的“设置”区：显示“仅保存在这台设备”本地存储说明与内嵌“本机日历/提醒事项”只读面板，带“原生只读/只读”标识；打开 DSH 系统设置页未发现日历设置项；截图 `13-plugin-detail-native.png`、`14-native-calendar-events.png`、`15-native-refresh-failed-stale.png`、`16-native-reminders.png`；测试 `native-integration.test.tsx`、`native-ui.test.tsx`、`native-reminders-ui.test.tsx` |
| 自动化任务：主面板顶部胶囊在“日历/自动化任务”间切换；承载官方调度插件注册的 `main` 面板 | 已实现并实测 | 真实页面顶部胶囊 `#cal-page-tab-calendar` / `#cal-page-tab-automation`；切换到“自动化任务”后 `.cal-automation-empty` 不存在，官方调度面板渲染“自动化任务/新建/已开启/已暂停/已结束/全部/搜索自动化任务/推荐（每日简报等 8 条）”；点击“新建自动化任务”打开内嵌创建页（名称/内容/运行位置/会话/工作区/运行时间/日期/时间/时区/取消/创建）；未点“创建”提交；切回日历保留周视图、玫瑰色/钴蓝筛选状态、分屏布局与 4 条本地日程；截图 `02-automation-page.png`、`04-automation-create-panel2.png`；测试 `ui-smoke.test.tsx`、`client-connection.test.tsx` |
| 侧栏清理（自动化任务/插件市场去重、每次重载重放） | 部分（schedules 真机验证；dsh-market 仅单测；卸载仅停用） | `control` 对照 profile（无日历插件）默认侧栏有“自动化任务”固定项；手动取消固定后“更多”菜单出现“自动化任务”；日历 profile 中侧栏无“自动化任务”、More 菜单仅“浏览更多插件/创建你的插件”，证明 `schedules` 去重真实生效；停用日历插件后侧栏立即恢复“自动化任务”，刷新后无残留且无日历入口。`dsh-market` 过滤由 `sidebar-cleanup.test.tsx` 的 mock slots 覆盖，隔离 profile 未安装第三方 `dshmarket` 包，未做真机验证；未观察到对“插件/日历/更多”其他入口的副作用 |
| 构建产物 `lib/` 与 `node_modules/` 不入库；自带 pnpm 锁文件与 README | 已实现并实测 | `git ls-files` 无 `lib/`、`node_modules/`；`.gitignore` 命中两类；`pnpm-lock.yaml`、`README.md`、`pnpm-workspace.yaml`、`cordis.patch.yml`、`locale/*.json`、`icon.svg` 均已入库；`pnpm install --frozen-lockfile` 通过 |
| 验收：插件目录 `pnpm run typecheck`、`pnpm run build`、`pnpm test` 通过 | 通过 | 见第 2 节：typecheck 通过、build 通过、15 文件 182 用例通过 |
| 验收：真实 DSH Web 实例验证日历布局、右栏标签、插件设置页本机日历读取与自动化任务页切换/手动创建面板 | 部分通过（有 P1；原生数据为浏览器 fetch mock） | 全部在真实 DSH Web 0.4.0-alpha.1 中完成；原生日历/提醒面板通过 mock 合成数据验证交互与失败/过期/取消逻辑，未接触真实 macOS 数据；拖拽调整宽度失败；自动化任务面板为真实官方 `dsh-client-ui-schedule` 注册实现 |
| 验收：仓库文档门禁与根 typecheck 通过 | 通过 | 见第 2 节：md-wrap/md-links/doc-budgets/check:docs/根 typecheck 全部通过 |

## 4. 功能完整度矩阵（README 宣称 → 实现状态 → 测试覆盖 → 实测结论）

| 能力/边界 | 实现状态 | 测试覆盖（合成/mock/真机） | 实测结论 |
|---|---|---|---|
| 本地日程月/周/日/年四视图 | 已实现 | 合成：`model.test.ts`、`ui-smoke.test.tsx`；真机：DSH Web 实测 | 通过 |
| 新建/编辑/删除（删除二次确认、取消删除回到已保存内容、脏修改关闭/删除前单独确认、放弃不写存储） | 已实现 | 合成：`controller.test.ts`、`ui-smoke.test.tsx`；真机：实测新建/编辑/删除/取消删除/Esc 放弃确认 | 通过（另有 P2 全天后时间重置观察，见 6） |
| 标题非空校验；标题/地点/备注/起止日期时间/全天/颜色 | 已实现 | 合成：`domain.test.ts`、`ui-smoke.test.tsx`；真机：空标题报错聚焦、填写各字段保存、颜色与全天切换 | 通过（标题/长度/日期校验完整；初始输入时间在切全天再切回会被重置为 09:00–10:00，见 6） |
| 示例数据三条，直到首次保存或手动清空；示例写入失败提示仅本次可见 | 部分实现 | 合成：`domain.test.ts`、`controller.test.ts`、`ui-smoke.test.tsx`；真机：首次种子、写入失败、重试、清空后刷新不回填；保存自己日程后的保留行为 | 部分：清除流程与种子失败可重试通过；**首次保存后示例仍留在数据中且“清空示例”入口消失（P2-3）**；种子失败标题无正文（P2-4） |
| 本地写入失败保留界面 + 重试入口，不伪装成功 | 已实现 | 合成：`controller.test.ts`、`ui-smoke.test.tsx`；真机：运行时注入 `setItem` 抛 `QuotaExceededError`，错误提示出现、无成功 toast、重试失败仍保留、恢复后重试保存成功 | 通过 |
| 一周从周一开始，不做时区转换 | 已实现 | 合成：`date.test.ts`、`model.test.ts`；真机：周一为首列、周标题 12/21–12/27；本地日程以无偏移墙上时间字符串存储并显示 | 通过（浏览器时区切换未单独真机跑，代码/单测覆盖） |
| `localStorage` 键 `matter.dsh-calendar:events:v1`；布局键 `matter.dsh-calendar:layout:v2` | 已实现 | 合成：`domain.test.ts`、`controller.test.ts`；真机：实际 localStorage 键与 JSON 结构核对 | 通过 |
| 损坏/不支持版本读取失败保护原数据不覆盖 | 已实现 | 合成：`domain.test.ts`、`controller.test.ts`；真机：注入 `{bad json` 后显示“无法读取本机日程 / 已保存的数据格式异常… / 已保护原始数据，不自动重置 / 重新读取”，存储原值未变 | 通过（不支持版本由单测覆盖） |
| 三栏框架，日历启用主栏+右侧栏 | 已实现 | 合成：`layout.test.tsx`；真机：`data-left-mode=closed`、主栏+右栏 | 通过 |
| 右侧栏宽度拖拽 / 键盘调整 | **部分实现（拖拽失效）** | 合成：`layout.test.tsx` 仅键盘测试；真机：键盘通过，真实鼠标拖拽宽度不变 | **P1：拖拽失效；键盘通过** |
| 右侧栏分屏 / 拖动分隔线 / 全屏 / 收起展开 / 窄屏覆盖层 / 持久化 | 已实现（分隔线鼠标拖动未真机验证） | 合成：`layout.test.tsx`；真机：分屏标签切换、分隔线键盘调比例、分屏宽 500 自动增长/恢复、全屏 inert、收起展开、初始窄屏 overlay、刷新恢复 | 通过（分屏分隔线鼠标拖动未单独真机实测；宽→窄实时切换受 headless 限制未测） |
| 右栏标签“日历/议程/所选日期/接下来”，下划线样式 | 已实现 | 合成：`ui-smoke.test.tsx`、`layout.test.tsx`；真机：四标签与迷你月历/颜色筛选/议程/接下来切换，活动标签 2px 强调色下划线 | 通过（英文分栏时标签截断，见 P2-2） |
| 主视图胶囊分段标签 + 头部左中右顺序 | 已实现 | 合成：`ui-smoke.test.tsx`；真机：角色/aria-selected/几何位置核对 | 通过 |
| 桌面头部 `data-window-drag` + `--dsh-frame-top-clearance` | 已实现（仅 Web 验证属性/CSS） | 真机（Web）：属性存在、Web 下 `data-platform` 非 darwin、变量未定义；无桌面端验收 | **未能验证真实桌面避让** |
| 焦点/键盘/Esc/aria、窄屏、亮/暗主题、中英文即时切换 | 已实现 | 合成：`ui-smoke.test.tsx`、`layout.test.tsx`、`native-ui.test.tsx`；真机：Esc 关闭/脏确认、焦点回触发按钮（页面置前后）、明暗主题实时切换、中英实时切换、aria 属性与角色 | 通过（Tab 循环/部分键盘细节主要依赖 jsdom） |
| 本机日历（只读）：设置页本地存储说明+内嵌面板；无连接时只显示不可用提示不伪造 | 已实现 | 合成：`native-ui.test.tsx`、`native-integration.test.tsx`、`client-connection.test.tsx`；真机：设置页说明/内嵌面板与合成 mock 日历列出；无连接 unavailable 仅 jsdom | 设置页通过；无连接降级未真机验证 |
| 本机日历：先列日历名称/可编辑标记；仅可写日历读单日日程；一次一个日历不合并；空结果仅完整可写零成立；不完整结果标明未展开/不可用/截断；刷新失败保留标未确认；切日历丢弃旧列表；取消/新选择作废未完成读取 | 已实现 | 合成：`native-controller.test.ts`、`native-ui.test.tsx`、`native.test.ts`；真机 mock：列两个日历（可编辑/不可编辑）、选可写读 index1（2 条事件+1 条重复计数提示）、选只读不显示旧事件并提示“未检索此日历的日程”、同日历刷新失败保留原事件并标“未确认”+错误重试、重试恢复；取消/新选择作废主要由 jsdom 覆盖 | 通过（注：只读日历仍发 `events` action 请求，但 JXA 脚本按 `writable=false` 直接返回 metadata，不读取事件数据；UI 不显示零条确认） |
| 本机提醒：需点击读取才请求（打开/切子页/切语言不自动读）；首次失败原因+重试不显示零条；已确认数据刷新保留+等待态；失败/取消保留+标未确认；迟到旧响应不覆盖新状态；筛选只作用内存快照不追加请求不改系统；最多显示前 200 条（计数/筛选覆盖完整快照）；卡片纯文本字段与 UTC 展示；无清单/无提醒/筛选无匹配分别提示；刷新只读不传播；`native/write-disabled` 拒绝写入 | 已实现 | 合成：`native-reminders.test.ts`、`native-reminders-ui.test.tsx`、`native-ui.test.tsx`；真机 mock：切到提醒事项无请求，点击后才请求；首次 `fail-reminders` 显示错误+重试无零条；成功显示 2 清单 3 提醒；列表/状态筛选只改本地（请求计数不变）；筛选无匹配提示；刷新失败保留 3 条并标未确认；取消 waiting 保留原快照；迟到响应（忽略 abort 的 2s 后响应）不覆盖；`docs 200` 限制用 205 条合成数据实测显示 200 条、计数 205、筛选后仍覆盖完整快照；无清单显示“本次读取没有提醒清单”；`<script>` 以纯文本显示；完成时间重复 UTC（P2-1）；真实宿主 `/dsh-calendar/native` 对 `completeReminder`/`createEvent`/`updateEvent`/`deleteEvent` 均返回 `native/write-disabled` | 通过，除 P2-1 文案缺陷；“无提醒”空态与切语言不自动读等边界由 jsdom 覆盖 |
| 自动化任务页切换承载官方 `schedules` 面板；未加载/无权限提示；不丢日历内容 | 已实现 | 合成：`ui-smoke.test.tsx`、`client-connection.test.tsx`；真机：官方调度面板与手动创建页渲染，切回日历经控制器与布局状态保持；不可用/错误边界 jsdom 覆盖 | 通过 |
| 侧栏清理去重（`schedules`、`dsh-market`）与副作用 | 已实现 | 合成：`sidebar-cleanup.test.tsx`；真机：control 对照 vs 日历 profile 证明 `schedules` 被隐藏且 More 过滤；停用插件后立即恢复、刷新无残留；`dsh-market` 无真机环境 | 部分验证，见矩阵 |
| 能力边界：不支持重复日程/提醒时间提醒/系统通知/参会人/邀请/资源预定/CalDAV/云同步/OAuth/导入导出/跨设备；原生写入未开放 | 符合 | 代码扫描无对应功能入口；宿主 RPC 四类写动作实测 `native/write-disabled`；合成 JXA 脚本不展开重复日程 | 符合 README；真实 macOS 行为未验 |

## 5. 实测记录（步骤、现象、证据/输出/截图路径、问题）

> 以下截图根目录均为临时证据目录下的 `shots/`：`/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/cal-audit-75445/shots/`（已随临时目录清理）。

### 5.1 隔离 DSH 0.4 加载与宿主健康

- 步骤：创建临时 `DSH_HOME`；执行 `dsh plugin --profile web add link:<worktree>/plugins/dsh-calendar`；启动 `--profile web --no-open --port 43123`；Chrome headless 打开 token URL；检查页面、`__DSH_BOOT__`、Plugins 页与日志。
- 现象：启动输出 `dsh web: http://127.0.0.1:43123/?token=…`；页面标题 `DeepSeek Harness`；`__DSH_BOOT__.entries.length=99`，含 `@matter/dsh-calendar`；侧栏出现“日历”；Plugins 页“已安装 → 日历”，详情 `v0.1.0`、包名 `@matter/dsh-calendar`、代码来源 link 路径、状态“运行中”；`dsh-web.log` 仅两行（启动 URL + model listing），浏览器 `Runtime.exceptionThrown`/`Log.entryAdded`/console 捕获均为空。
- 问题：无（除下方披露的一次未 mock 的元数据请求）。

### 5.2 本地日程：初始渲染与视图切换

- 步骤：点击侧栏“日历”；检查默认月视图、示例横幅、右栏标签、胶囊几何；依次点击周/日/年/月。
- 现象：默认月视图 2026年12月，3 条示例事件（专注/复盘/留白日）+ “三条示例已备好”横幅 + “清空示例”；右栏标签顺序 `所选日期/接下来/议程/日历`；头部标题 x=312、视图胶囊 x=617.5、翻页 x=951；“第 52 周”覆盖 12/21–12/27 且周一为首列；年视图 12 个月；颜色筛选玫瑰隐藏后月视图和“所选日期”同步隐藏该事件，显示全部颜色恢复；金色/钴蓝等计数正确。
- 证据：`01-calendar-month-light.png`、`07-rail-calendar-tab.png`、`08-view-week.png`、`08-view-day.png`、`08-view-year.png`。
- 问题：英文分栏截断（P2-2）在语言切换后单独记录；其余正常。

### 5.3 本地日程：新建、校验、脏确认、编辑、取消删除、删除与失败重试

- 步骤与现象：
  1. 右栏“新建日程”打开弹窗，首焦点为标题输入；直接提交空标题：阻止保存，显示“请为日程填写标题。”与字段汇总，`aria-invalid=true`，焦点留在标题，存储仍 3 条。
  2. 填写标题“审计测试日程”、地点“测试地点 A”、备注、颜色玫瑰、时间 11:00–12:30；点击取消弹出“当前更改尚未保存，确定放弃吗？”，焦点在“继续编辑”；点击继续编辑后测试全天开关：开启后日期变 12-25→12-26、时间输入隐藏并显示“全天日程需要从当天开始，到次日零点结束。”；开启再关闭时时间重置为 09:00–10:00（P2 观察）。
  3. 保存：toast“日程已保存 / 已保存「审计测试日程」。”，事件出现于月视图与所选日期列表，localStorage 为 4 条（3 示例+新事件），示例横幅消失但示例仍在（P2-3）。
  4. 打开该日程编辑，点击“删除日程”出现“确认删除 / 审计测试日程 / 删除后无法恢复。 / 取消 / 删除日程”，焦点“取消”；点击取消回到编辑表单，标题仍是已保存值、焦点回标题输入、存储仍 4 条。
  5. 再次编辑改标题后不保存点删除：出现“确认删除 / 这条日程有尚未保存的修改。现在删除还会同时移除已保存的版本。 / 继续编辑 / 放弃修改并删除”；继续编辑后按 Esc 出现放弃确认，点“放弃更改”关闭弹窗，存储标题仍为原值。
  6. 修改标题为“审计测试日程-已编辑”、时间 11:00–12:30 保存：toast 与存储更新（`start=2026-12-25T11:00:00`、`end=2026-12-25T12:30:00`）。
  7. 注入 `Storage.prototype.setItem` 对 events 键抛 `QuotaExceededError` 后新建“写入失败测试”保存：弹窗关闭，出现错误通知“日程还没有保存 / … / 重试保存”，无成功 toast；新事件在界面可见但存储仍 4 条；失败状态下点重试仍失败；恢复写入后点重试，错误通知消失，存储变为 5 条（含“写入失败测试”）。
  8. 打开“写入失败测试”确认删除：toast“日程已删除 / 已删除「写入失败测试」。”，UI 与存储移除。
- 证据：`05-after-save-month.png`、`06-storage-failure.png`；上述多轮 DOM 输出已记录在实测日志中。
- 问题：P2-3 示例保留、P2-4 种子失败文案、全天切换重置时间观察。

### 5.4 布局、分屏、全屏、收起/展开、窄屏与持久化

- 步骤与现象：
  1. 分隔线聚焦（`调整右侧栏宽度`，aria-valuemin 320/max 560/now 320），CDP 真实键盘 ArrowLeft×2 → 336/352，ArrowRight → 336，Home → 320，End → 560；`matter.dsh-calendar:layout:v2` 同步写入 `rightWidth`。
  2. 真实鼠标 CDP 在分隔线中心按下并向左拖动 80px（352 → 期望 432）：`mousePressed` 后 `data-dragging` 为 `null`、拖动中与松开后宽度仍 352；控制台无错误；键盘调整仍正常。直接调用 React `onPointerDown` 后跨事件调用 `onPointerMove` 同样不改变宽度（按下触发的重渲染清理掉了 `drag.current`），同事件内完成 down/move/up 才改变宽度；根因见 P1-1。
  3. 右栏宽 352 点击分屏：宽度增至 500、`splitRestoreWidth=352`、两栏各可切换标签（主栏“所选日期”，副栏“日历”）；分隔线键盘 ArrowRight → `splitRatio 0.5→0.55`，CSS `--matter-rail-split-a:0.55`；取消分屏恢复宽度 352、`split=false`。
  4. 全屏按钮：`data-right-mode=fullscreen`，右栏铺满 frame（x=280,w=1160），主栏 `inert`/`aria-hidden=true`，按钮 aria 变“退出全屏”；再次点击恢复 push。
  5. 收起右侧栏：`rightOpen=false`、`hidden`、主栏宽度 1155；标题栏“打开右侧栏”按钮启用；点击后右栏恢复、焦点到活动标签 `role=tab`。
  6. 设置活动标签“日历”、分屏副栏“议程”、分屏比例 0.55、宽度 500 后刷新页面并打开日历：全部恢复（`rightWidth=500`、`split=true`、`activeTabId=calendar`、`secondaryTabId=agenda`、`splitRatio=0.55`，分栏两面板 499px）；4 条事件保留。
  7. CDP Emulation 800×900 初始加载并打开日历：`innerWidth=800`，DSH 侧栏折叠，frame 744px；右栏 `data-right-mode=overlay`，主栏 `inert`+`aria-hidden=true`，右栏覆盖全 frame；点收起后 `mode=closed`、主栏可交互；点标题栏 toggle 再开恢复 overlay；截图 `18-narrow-overlay.png`、`19-narrow-reopen.png`。
  8. 观察：在 headless 中通过 `Emulation.setDeviceMetricsOverride` 在已加载页面从 1440→800 改视口时，页面内新挂的 `ResizeObserver` 也收不到回调（纯 headless 限象），因此宽→窄实时交叉的自动收起未能真机复现；jsdom `layout.test.tsx` 的 `switches to overlay/drawer modes on a narrow frame…` 覆盖该逻辑。
- 证据：`09-rail-split.png`、`10-rail-fullscreen.png`、`11-persisted-split.png`、`18-narrow-overlay.png`、`19-narrow-reopen.png`。
- 问题：**P1 拖拽失效**；P2-2 英文分栏标签截断（截图 `22-calendar-en-light.png` 可见）。

### 5.5 主题、语言、焦点与键盘

- 步骤与现象：
  1. DSH 设置 → 常规 → 外观：点“浅色”，根节点 `data-scheme=light`、`color-scheme: light`、背景 `rgb(255,255,255)`、文字 `rgb(15,17,21)`；截图 `20-calendar-light-theme.png`、`21-calendar-light-full.png`；切回“深色”恢复。
  2. 语言切换为 English：即时更新标题“Calendar”、胶囊 `Month/Week/Day/Year`、顶部 `Calendar/Automation tasks`、右栏 `Selected day/Coming up/Agenda/Calendar`、周一开头 `Mon…Sun`、`December 2026`、`4 events`，根/文档 `lang=en`；截图 `22-calendar-en-light.png`；切回中文后恢复。已存储事件标题保持原数据（中文），符合本地数据不翻译。
  3. 焦点/键盘：页面置前后，聚焦右栏“新建日程”按钮 → 打开弹窗焦点自动到标题；取消关闭后焦点回到原按钮（`isOpener=true`）；Esc 关闭干净表单并回到触发按钮；脏状态 Esc 先出放弃确认。删除确认取消后焦点回编辑表单标题输入。Tab 首尾循环、角色/aria 由 jsdom `ui-smoke.test.tsx` 覆盖。
- 问题：无（除 P2-2）。

### 5.6 插件设置页：只读本机日历与提醒（浏览器 fetch mock 合成数据）

- 步骤：在页面内注入 `window.fetch` mock 拦截 `dsh-calendar/native`，记录 `window.__nativeCalls`，返回合成日历/事件/提醒并模拟失败、慢响应、迟到响应、205 条批量数据；然后 Plugins 页打开“日历”详情设置区。
- 现象与证据：
  1. 设置区显示本地存储说明“仅保存在这台设备…”+ 内嵌“本机日历”面板与只读标识；初始只发 `calendars` 一次（`calls=[calendars]`），未自动请求事件/提醒；截图 `13-plugin-detail-native.png`。
  2. 选择可写“合成工作日历”：发 `events calendarIndex=1`；渲染两条合成日程：`2026-12-25 01:00 UTC → 2026-12-25 02:00 UTC`、全天、地点、`<b>不是HTML</b>` 原文纯文本；显示不完整提示“2 条单次日程 · 1 条重复日程未展开 · 0 条不可用记录未显示 · 0 条长文本已截断”；截图 `14-native-calendar-events.png`。
  3. 选择只读“合成只读日历”：发 `events calendarIndex=2`；旧事件立即丢弃，显示“未检索此日历的日程 / 系统仅返回这个日历的基本信息…未允许读取其中的日程，因此无法确认内容”，不显示零条确认。
  4. 切回可写日历并设置 `fail-events` 点“重新读取”：发 `events 1` 失败，保留原两条事件并显示“无法读取 macOS 日历或提醒事项…”+“未确认：这份结果可能来自上次读取。”+不完整提示；恢复后点重试清空错误并保留事件；截图 `15-native-refresh-failed-stale.png`。
  5. 切到“提醒事项”子页：不发请求（calls 仍 6），显示启动说明与“读取提醒事项”按钮；设置 `fail-reminders` 点击读取：显示错误与重试，不显示零条；恢复后重试：发一次 `reminders`，显示 2 个清单 3 条提醒；截图 `16-native-reminders.png`。
  6. 提醒渲染：完成项显示“系统标记为已完成”、截止“2026-12-25 09:30 UTC”、完成时间“完成时间记录为 2026-12-25 10:00 UTC UTC”（重复 UTC，P2-1）、优先级 5、备注 `<script>alert(1)</script> 纯文本` 原文（未执行）；未完成项无完成时间/优先级不补造；空标题/空清单显示“未命名提醒/未命名清单”；日期总数“有日期：2 · 无日期：1”。
  7. 筛选：切换清单 `list-2` → 只显示 1 条，请求计数不变；点“已完成（按系统标记）”且 `list-2` → 显示“没有符合筛选的提醒…”提示且请求计数不变；清空筛选恢复 3 条；`list-1 + 已完成` → 1 条；请求计数始终不变。
  8. 刷新失败/取消/迟到：`fail-reminders` 刷新 → 保留 3 条并显示错误+“未确认：这些提醒事项可能来自上次读取。”；恢复重试 → 清除；`slow` 刷新时按钮“停止等待”、显示“正在读取提醒事项…”，点停止 → 保留 3 条并显示“已停止等待本次读取…其他设备上已经开始的系统请求可能仍在运行。”+“未确认…”；`late` 刷新后立即取消，2 秒后迟到响应（迟到清单/迟到旧响应）未覆盖当前 3 条与提示。
  9. 无清单：`nolists` 返回 `{lists:[],reminders:[]}` → 显示“本次读取没有提醒清单”，计数 0 清单，无筛选器；恢复后 3 条。
  10. 200 条上限：`many` 返回 205 条提醒（2 清单）→ DOM 渲染 200 张卡片、摘要“本次读取的 205 条中显示 200 条。”+提示“本次读取共匹配 205 条提醒，仅显示前 200 条。”；筛选清单 1 后 103 条、匹配计数仍覆盖 205。
  11. 宿主 RPC 写拒绝：用登录 cookie 向真实 DSH 宿主 `POST /dsh-calendar/native` 发送四类写请求，均返回 `{"type":"server-response","result":{"ok":false,"error":{"code":"native/write-disabled",...}}}`，无 `osascript` 调用。
- 问题：P2-1 完成时间重复 UTC；其余通过。

### 5.7 自动化任务页与侧栏清理

- 步骤与现象：
  1. 在日历页设置周视图、隐藏钴蓝、右栏分屏后点击顶部“自动化任务”胶囊：进入 `.cal-page-automation`，日历 `LayoutFrame` 卸载但状态保留；官方调度面板真实渲染（8 条推荐、搜索框、状态筛选）；点击“新建自动化任务”在嵌入区右侧打开创建页（名称/内容/运行位置/会话/工作区/运行时间/重复/日期/时间/时区，取消/创建），未点击创建；截图 `02-automation-page.png`、`04-automation-create-panel2.png`。切回“日历”后周视图、钴蓝隐藏、分屏布局、本地事件均保持。
  2. 对照 `control` profile（`@deepseek-ai/dsh-base`+`@deepseek-ai/dsh-web-app`+官方插件市场 bundle，无日历插件）：默认侧栏有“自动化任务”固定项；点击“取消固定自动化任务”后侧栏消失、“更多”菜单中出现“自动化任务”+“浏览更多插件/创建你的插件”（截图 `17-control-more-menu.png`）。
  3. 日历 profile：侧栏只有“插件/日历/更多”，无“自动化任务”；“更多”菜单仅有“浏览更多插件/创建你的插件”（`自动化任务` 被过滤）；证明 `schedules` 隐藏与 More 过滤真实生效。
  4. 停用插件：Plugins 页详情点击“停用插件”后状态“已关闭”，侧栏立即恢复“自动化任务”，日历面板卸载；刷新后侧栏仍为“插件/自动化任务/更多”，无“日历”，无残留（截图 `24-after-disable-plugin.png` 为停用后状态）。
- 问题：插件市场条目 `dsh-market` 去重未在真机 profile 安装第三方 `dshmarket`，仅由 jsdom 覆盖；无其他副作用观察。

### 5.8 示例数据与异常存储边界

- 步骤与现象：
  1. 清除 localStorage 两键并刷新，注入 `setItem` 失败后打开日历：显示错误“日程还没有保存 / … / 重试保存”+ 示例通知标题“示例尚未保存”（正文为空，P2-4），无“清空示例”按钮，界面有 3 条示例但 localStorage 为 `null`；截图 `23-seed-write-failure.png`。
  2. 关闭失败注入点“重试保存”：变为“三条示例已备好 / 已添加 3 条示例日程，可直接编辑或删除。/ 清空示例”，localStorage 3 条；点击“清空示例”：通知消失、事件 0、存储 `{version:1,seeded:true,events:[]}`；刷新后不再生成示例（0 条、无示例通知）。
  3. 写入 `{bad json` 后刷新：显示“无法读取本机日程 / 已保存的数据格式异常，日历没有修改或覆盖它。/ 已保护原始数据，不自动重置 / 重新读取”，原值保留；清掉坏数据刷新恢复三条示例。
- 问题：P2-4 种子失败文案空白；P2-3 保存后示例保留已记录。

## 6. 缺陷清单

### P0（阻断级）

- 未发现 P0 缺陷。

### P1（高优先级，影响明确验收项）

#### P1-1 右侧栏宽度鼠标拖拽不生效

- 复现步骤：打开日历（右栏开启，任意宽度如 320/352）→ 鼠标按住右栏左侧分隔线 `.matter-layout-handle[data-side=right]` 向左/右拖动 → 松开。
- 实测：宽度保持不变（352→352）；按下后 `data-dragging` 未保持（为 `null`）；键盘方向键调整正常（336/352/560 变化并持久化）。
- 代码证据：`src/ui/layout/LayoutFrame.tsx:56-61` 的 `useEffect(() => () => { if (drag.current !== null) { drag.current = null; onDraggingChange(false); } }, [onDraggingChange])`；`LayoutFrame.tsx:237/262` 每次渲染传入新的 `onDraggingChange={(active) => setDragging(...)}` 内联函数；`ResizeHandle` 的 `onPointerDown`（第 64-69 行）调用 `onDraggingChange(true)` 后触发父组件重渲染，依赖变化执行 effect cleanup，把 `drag.current` 清空并 `onDraggingChange(false)`，导致 `pointermove` 找不到活动拖拽。现有 `test/layout.test.tsx` 只测键盘调整，没有指针拖拽用例。
- 影响：规划 #113“宽度拖拽调整”及 README“拖拽调整宽度”失效，用户只能用键盘调整。
- 建议：让 `onDraggingChange` 稳定（在 `LayoutFrame` 用 `useCallback` 或去掉该 effect 依赖/改为仅卸载清理的 ref），并在 `layout.test.tsx` 增加 `pointerdown → pointermove → pointerup` 拖拽断言。

### P2（一般问题/体验与文案）

#### P2-1 本机提醒完成时间重复 “UTC”

- 复现：插件设置 → 提醒事项 → 读取包含 `completedAt` 的提醒。
- 实测：中文显示“完成时间记录为 2026-12-25 10:00 UTC UTC”，英文 `Completion recorded at ... UTC UTC`。
- 代码证据：`src/ui/NativeCalendarView.tsx:25` `wireTime` 追加 ` UTC`，第 227 行传入 `t('native.completedUtc', { time: wireTime(...) })`，而 `src/locales/zh.ts:182` / `en.ts:182` 文案本身也含 ` UTC`。
- 建议：删除 locale 中的尾部 ` UTC`（或 `completedUtc` 使用不带 UTC 的时间格式），补对应断言。

#### P2-2 英文分栏模式下右栏标签严重截断

- 复现：DSH 语言切 English → 右栏宽 500 分屏（主栏日历、副栏议程）→ 观察右栏两栏标签。
- 实测：显示 `Selected…`、`Comin…`、`Age…`、`Cale…`，活动标签也无完整可读文本、无 `title` tooltip；中文同配置可完整显示；截图 `22-calendar-en-light.png`。
- 代码证据：`src/ui/layout/layout.css:218-255`（tablist 四个等宽不换行、每 tab `flex:0 1 auto` + 文本省略）、`RightRail.tsx` tab 未设置 `title`；分屏最小总宽 500（`SPLIT_RAIL_MIN_WIDTH`），每栏约 250px。
- 建议：提高分屏最小宽度、在窄 pane 下隐藏非活动标签或改图标/换行、为 tab 加 `title`/aria-label 保持可见提示；增加英文 500px 分屏截图测试。

#### P2-3 保存自己的日程后示例日程仍保留，且“清空示例”入口消失

- 复现：清空 localStorage → 打开日历（3 条示例 + “清空示例”）→ 新建并保存自己的日程“审计测试日程”→ 再查看数据/刷新。
- 实测：保存后示例横幅与“清空示例”按钮消失（`state.seeded=false`），但 `matter.dsh-calendar:events:v1` 仍有 3 条示例（留白日/专注/复盘）且视图可见，只能逐条删除；README 写“首次打开展示三条示例日程，直到保存自己的日程或手动清空”。
- 代码证据：`src/ui/calendarController.ts:265/275` 保存/删除后把 `seeded:false, seedNotSaved:false`；示例事件仅通过 `eventFromDraft` 追加而非移除；`clearAll` 仅在 `snapshot.seeded` 为真时可用（同文件 280 行）。
- 建议：明确产品语义——若意图“首次保存后自动移除示例”，在首次保存时从 events 中剔除 `welcome-*` 示例；若意图保留示例作为普通数据，则更新 README 并保留一种批量清理入口（例如长期提供“移除示例日程”）。补首次保存后的测试断言。

#### P2-4 首次打开示例写入失败时“示例尚未保存”通知正文为空

- 复现：清空 events 键并让 `localStorage.setItem` 抛错 → 打开日历。
- 实测：显示错误通知“日程还没有保存 / 浏览器的本地存储不可用或已满… / 重试保存”和示例通知“示例尚未保存”，但示例通知下无正文；代码 `src/ui/Calendar.tsx:572` 中 `body: state.seeded && !state.storageError ? t(...) : ''`，当 `storageError=true`（正是种子写失败的场景）把 `form.notSaved` 正文置空。
- 建议：示例通知在 `seedNotSaved` 时始终展示 `form.notSaved` 文案（“示例日程只在当前页面中：本机存储不可用，尚未保存。”），即使同时显示通用存储错误。

#### P2-5 全天开关切回后丢失已填写的时间（降级为用户体验观察，按 P2 记录）

- 复现：新建日程设置 11:00–12:30 → 打开“全天” → 再关闭“全天”。
- 实测：日期保留为当天，但开始/结束时间重置为 09:00–10:00，用户先前输入的时间丢失；`src/ui/calendarController.ts` 中 `field === 'allDay'` 分支在关闭时固定写 `${start}T09:00:00`/`${start}T10:00:00`。
- 建议：在表单草稿中记忆全天切换前的时间（或仅在首次进入全天时补默认值），避免用户需要重新输入。

### 观察项（未列为缺陷）

- 只读日历选择仍发送 `{action:'events', calendarIndex:2}` 请求，但 JXA 脚本在 `writable=false` 时直接返回 metadata-only，不读取事件数据；UI 标为“未检索此日历的日程”。若验收要求“不可写日历完全不发 events action”，可把这一层判断前移到客户端；当前没有数据或伪造空结果风险。
- `data-window-drag` 与 `--dsh-frame-top-clearance` 在 Web 无 `data-platform=darwin` 时不生效，属桌面端专用层，需在真实 Electron/桌面 profile 验收。

## 7. 未能验证项及原因

| 项 | 状态 | 原因 |
|---|---|---|
| 真实 macOS 日历/提醒读取（`osascript` + EventKit 权限、真实日历名称/日程/提醒、真实完成标记/优先级/UTC 语义、真实 JXA 行为） | 未能验证（仅合成 mock + 隔离 VM 单测） | 任务禁止读取真实系统日历/提醒数据与触碰系统权限；`native.test.ts` 中 JXA 脚本只在隔离 VM 以合成代理执行；浏览器测试全部使用 fetch 层 mock。注：停用插件前打开详情页的瞬间曾出现过一次未拦截的 `calendars` 元数据请求（见 2.1 披露），未查看/记录任何真实返回内容，未请求日程/提醒/写入 |
| 真实桌面端（Electron）窗口 `data-window-drag` / `--dsh-frame-top-clearance` 避让系统按钮 | 未能验证 | 未启动真实桌面窗口（避免影响用户桌面/窗口会话）；Web 端仅验证属性、CSS 规则存在，Web 根节点无 `data-platform=darwin` 且变量为空，实测 `padding-top=24px` |
| 正式 DSH 正式 GUI 中的原始提醒布局（桌面端适配、字号/窄栏/触控等）及真实完成标记展示 | 未能验证 | 同上；本轮只在 DSH Web + 合成数据下验证，jsdom 覆盖布局细节 |
| 真实无原生连接时插件设置页的不可用降级（不伪造） | 未能真机验证（jsdom 覆盖） | 真实 DSH Web 始终有 `connection` 服务；浏览器测试通过 mock 让 RPC 失败/成功，走的是错误/数据路径；不可用组件仅由 `native-ui.test.tsx`、`client-connection.test.tsx` 覆盖 |
| 第三方插件市场 `dsh-market` 侧栏条目去重与 More 过滤真机效果 | 未能真机验证（jsdom 覆盖） | 隔离 minimal profile 未安装第三方 `dshmarket` 包（用户正常 profile 不允许触碰）；`sidebar-cleanup.test.tsx` 用 mock slots 条目含 `dsh-market` 验证过滤与卸载清理 |
| 侧栏清理“手动 pin 是否被覆盖”的真实用户操作路径 | 无法真机构造 | `schedules`/`dsh-market` 被从“更多”菜单过滤后没有可见入口可手动 pin；jsdom 仅验证每次挂载/重载会重放官方 `setPinned(false)`；`control` 对照验证官方 unpin 真实行为 |
| 宽屏→窄屏实时交叉时自动收起 | 未真机复现（jsdom 覆盖） | headless Chrome 通过 CDP `Emulation.setDeviceMetricsOverride` 改视口时连页面自建 `ResizeObserver` 也不回调（已单独验证），属于 headless 限制；初始窄屏加载的 `overlay` 模式已验证 |
| 分屏分隔线鼠标拖动、触控/触屏手势 | 未真机验证（jsdom 覆盖） | 与 P1 拖拽同期发现 pointer capture/headless 交互难以复现；键盘分屏比例已验证；jsdom `layout.test.tsx` 覆盖 |
| 真实系统时区/DST 切换下本地墙上时间不转换 | 未单独真机验证（单测/代码覆盖） | 本地事件全程以无偏移墙上时间字符串保存/显示；已核对存储与显示，未做浏览器时区仿真重载对比 |
| 插件完全卸载（删除包）后残留 | 仅验证“停用插件” | 隔离环境验证了停用后侧栏立即恢复“自动化任务”、刷新后无日历入口/无残留；未执行 `dsh plugin remove` 流程 |
| 自动化任务手动创建页实际提交“创建” | 未执行 | 只验证手动创建面板打开与字段展示（符合“手动创建面板”验证目标），避免在隔离 profile 中额外写入调度记录 |
| 根门禁 `hygiene`/其它全仓重型门禁 | 未全跑 | 本轮按任务范围跑了 verify-md-wrap/links/doc-budgets、check:docs 与根 typecheck；未跑全部仓库测试/构建门禁（与插件改动无关，静态合规 worker 负责合规报告） |

## 8. 结论与建议

- **结论**：`@matter/dsh-calendar` 的本地日程核心、四视图、表单校验、确认/放弃流程、失败重试、损坏数据保护、右栏四标签与颜色筛选、胶囊视图切换、主题与语言实时切换、布局持久化、插件设置页内嵌只读面板（合成数据全链路）、自动化任务官方面板切换与手动创建页、侧栏 `schedules` 去重及停用清理均实测可用；插件目录 typecheck/build/182 单测与仓库文档门禁/根 typecheck 全部通过。规划 #113 的验收项中，“宽度拖拽调整”是唯一明确未达成的功能验收（P1）；其余偏差集中在文案、英文窄栏响应式与示例数据语义（P2）。
- **建议顺序**：
  1. 先修 **P1-1** 右侧栏拖拽（稳定 `onDraggingChange` + 补 pointer 拖拽单测），并复跑 `pnpm test` 与真实 DSH Web 拖拽。
  2. 修 **P2-1** 完成时间重复 UTC、**P2-2** 英文分栏标签截断、**P2-3** 示例数据语义（代码或 README 二选一对齐）、**P2-4** 种子失败说明文案、**P2-5** 全天切换保留时间（可选改善）。
  3. 补真机验收：在真实桌面 DSH（临时 Electron profile）验证 `data-window-drag`/`--dsh-frame-top-clearance` 避让与提醒卡片布局；在用户授权、独立测试日历/提醒或受控合成系统数据下验证 JXA 真实读取；安装第三方 `dshmarket` 的隔离 profile 验证 `dsh-market` 去重；补无连接降级与宽→窄实时切换的真机场景。
  4. 若保留“保存后示例仍留”为有意设计，请更新 README 的“直到首次保存”措辞，并在测试里锁定该行为，避免后续回归与文档不一致。
