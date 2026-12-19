# Agent Note: 主页复用 DSH 原生能力与只读 Timeline 边界

Status: implemented

## Problem

`@matter/ui-workspace-hub` 要在 DSH 的 `main` 中央面板中提供工作区/会话管理、搜索、归档、悬停与 Timeline 阅读，同时不替换 DSH 左栏、不写入 DSH 的私有 store，也不复制 `ui-workspace` 的业务逻辑。但官方业务组件与行/装饰槽不供其它 Client 包 import 或渲染，Timeline 的交互写入依赖实验性私有 RPC；如果按 UI 外观把整套官方实现搬进来，会形成第二套权限、对话框、持久化与协议实现，随后跟随 DSH 版本漂移。

## Decision

### D1 · 公共契约承担业务，主页只复制外观

- 会话/工作区操作复用公开 `contextMenus` 贡献与 `renderFactorySlot` 工厂：`contextMenu.button`、`directory.browser`（列出已有工作区时用 `workspace.picker`）。菜单项、快捷键提示、权限、Rename/Archive 确认与 Toast 归 `ui-workspace` / `ui-open-in-app`，主页只传目标对象（会话的 `displayTitle` 用存储标题，空标题传空串）与布局参数，不复制回调或业务判断。
- 主页自己直连的快捷动作（Pin/Unpin、Archive/Unarchive）只调用公开 `ctx.uiWorkspace` 服务，并用 `useSessionAccess` 等权限钩子隐藏无权入口；Host 仍做最终判定。`WorkspaceArchiveError` 与 `workspace/session-active` 由主页折叠成自带 `role=alertdialog` 的停止并归档确认，失败以 `role=alert` 提示，不解析错误 message。
- 行级槽 `sidebar.session.row.leading/trailing/hover` 与 `sidebar.workspaces.session.row.action` 属于声明它们的 `sidebar.workspaces` 入口，其它入口不能渲染；因此 StateDot、StatsPills、会话卡、悬停卡与 Timeline 面板的视觉用本地 CSS module 与主题 token 复刻，引用主题 sprite 的 `dsw-icon-*` symbol，不从其它 Client 包 import 官方 React 组件。`workspace.picker`、`directory.browser`、`contextMenu.button` 是 root-scoped Component Factory，任何注册组件可经 `renderFactorySlot` 使用。主页是 `main` 中央面板，入口仍由 `sidebar.panellist` 提供，左侧工作区浏览器及完整工作区 CRUD 仍归官方侧栏，主页不替换它；主页自建项目筛选与时间分组，不复制 `dsh.workspace.view.v5` 或私有 store。

### D2 · 主页自己的视图状态

归档可见性存于主页自己的 `matter.home.archived.v1`（隐藏已归档/显示全部/仅已归档），不读写侧栏浏览器的 `dsh.workspace.view.v5`。原生归档 Toast 的“显示已归档会话”只修改侧栏 store，所以主页的归档筛选与还原入口独立实现；侧栏分组 `groupBy` 与手动顺序与主页的项目筛选/时间分组职责重叠，不迁移。卡片展开按钮直接选中会话并打开右栏的 `timeline` 标签（无 Timeline 投影时退回 `overview`），同一会话同一标签已打开时再点收起。

### D3 · 只读 Timeline 与交互边界

官方 `dsh-timeline` 只把面板注册到 `sidebar.right.pane.tab`，暂停/继续、优先级、讨论回复、导入/导出/删除等编辑动作通过私有 `/timeline` RPC 与 `sessions.using` + prompt 完成，没有公开 Client 服务或 root-scoped Factory。主页右栏的「时间线」标签因此只渲染 `timeline` 投影的只读视图（任务树、报告、讨论、加载/空/错误态），在右栏打开且活动标签为 `timeline` 时用 `sessions.retain` 订阅选中会话的 projection face，并在切换、收起或卸载时 `release` + abort。编辑动作仍留在官方会话右栏，主页不复制 `/timeline` 协议、prompt 文案或 `timeline` locale 命名空间。DSH 导出 root-scoped `timeline.panel` Factory 或公开 Timeline Client 服务之前，主页不接入交互式 Timeline，编辑动作回到官方会话右栏。

## Alternatives considered

| 备选 | 放弃理由 |
|---|---|
| 主页复制 `ui-workspace` 的菜单、Fork/Rename/Archive 逻辑与对话框 | 权限、确认流程、Toast、迁移提示与原生行为重复，且随 DSH 版本漂移；公开菜单贡献与 Factory 已提供这些能力。 |
| 主页直接渲染官方 `sidebar.session.row.*` 槽或 import `ui-workspace`/`primitives` React 组件 | 槽声明即渲染授权，只有声明入口 `sidebar.workspaces` 能渲染行级子槽；跨 Client 包 import 官方组件被 DSH 约定禁止。 |
| 主页替换或隐藏 DSH 左侧栏，复制整套工作区浏览器 | 重复官方工作区 CRUD 与导航，扩大维护面；主页作为中央面板与官方左栏并存即可。 |
| 复用 `dsh.workspace.view.v5` 或 `ui-workspace` 私有 store | 会改动侧栏状态所有权；主页需要独立归档可见性，使用自己的 `matter.home.archived.v1`。 |
| 在主页内用私有 `/timeline` RPC 做交互式 Timeline | 依赖实验性协议与已打开会话，官方未公开；复制后需维护 schema、records、actions 与 prompt，收益不足以抵消版本漂移风险。 |

## Consequences

- 正向：主页菜单、权限与确认沿用 DSH 原生实现，减少重复业务逻辑；官方左栏和 conversation 的完整工作区/标签能力保持不变；主页的归档筛选、搜索、时间线与快捷动作可独立演进。
- 代价与边界：复制的外观（StateDot、StatsPills、会话卡、悬停卡、Timeline 几何）不随 DSH 自动更新，每次 DSH 升级都要重新核对 token、几何与投影字段；主页依赖标准 profile 挂载 `ui-workspace` / `ui-context-menu` 等贡献者，缺失时菜单按钮/贡献项自然降级；交互式 Timeline、Schedule 时钟标记、拖拽排序、主页自有工作区 Rename/Delete 对话框与主页独立会话命令当前不提供，必要时回到官方侧栏或会话右栏；第三方 `sessionPanelActivities` 分栏不会自动进入摘要。
- 右栏容器与 `push`/`overlay`、`useGhostScrollbar` 等共享契约归 [`@matter/ui-right-rail` README](../../../../packages/client/ui-right-rail/README.md)，为什么自建右栏见 [Matter RightRail 组件](2026-12-17-matter-right-rail-component.md)。

## 要求的验证

- DSH 升级后，在真实页面核对 `contextMenu.button`/`directory.browser`/`workspace.picker` 的输入形状、`useContextMenu` 绑定、`uiWorkspace` 权限错误与 `timeline` 投影字段；至少验证 390/768/1024/1470 视口、浅色/深色与键盘焦点。
- 公开契约回归需要验证菜单项权限过滤、归档确认与失败提示、搜索的内容命中上限（`sessions.searchResultLimit`）、置顶/归档快捷动作与只读 Timeline 的 retain/release 计数归零。
