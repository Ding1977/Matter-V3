# @matter/ui-right-rail

## Summary

Matter 各功能共用的右侧栏前端组件：提供主面板开关、可收起第三列、tab strip、滚动区与键盘/ARIA 语义；只含布局与 UI 状态，无业务数据。

## Use this component

```text
const rail = useRightRail({ defaultWidth, minWidth, maxWidth, defaultTab })
  rail.open / rail.activeTabId / rail.width / rail.panelId
  rail.toggle() / rail.close() / rail.openTab(id?) / rail.setActiveTab(id) / rail.setWidth(px)

<RightRailLayout rail={rail} railElement={<RightRail rail={rail} tabs={tabs} labels={labels} />} minMainWidth={390}>
  ...main-panel content...
  <RightRailToggle rail={rail} labels={labels} />
</RightRailLayout>
```

- `RightRailTab`：`{ id, title, icon?, content, keepMounted? }`。数据和 `content` 由功能自己提供。普通 tab 的 body 在关闭右栏或切走后卸载；`keepMounted: true` 的已访问 body 跨 tab 切换和关闭保持挂载。
- `RightRailLabels`：`{ expandAria, collapseAria, tabsAria, emptyTitle?, emptyBody? }`；文案属于调用功能的 locale 字典，组件不含字面文案。
- `RightRailToggle` 必须放在 `RightRailLayout` 包裹的主面板内（通常 header 的右侧操作区末端）。它在关闭时显示；打开时 `disabled` 且推挤布局中 `display:none`，overlay 下保留占位但不可见。右栏 strip 最末端的按钮负责收起，和官方右栏的展开按钮/收起控件分工一致。
- 没有 tab 时显示 `emptyTitle/emptyBody`；`activeTabId` 不在当前 tabs 中时显示第一个 tab。
- 只有主面板 header 按钮或功能自己的 `rail.openTab(...)` 会打开；关闭只改 `open`，保留 tabs、活动 tab 和选中业务对象。状态持久化仅在调用方传 `storageKey` 时发生（localStorage 存 `{open, activeTabId, width}`）。
- `useGhostScrollbar<T extends HTMLElement>(idleMs = 900)`：公共 hook，返回 `{ ref, onScroll }`。将 `ref` 与 `onScroll` 接到任意 overflow 容器后，滚动会在该元素写入 `data-scrolling="true"` 并重置计时器；最后一次滚动后 `idleMs` 毫秒删除该属性。`ref.current` 为空时是 no-op，组件卸载时清除挂起的计时器。`RightRailLayout` 的主区（`.main`）与 `RightRail` 的 body（`.body`）已内置默认 900ms 的调用，调用方无需再接；`useGhostScrollbar` 只管理属性，在其它滚动容器上使用时需提供配套的幽灵滚动条 CSS。

## Understand the implementation

- `RightRailLayout` 是受约束高度（如 `height:100%`）的 frame：关闭时一列；打开时用 `ResizeObserver` 实测 frame 宽度，`frameWidth - rail.width < minMainWidth`（默认 390）时右栏 overlay 整个 frame、主区宽度不变，否则 push，右栏占 `rail.width`。没有 ResizeObserver 时退回 `window.resize`。主区是主滚动区，右栏 body 是独立滚动区。
- 幽灵滚动条：`.main` 与 `.body` 的轨道和静止 thumb 透明；容器带 `[data-scrolling]` 或焦点位于容器内（`:focus-within`）时显示主题 thumb 颜色（`--dsh-scrollbar-thumb`，回退 `--dsw-alias-scrollbar-bg-l1`），`(hover: hover)` 下悬停的 thumb 使用 hover 颜色（`--dsh-scrollbar-thumb-hover`，回退 `--dsw-alias-scrollbar-hover-l1`）。WebKit 用 `::-webkit-scrollbar` 伪元素：宽/高 `--dsh-scrollbar-width`（默认 5px），透明轨道与透明圆角 thumb，thumb 边框/轨道边距由 `--dsh-scrollbar-thumb-border`/`--dsh-scrollbar-track-margin` 控制。Firefox 等没有 `::-webkit-scrollbar` 的引擎在 `@supports not selector(::-webkit-scrollbar)` 内使用 `scrollbar-width: thin` 与透明 `scrollbar-color`，同样只在 `[data-scrolling]` 或 `:focus-within` 时切换为主题 thumb 色。这些规则只作用于右栏自身的两个滚动容器。
- overlay 打开时主区带 `inert` 与 `aria-hidden`，不能 Tab 到被覆盖的控件；关闭或切回 push 时移除。右栏打开后焦点进入活动 tab（没有 tab 时为收起按钮）；关闭时恢复到同一右栏的 header 开关。
- 尺寸：默认宽 360，范围 300–520；宽度由调用方通过 hook 设置，本版没有拖拽 resizer。和官方 rightbar 的整窗口 45% 默认解耦，避免挤坏功能自己的主布局。
- 视觉结构复制官方右侧栏 chrome，但类名在本包 CSS module 内：无独立标题行，38px strip（28px 控件带 + 10px 顶部），tab chip `28px / 80–170px / 0 10px`，激活 `--dsw-alias-markdown-tag`，panel 背景 `--dsw-alias-bg-base`，左缘 `--dsw-alias-border-l4`。只有单个 tab 时用 quiet tab 样式；控件与图标使用主题 sprite 的 `dsw-icon-panel-left-outline-regular` 镜像。
- 键盘遵循 manual activation：ArrowLeft/Right/Home/End 在 tabs 之间移焦点但不选中，Enter/Space（原生 button 激活）才选中。面板是 `role=tabpanel`，tab 有 `aria-selected/aria-controls`，toggle 有 `aria-expanded/aria-controls`。
- `useRightRail` 每调用一次就是一个实例状态，无全局 registry/singleton。多个功能各自在自己的主面板包一层；不要嵌套在官方右侧栏 page（如当前 `@matter/ui-matter`）里。
- 为什么自建这个组件而不挂官方右侧栏控制器、为何 v1 不支持完整 dockkit，见 [Agent Note：可复用的 Matter RightRail 组件](../../../.agents/notes/implemented/architecture/2026-12-17-matter-right-rail-component.md)。
- 不支持（首版）：多 pane split、floating、tab 拖拽排序、add/close tab 管理、fullscreen 按钮、resizer。需要这些时应另设设计，不默认扩容本组件。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- 只有组件交互测试与主页接入；目前仓库中仅 `ui-workspace-hub` 是 `main` 主面板消费者，其他功能需各自接入。
- `storageKey` 存的是本页实例的 UI 状态，不是业务记录；无跨设备同步。
- overlay 只隔离被覆盖的主区（`inert`／`aria-hidden`），不是跨整个应用 shell 的模态焦点陷阱；焦点仍可进入 DSH 其余可见 chrome。没有遮罩或 Escape 关闭。
- overlay 依据实测 frame 宽减当前 `rail.width` 与 `minMainWidth`，不是官方 rightbar 对整窗 <768px 的 fullscreen 判断；窗口或容器尺寸变化时由 ResizeObserver 重新判定。
