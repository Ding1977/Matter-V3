/**
 * 注入样式的**文本**（不含任何资产加载）—— 与 `editor-styles.ts` 拆开是为了让 Node 侧判据
 * 能直接 import 它：门禁（`scripts/gates/verify-detail-slot-types.ts`）要判「浮层规则不得引用
 * `--tpl-*`」，而 `?inline` 后缀是 Vite 语法，Node 解析不了（实测 ERR_PACKAGE_PATH_NOT_EXPORTED）。
 *
 * ## 为什么按「一段说明 + 它管辖的规则」切成多个常量
 *
 * 这两份样式原先是一整块模板字符串、说明写在 CSS 注释里。搬进 `packages/client/**` 后
 * `verify-client-ui-i18n` 把它判成「客户端源码里的中文字面量」（它扫字符串，分不清
 * 「UI 文案」与「CSS 说明」）。给 10KB 字面量开豁免等于放弃那条判据，所以把说明**搬到
 * TS 注释里、紧贴它管辖的那段 CSS**：说明不再进字符串，位置也没挪远。
 *
 * 组装顺序即原注释顺序（`_0` 起）；`blockNote*Css` 只拼接，不加工内容。
 *
 * @module @matter/client-shared/client/mapping/editor-style-text
 */

/** BlockNote core 样式表的归属标签。 */
export const BN_CORE_STYLE_ID = "blocknote-core"
/** BlockNote react 层样式表的归属标签。 */
export const BN_REACT_STYLE_ID = "blocknote-react"
/** 官方 mantine UI-kit 样式表的归属标签。 */
export const BN_MANTINE_STYLE_ID = "blocknote-mantine"
/** BN→DSH 主题桥接样式表的归属标签。 */
export const BN_THEME_STYLE_ID = "blocknote-dsw-theme"
/** ISS-2356：BN 元素层适配（排版/焦点/浮层/动效），独立标签，不并入受判据保护的桥接串。 */
export const BN_ELEMENT_STYLE_ID = "blocknote-dsw-element-adapt"
/** ISS-2376：几何覆写层（工具条/浮层按 DSH role 表复写），独立标签便于核对与回退。 */
export const BN_GEOMETRY_STYLE_ID = "blocknote-dsw-geometry-override"

/**
 * BN 官方皮肤 → DSH 官方 alias token（ISS-2354 样式桥接）。
 *
 * 只覆写 `.bn-root[data-color-scheme=...]` 上的 `--bn-colors-*` 自定义属性，右值全是
 * `var(--dsw-alias-*)`：`--dsw-alias-*` 自带 `:root`（浅）与 `body[data-ds-dark-theme]`
 * （深）两套定义，故 BN 无论判定 light/dark，落色都跟随我们主题。
 * 高亮 mark 的 9 档色（highlights-*）保留官方调色板 —— 那是语义色、不是 chrome，
 * 硬映射到有限的 alias 只会把多档塌成单色（ui-design Gotcha 5），不放进本桥接。
 */

/**
 * 开头段：`.bn-root` 两套配色方案上的 `--bn-colors-*` 覆写。
 */
const BRIDGE_0 = `
.bn-root[data-color-scheme="light"],
.bn-root[data-color-scheme="dark"] {
  --bn-colors-editor-text: var(--dsw-alias-label-primary);
  --bn-colors-editor-background: var(--dsw-alias-bg-base);
  --bn-colors-menu-text: var(--dsw-alias-label-primary);
  --bn-colors-menu-background: var(--dsw-alias-bg-layer-2);
  --bn-colors-tooltip-text: var(--dsw-alias-tooltip-label);
  --bn-colors-tooltip-background: var(--dsw-alias-bg-overlay);
  --bn-colors-hovered-text: var(--dsw-alias-label-primary);
  --bn-colors-hovered-background: var(--dsw-alias-interactive-bg-hover);
  --bn-colors-selected-text: var(--dsw-alias-label-on-color);
  --bn-colors-selected-background: var(--dsw-alias-brand-primary);
  --bn-colors-disabled-text: var(--dsw-alias-label-dimmed);
  --bn-colors-disabled-background: var(--dsw-alias-bg-layer-1);
  --bn-colors-shadow: var(--dsw-alias-border-l2);
  --bn-colors-border: var(--dsw-alias-border-l1);
  --bn-colors-side-menu: var(--dsw-alias-label-tertiary);
}
`
/**
 * V7 返工（老板拍板）：正文各级 heading 一律 ≤18px，页面 <h1> 21px 保持唯一视觉主角。
 *
 * BN core 在元素本身声明 --level（h1=3em / h2=2em / h3=1.3em …，基准 16px ⇒ 最大 48px），
 * 撑破了详情主角层级。这里在 .bn-root[data-color-scheme] 作用域内用更高特异性覆写
 * 同一个自定义属性 --level（及相邻块的 --prev-level），右值取官方字号档 token：
 * 一级/二级 → h3 档 18px，三级及以下 → h4 档 14px。只写自定义属性，不写 font-size、
 * 不写元素字面色、不写浮层选择器与悬停伪类——verify-ui-* 与 V1-V6 判据射程不变。
 * /
 */
const BRIDGE_1 = `
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"],
.bn-root[data-color-scheme="light"] [data-prev-level],
.bn-root[data-color-scheme="dark"] [data-prev-level] {
  --level: var(--dsw-font-markdown-h3-font-size);
  --prev-level: var(--dsw-font-markdown-h3-font-size);
}

.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"][data-level="3"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"][data-level="3"],
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"][data-level="4"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"][data-level="4"],
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"][data-level="5"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"][data-level="5"],
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"][data-level="6"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"][data-level="6"],
.bn-root[data-color-scheme="light"] [data-prev-level="3"],
.bn-root[data-color-scheme="dark"] [data-prev-level="3"],
.bn-root[data-color-scheme="light"] [data-prev-level="4"],
.bn-root[data-color-scheme="dark"] [data-prev-level="4"],
.bn-root[data-color-scheme="light"] [data-prev-level="5"],
.bn-root[data-color-scheme="dark"] [data-prev-level="5"],
.bn-root[data-color-scheme="light"] [data-prev-level="6"],
.bn-root[data-color-scheme="dark"] [data-prev-level="6"] {
  --level: var(--dsw-font-markdown-h4-font-size);
  --prev-level: var(--dsw-font-markdown-h4-font-size);
}
`
/**
 * designer 打磨：正文 heading 字重与页面 h1 同为 600，消除「字号归位但正文更实」的倒挂残留。
 * BN 在 .bn-block-content 上写死 700 并由内层继承；这里把 600 直接落在内层
 * .bn-inline-content 上（直系声明胜过继承），只改字重档，不碰颜色/浮层/悬停。
 * /
 */
const BRIDGE_2 = `
.bn-root[data-color-scheme="light"] [data-content-type="heading"] .bn-inline-content,
.bn-root[data-color-scheme="dark"] [data-content-type="heading"] .bn-inline-content {
  font-weight: 600;
}
`

/** 桥接全串（按说明段顺序拼接）。 */
export const blockNoteThemeBridgeCss: string = [
  BRIDGE_0,
  BRIDGE_1,
  BRIDGE_2,
].join("\n")

/**
 * BN 元素层适配（ISS-2356 最小整改集 2/3/4/6）—— 独立 style 标签，不并入
 * `blockNoteThemeBridgeCss`：后者被判据钉成「只写 `--bn-*` 自定义属性」的形态，元素层规则
 * （字号/行高/margin/border/box-shadow/伪类）混进去会撞 verify-ui-* 与既有单测。
 * 全部规则仍**只落在 `.bn-root[data-color-scheme]` 作用域内**，不改 UI-kit 源码，
 * 也不碰 data-color-scheme 的判定源（深浅单源由 view.tsx 的 theme prop 解决）。
 *
 * 取值口径（唯一家 = 官方 theme.css，不手抄）：
 * - 正文 role = 14px / 24px（`--dsw-font-markdown-base-font-size` 与 `-line-height`）。
 * - 正文 heading = h3 档 18px / 26px（不高于页面 h1 21px，V7 主角唯一）。
 * - 焦点环 = `--dsw-focus-ring-width`(2px) 与 `--dsw-focus-ring-color`（禁自写 Npx 硬环）。
 * - 浮层 = `border:0` 与 `--dsw-elevation-prominent`（含 0.5px 发丝首层）加 MenuSurface 材质。
 * - hover 一律进 `@media (hover:hover)`；reduced-motion 归零 transition/animation；清 `transition:all`。
 */

/**
 * ── 2. 正文排版归一 ─────────────────────────────────────────────────────
 * core 三档：.bn-default-styles 16px / 容器 14px / markdown --level 18px。
 * 这里把"正文文字"收敛到 body role 14px/22px（与容器同档，消掉 16、18 两档），
 * 块间补 8px rhythm（DSH 4/8 刻度），并把 heading 的 18px 上内边距归零——它的
 * padding-top 是把文字与块手柄推离 18px 的根因（B7）。handles 图标层不动。 * /
 */
const ADAPT_0 = `
.bn-root[data-color-scheme="light"] .bn-editor,
.bn-root[data-color-scheme="dark"] .bn-editor {
  font-size: var(--dsw-font-markdown-base-font-size);
  line-height: var(--dsw-font-markdown-base-line-height);
}
.bn-root[data-color-scheme="light"] .bn-block-outer,
.bn-root[data-color-scheme="dark"] .bn-block-outer {
  line-height: var(--dsw-font-markdown-base-line-height);
  margin-block-end: var(--tpl-space-2, 8px);
}
`
/**
 * 手柄对齐：BN 的 SideMenuController 用硬编码 crossAxis 偏移定位 (+/⋮⋮)，h1=39/h2=27/
 * h3=18.5px（假定官方大号标题），而桥接已把标题压到 h3 档 18px/26px —— 文字上移后手柄
 * 不再居中。真机量得 handle 中心固定在 block.top+offset+15，故按级别给 padding-top=
 * offset+15-13（半行高），使标题文字中心落在手柄中心（h2=29px，dText 实测 0px）。
 * 不直接改 BN 的 JS 偏移（node_modules、越界），用元素层 padding 把文字对齐到固定手柄。 * /
 * （原位说明）
 * h4~h6：BN crossAxis=0
 */
const ADAPT_1 = `
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"] {
  padding-top: 2px;}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"][data-level="1"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"][data-level="1"] {
  padding-top: 41px;
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"][data-level="2"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"][data-level="2"] {
  padding-top: 29px;
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"][data-level="3"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"][data-level="3"] {
  padding-top: 20.5px;
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="heading"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="heading"] {
  line-height: var(--dsw-font-markdown-h3-line-height);
}
`
/**
 * 块手柄图标统一为 DSH 官方视觉（老板要求：+ 与拖动把手换官方件、风格一致）：
 * 隐藏 BlockNote 默认的 react-icons（AiOutlinePlus / MdDragIndicator，24px），
 * 用 DSH 官方 artwork 的 SVG（plus-outline / drag-handle-outline，16px 视图）作 mask，
 * background-color 取官方 token —— 颜色随主题、hover 态沿用官方交互色。
 * 只作用于 .bn-side-menu 内的两个手柄，不碰其它按钮/浮层。
 * /
 * 隐藏 BlockNote/mantine 默认图标及其 span 包装层——span 是 flex item 会占 6px 挤偏我们的居中图标。 * /
 * （原位说明）
 * 官方 productIcon size=16 的渲染框：图形在 16×16 viewBox 内居中，stroke 1px。
 * 用 16×16 容器 + mask-size:100% 让 SVG 按官方 viewBox 原样呈现（不用 contain 压扁成 9px）。
 * （原位说明）
 * 防止被 mantine Group 的 flex 布局压缩成 9px
 */
const ADAPT_2 = `
.bn-root .bn-side-menu button svg[data-test="dragHandleAdd"],
.bn-root .bn-side-menu button svg[data-test="dragHandle"],
.bn-root .bn-side-menu button > span {
  display: none;
}
.bn-root .bn-side-menu button::before {
  content: '';
  display: block;
  width: 16px;
  height: 16px;
  flex: 0 0 16px;  background-color: var(--bn-colors-side-menu);
  -webkit-mask-repeat: no-repeat;
  mask-repeat: no-repeat;
  -webkit-mask-position: center;
  mask-position: center;
  -webkit-mask-size: 100% 100%;
  mask-size: 100% 100%;
}
`
/**
 * + 添加块（DSH plus-outline: M8 2V14 / M2 8H14） * /
 */
const ADAPT_3 = `
.bn-root .bn-side-menu button:has(svg[data-test="dragHandleAdd"])::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1'%3E%3Cpath d='M8 2V14'/%3E%3Cpath d='M2 8H14'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1'%3E%3Cpath d='M8 2V14'/%3E%3Cpath d='M2 8H14'/%3E%3C/svg%3E");
}
`
/**
 * 六点拖动块（Lucide GripVertical：2×3 圆点） * /
 */
const ADAPT_4 = `
.bn-root .bn-side-menu button:has(svg[data-test="dragHandle"])::before {
  -webkit-mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23000'%3E%3Ccircle cx='9' cy='5' r='1.7'/%3E%3Ccircle cx='9' cy='12' r='1.7'/%3E%3Ccircle cx='9' cy='19' r='1.7'/%3E%3Ccircle cx='15' cy='5' r='1.7'/%3E%3Ccircle cx='15' cy='12' r='1.7'/%3E%3Ccircle cx='15' cy='19' r='1.7'/%3E%3C/svg%3E");
  mask-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23000'%3E%3Ccircle cx='9' cy='5' r='1.7'/%3E%3Ccircle cx='9' cy='12' r='1.7'/%3E%3Ccircle cx='9' cy='19' r='1.7'/%3E%3Ccircle cx='15' cy='5' r='1.7'/%3E%3Ccircle cx='15' cy='12' r='1.7'/%3E%3Ccircle cx='15' cy='19' r='1.7'/%3E%3C/svg%3E");
}
`
/**
 * 引用块：恢复 DSH 官方 Markdown 引用样式。 * /
 */
const ADAPT_5 = `
.bn-root[data-color-scheme="light"] [data-content-type="quote"] blockquote,
.bn-root[data-color-scheme="dark"] [data-content-type="quote"] blockquote {
  margin: var(--tpl-space-3, 16px) 0 0;
  padding-left: 14px;
  border-left: 2px solid var(--dsw-alias-label-caption);
  color: var(--dsw-alias-label-secondary);
}
`
/**
 * 分隔线：官方发丝边，去掉 BN 默认灰 #7d797a。 * /
 */
const ADAPT_6 = `
.bn-root[data-color-scheme="light"] [data-content-type="divider"] hr,
.bn-root[data-color-scheme="dark"] [data-content-type="divider"] hr {
  border: 0;
  border-top: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  margin: var(--tpl-space-2, 8px) 0;
}
`
/**
 * 待办：16×16 勾选框，垂直居中；勾选删除线由 BN [data-checked=true] 自带。 * /
 */
const ADAPT_7 = `
.bn-root[data-color-scheme="light"] [data-content-type="checkListItem"] > div:has(> input),
.bn-root[data-color-scheme="dark"] [data-content-type="checkListItem"] > div:has(> input) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
}
.bn-root[data-color-scheme="light"] [data-content-type="checkListItem"] input[type="checkbox"],
.bn-root[data-color-scheme="dark"] [data-content-type="checkListItem"] input[type="checkbox"] {
  width: 16px;
  height: 16px;
  margin: 0;
  accent-color: var(--dsw-alias-state-business-primary);
  cursor: pointer;
}
`
/**
 * 代码块：官方 markdown 代码底 + primary 文字（BN 默认近黑底白字不合浅色主题）。 * /
 */
const ADAPT_8 = `
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="codeBlock"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="codeBlock"] {
  color: var(--dsw-alias-label-primary);
  background-color: var(--dsw-alias-markdown-code-block);
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-sm);
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="codeBlock"] > pre,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="codeBlock"] > pre {
  padding: var(--tpl-space-3, 16px);
  font-size: var(--dsh-content-font-size-secondary);
  line-height: var(--dsw-font-markdown-base-line-height);
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="codeBlock"] > div > select,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="codeBlock"] > div > select {
  color: var(--dsw-alias-label-primary);
}
`
/**
 * 行内代码：官方浅底 + 等宽（排除代码块内的 code）。 * /
 */
const ADAPT_9 = `
.bn-root[data-color-scheme="light"] .bn-block-content:not([data-content-type="codeBlock"]) code,
.bn-root[data-color-scheme="dark"] .bn-block-content:not([data-content-type="codeBlock"]) code {
  padding: 1px 4px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-markdown-inline-code);
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}
`
/**
 * 链接：官方 link 色 + 下划线（BN 默认 revert 到浏览器蓝紫）。 * /
 */
const ADAPT_10 = `
.bn-root[data-color-scheme="light"] .bn-editor a,
.bn-root[data-color-scheme="dark"] .bn-editor a {
  color: var(--dsw-alias-link);
  text-decoration: underline;
  text-underline-offset: 2px;
}
`
/**
 * 列表符号：次要色，不抢正文前景。 * /
 */
const ADAPT_11 = `
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="bulletListItem"]::before,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="bulletListItem"]::before,
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="numberedListItem"]::before,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="numberedListItem"]::before {
  color: var(--dsw-alias-label-secondary);
}
`
/**
 * 嵌套缩进只保留位移，去掉 BlockNote 的树线。 * /
 */
const ADAPT_12 = `
.bn-root[data-color-scheme="light"] .bn-block-group .bn-block .bn-block-group .bn-block-outer:not([data-prev-depth-changed])::before,
.bn-root[data-color-scheme="dark"] .bn-block-group .bn-block .bn-block-group .bn-block-outer:not([data-prev-depth-changed])::before {
  border-left: 0;
  border-inline-start: 0;
}
`
/**
 * 斜杠菜单图标底板与快捷键：静态中性底 + secondary 前景（禁止白字浅灰底）。 * /
 */
const ADAPT_13 = `
.bn-suggestion-menu .bn-mt-suggestion-menu-item-section[data-position="left"] {
  background: var(--dsw-alias-bg-multi-select);
  color: var(--dsw-alias-label-secondary);
}
.bn-suggestion-menu .mantine-Badge-root {
  background: var(--dsw-alias-bg-multi-select);
  color: var(--dsw-alias-label-secondary);
}
`
/**
 * ── 3. 焦点/选中改官方 token ────────────────────────────────────────────
 * core 写死 #64a0ff14（底）+ #64a0ff4d（4px 环）；换成 bg-document-selection 语义底
 * 与 2px focus-ring。选择器逐条对齐 core dist/style.css:1 的同名规则组。 * /
 */
const ADAPT_14 = `
.bn-root[data-color-scheme="light"] .bn-block-content.ProseMirror-selectednode > :after,
.bn-root[data-color-scheme="light"] .ProseMirror-selectednode > .bn-block-content > :after,
.bn-root[data-color-scheme="light"] .bn-block-content .ProseMirror-selectednode:after,
.bn-root[data-color-scheme="light"] .bn-inline-content .ProseMirror-selectednode:after,
.bn-root[data-color-scheme="light"] .bn-block-outer[data-drop-target="true"]:after,
.bn-root[data-color-scheme="dark"] .bn-block-content.ProseMirror-selectednode > :after,
.bn-root[data-color-scheme="dark"] .ProseMirror-selectednode > .bn-block-content > :after,
.bn-root[data-color-scheme="dark"] .bn-block-content .ProseMirror-selectednode:after,
.bn-root[data-color-scheme="dark"] .bn-inline-content .ProseMirror-selectednode:after,
.bn-root[data-color-scheme="dark"] .bn-block-outer[data-drop-target="true"]:after {
  background-color: var(--dsw-alias-bg-document-selection);
  box-shadow: inset 0 0 0 var(--dsw-focus-ring-width) var(--dsw-focus-ring-color);
}
.bn-root[data-color-scheme="light"] .bn-inline-content .ProseMirror-selectednode:after,
.bn-root[data-color-scheme="dark"] .bn-inline-content .ProseMirror-selectednode:after {
  background-color: var(--dsw-alias-bg-document-selection);
  box-shadow: inset 0 0 0 var(--dsw-focus-ring-width) var(--dsw-focus-ring-color);
}
`
/**
 * ── 4. 浮层材质 + elevation ─────────────────────────────────────────────
 * 菜单/工具栏/斜杠菜单一律 border:0 + prominent elevation（首层 0.5px 发丝描边），
 * 材质走官方 MenuSurface 的 fill + backdrop-filter；Mantine shadow 变量重绑到 elevation，
 * 清掉 mantine 自带字面色（改引 alias）。portal 仍在 themed .bn-root 内（D1），作用域成立。 * /
 */
const ADAPT_15 = `
.bn-root.bn-mantine[data-color-scheme="light"],
.bn-root.bn-mantine[data-color-scheme="dark"] {
  --bn-shadow-medium: var(--dsw-elevation-prominent);
  --bn-shadow-light: var(--dsw-elevation-soft);
  --mantine-shadow-md: var(--dsw-elevation-prominent);
  --mantine-color-dimmed: var(--dsw-alias-label-secondary);
  --mantine-color-gray-2: var(--dsw-alias-border-l1);
}
.bn-root.bn-mantine[data-color-scheme="light"] .bn-menu-dropdown,
.bn-root.bn-mantine[data-color-scheme="light"] .mantine-Menu-dropdown,
.bn-root.bn-mantine[data-color-scheme="light"] .bn-suggestion-menu,
.bn-root.bn-mantine[data-color-scheme="light"] .bn-toolbar,
.bn-root.bn-mantine[data-color-scheme="dark"] .bn-menu-dropdown,
.bn-root.bn-mantine[data-color-scheme="dark"] .mantine-Menu-dropdown,
.bn-root.bn-mantine[data-color-scheme="dark"] .bn-suggestion-menu,
.bn-root.bn-mantine[data-color-scheme="dark"] .bn-toolbar {
  border: 0;
  box-shadow: var(--dsw-elevation-prominent);
  background-color: var(--dsw-menu-surface-fill);
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter);
  backdrop-filter: var(--dsw-menu-backdrop-filter);
  color: var(--dsw-alias-label-primary);
}
.bn-root.bn-mantine[data-color-scheme="light"] .bn-suggestion-menu-label,
.bn-root.bn-mantine[data-color-scheme="dark"] .bn-suggestion-menu-label {
  color: var(--dsw-alias-label-secondary);
}
`
/**
 * ── 6. hover 守规矩 + reduced-motion ───────────────────────────────────
 * BN core / mantine 有大量裸 :hover（触屏粘连风险）。本层不新增裸 hover：
 * 所有覆盖型 hover 一律包进 @media (hover:hover)；focus/selected 保持在外。
 * 同时清 core 的 transition:all，并在 reduced-motion 下把 BN 作用域动效归零。 * /
 */
const ADAPT_16 = `
@media (hover: hover) {
  .bn-root.bn-mantine[data-color-scheme="light"] .bn-suggestion-menu-item:hover,
  .bn-root.bn-mantine[data-color-scheme="dark"] .bn-suggestion-menu-item:hover {
    background-color: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
.bn-root[data-color-scheme="light"] .bn-block-outer,
.bn-root[data-color-scheme="dark"] .bn-block-outer,
.bn-root[data-color-scheme="light"] .bn-block-content,
.bn-root[data-color-scheme="dark"] .bn-block-content {
  transition-property: background-color, margin-block-end;
}
@media (prefers-reduced-motion: reduce) {
  .bn-root[data-color-scheme="light"] *,
  .bn-root[data-color-scheme="dark"] *,
  .bn-root[data-color-scheme="light"] *::before,
  .bn-root[data-color-scheme="dark"] *::after {
    transition: none !important;
    animation: none !important;
  }
}
`
/**
 * 表格：通用表格样式（正文 14px/24px、表头 bg-layer-2 + 500、6px 10px 内距、
 * 行 hover、列宽按内容自适应不锁 120px）。只作用于 `[data-content-type="table"]`，
 * 不碰行/列手柄与单元格菜单浮层。
 */
const ADAPT_17 = `
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="table"] table,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="table"] table {
  border-collapse: collapse;
  table-layout: auto;
  width: auto;
  min-width: 0 !important;
  --default-cell-min-width: 96px !important;
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="table"] th,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="table"] th,
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="table"] td,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="table"] td {
  border: var(--dsh-hairline-width, 0.5px) solid var(--dsw-alias-border-l2);
  padding: 6px 10px;
  font-size: var(--dsw-font-markdown-base-font-size);
  line-height: var(--dsw-font-markdown-base-line-height);
  vertical-align: top;
  overflow-wrap: anywhere;
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="table"] th,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="table"] th {
  background: var(--dsw-alias-bg-layer-2);
  font-weight: 500;
  text-align: left;
}
@media (hover: hover) {
  .bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="table"] tbody tr:hover,
  .bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="table"] tbody tr:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
`
/**
 * 提示块：按 tone 左边色条 + 浅底圆角卡，正文与段落同字号 14px/24px。
 * 只作用于 `[data-content-type="callout"]`，tone 通过块内 `[data-tone]` 属性选择，
 * 不碰其它块与浮层。
 */
const ADAPT_18 = `
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="callout"] > div,
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="callout"] > div {
  box-sizing: border-box;
  margin: 0 0 8px;
  padding: 8px 12px;
  border-left: 2px solid var(--dsw-alias-state-business-primary);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  font-size: var(--dsw-font-markdown-base-font-size);
  line-height: var(--dsw-font-markdown-base-line-height);
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="callout"] > div[data-tone="warn"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="callout"] > div[data-tone="warn"] {
  border-left-color: var(--dsw-alias-state-warn-primary);
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="callout"] > div[data-tone="success"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="callout"] > div[data-tone="success"] {
  border-left-color: var(--dsw-alias-state-success-primary);
}
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="callout"] > div[data-tone="error"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="callout"] > div[data-tone="error"] {
  border-left-color: var(--dsw-alias-state-error-primary);
}
`

/**
 * 折叠块：BlockNote 0.57 自带 `toggleListItem` 的箭头按钮（`.bn-toggle-button`）
 * 与展开态保持上游结构，颜色/悬停对齐 DSH token（次要色 → hover 交互底）；
 * 收起时标题行尾追加「· N 项」子项数（`.matter-toggle-count`，label-tertiary 12px）。
 * 选择器限定在 `.bn-toggle-frame` 内且要求块内容为 `toggleListItem`，不碰列表/标题。
 */
const ADAPT_19 = `
.bn-root[data-color-scheme="light"] .bn-toggle-frame:has(.bn-block-content[data-content-type="toggleListItem"]) > .bn-toggle-button,
.bn-root[data-color-scheme="dark"] .bn-toggle-frame:has(.bn-block-content[data-content-type="toggleListItem"]) > .bn-toggle-button {
  color: var(--dsw-alias-label-tertiary);
}
@media (hover: hover) {
  .bn-root[data-color-scheme="light"] .bn-toggle-frame:has(.bn-block-content[data-content-type="toggleListItem"]) > .bn-toggle-button:hover,
  .bn-root[data-color-scheme="dark"] .bn-toggle-frame:has(.bn-block-content[data-content-type="toggleListItem"]) > .bn-toggle-button:hover {
    background-color: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
/* Collapsed toggles show the child count after the title ("标题 · 3 项").
   The count node lives in the frame chrome (not the content slot), and the
   frame grid gets a third column so it sits right after the title. */
.bn-root[data-color-scheme="light"] .bn-toggle-frame:has(.bn-block-content[data-content-type="toggleListItem"]:has(+ .bn-block-group)),
.bn-root[data-color-scheme="dark"] .bn-toggle-frame:has(.bn-block-content[data-content-type="toggleListItem"]:has(+ .bn-block-group)) {
  grid-template-columns: auto auto 1fr;
}
.bn-root[data-color-scheme="light"] .bn-toggle-frame > .matter-toggle-count,
.bn-root[data-color-scheme="dark"] .bn-toggle-frame > .matter-toggle-count {
  grid-row: 1;
  grid-column: 3;
  justify-self: start;
  align-self: center;
  color: var(--dsw-alias-label-tertiary);
  font-size: var(--dsw-font-markdown-small-font-size);
  line-height: var(--dsw-font-markdown-base-line-height);
  white-space: nowrap;
  pointer-events: none;
}
.bn-root[data-color-scheme="light"] .bn-toggle-frame > .matter-toggle-count:not(:empty)::before,
.bn-root[data-color-scheme="dark"] .bn-toggle-frame > .matter-toggle-count:not(:empty)::before {
  content: " \\00b7 ";
}
`

/**
 * 引用块：去掉整宽卡片外框，块内容按 fit-content 渲染成行内引用芯片
 * （芯片本体样式见 reference-block.module.css）；只作用于
 * `[data-content-type="issueRef"]` / `[data-content-type="docRef"]` 的块内容。
 */
const ADAPT_20 = `
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="issueRef"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="issueRef"],
.bn-root[data-color-scheme="light"] .bn-block-content[data-content-type="docRef"],
.bn-root[data-color-scheme="dark"] .bn-block-content[data-content-type="docRef"] {
  box-sizing: border-box;
  margin: 0;
  padding: 3px 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  width: fit-content;
  max-width: 100%;
}
`

/** 元素层适配全串（按说明段顺序拼接）。 */
export const blockNoteElementAdaptCss: string = [
  ADAPT_0,
  ADAPT_1,
  ADAPT_2,
  ADAPT_3,
  ADAPT_4,
  ADAPT_5,
  ADAPT_6,
  ADAPT_7,
  ADAPT_8,
  ADAPT_9,
  ADAPT_10,
  ADAPT_11,
  ADAPT_12,
  ADAPT_13,
  ADAPT_14,
  ADAPT_15,
  ADAPT_16,
  ADAPT_17,
  ADAPT_18,
  ADAPT_19,
  ADAPT_20,
].join("\n")

/**
 * BlockNote/mantine 默认几何的**覆写层**（ISS-2376 · 老板 2026-11-26 拍「复写」）。
 *
 * 为什么需要这一层：BlockNote 自带的工具条/菜单几何不在 DSH 的 role 表里 —— 实测工具条
 * 外框 **6px**（任何档位都不是）、按钮 **H30/R4**（R4 是「Small detail（<H20）」档，却用在
 * 30px 高的控件上）。两个都是错档，且散落在 mantine 的默认值里，改不动源只能覆写。
 *
 * ## 取值全部来自 `docs/ui-radius.md` 的角色表（不自定义数值）
 *
 * | 目标 | 角色 | 档位 | token |
 * |---|---|---|---|
 * | 工具条外框（浮动紧凑菜单） | 紧凑菜单 outer | R12 | `--dsw-radius-md` |
 * | 工具条/菜单内距 | 紧凑菜单条款 | 4px | `--dsw-space-1` 等价（官方无该档时用 4px 字面量，见下注） |
 * | 工具条按钮 | 官方 `Button` sm / Compact control H20–28 | H28 / R8 | `--dsw-radius-sm` |
 * | 下拉菜单外框 | 紧凑菜单 outer | R12 | `--dsw-radius-md` |
 * | 菜单项 | 紧凑菜单 item | R8 | `--dsw-radius-sm` |
 *
 * 条款引用：`docs/ui-radius.md` §「Select the radius」——「Compact menus use an outer R12,
 * 4px padding, and R8 items」；`Button` 默认「H28/R8 for `sm`」。选**紧凑**档而不是标准菜单档
 * （R16/R12）的理由：工具条是「一排紧凑图标按钮」的浮动条，按钮高 28（Compact control 带
 * H20–28），若外层取 R16 则外圆角大于内容控件半径一个档位以上，违反同文档「nested geometry」
 * 的「外框半径 = 内控件半径 + 内距」关系（R8 + 4 = R12）。
 *
 * ## 升级 BlockNote 时必须复核
 *
 * 这一层是对**第三方默认值**的覆写，选择器与属性名取自 mantine 的当前产物（`.bn-toolbar`、
 * `.bn-menu-dropdown`、`button[class*='mantine-']` 等）。升级 `@blocknote/*` 或
 * `@mantine/core` 后若几何回退，先查这些选择器是否改名 —— 判据
 * `verify-ui-floating-menu-contracts` 的 R1（浮层圆角必须命中 role 档位集合）会先红。
 *
 * ## 只写几何，不写位置/行为
 *
 * 不写 `position` / `inset` / `transform` / `z-index` / 动画：工具条出现位置与交互完全不动，
 * 本层只改 `border-radius` / `padding` / `height` / `min-height` / `font-size`。
 */
export const blockNoteGeometryOverrideCss = `
/* ---------------------------------------------------------------------------
 * Toolbar = compact floating menu. Outer R12 + 4px inset (docs/ui-radius.md,
 * "compact menus: outer R12, 4px padding, R8 items"). Material stays on the
 * shell only: buttons are transparent by default so the translucent menu fill
 * and elevation remain visible (was: 12 opaque white cards).
 * ------------------------------------------------------------------------- */
.bn-root[data-color-scheme="light"] .bn-toolbar,
.bn-root[data-color-scheme="dark"] .bn-toolbar {
  align-items: center;
  gap: 2px;
  border-radius: 999px;
  corner-shape: round;
  padding: 4px 6px;
  /* 两侧留边（ISS-2377 L3）：BN 的浮动层是 shift() 无 padding（贴边就是 0），工具条按选区居中，
   * 480 档实测左 24 / 右 0 —— 右缘与圆角贴死视口。两件事一起做才有对称留边：
   *   ① margin-inline: 24px —— 让浮动层测到的盒子比工具条本身宽 48（左右各 24）；
   *   ② max-width: 100vw - 96px —— 保证「盒子 + 两侧 margin」还能整块装进视口。
   * 于是 shift 无论把盒子推到哪一侧，工具条本身两边都至少有 24px 余量。
   * 按钮行横向滚动而不是被裁 —— 不缩点击目标、不降字号（ui-responsive 决策顺序）。
   */
  margin-inline: 24px;
  max-width: calc(100vw - 96px);
  /* 换行优于截断/隐藏（ui-responsive 决策顺序）：一行放不下就折行，动作一个不少。 */
  flex-wrap: wrap;
}
.bn-root[data-color-scheme="light"] .bn-toolbar button,
.bn-root[data-color-scheme="dark"] .bn-toolbar button {
  width: auto;
  min-width: 28px;
  height: 28px;
  min-height: 28px;
  padding: 0 5px;
  /* 滚动容器里不许 flex 收缩：一缩按钮就小于 28px 点击目标。 */
  flex: 0 0 auto;
  border-radius: 999px;
  corner-shape: round;
  font-size: var(--dsw-font-markdown-small-font-size);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
}
@media (hover: hover) {
  .bn-root[data-color-scheme="light"] .bn-toolbar button:hover,
  .bn-root[data-color-scheme="dark"] .bn-toolbar button:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}
/* Active/pressed: fill from the ghost pair, foreground from the label token so
 * the icon stays visible in BOTH themes (was: opaque fill + unpaired color,
 * which made the icon disappear on dark). */
.bn-root[data-color-scheme="light"] .bn-toolbar button[data-selected="true"],
.bn-root[data-color-scheme="dark"] .bn-toolbar button[data-selected="true"],
.bn-root[data-color-scheme="light"] .bn-toolbar button[aria-pressed="true"],
.bn-root[data-color-scheme="dark"] .bn-toolbar button[aria-pressed="true"],
.bn-root[data-color-scheme="light"] .bn-toolbar button[data-active="true"],
.bn-root[data-color-scheme="dark"] .bn-toolbar button[data-active="true"] {
  background: var(--dsw-alias-button-ghost-active-fill);
  color: var(--dsw-alias-label-primary);
}

/* ---------------------------------------------------------------------------
 * Menus. Two DSH tiers only (docs/ui-radius.md):
 *   standard row  H34 / R12 / 13px
 *   compact row   H24 / R8 / 11px
 * H28/R12 was between tiers - not a legal row.
 * ------------------------------------------------------------------------- */
.bn-root[data-color-scheme="light"] .bn-menu-dropdown,
.bn-root[data-color-scheme="dark"] .bn-menu-dropdown,
.bn-root[data-color-scheme="light"] .mantine-Menu-dropdown,
.bn-root[data-color-scheme="dark"] .mantine-Menu-dropdown {
  border: 0;
  border-radius: var(--dsw-radius-md);
  padding: 4px;
}
/* Single-line command rows: compact tier (24 / R8 / 11px). */
.bn-root[data-color-scheme="light"] .mantine-Menu-item,
.bn-root[data-color-scheme="dark"] .mantine-Menu-item,
.bn-root[data-color-scheme="light"] .bn-menu-dropdown [role="menuitem"],
.bn-root[data-color-scheme="dark"] .bn-menu-dropdown [role="menuitem"] {
  height: 24px;
  min-height: 24px;
  border-radius: var(--dsw-radius-sm);
  font-size: var(--dsw-font-xxxs-11-font-size);
}
/* ---------------------------------------------------------------------------
 * Slash / suggestion menu: TWO-LINE items (icon + title + description).
 * Content-driven: min-height only, NEVER a fixed height. A fixed 28px produced
 * 43px of content in a 28px box (15px overlap with the next row).
 * Tier: standard row 34 / R12 (the floor still guarantees two lines fit).
 * ------------------------------------------------------------------------- */
.bn-root[data-color-scheme="light"] .bn-suggestion-menu,
.bn-root[data-color-scheme="dark"] .bn-suggestion-menu {
  border: 0;
  border-radius: var(--dsw-radius-md);
  padding: 4px;
  max-width: min(420px, calc(100vw - 24px));
  max-height: min(420px, calc(100vh - 48px));
  overflow-y: auto;
  overscroll-behavior: contain;
}
.bn-root[data-color-scheme="light"] .bn-suggestion-menu-item,
.bn-root[data-color-scheme="dark"] .bn-suggestion-menu-item {
  height: auto;
  min-height: 34px;
  border-radius: var(--dsw-radius-md);
  font-size: var(--dsw-font-markdown-small-font-size);
  padding: 4px 8px;
}
/* Group heading: sticky + official 11px caption tier (was 12 and scrolled away). */
.bn-root[data-color-scheme="light"] .bn-suggestion-menu-label,
.bn-root[data-color-scheme="dark"] .bn-suggestion-menu-label {
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 4px 8px;
  font-size: var(--dsw-font-xxxs-11-font-size);
  color: var(--dsw-alias-label-secondary);
  background: var(--dsw-alias-bg-layer-1);
}

/* ---------------------------------------------------------------------------
 * Link panel + colour picker: floating surfaces follow the floating contract
 * (border 0 + prominent elevation + hairline as elevation's first layer).
 * The elevation is declared here, not left to the vendor default: these
 * surfaces are OUR frame (we set border + radius + padding), so the rule that
 * draws the frame must also carry the elevation — otherwise a vendor default
 * change silently removes it. Never exceed the viewport.
 * ------------------------------------------------------------------------- */
.bn-root[data-color-scheme="light"] .bn-link-toolbar,
.bn-root[data-color-scheme="dark"] .bn-link-toolbar,
.bn-root[data-color-scheme="light"] .bn-link-preview,
.bn-root[data-color-scheme="dark"] .bn-link-preview,
.bn-root[data-color-scheme="light"] .bn-formatting-toolbar,
.bn-root[data-color-scheme="dark"] .bn-formatting-toolbar,
.bn-root[data-color-scheme="light"] .mantine-Popover-dropdown,
.bn-root[data-color-scheme="dark"] .mantine-Popover-dropdown {
  border: 0;
  box-shadow: var(--dsw-elevation-prominent);
  border-radius: var(--dsw-radius-md);
  padding: 4px;
}
/* 视口守卫只管「一块板子」的浮层。工具条（.bn-formatting-toolbar / .bn-link-toolbar）**不在其中**：
 * 它的留边由上面工具条那条 max-width: calc(100vw - 48px) 管（左右各 24，ISS-2377 L3）。
 * 两处都写 max-width 时后者按源序覆盖前者 —— 480 档实测就是被这里的 24px 盖掉，右边贴死视口。
 */
.bn-root[data-color-scheme="light"] .bn-link-preview,
.bn-root[data-color-scheme="dark"] .bn-link-preview,
.bn-root[data-color-scheme="light"] .mantine-Popover-dropdown,
.bn-root[data-color-scheme="dark"] .mantine-Popover-dropdown {
  max-width: calc(100vw - 24px);
  max-height: calc(100vh - 24px);
  overflow: auto;
}
/* Colour picker content can be taller than its container: scroll instead of clip. */
.bn-root[data-color-scheme="light"] .mantine-Popover-dropdown > div,
.bn-root[data-color-scheme="dark"] .mantine-Popover-dropdown > div,
.bn-root[data-color-scheme="light"] .bn-color-picker-dropdown,
.bn-root[data-color-scheme="dark"] .bn-color-picker-dropdown {
  max-height: min(60vh, 480px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
`
