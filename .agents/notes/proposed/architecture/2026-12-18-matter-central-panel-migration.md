# Agent Note: Matter 标准插件与中央面板迁移

Status: proposed

## Problem

当前 `@matter/ui-matter` 是官方右侧栏里的一个页面类型：`apply` 只注册 `sidebarRightTabs` 的 `matter` 页面与 `sidebar.right.pane.tab` 页面体，入口是右栏引导页的 Matter 卡片；它不注册 `main` 与 `sidebar.panellist`，也不具备 DSH 标准 bundle 的 `dsh.bundle.patch`、插件页元数据与图标。这一形态由[前端总体规划](2026-12-14-client-ui-master-plan.md) D2 决定，理由是全局面板激活时官方右栏隐藏、在屏会话清空，列表与详情不能同时留在官方右栏里。

现在要求改变形态：Matter 迁到标准插件，左侧系统导航栏出现入口，页面内容放进中央 `main` 面板，并在中央面板内使用自建的三栏布局框架；右侧栏入口保留，仍可从右栏启动。这会同时改动插件装配方式、DSH 席位、页面布局、右侧栏入口、会话关联能力、测试与门禁，不能只改一处注册调用。

本笔记拥有迁移的边界、影响面、目标形态与阶段顺序；视觉几何、页面规范与阶段编号仍归[前端总体规划](2026-12-14-client-ui-master-plan.md)，详情块边界归[工单详情生命周期与详情块插件](2026-12-15-issue-lifecycle-and-detail-plugins.md)，工单数据契约归[工单工作台开发计划](2026-12-14-issue-workbench-delivery-plan.md)。

## Decision

```mermaid
flowchart LR
  subgraph DSH["DSH 桌面端"]
    NAV["系统导航栏<br/>sidebar.panellist：工单 · 项目 · 文档"]
    MAIN["中央面板 main<br/>matter-issues / matter-projects / matter-docs"]
    RB["右侧栏<br/>引导页 Matter 卡片"]
    RB -->|"launcher：默认打开工单面板"| MAIN
    NAV -->|"selectPanel(matter-issues / matter-projects / matter-docs)"| MAIN
  end
  subgraph MATTER["Matter 中央面板（自建三栏）"]
    COL1["左：栏目导航<br/>工单：视图与筛选 / 项目：项目列表 / 文档：文档树"]
    COL2["中：当前内容<br/>工单列表或看板 / 项目概览 / 文档正文"]
    COL3["右：RightRail 详情<br/>工单详情 / 项目信息 / 文档信息"]
    COL1 --- COL2 --- COL3
  end
  MAIN --> MATTER
```

### D1 · 目标形态

- `@matter/ui-matter` 成为 DSH 标准 bundle 插件：包声明 `dsh.bundle.patch`，自带 `cordis.patch.yml` 插入 `matter-ui-matter` 行，补插件页 locale 元数据、图标与 `files` 清单，可由 Plugins 页与 `dsh plugin` 管理。
- 左栏系统导航拆开：注册 `sidebar.panellist` 三条入口，分别为工单、项目、文档，各自对应一个 `main` keyed slot；点击后 `ctx.layout.selectPanel(PANEL_ID)` 选中对应中央面板。先只放这三个入口，交付物、成员暂不占系统导航，留待各自阶段接入或并入工单视图。
- 三个中央面板共用一套三栏页面框架，按各自栏目填充：左列为栏目内导航（工单为视图与筛选，项目为项目列表，文档为文档树），中列为当前内容（工单列表/看板、项目概览、文档正文），右列复用 `@matter/ui-right-rail` 的 RightRailLayout / RightRail / RightRailToggle 展示详情或信息栏。工单行点击不再整页切换详情，而是选中并在右栏打开详情；右栏收起后保留当前选中与列表滚动位置。
- 右侧栏入口保留：右栏引导页的 Matter 卡片仍是启动入口，点击调用 `layout.selectPanel(PANEL_ID)` 切到中央面板；右侧栏不再承载完整的 Matter 工作区页面。

### D2 · 席位、标识与注册

| 用途 | DSH 契约 | 目标值 |
|---|---|---|
| 中央面板 | `main` keyed slot，root scope | 三个 key：`matter-issues`（工单）、`matter-projects`（项目）、`matter-docs`（文档）；同一个三栏页面组件按栏目参数渲染，各自注册 |
| 系统导航入口 | `sidebar.panellist` list，root scope | 三条：`id: "matter-issues"` / `"matter-projects"` / `"matter-docs"`，`order` 依次 15、16、17（主页 5、任务 10 之后，连续排列；最终顺序随导航排期定），`label` 分别为工单、项目、文档，组件是各栏目图标 |
| 右栏引导卡片 | `sidebarRightTabs.register` 的 `guide` 条目，仍在会话画面显示 | 沿用 `id/kind: matter-ui-matter` 与 `guide.id: matter-ui-matter`、`order: 20`；保留既有标题与描述键；卡片仍是一张 Matter 入口，默认打开工单面板；如果后续需要右栏直达项目/文档，可在同一 provider 下按 `entryId` 增加三张卡片 |
| 右栏启动卡片 | `sidebar.right.tab.guide.entry` keyed slot，key 等于 tab type id | 自定义 Matter 卡片，点击调用 `layout.selectPanel("matter-issues")`；不调用 `openTab`，因为全局面板激活后 `sidebarRight` 没有在屏会话表面 |
| 已保存的右栏页兼容 | `sidebar.right.pane.tab` keyed slot，key 等于 tab type id | 只保留轻量过渡页：说明 Matter 已迁到中央面板，提供「在中央面板打开」按钮调用 `selectPanel`，不再渲染完整工作区与详情 |
| 文案 | `ctx.locale` 命名空间 `matter.panel` | 沿用现有命名空间，补导航栏、右栏开关与迁移提示键 |
| 插件页显示信息 | `locale/*.json` 的 `meta.title` / `meta.description`、`icon.svg` | 新增中英文插件页元数据与图标 |

`apply` 的 `inject` 增加 `layout`；保留 `sidebarRightTabs` 用于引导卡片，保留 `sidebarRight` 只在会话画面可用，不能假设它在中央面板激活时可用。所有注册继续各包一层 `ctx.effect`；`main` 与 `sidebar.panellist` 用 `ctx.slots.inject` 等待官方槽声明。当前 `apply.spec.ts` 中断言「只有一个右栏页面、无 `main` / `sidebar.panellist`」的用例全部改写为上述席位，并检查没有重复注册旧完整页面。

主面板的三个 `main` key 与左栏三条 `sidebar.panellist` 的 `id` 一一对应：`matter-issues`、`matter-projects`、`matter-docs`；右栏类型继续用实现身份 `matter-ui-matter`，右栏引导卡片 key 与已保存记录不改，避免老用户引导页 pin 偏好和已保存页面失效。三个中央面板是彼此独立的全局页面，切换系统导航项会卸载上一个面板的页面实例；视图与详情视图配置继续从既有 `localStorage` 键读取，选中项与滚动位置只在当前面板实例内保留，不跨入口共享。`docs/subsystems/pm.md` 与包 README 在实现阶段改成新的席位描述，规划期只留本提案。

### D3 · 中央面板三栏布局

前提是把 `@matter/ui-right-rail` 纳入主线：该包目前只存在于工作树 `dsh-724596fc-1c68`，提供不依赖 DSH 服务、只用 React 与主题 token 的 `RightRailLayout`、`RightRail`、`RightRailToggle`、`useRightRail`；`@matter/ui-workspace-hub` 已按同一套组件实现「左项目栏 + 中会话栏 + 右侧栏」。迁移先把该包及其测试带入当前分支并建立唯一归属，`@matter/ui-matter` 通过 workspace 依赖内联进客户端 bundle；不要复制第二份 RightRail 代码。

中央面板内部按可用宽度组织三栏：

| 栏 | 工单面板 | 项目面板 | 文档面板 |
|---|---|---|---|
| 左列导航 | 保存视图与筛选 / 项目范围；窄宽度收成顶部横向可滚动条 | 项目列表与新建入口 | 文档树与新建入口 |
| 中列内容 | 工单列表或看板、工具栏与三态 | 项目概览、关联工单/文档等已有内容与空态 | 文档正文与引用预览 |
| 右列 RightRail | 选中工单详情（属性、正文、关联文档、引用、会话块） | 选中项目信息与后续详情块；当前仅有列表与新建时不编造写能力 | 选中文档的路径、来源、元数据与后续引用信息 |

- 外层用 `RightRailLayout` 提供主区与右列：打开时按 `frameWidth - rail.width < minMainWidth`（默认 390）决定 push 或 overlay；overlay 时主区 `inert` + `aria-hidden`，关闭后恢复焦点。内部两栏用页面容器查询在窄宽度收成上下布局，验收宽度仍从 390px 起。三栏框架是共享外壳，具体列内容按 `issues / projects / docs` 参数装配，不复制三套 RightRail 或三套响应式规则。
- 默认宽度建议 380px，范围 320–520px，使用 `useRightRail` 管理，持久化键用新的 `matter.central.rail.v1`（不传则只保存在内存；若选择持久化需单独登记）。原详情列宽拖拽 `WidthHandle` 与 `useDetailWidth` 的 320–960 值与右栏宽度模型冲突：详情放进右栏后移除拖拽条与旧键 `matter.detail.width` 的读取，详情模版自身仍按容器宽度自适应。
- `MatterPage` 不再用隐藏/覆盖切换工单列表与整页详情；工单列在中列持续挂载，详情是右栏的 tab body。原来详情顶部的「返回列表」改为右栏收起，选中行高亮保留；普通详情 body 在右栏关闭后卸载，若需要保留编辑器草稿或滚动位置再对详情 tab 设 `keepMounted: true`，默认不保留。项目与文档面板沿用同一外壳，左列与右列内容按各自已有数据能力填充，不因搬进三栏就新增后端读面。
- 页面根容器与内缩仍按内容容器查询；原 480 / 360px 页面档位、列表折行 440 / 380px、详情单栏 900px 继续按所在列的实际宽度生效，重新在 390px、窄中列、推挤右栏和覆盖右栏四种宽度下验收。样式继续只用 `--dsw-*` / `--dsh-*` token，不新增字面颜色或字号。

### D4 · 右侧栏入口保留方式

右栏入口只做启动器，不再保留第二份完整 Matter 页面：

- 引导页的 Matter 卡片注册 `sidebar.right.tab.guide.entry` 自定义组件（key 为 `matter-ui-matter`），复用标准卡片的图标、标题与描述布局；点击卡片调用注入的 `selectPanel("matter-issues")` 打开工单面板，左栏系统导航可再切到项目或文档。若后续右栏也要按项目/文档分别起入口，同一 provider 可声明三个 guide entry，在自定义卡片里按 `entryId` 映射到三个 main key，不影响本期单卡片方案。官方右栏在切到全局面板时按 `activePanelId !== null` 固定隐藏，这是预期结果，不尝试调用官方 `openTab`。
- 已保存的旧右栏记录仍引用 `kind: matter`。若直接删掉 tab body 注册，旧标签会落到「nothing can view this」提示；保留轻量 `sidebar.right.pane.tab` 兼容体把旧记录接到工单中央面板入口，过渡期后再评估删除。右侧栏的引导页卡片与「More tools」里的 pin 状态继续由同一个 tab type 定义提供，不改 id 与 kind。
- 右栏入口在会话画面的引导页可见；中央面板激活期间官方右栏隐藏，右键/快捷键不需要新增 Matter 专属入口。是否注册可选快捷键（另开中央面板）留给后续，不与本期绑定。

### D5 · 标准插件封装与装配切换

| 项 | 当前 | 迁移后 |
|---|---|---|
| 包声明 | `dsh.client` 指向 `./src/client/index.ts`；无 `dsh.bundle` | 保留 `dsh.client`，另加 `dsh.bundle.patch: "./cordis.patch.yml"` 与 `engines.dsh` 支持范围 |
| 行装配 | 依赖 profile 的 `cordis.patch.yml` 手写 `insert` 行 `matter-ui-matter` | 包内 `cordis.patch.yml` 插入同名行 `matter-ui-matter`；profile 改由 `dsh.profile.bundles` / `dsh plugin add` 选择 bundle |
| 插件页显示 | 只有包名与英文包描述 | `exports` 增加 `./locale/*.json`、`./icon`，新增 `locale/zh.json`、`locale/en.json`、`icon.svg`；`files` 列全运行时文件与声明 |
| 安装切换 | 隔离 profile 手写 patch 插入 `@matter/ui-matter` | 必须先移除 profile 手写 `matter-ui-matter` 行再加入 bundle，避免同名 Loader 行重复；其他 Matter Host 包（storage/controller）仍按原方式装配，不在本期改成 bundle |

封装阶段不改变页面席位，先验证标准安装、Plugins 页显示、启停与构建产物；再进入页面迁移。`@matter/ui-right-rail` 加入 `packages/product-classification.json` 与依赖目录等生成物；`ui-matter` 的 `dsh.client.inject` 仍声明需要的外部模块，新增 `layout` 只需在客户端 `inject` 中列出，不把官方内部包变成运行时 import。

### D6 · 影响面与改动清单

| 范围 | 现状与影响 | 计划改动 |
|---|---|---|
| 装配与构建 | 包可构建但非标准 bundle；手写 profile 行与 bundle 行同 id 不能并存 | 加 `cordis.patch.yml`、bundle 声明、元数据/图标、`files`；更新安装 cookbook 与隔离 profile 步骤；切换前先摘手写 insert |
| 客户端注册 | `apply` 只注册右栏 tab type 与 body；测试按旧席位断言 | 注册三个 `main` key、三条 `sidebar.panellist` 入口、自定义 guide 启动卡片 + 过渡页；`inject` 增加 `layout`；旧 `apply.spec` 重写 |
| 布局与组件 | `MatterPage` 以隐藏/覆盖切换工作区和详情；顶部五个分段标签；项目、文档各有自己的单栏/两栏结构 | 三个面板共用左导航 + 中内容 + `RightRailLayout` 右栏；工单把保存视图/筛选放左列、列表看板放中列、详情放右栏；项目以左列项目列表 + 中列概览 + 右列信息起步；文档把现有左树右正文拆为左树 + 中正文 + 右列文档信息；移除整页详情切换、返回条、`WidthHandle`/`useDetailWidth` 依赖；保留 `DetailDisplayController` 与注册表不变 |
| 导航与状态 | 分区只在页内顶部标签切换；选中项随当前页面实例 | 三个系统导航项各自卸载/重建中央面板；切换入口不共享选中项与滚动位置，视图与详情视图仍走既有本地存储；导航文案新增工单/项目/文档标签键 |
| 数据与状态 | 视图配置、详情视图、详情宽度存 `localStorage`；`MatterIssueSource` 与 Remote 源不依赖会话 | 视图与详情视图键保留；右侧栏宽度用新键/默认值；旧宽度键停用；数据层与 Remote 装配不改，继续经 `client-data` 方向演进 |
| 会话关联 | 评审打开经 `ctx.sidebarRight.openResource`；全局面板激活时 `sidebarRight` 无在屏会话、`openTab` 抛 `no session surface is mounted`；Remote 源还没有会话投影读取 | 评审打开改为带守卫的导航适配：先退出全局面板并选中对应会话，等右栏表面就绪后再 `openResource`；做不到时在中央面板隐藏按钮并说明，不在 Matter 重做 diff 查看器。远程会话方法仍按详情块规划 L3 接入 |
| 右栏桌面行为 | 引导页 pin 偏好与已保存右栏标签位于会话 store | 保留 tab type id/kind 与 guide id；引导卡片改为启动中央面板；轻量兼容页处理旧标签；返回会话后右栏布局原样恢复 |
| 测试 | `apply.spec`、`panel-switch`、`workspace.interactive`、`knowledge.interactive`、宽度手柄等断言绑定旧布局 | 更新 `apply` 注册、席位与布局测试；新增右栏 launcher、导航入口、三栏开合、选中保持、overlay inert、旧标签兼容、评审导航守卫的用例；模板与详情块单测保留 |
| 文档与门禁 | 总体规划 D2/D4/D11 与 `docs/subsystems/pm.md`、包 README、cookbook 都写右栏单页与禁止 `main`；客户端挂载点门禁禁止 D4 外席位 | 实施时同步改写上述文档；D11 挂载点门禁从「禁止 main / sidebar.panellist」改为「只允许 main:matter-issues / matter-projects / matter-docs、sidebar.panellist 同三条、既有右栏 launcher/兼容页」；跑通文档预算与链接门禁 |
| 运行时基线 | 仓内依赖混有 `0.3.0-rc.1` / `rc.2`；`ui-workspace-hub` 与 `ui-right-rail` 按 `0.3.0-rc.3` 验证，实际桌面端版本需重核 | M0 先固定目标运行时与 `dsh-client-ui-layout` / `sidebar` / `slots` 契约版本，再验证 `main`、`sidebar.panellist`、`sidebar.right.tab.guide.entry` 与 `activePanelId` 行为；不在同一变更里混搭版本 |

### D7 · 迁移阶段与出口

| 阶段 | 范围 | 依赖 | 出口判据 |
|---|---|---|---|
| **M0 前置基线** | 把 `@matter/ui-right-rail` 与测试带入当前分支并登记包归属；核清实际 DSH 版本与相关槽契约；确定三个 `matter-*` 面板/导航标识、右栏 `matter-ui-matter` 兼容身份与中文新文案键；更新 `product-classification`、依赖目录与 workspace 类型路径 | 工作树 `dsh-724596fc-1c68` 的 `ui-right-rail` 可移植；目标桌面端可启动 | 当前分支可构建、类型检查与 `ui-matter` 测试通过；新增包有唯一归属；记录真实宿主版本与 `main` / `sidebar.panellist` / guide entry 的可注册证据 |
| **M1 标准 bundle 封装** | 增加 `cordis.patch.yml`、`dsh.bundle.patch`、插件页 locale 元数据、图标、`files`、`engines.dsh`；在隔离 profile 用 bundle 装配替换手写 insert；不改 UI 席位 | M0；隔离 profile 可用 | Plugins 页能看到 Matter 标题、描述与图标并可启停/重装；旧右栏页面仍可打开；profile 无重复 Loader 行；构建产物体积与资源清单核对通过 |
| **M2 三个中央面板与双入口** | 注册 `main` 三个 key `matter-issues` / `matter-projects` / `matter-docs` 与 `sidebar.panellist` 三条入口；`apply` 增加 `layout`；右栏引导卡片改为调用 `selectPanel("matter-issues")` 的自定义 launcher，保留过渡兼容页；三个中央面板先复用现有工单、项目、文档组件渲染 | M1；每个 `main` key 与 sidebar id 一一同步注册；工单/项目/文档三份现有组件可独立渲染 | 系统导航栏出现工单、项目、文档三条入口并各自打开对应中央面板；会话右栏 Matter 卡片点击切到工单面板；旧已保存右栏标签显示迁移入口并能打开工单面板；切回会话后右栏布局与 pin 偏好保留；旧视图配置仍可读 |
| **M3 三栏布局落地** | 接入 `RightRailLayout`；工单左列视图/筛选 + 中列列表看板 + 右列详情；项目左列项目列表 + 中列概览/空态 + 右列项目信息；文档左列文档树 + 中列正文 + 右列文档信息；点工单行打开右栏详情并保留中列状态；移除整页详情切换、返回条、详情宽度拖拽；适配容器查询、overlay/inert、焦点与 390px 宽度 | M2；`ui-right-rail` 在主分支可构建；三栏目文案键齐 | 三个入口各自呈现三栏且互相切换不串状态；列表/看板点开工单只改变右栏，不卸载中列；收起右栏后再打开恢复选中工单与视图；390px 下右栏覆盖主区且主区 inert，无横向溢出；浅深色与键盘焦点可用；项目、文档现有行为不退化，不新增未接入的后端能力；详情模板、详情块与编辑器测试通过 |
| **M4 会话边界与清理** | 保单会话评审打开导航守卫；核对 `sidebarRight` 仅在会话画面调用的路径；清理 `ui-matter` 旧完整右栏页面代码与无用接口；保留过渡兼容页；评估可选快捷键与右栏/文档详情扩展 | M3；真实会话与 review 资源地址可测 | 中央面板激活时不出现 `no session surface is mounted` 或未捕获异常；能返回对应会话打开评审；代码中没有从中央面板调用 `sidebarRight.openTab`；旧本地存储键有明确保留或停用说明 |
| **M5 门禁、文档与验收** | 更新 D11 挂载点门禁与反例；更新包 README、`docs/subsystems/pm.md`、总体规划 D2/D4/D11、设计稿说明与安装 cookbook；补测试与真实宿主验收记录；提供回滚说明 | M1–M4 落地 | 旧「禁止 main / sidebar.panellist」门禁改为新允许列表且负例可判红；文档门禁通过；真实 DSH Web 与桌面端按 390 / 1024 / 1470、浅深色走通系统入口、右栏入口、旧 tab 兼容与切回会话；回滚只需停用 bundle 并恢复上一版装配，不丢业务数据 |

阶段之间不跨段实现：M1 只封装不改席位，M2 先接通三条系统入口、右栏启动器与过渡页，M3 再改三栏布局，M4 清理旧页面与会话边界。若 M0 发现 `@matter/ui-right-rail` 无法先从工作树合入主线，M2 可先用现有工单/项目/文档组件做三个最小中央面板，但 M3 必须等共享框架落地，不能复制第二套右栏实现。

### D8 · 验收与回滚

- **真实宿主验收**：在隔离 `DSH_HOME` 的 Web profile 与桌面端各走一次：从 Plugins 页确认标准 bundle 元数据、图标与启停；系统导航栏显示工单、项目、文档三条入口并各自打开对应中央面板；工单面板点行只在右栏出现详情，项目面板左列项目列表、中列概览、右列信息与现有行为一致，文档面板左树、中正文、右列信息可用；收起右栏保留工作区滚动与选中；从会话右侧栏引导页点 Matter 切到工单面板并切回；旧保存的 Matter 右栏标签仍可用迁移入口；390px 宽下右栏 overlay 与焦点行为正常。
- **回归与失败态**：保持现有样例源与 Remote 源两条路径、加载/空/错态、属性与正文写入、关联文档与引用块、视图/详情视图持久化单测；新增右栏 launcher、旧标签、评审导航守卫、窄容器 overlay 交互用例；确认无裸 `fetch`、无硬编码可见文案、无未作用域样式。
- **回滚**：迁移不改业务数据库、Remote 契约与视图配置格式；回滚路径是停用新 bundle、恢复上一版包与 profile 行/链接，并保留 `matter.ui-matter.views.v1`、`matter.ui-matter.detail-views.v1` 的读取兼容。新右栏宽度键不能覆盖旧详情宽度键；旧右栏 tab 记录在回滚版本仍按原页面类型打开。

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 继续只做官方右侧栏页面，不迁中央面板 | 与本次需求相反；且列表与详情在右栏窄列里只能二选一，无法利用中央面板的三栏布局。 |
| 系统导航只放一个 Matter 入口，内部再用标签切工单/项目/文档 | 与「入口放入系统导航、分开放」的要求不符；三条独立入口可直接选中对应面板，选中态由 DSH 导航承担，不必在页面内再做一排主标签。 |
| 中央面板与右侧栏各保留一份完整 Matter 页面 | 两套布局实例、两套选中/滚动状态与两套响应式维护；官方右栏在中央面板激活时本来隐藏，两处不会同时可见，重复实现没有收益。 |
| 中央面板直接调用官方 `rightbar` / `ctx.sidebarRight` | `RightbarRoot` 只在 `activePanelId === null` 显示，且官方 dockkit 是内部引擎；需要上游先支持非 conversation 面板的右栏，不能成为本期方案。 |
| 只注册 `main`，继续靠 profile 手写 patch 插入 | 仍不具备标准 bundle 的安装、启停、插件页元数据与图标，无法在 Plugins 页管理。 |
| 中央面板只做单栏或保留整页详情切换 | 回到当前单页形态，浪费中央宽度；选中工单会卸载或遮住列表，无法保留工作区状态。 |
| 在 Matter 重做评审 diff 查看器 | 复制官方会话资源与 diff 查看器，违反详情块边界；评审只能在会话上下文中打开，导航守卫做不到时如实隐藏入口。 |
| 引入新布局库或复制官方 dockkit | 与官方 token 体系和既有 `@matter/ui-right-rail` 重复，增加升级维护面；共享组件已覆盖主区 + 可收起第三列。 |

## Consequences

正向：

- Matter 以工单、项目、文档三条入口进入 DSH 系统导航栏，三个中央面板各有足够宽度组织栏目导航、当前内容与右栏详情，不再受官方右栏仅在会话画面可见的限制。
- 标准 bundle 形态让 Matter 能由 Plugins 页统一安装、启停与识别，插件页显示完整的标题、描述与图标。
- 右侧栏入口保留为启动器，老用户的引导页 pin 偏好与已保存右栏标签有明确兼容路径。
- 复用 `@matter/ui-right-rail` 与 `@matter/ui-workspace-hub` 的同一套中央面板三栏经验，只维护一套右栏开关、overlay 与焦点规则。

代价与风险：

- 需要同时改装配、注册席位、布局、会话关联与文档门禁；M0 的运行时版本核对与共享组件合入是硬前置，任何一项未核实都不能声称真实宿主可用。
- 全局面板不绑定会话：`ctx.sidebarRight` 在面板激活时不可用，评审打开必须经会话导航，或在中央面板如实隐藏；这一行为与当前右栏页面不同，需要实测。
- 官方右侧栏被中央面板隐藏是 DSH 的固定行为，离开 Matter 才能看到会话右侧栏；用户必须接受中央面板内只有自建 RightRail 提供的第三栏，不能直接操作官方 files/terminal/browser 标签。
- `WidthHandle` 与旧 `matter.detail.width` 将被右栏宽度模型取代；依赖详情列超宽阅读的用户需要接受右栏宽度上限，或后续在 RightRail 上单独设计宽度拖拽。
- 旧右侧栏页面代码、已保存标签与本提案涉及的文档需要过渡与清理，阶段边界控制不好会留下两套入口同时维护。

验证要求：

- M0 在目标桌面端记录实际运行时版本与 `main`、`sidebar.panellist`、`sidebar.right.tab.guide.entry` 的注册/渲染证据；确认 `activePanelId !== null` 时右栏隐藏与 `sidebarRight` 抛错行为未变。
- M1 在隔离 profile 完成标准 bundle 安装、Plugins 页元数据/图标显示、启停与重载；确认没有重复 Loader 行。
- M2–M3 在真实宿主逐步验收系统导航入口、右栏引导卡片、旧标签兼容、列表选中打开右栏、收起与重开保留状态；390px overlay、浅深色与键盘焦点检查通过。
- M4 构造关联会话评审场景，验证从中央面板切到会话并打开评审不抛错；无法切换时验证入口隐藏且不泄露错误。
- M5 确认新挂载点门禁的允许与拒绝反例都能判红，相关文档与包 README 更新完成，回滚步骤在隔离 profile 演练通过。
