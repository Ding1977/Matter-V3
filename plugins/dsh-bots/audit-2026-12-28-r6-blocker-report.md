# Matter Bots R6（#185）阻塞报告：rc.1 `ui-sidebar` 两列 fork 机制与 §5.2 不符（待拍板）

## 结论摘要

| 项 | 结果 | 证据 |
|---|---|---|
| 基线 | 本地 `main` `b7fecbf8`（含 R5；未前进） | `git log -1` |
| rc.1 `ui-sidebar` 槽位名 | 与 alpha.1 一致：`sidebar`（single root）及其子槽 `sidebar.brand.mark/name`、`sidebar.toggle.badge`、`sidebar.panellist`、`sidebar.panellist.trailing`、`sidebar.panellist.actions`、`sidebar.workspaces`、`sidebar.settings`、`sidebar.footer.action`、`sidebar.session.action`，另有 `shell.leading`；无 `sidebar.rail`、无 `split` 模式 | `blocker/rc1-vs-alpha1-diff.txt` |
| rc.1 与 alpha.1 实际差异 | `SidebarSectionOwnerProps` 新增 `collapsed`（必填）；滚动条 quiet 状态改由 `scrollHandoff.setPointerInside` 管理（删除本地 `pointerInside` state 与 `.quietBars` CSS 规则）；槽位与 Factory 声明零差异 | 同上 |
| §5.2 指定的本地覆盖方式：`cordis.patch.yml` 覆盖 `ui-sidebar` 行 `name` 为 fork 包路径 | **不可行**：`applyPatches` 把 `name` 当作断言（name guard），不匹配时 `warn("patch: name mismatch ... skipping")` 并跳过整条 patch，官方 `name` 保持不变 | `blocker/patch-name-guard-source.txt`、`blocker/probe-name-override-dump.txt` |
| 同包名 profile 本地包 shadow 官方 `ui-sidebar` | **不可行**：installation-scope 包优先于 profile-scope，profile `node_modules/@deepseek-ai/dsh-client-ui-sidebar` 不被加载 | `blocker/probe-profile-shadow.txt` |
| 可行替代 A：bundle patch `- id: ui-sidebar disabled: <expr>` 停用官方行 + `insert` 本地 fork 行（新 `id`、新包名、新 ModuleLoader id，`name` 为相对 patch 文件路径） | **可行（已隔离验证）**：fork 行进入 `__DSH_BOOT__`；浏览器中 `sidebar` 槽由 fork 挂载、官方 `ui-sidebar` 不在行内、`slotErrors=0`、console/pageerror 0 | `blocker/probe-disable-plus-insert-fork.md`；同包名 fork 行也可行（`r6-fork3`） |
| 阻塞点 | 替代 A 使 `--dump-config` 在默认（two-column）下出现 `- id: ui-sidebar ... disabled: !!js process.env.DSH_BOTS_SIDEBAR_SHELL !== 'official'`，与验收判据「`--dump-config` 无 `ui-sidebar disabled`」字面冲突；同时与 §5.2「覆盖行 `name`」的写法和「删 `ui-sidebar disabled` 覆盖」的表述不一致 | 同上 |
| 代码改动 | 无（按任务要求未硬改）；仅新增本报告与 `audit-evidence-2026-12-28-r6/blocker/` 探测证据 | — |
| 测试 | 未跑 `npm run check`（无代码改动）；已 `npm ci`（rc.1 依赖，`/tmp/dsh-bots-rc1-npm-cache`） | — |

## 事实详情

1. **rc.1 `ui-sidebar` 源码/包与 alpha.1 的差异**（只读对照 `/Users/dylan/projects/dsh-src` 与 `/tmp/dsh-bots-rc1-cli/node_modules/@deepseek-ai/dsh-client-ui-sidebar`）：
   - `index.ts`、`contract/slots.ts` 的槽位声明无差异（后者仅新增 `SidebarSectionOwnerProps.collapsed` 字段与 `SectionScroller` 注释）。
   - `SidebarRoot.tsx` 仅把 `pointerInside` state/`.quietBars` 换成 `scrollHandoff.setPointerInside`，并在 `renderSlot('sidebar.workspaces', …)` 增加 `collapsed` 字段；`SidebarRoot.module.css` 删除 `.root.quietBars` 规则。
   - 槽位清单中没有 `sidebar.rail`，`sidebar.panellist` 也没有 `split` 字段；因此两列只能在 `sidebar` 槽位占据者（fork）内实现。
2. **patch `name` 是断言不是覆盖**（`/tmp/dsh-bots-rc1-cli/node_modules/@deepseek-ai/cordis-plugin-include/src/patch.ts` 及 `lib/index.js:292`）：
   - `if (name && name !== target.name) return warn("patch: name mismatch for %C (expected %C, got %C), skipping", id, target.name, name)`。
   - 实测 `--dump-config` 输出 `dsh: [.../cordis.patch.yml] patch: name mismatch for "ui-sidebar" (expected "@deepseek-ai/dsh-client-ui-sidebar", got "@matter/ui-sidebar-two-column"), skipping`，随后 `- id: ui-sidebar` 仍为官方包且无任何 override。
3. **profile 本地同包名 shadow 不生效**：
   - 把 `@deepseek-ai/dsh-client-ui-sidebar` 放入隔离 profile 的 `node_modules` 并在其 `lib/index.js` 加写文件标记，启动后标记未产生；`dump-config` 仍指向官方包。原因：运行时解析把 installation-scope 条目排在 profile-scope 之前（`dsh-app-boot` profile resolution）。
4. **可行替代 A 的隔离验证**（`/tmp/r6-fork2`，只读临时目录）：
   - patch：`- id: ui-sidebar disabled: !!js "process.env.DSH_BOTS_SIDEBAR_SHELL !== 'official'"` + `- insert: [{ id: ui-sidebar-two-column, name: './fork/lib/index.js', disabled: !!js "process.env.DSH_BOTS_SIDEBAR_SHELL === 'official'" }]`；fork 包改名 `@matter/ui-sidebar-two-column`，`lib/client.js` 的 `__ModuleLoader__.load` id 同步改名。
   - `--dump-config`：官方 `ui-sidebar` 保留官方 `name` 且带上述 `disabled` 表达式；新增 `ui-sidebar-two-column` 行 `name: file://<profile>/fork/lib/index.js`。
   - 浏览器（headless Chrome，1440×900）：`__DSH_BOOT__` 含 `@matter/ui-sidebar-two-column` 行；`style[data-plugin="@matter/ui-sidebar-two-column"]` 存在；`sidebar` 槽由 fork 挂载（官方 `[data-plugin="@deepseek-ai/dsh-client-ui-sidebar"]` 不存在）；`slotErrors=0`；console/pageerror `[]`。
   - 同包名 fork 行版本（`r6-fork3`）也可加载并挂载 `sidebar` 槽（`sidebarRoot=true`、`slotErrors=0`、日志空），但 fork 与官方共用包名不利于区分诊断。
   - 相对路径 `name` 由 `anchorInsertedPluginNames` 按 patch 文件所在目录锚定成 `file:` URL，因此 fork 可随 `@matter/dsh-bots` 包一起交付（例如 `plugins/dsh-bots/fork/ui-sidebar/`），但需纳入构建与 `files` 列表。
5. **阻塞与冲突**：
   - 任务说明明确写了「例如新槽位无法通过 bundle patch 覆盖 fork 包名……停下来把事实与选项写进邮件/报告，不要硬改」——本次正好命中该场景。
   - 替代 A 与验收判据「`--dump-config` 无 `ui-sidebar disabled`」字面冲突（默认 two-column 下官方行必须被 disable 才不与 fork 的 `sidebar` 单槽声明/子槽声明冲突）；与 §5.2 的「删 `ui-sidebar disabled` 覆盖」「改行 `name`」表述也不一致。
   - 未发现第三种「保留官方行 enabled 且 fork 取得 `sidebar` 槽」的公开机制：`sidebar` 是 single；`priority` 只能让更低优先级条目先渲染，但子槽声明 `sidebar.brand.mark/...` 由官方条目声明，fork 再声明会抛 `slot ... is already declared`；改行 `name` 被 name guard 跳过；同包名双行会触发 client-modules 多来源/重复注册错误。

## 选项（供老板拍板）

| 选项 | 做法 | 优点 | 代价/风险 | 是否符合字面验收 |
|---|---|---|---|---|
| **A（推荐机械等价，已隔离验证可行）** | 保留 `cordis.patch.yml` 中 `- id: ui-sidebar` 行但语义改为「two-column 时停用官方行、`official` 时恢复」；新增 `insert` 本地 fork 行（`id: ui-sidebar-two-column`，新包名/ModuleLoader id，随插件交付 `fork/ui-sidebar/`）；默认 `two-column`、`DSH_BOTS_SIDEBAR_SHELL=official` 回退官方一列 | 两列功能可落地，已验浏览器挂载/零 slotError；回退一条环境变量；fork 与官方包名分离便于诊断 | `--dump-config` 出现 `ui-sidebar disabled: !!js ... !== 'official'`；仍是「停用官方行」，与 §5.2 的措辞和「无 ui-sidebar disabled」判据冲突；fork 维护 +2–3 人日与升级耦合 | 否（需老板确认接受该表达式作为新判据，或把判据改写为「two-column 默认下 `ui-sidebar` 行为停用且 `official` 恢复」） |
| **B（P2 退化）** | 不 fork；默认保留官方一列 `ui-sidebar`；Bots 只注册 `sidebar.panellist`（`dsh-bots`, order 12）/`sidebar.panellist.trailing`/`main`，删除自绘壳/原语/`sidebar.css`/旧 patch | 零 fork 维护、完全符合「无 `ui-sidebar disabled`」与公开槽位纪律；UI 门禁可过 | 不满足「rail 56 + 右列 224」两列要求（仅官方一列）；验收 6 张两列截图/宽度判据需重定义 | 功能否；文档/删除项可过 |
| **C（等上游）** | 与 B 相同的官方一列为默认，同时落上游 propose 文档；`two-column` 值仅作为未来上游槽位启用后开关（当前等价 official） | 与上游方向一致、升级风险最低 | 本轮交付无两列视觉；老板要求的再设计未实现 | 否（两列） |

补充子选项：若接受 A，可把 fork 保持官方包名（`@deepseek-ai/dsh-client-ui-sidebar`）以复用官方样式作用域，或新包名 `@matter/ui-sidebar-two-column`（已验证）；推荐新包名。另可把 `DSH_BOTS_SIDEBAR_SHELL` 环境变量与 `Config.ui.sidebarShell` 同步改为 `two-column|official`（与 §5.2 一致），fork 行 disabled 表达式由 `!!js` 读同一环境变量，`Config.ui.sidebarShell` 经 browser-synced config 控制 Bots Client 侧行为（fork 的加载由 Host patch 层决定，Client config 改动无法反向 load/unload 官方行，需在报告中写清）。

## 遗留/未做（待拍板后再执行）

- 两列 fork 实现、删除 `shell/*`/`primitives/*`/`sidebar.css`/旧 `ui-sidebar disabled` 覆盖（若选 A 需改写而非纯删）、`Config.ui.sidebarShell` 语义改、Bots Client 改写、`scripts/build.mjs` 放行 `ui-primitives`/CSS Modules、UI 门禁、6 张截图与 `outputs.txt`、审计/用量/清理核对、P1/P2 候选表、README/`docs/subsystems/bots.md`/Agent Note —— 全部因阻塞未开始。
- 未改任何源码/配置；未提交；`plugins/dsh-bots/node_modules` 已 `npm ci`（rc.1 依赖）；探测用临时目录在 `/tmp`，未触碰真实 `~/.dsh`、未用真实模型/Matter。

## 改动范围

- 新增：`plugins/dsh-bots/audit-2026-12-28-r6-blocker-report.md`、`plugins/dsh-bots/audit-evidence-2026-12-28-r6/blocker/*`（探测证据）。
- 无 tracked 源码修改、无 commit。
