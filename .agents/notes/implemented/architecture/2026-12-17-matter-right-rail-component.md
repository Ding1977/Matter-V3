# Agent Note: 可复用的 Matter RightRail 组件

Status: implemented

## Problem

Matter 的主页与其它中央面板需要在自己的主面板内提供可收起的第三栏，用来展示选中会话的概览、工作树或只读 Timeline 等信息。DSH 官方右侧栏是每个 conversation Session 一份的停靠工作区：`RightbarRoot` 只在 `activePanelId === null` 时可见，`ctx.sidebarRight` 的操作以在屏会话为目标，没有会话时会抛错；其 React 组件与 dockkit 引擎不供其它 Client 包 import。主面板激活时无法挂载官方右侧栏，也不能把 `sidebarRight` 的标签控制器当作挂载点。

## Decision

### D1 · 自建独立的可复用组件包

新增纯 React、只依赖主题 token 的 `@matter/ui-right-rail`。它是组件包，不是 DSH 插件：不注册 slot，不读取业务投影或调用 DSH 服务。它拥有主区与右栏的开合、`push`/`overlay` 判定、tab strip、普通 tab 卸载与 `keepMounted` 保留、焦点与 ARIA、宽度状态，并提供滚动显隐 hook `useGhostScrollbar`。业务数据、tab 内容与文案由调用功能提供；每次 `useRightRail` 调用是一份独立状态，没有全局单例。主页 `@matter/ui-workspace-hub` 与 `@matter/ui-matter` 中央面板共用这一个组件，不复制第二份右栏代码。公开契约与用法归 [`@matter/ui-right-rail` README](../../../../packages/client/ui-right-rail/README.md)。

### D2 · 响应式以主面板 frame 为准

`RightRailLayout` 用 `ResizeObserver` 实测 frame 内容宽度，`frameWidth - rail.width < minMainWidth`（默认 390）时右栏 overlay 整个 frame 并让主区 `inert` + `aria-hidden`，否则 push 占独立一列。判定依据是组件实际得到的主面板宽度，不采用官方整窗 `<768px` 的 fullscreen 规则：Matter 主面板还受 DSH 左栏与窗口 chrome 影响，同一窗口宽度下主面板可用宽度并不相同。overlay 只隔离被覆盖的主区，不是跨应用 shell 的模态焦点陷阱；组件不提供遮罩与 Escape 关闭。关闭仅改变 `open`，不丢弃调用方选中的业务对象与活动 tab。

### D3 · v1 只自建所需能力

首版只提供单 pane、可收起、tab 切换、独立滚动与滚动显隐；不复制官方 dockkit 的多 pane split、浮动、tab 拖拽排序、全屏、历史栈、宽度拖拽 resizer 或 tab 增删管理。官方 `files`、`terminal`、`browser` 等会话工具标签仍留在 conversation 的官方右侧栏；Matter 中央面板只承载自己的内容（主页的会话概览与只读 Timeline）。只有产品明确要求在非 conversation 主面板内直接使用官方工具标签时，才需要 DSH 先提供可复用的公开组件或 Factory，或另行评估复制整套 dockkit 的维护成本。

## Alternatives considered

| 备选 | 放弃理由 |
|---|---|
| 在 Matter 中央面板直接复用官方 `rightbar` 单槽或 `ctx.sidebarRight` | `RightbarRoot` 的 `activePanelId === null` 条件使主面板激活时官方右栏固定隐藏，`sidebarRight` 也没有在屏 Session；需要上游先支持非 conversation 面板，不能作为当前方案。 |
| 占用官方 `rightbar` 单槽，改造成 Home 专用右栏 | 该槽已被 `RightbarRoot` 占用，替换会破坏 conversation 的整个官方右栏，并需补齐其持久化、焦点与标签行为。 |
| 完整复制 `sidebar-right` + `dockkit` + 标签实现 | `dockkit` 官方标为 internal engine，复制后要维护拆分、拖拽、浮动、历史、焦点与窄屏全套状态；官方标签 provider 仍依赖官方 `ctx.sidebarRight`，不能直接复用。 |
| 不设右栏，把信息全部塞回主页卡片或中栏 | 主面板宽度有限，选中会话的完整概览、工作树与只读 Timeline 需要独立滚动区；共享右栏让多个 Matter 主面板复用同一份布局与无障碍规则。 |

## Consequences

- 正向：Matter 主面板获得独立于官方 conversation 右侧栏的第三栏，主页与 `ui-matter` 三栏共用一套布局、`push`/`overlay`、焦点与 tab 语义，不耦合官方右栏的 Session store。
- 代价：右栏 chrome、键盘、焦点、滚动显隐与响应式行为由 Matter 自己维护；视觉几何参照官方 rightbar 并用本地 CSS module 与主题 token 复刻，DSH 升级后需要重新核对 token 与几何，不能假定官方样式会自动跟随。
- 边界：Matter 主面板内不提供官方文件/终端/浏览器标签，也不提供多 pane、浮动、拖拽排序、全屏、resizer 或遮罩/Escape 模态；需要这些能力时回到 conversation 的官方右栏，或按 D3 的前置条件重新评估。

## 要求的验证

- 每次变更右栏布局或升级 DSH 后，在真实 DSH Web/桌面宿主中检查 `push`/`overlay` 的实际 frame 阈值、390px overlay 的主区 `inert`/`aria-hidden` 与无横向溢出、关/开后的焦点回归，以及浅色/深色主题。
- 组件交互测试覆盖主区与 body 的 `[data-scrolling]` 置位、重复滚动的空闲计时重置与约 900ms 后的清理；`useGhostScrollbar` 的滚动显隐规则由 [ui-right-rail README](../../../../packages/client/ui-right-rail/README.md) 拥有。
