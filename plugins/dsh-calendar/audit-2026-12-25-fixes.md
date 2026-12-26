# @matter/dsh-calendar 审查问题修复报告（2026-12-25）

> 分支：`Ding1977/calendar-fixes`（基线 `e9ea6f2`，含两份 2026-12-25 审查报告）；实现提交：`ea619b0`（plugin 全部代码/测试/文档/证据），前置小提交：`fac09d3`（修正 main 既有 bots 规格使根文档门禁恢复）；本报告为分支最新提交。工作区为独立 new-child worktree，未改 `plugins/dsh-mail`、`plugins/dsh-bots`，未合并 main。

## 一、结论

两份报告的问题已逐条核对并修复：**P0 2/2 已修**；**P1 6/6 有明确处置（5 项已修；P1-5 隔离 DSH Web 证据已补全，真实 macOS 原生与真实 Electron 桌面避让列延期并说明）**；**P2 15/15 有明确处置（13 项已修；2 项保留设计说明并加固，见下）**。规划 #113 的本地日程、四视图、右栏、胶囊切换、设置页只读原生面板（合成 mock）均未回归；自动化任务改为官方公开布局导航，不再页内嵌入，差异已在 README 与本文列出待老板拍板。

**与原报告不同的有意差异（需知会）**：`#113` 原要求“自动化任务页承载官方 main 面板”并保持同页胶囊切换；按 DSH 槽位规范（feature plugin 不得读取/渲染另一 feature plugin 的组件与内部 store），本插件改用 `ctx.layout.selectPanel('schedules')` 导航到官方主面板；官方面板未加载/无权限时显示非阻塞不可用提示并保留日历内容。该差异待老板确认是否接受导航体验或向 DSH 请求官方内嵌扩展点。

## 二、合规报告问题清单逐条（P0=2 / P1=5 / P2=10）

### P0 / P1

| 编号 | 问题 | 状态 | 改动与验证 |
|---|---|---|---|
| P0-1 | 侧栏单槽影子包装篡改 `children`、卸载级联销毁官方声明 | 已修 | 删除 `hideRepeatedSidebarPanels` 及 `sidebar` shadow/`children` 复用/`setPinned`/`entriesOfSlot` 全部代码；新增 `test/slot-lifecycle.test.tsx` 以 SlotCore 等价 harness 验证 apply/dispose/HMR 后官方 `sidebar` 条目、`children` 声明与贡献完整，`entries/entriesOfSlot` 不被调用、`setPinned` 不被调用；真实 DSH Web 禁用/卸载后侧栏官方入口完好。 |
| P0-2 | 原生 RPC `/dsh-calendar/native` 无 owner 校验 | 已修 | `nativeRpcHandler` 接收第 4 参数 `peer`，全部 action 先校验 `peer.principal.kind === 'owner'`，非 owner/缺失 peer 统一返回稳定 `native/forbidden`（不泄露动作或数据）；增加 `NativeRpcGate` 每 Peer/全局并发与最小开始间隔；README 权限/敏感数据/并发边界；`test/native.test.ts` 覆盖非 owner 拒绝、busy、rate-limited。存储 RPC 同样 owner-only（`store/forbidden`），`test/host.test.ts` 覆盖。 |
| P1-1 | 越界改用户 pin、隐藏官方 `schedules`/第三方 `dsh-market`、过滤 More | 已修 | 与 P0-1 同一删除；插件只注册自己的 `sidebar.panellist`/`main`/`plugins.bundle.config`；`slot-lifecycle.test.tsx` 断言 owner entries/`setPinned` 未触碰；真实 DSH Web 侧栏同时存在“自动化任务”和“日历”，停用/卸载后官方入口与 pin 不受影响。 |
| P1-2 | 自动化任务绕槽渲染官方组件、以 CSS 改官方 DOM | 已修（路径合规；与 #113 体验差异待拍板） | 删除 `src/ui/AutomationTasks.tsx`、`watchScheduleEntry`、`entry.inject/store.create/useStore/locale` 手写绑定；顶部胶囊点击调用 `ctx.layout.selectPanel('schedules')`；导航失败/面板未加载显示 `[data-notice="automation"]` 非阻塞提示且不卸载日历；删除 `calendar.css` 所有 `[data-testid="task-manager-page"]` 与 `.cal-page-automation` 覆盖。`client-connection.test.tsx` 覆盖成功/抛错/缺 layout；真实 DSH Web 验证进入官方“自动化任务”页并返回日历保持事件与布局。差异见第一节。 |
| P1-3 | 日程/布局存浏览器 `localStorage` | 已修（Host 存储域；多标签页同步/冲突策略保留说明） | 新增 `src/host/storage.ts`：Host `ctx.inject(['connection','webServer','storageDomain'])` 打开 `dsh_calendar` 域（`records` 表 `events`/`layout`，注意 DSH `UNIT_NAME_RE` 不允许连字符故用下划线）并注册 owner-only `/dsh-calendar-store/store`；`src/ui/hostStore.ts` 提供异步 `RemoteCalendarRepository` 与布局 load/save，客户端不再写 `localStorage`。保留 schema 版本/字段校验/损坏与不支持版本保护（`parseStoreValue`、`parseLayoutRecord`），旧 `matter.dsh-calendar:events:v1` 与 `matter.dsh-calendar:layout:v2` 在 Host 记录缺失时迁移一次，写成功才删旧键，坏旧数据不覆盖；布局损坏/不可用显示非阻塞 `[data-notice="layout"]` 提示；保留示例/写失败/重试语义（含异步写入队列安全）。`test/host.test.ts`、`test/host-store.test.ts`、`test/controller.test.ts`、`test/ui-smoke.test.tsx`、真实 DSH Web 验证 `home/storages/dsh_calendar.json`、localStorage 只剩宿主 `dsh.workspace.view.v5`、保存失败拦截后重试恢复并刷新保留。**保留限制**：DSH storageDomain 没有跨进程变更推送，本插件未提供多标签页实时同步/冲突合并（每次加载/重试读取最新记录，并发编辑最后写入覆盖）；README 已声明数据仅在 DSH profile 内、非备份不跨设备。 |
| P1-4 | `engines.dsh` 过旧、node 低于宿主 | 已修 | `package.json`：`engines.dsh = "^0.4.0-alpha.1"`（已验证 0.4.0-alpha.1，prerelease 语义下上限 0.5.0）、`engines.node = "^24.22.3 || >=26.13.1"`（与 DSH 0.4 根一致；本地别名 Node 24.13 安装只产生 warning，真实 DSH 应用 runtime 为 24.22.3）；README 同步。 |
| P1-5 | 真实 DSH GUI/原生验收证据不足 | 部分修/延期 | 已在隔离 DSH 0.4.0-alpha.1 Web（临时 `DSH_HOME`、独立 Chrome headless CDP）重新实测并留档，证据见 `plugins/dsh-calendar/audit-evidence-2026-12-25/` 与第三节；**延期项**：真实 macOS 日历/提醒 JXA/EventKit 权限与真实数据语义（任务禁止接触真实数据/Keychain/写入）、真实 Electron 桌面窗口标题栏避让与 `--dsh-frame-top-clearance`（未启动真实桌面会话）、真实系统时区/DST；均未伪造，报告与 README 已列未验证。 |

### P2（静态 10 项）

| 编号 | 问题 | 状态 | 改动与验证 |
|---|---|---|---|
| P2-1 | `immediately: true`；手写 ModuleLoader 打包 | 已修/保留加固说明 | 移除 `dsh.client.immediately`；`scripts/build.mjs` 校验单文件/无 lazy import/无 sourcemap/无私有 DSH import/受限外部依赖/样式完整与 CSS 作用域，`pnpm test` 开始前 `node --check` 两个构建与文档脚本；真实 DSH 客户端加载器通过；独立插件包仍无法调用非公开官方 Client preset，构建步骤已自检并在 README 记录。 |
| P2-2 | Host/Client 入口导出过宽 | 已修 | Host 入口仅导出 `name`/`inject`/`Config`/`apply`（`test/host.test.ts` 断言）；Client 仅导出 `name`/`inject`/`apply`，删除 default、`BUNDLE_PACKAGE` 导出、`hideRepeatedSidebarPanels`、任何 `entriesOfSlot`；`test/ui-smoke.test.tsx` 断言构建 bundle 导出键仅三项。测试直接 import 内部源码。 |
| P2-3 | Host 服务注入过宽、无 Config、平台错误死代码、`completeReminder` 类型 | 已修 | Host `inject = []`，通过 `ctx.inject(['connection','webServer'])` 与 `ctx.inject(['connection','webServer','storageDomain'])` 可选挂载；新增 `src/host/config.ts` Standard Schema `Config`（7 个可调超时/输出/并发/频率/记录上限，带范围与跨字段夹取，`test/host.test.ts` 覆盖默认/合法/非法）；`assertNativePlatform` 接入 `osascriptRunner`（非 macOS 返回 `native/unsupported-platform`，缺失 runner 映射 `native/runner-missing`）；`completeReminder` 改 async 以 rejected promise 统一返回 `native/write-disabled`。 |
| P2-4 | Client 缺 `theme` 注入、`useTheme` 选整份快照 | 已修 | `inject = ['slots','locale','theme']`；`ConnectedCalendar`/`PluginSettings` 只调用 `useTheme(s => s.active.colorScheme)`，`useColorScheme` 兜底；`test/ui-smoke.test.tsx` 验证 selector 只返回颜色方案且对字号等其他字段变化返回同一值；真实 DSH 深浅色切换生效（根/日历颜色切换，截图 10/20）。 |
| P2-5 | 客户端组件层偏差（ReactNode props/大对象 store 传递/宽松 any） | 部分修 + 保留说明 | 已改：Toolbar 不再接收 `pageSwitch/rightToggle` ReactNode，而是内部渲染 PageSwitch/LayoutToggle；`RightRailTab.title` 改为纯字符串并输出 `title`/`aria-label`；`Slots.register` 泛型，去除 `any` 与 `Props` 宽松扩展；`useTheme` 改标准 prop 路径；PluginSettings view 类型化。**保留**：`CalendarView` 仍以 `ctrl/state` props 接收日历内部控制器（共享同一插件内部 store），`LayoutFrame/RightRail` 仍以 ReactNode children 组合自有框架；它们不是注册给其他插件的公共 slot 合同，未触碰其他插件组件/store，审计也标注为非硬阻断工程偏差；完整迁到 DSH hooks 容器会重写整套受测组件接口，暂无用户可见收益，记录为后续工程整理。 |
| P2-6 | 弹窗 `inert` 只覆盖 main、switch 语义 | 已修 | 弹窗打开时整个 `.cal-layout-frame`（含右栏）设 `inert`，关闭后恢复并保持焦点回退；全天控件改为 `role="switch"` + `aria-checked`（保留原生 checkbox 键盘行为）；`ui-smoke.test.tsx` 断言 frame inert/main 非直接 inert、switch 语义与切回时间恢复。 |
| P2-7 | 文档/门禁/14 层归属/绝对路径/注释 | 已修（插件内等效门禁；根规范最小修正） | README 安装路径改 `<repo>/plugins/dsh-calendar`，补齐配置（含 YAML 示例/范围/默认）、扩展点、Model Experience、数据/备份/跨设备边界、权限与敏感数据、升级/兼容；`src/ui/layout/README.md` 重写（Host persistence API、`splitMinWidth`、`dsh-calendar-*` 前缀、`--dsh-calendar-*` 内部变量、内联 glyph、无 localStorage）；修正 `calendar.css:392` 过时“portaled into body”注释。新增 `scripts/verify-docs.mjs` + `pnpm run check:docs` 等效执行 wrap/相对链接/预算（README 6200、layout README 4000、本报告 30000 字符）；两份历史审查报告作为不可变输入排除并在本文说明（其硬换行/长度超预算未改）。根 `verify-md-wrap/links/doc-budgets/check:docs` 全绿；未改根门禁 patterns（避免影响并行的 mail/bots 目录），插件内等效覆盖并写入 package 脚本。 |
| P2-8 | JXA 提醒自旋超子进程超时、未请求授权、忽略回调 error、env 继承 | 已修（真实 macOS 行为仍待验收） | 提醒自旋时间由 `Config.nativeReminderSpinMs` 传入脚本 argv 并始终夹到 `nativeReadTimeoutMs - 500ms` 以下；EventKit 脚本检查 `authorizationStatusForEntityType`，未决定时调用 `requestFullAccessToRemindersWithCompletionHandler`（旧 API 回退），拒绝/回调 error 识别为 `DSH_NATIVE_PERMISSION_DENIED` 并映射 `native/permission-denied`；`fetchRemindersMatchingPredicateCompletion` 检查 error 参数；`osascriptRunner` 仅传最小环境（PATH/LC_ALL/LANG 及 HOME/USER/LOGNAME/TMPDIR）；`minimalOsascriptEnv`、平台错误、超时/权限映射、授权/拒绝/回调错误在 `test/native.test.ts`（含隔离 VM）覆盖。 |
| P2-9 | 测试缺口/非 hermetic | 已修 | 新增 SlotCore 等价生命周期测试（真实导入 client `apply`）、非 owner RPC 与限流测试、Host storage/迁移/损坏测试、真实浏览器导航路径测试（jsdom ctx.layout 模拟）与真实 DSH Web 官方 schedules 交互验收；`pnpm test` 自动先 build + 脚本语法检查，脱离旧构建也能直接运行；README 保持“合成测试≠真实 GUI/macOS 验收”声明。真实 `ui-schedule` 组件在真实 DSH Web 中验证，jsdom 不做假称。 |
| P2-10 | `matter-*` 全局前缀、宿主 sprite `<use>` | 已修 | 全量重命名 `matter-layout-*`→`dsh-calendar-layout-*`、`matter-rail-*`→`dsh-calendar-rail-*`、`--matter-*`→`--dsh-calendar-*`、`data-matter-*`→`data-dsh-calendar-*`；`LayoutPanelGlyph` 改内联 SVG 路径，不再引用 `#dsw-icon-*` sprite；`calendar-theme.test.ts` 断言无旧前缀/无 `<use`/无官方 DOM 选择器；真实 DSH Web 图标与布局正常。 |

### 其他合规观察项

- `src/locales/zh.ts` 提醒取消文案已改为“后台或系统侧已开始的请求可能仍在运行”；提醒 200 条显示上限继续保留并在 README 说明。
- 根 `check:docs` 发现 main 既有 `.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md` 的失效文档引用与禁用词 `provenance`（与日历无关，阻断任务要求的根门禁）；以 `fac09d3` 最小替换 7 处引用/词语，未改其他根配置；同时根 `pnpm install --frozen-lockfile` 补齐 workspace 链接后根 `typecheck` 通过。

## 三、动态可用性报告问题清单逐条（P1=1 / P2=5）

| 编号 | 问题 | 状态 | 改动与验证 |
|---|---|---|---|
| 可用性 P1-1 | 右栏宽度鼠标拖拽失效 | 已修 | `LayoutFrame.tsx` 的 `ResizeHandle` 用 ref 保存 `onDraggingChange`，卸载清理 effect 只挂载/卸载一次（不再随父组件新内联回调清理而取消拖拽），并保留 pointer capture；`test/layout.test.tsx` 增加真实 pointer down/move/up 拖拽断言（旧 bug 会卡在 340）与分屏分隔线指针拖动断言；真实 DSH Web CDP 鼠标拖动验证 `data-dragging=right`、宽度 320→380、松开清标记、键盘 ArrowLeft 396、布局写入 Host `layout` 记录。 |
| 动态 P2-1 | 提醒完成时间重复 `UTC UTC` | 已修 | 删除 `zh/en` 的 `completedUtc` 末尾 ` UTC`，保留 `wireTime` 自带 ` UTC`；`test/native-reminders-ui.test.tsx` 断言不含 `UTC UTC`；真实 DSH Web mock 提醒卡片显示“完成时间记录为 2026-12-25 10:00 UTC”。 |
| 动态 P2-2 | 英文分栏右栏标签截断 | 已修 | 日历右栏 `maxWidth` 640、`splitMinWidth` 600（布局框架新增 `RightRailOptions.splitMinWidth`，通用默认仍 500）；tab 输出 `title`/`aria-label`；`layout.css` 窄容器查询（≤400px）下 tab 不收缩省略、字号/间距收紧且 tablist 可横向滚动，控件保持可见；真实 DSH Web English + 600px 分屏验证 8 个 tab 均 `scrollWidth===clientWidth`（文字完整未截断，第二面板 tablist 可滚动且按钮可见），截图 `10-calendar-en-dark-split.png`。 |
| 动态 P2-3 | 首次保存自己日程后示例仍保留且“清空示例”消失 | 已修 | 与 README 一致：首次保存新建日程时自动移除 `welcome-*` 示例；“清空示例”只删除示例保留用户事件；示例仍在时（含重载）持续显示提示与入口；`test/controller.test.ts`、`ui-smoke.test.tsx` 覆盖保存/失败重试/清空混合数据；真实 DSH Web 保存“验收测试日程”后网格只剩自己的事件且 samples 提示消失。 |
| 动态 P2-4 | 首次示例写入失败通知正文为空 | 已修 | `Calendar.tsx` 的示例通知在 `seedNotSaved` 时始终展示 `form.notSaved` 正文（即使同时有存储错误），且失败时不给“清空示例”；`ui-smoke.test.tsx` 断言失败状态显示 `form.notSaved` 正文、重试成功后切回 seeded 正文与清空按钮。 |
| 动态 P2-5 | 全天开关切回丢失已填时间 | 已修 | `FormModal` 增加 `beforeAllDay` 备份；`updateDraft` 进入全天时保存原定时起止，切回时若全天日期未改则精确恢复，若日期已改则保留新日期并复用原钟点；`controller.test.ts`、`ui-smoke.test.tsx` 覆盖。

## 四、规划 #113 偏离/保留项

- 本地日程月/周/日/年、新建/编辑/删除/脏确认、示例/失败重试、中英文/主题、两栏布局/右栏标签/迷你月历/颜色筛选、插件设置页只读面板、胶囊视图切换均保留并通过真实 DSH Web 实测。
- 自动化任务：由“页内承载官方 main 组件”改为“公开 `ctx.layout.selectPanel('schedules')` 导航到官方主面板”，原因是不读取另一插件内部 `StoredEntry`/store 生命周期、不绕槽渲染器、不修改官方 DOM；未加载/无权限保留不可用提示且不丢日历内容。是否接受该体验或向 DSH 请求内嵌扩展点待老板拍板。
- 侧栏去重与第三方 market 隐藏已完整删除（属 #113 未要求的越界行为），不再改写 pin 或过滤 More 菜单。

## 五、测试与验收证据

- 插件目录：`pnpm install --frozen-lockfile`（仅因本机 Node 24.13 低于声明上限产生 engine warning）、`pnpm run typecheck` 通过、`pnpm run build` 生成 `lib/index.js` + `lib/client.js`（246 KiB）、`pnpm test` **17 files / 209 tests 全部通过**（会先校验构建脚本并重新构建）；`pnpm run check:docs` 在最终提交（含本报告）通过。
- 仓库根：`pnpm run verify-md-wrap`、`verify-md-links`、`verify-doc-budgets`、`check:docs`、`pnpm run typecheck` 全部通过（根 typecheck 需先根 `pnpm install --frozen-lockfile` 补齐 workspace 链接）。
- 真实 DSH 0.4.0-alpha.1 Web（隔离临时 `DSH_HOME=/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/cal-fixes-accept/home`，Chrome headless 159 CDP，截图/日志/临时存储快照已复制到 `plugins/dsh-calendar/audit-evidence-2026-12-25/`，临时目录验收后清理）：
  - 加载：`__DSH_BOOT__.entries=99` 含 `@matter/dsh-calendar`，Plugins 显示 v0.1.0/运行中、link 来源；`dsh-web.log` 无 warning/error，浏览器 console/exception/log 为空；首启展示 3 条示例并写入 Host `storages/dsh_calendar.json`。
  - 月/周/日/年切换与 `2026年12月`/`第 52 周`/日标题/年视图截图（`02-calendar-month.png`、`04-view-week/day/year.png`）；新建空标题校验（aria-invalid/焦点）、填字段保存后示例自动移除且网格只剩新事件（`06-after-save.png`）、编辑、删除二次确认（`07-delete-confirm.png`）、刷新后空存储不回填示例。
  - 真实鼠标拖拽 320→380（拖动中 `data-dragging=right`，松开清除）、键盘 ArrowLeft→396、分屏 600px（`03-rail-split.png`）、布局持久化到 Host `layout`（`rightWidth:600, split:true, splitRestoreWidth:396, activeTabId:'calendar'`）；全屏/退出/收起/重开焦点；初始 800px 视口为 `overlay`、主栏 inert、收起释放、重开恢复 overlay（`26-narrow-overlay.png`）。
  - 中英文与明暗即时切换：English + dark 下标题/视图/胶囊/右栏标签全英文，根 `data-scheme=dark`、背景 `rgb(21,21,23)`（`10-calendar-en-dark-split.png`）；中文 + light 背景 `rgb(255,255,255)`（`20-calendar-light-zh.png`）。
  - 写入失败/重试：浏览器内拦截 `/dsh-calendar-store/store` saveEvents 返回失败，保存后弹窗关闭、错误通知出现、无成功 toast（`21-save-failure.png`），失败状态下重试仍失败，恢复后重试成功并刷新保有该事件（`22-save-retried.png`）；脏编辑 Esc 出现放弃确认（`23-dirty-confirm.png`）；右栏“日历”标签颜色筛选同步隐藏/恢复；全屏 `mode=fullscreen`、main inert、退出 push。
  - 设置页原生只读（安装 `window.fetch` mock，未读取真实数据）：打开详情仅发 `calendars`，合成日历列出；选可写日历发 `events:1` 显示 2 条日程及重复计数/截断说明（`14-native-calendar-events.png`）；只读日历显示“未检索此日历的日程”（`15-native-readonly.png`）；切“提醒事项”不自动请求，点击读取才发 `reminders`，显示 2 清单 3 状态，完成时间无重复 UTC，`<script>` 以纯文本显示（`17-native-reminders.png`）；状态筛选只改内存不追加请求（calls 保持 4）。
  - 自动化任务：点顶部胶囊后进入官方调度主面板（“自动化任务/新建/已开启/已暂停/已结束/全部/推荐”），`.cal-layout-frame` 卸载（`18-automation-navigated.png`），侧栏同时保留“自动化任务/日历”；返回日历后事件“自动化前事件”与 600px 分屏布局保持（`19-returned-calendar.png`）。
  - 停用/启用/卸载：停用后侧栏立即恢复“自动化任务”，刷新仍无“日历”、无报错（`29-plugin-disabled.png`）；重新启用后侧栏恢复“日历”，事件与布局从 Host 存储恢复（`30-plugin-reenabled.png`）；`dsh plugin --profile web remove @matter/dsh-calendar` 后重启，`__DSH_BOOT__` 无日历，侧栏为“插件/自动化任务/更多”，`storages/dsh_calendar.json` 仍保留（数据不丢），`plugin-detail`/`uninstall` 日志无告警（`32-after-uninstall.png`）。
  - 证据目录：`plugins/dsh-calendar/audit-evidence-2026-12-25/`（21 张关键截图、`dsh-web.log`、`dsh-web-uninstall.log`、`temp-dsh_calendar-storage.json`）。
- 披露：在“停用插件”实测脚本中打开插件详情前未挂原生 fetch mock，按产品行为详情页可能自动发过一次 `calendars` 元数据读取请求；该脚本只读取按钮/侧栏文本，未查看、记录或输出任何真实日历返回内容，未请求 events/reminders、未执行任何写入；其他原生面板测试均在安装合成 fetch mock 后执行，并明确不把该次请求计入验收证据。

## 六、未验证/延期项

| 项 | 原因/状态 |
|---|---|
| 真实 macOS 日历/提醒 JXA/EventKit 授权、真实日历/事件/提醒字段、完成标记/优先级/UTC 与时区语义 | 任务禁止读取真实数据/Keychain/真实写入；仅隔离 VM 合成代理单测与浏览器 fetch mock 验证通过，真实授权弹窗与系统行为未验证，未伪造。 |
| 真实 Electron 桌面窗口 `data-window-drag`/`--dsh-frame-top-clearance` 避让 | 未启动真实桌面窗口（避免影响用户桌面会话）；Web 仅核对属性与 darwin CSS 规则存在，真实桌面避让待验收。 |
| 真实设备/系统时区与 DST、触控手势、宽屏→窄屏实时交叉自动收起 | 仅单测/jsdom 与初始窄屏真实验证；headless 下动态 ResizeObserver 不回调，未真机复现宽→窄实时交叉。 |
| 多标签页并发编辑冲突/实时同步 | storageDomain 无跨进程推送；当前为每次加载/重试读取最新记录、最后写入覆盖，README 已声明；未实现实时同步。 |
| 真实原生 RPC 非 owner 的端到端 HTTP 复现 | owner-only 拒绝由 `native.test.ts`/`host.test.ts` 单元与 handler 合约测试覆盖；未构造真实 API token/guest Peer 发真实请求。 |
| 自动化任务同页嵌入体验 | 公开 API 无法把官方 main 面板嵌入本插件页面，已采用导航；待老板决策或上游扩展点。 |
