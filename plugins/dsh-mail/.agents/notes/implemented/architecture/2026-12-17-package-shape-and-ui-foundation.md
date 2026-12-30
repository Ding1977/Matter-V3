# Agent Note: 邮件插件的包形态与界面基础

Status: implemented

## Problem

邮件插件是一个独立的 DSH bundle 包，不在任何工作区里。它需要决定三件事：包放在哪、宿主侧与浏览器侧怎么分、界面用什么打底。这三件事都会影响以后每次改动的成本，但代码本身只体现结果，看不出取舍。

## Decision

**保持独立单包 `@local/dsh-mail`。** DSH 插件是终端产物，通过 `install_bundle` 安装，宿主只认 `dsh.bundle.patch`、`exports` 与 `engines.dsh`。没有下游包 import 它的类型，因此不需要 `.d.ts`，构建用 esbuild 直出、`tsc --noEmit` 只做类型检查。

**宿主侧与浏览器侧同包，靠 `exports` 的两个子路径区分。** `.` 指向 `lib/index.js`（宿主），`./client` 指向 `lib/client.js`（浏览器）。两侧共用同一个 `MailService` 权威实例，界面和助手都不各自连 IMAP 或改库。

**界面以 DSH 语义令牌、CSS Modules 与官方控件目录 `@deepseek-ai/dsh-client-ui-primitives/client` 为准，不引入第三方组件库。** Button/Tooltip/Switch/Input/Checkbox/Tag/Menu/Modal 与 useModalLayer 复用官方实现；官方未导出的 TextArea/Select 按官方 Input 规范自绘。视图样式按组件拆在各自 `*.module.css`，颜色、字体、圆角、阴影与滚动条都消费 `--dsw-*` 令牌。撰写正文使用插件自有的轻量块编辑器（纯 React + CSS Modules，无第三方组件库与全局样式注入），见 [2026-12-25 审查修复决策](2026-12-25-audit-remediation.md)。构建时 esbuild 用 `local-css` 产出 CSS Modules 类名和样式表，`scripts/build.mjs` 把编译后的样式文本放在 `lib/client.js` 的模块入口里，只把 `@deepseek-ai/dsh-client-ui-primitives/client` 与 React 设为 external；`apply` 在自身的 `ctx.effect` 中安装一个 `<style>` 节点并在卸载时移除，不把全局样式写入模块加载副作用。

**主题外壳负责把宿主高度传到底。** `MailTheme` 的 `.scope → .surface` 两层都保持 `height: 100%` 与 flex 列布局；页面内部的三栏、列表和阅读区只消费剩余高度并各自滚动，不再依赖宿主 slot 包装恰好给高。主题变化由宿主令牌自动传递，不读取 `body[data-ds-dark-theme]`，也不在组件 render 中注册 `MutationObserver`。

**浮层复用官方 `Modal` 与 `useModalLayer`，不自己写焦点陷阱。** 官方钩子用文档级层栈判断谁在最上层，只有栈顶元素响应 Escape 和 Tab；关闭时只在焦点仍留在该浮层内才还给打开者。插件保留自己的 `Overlay` 外壳只为宽设置卡与标题行几何；样式由 CSS Modules 限定，不改写 `document.body.style.overflow`。

## Alternatives considered

- **搬进 Matter-V3 的 `packages/*/*`，拆成 `@matter/mail` 与 `@matter/ui-mail`。** 放弃。Matter 的 `packages/*/*` 是它自己的 pnpm workspace 布局，那套门禁约束的是 Matter 内部互相引用的包，套到一个终端产物上只会增加维护面。
- **继续用 Mantine 作为组件库与主题映射。** 放弃。DSH Web styling 明确要求 CSS Modules 且不新增第三方组件库；Mantine 的全量 CSS 会随视图注入，深色调色板映射还会把输入框背景解析成浅色文字色，导致深色主题不可读。官方 `@deepseek-ai/dsh-client-ui-primitives/client` 是 DSH 跨 feature 的官方控件通道，由宿主模块表提供。
- **把 React 与 Mantine 运行时打进浏览器产物。** 放弃。React 与 JSX runtime 由 DSH 加载器提供，绝不打包第二个实例；构建插件会拒绝源码直接 import 官方私有模块。
- **自己从零写一套焦点陷阱。** 放弃。官方实现已经覆盖输入法组合、嵌套菜单、键盘焦点环抑制与层栈归属。

## Consequences

- 改包契约时以 DSH 官方 bundle 文档为准，不要拿工作区的包门禁来要求它。
- 浮层的 Escape 与焦点行为由一份复制来的实现决定。升级 DSH 时如果官方改了这个钩子，需要重新对照一次；复制处已标注来源版本。
- 界面控件复用官方目录；官方未导出的 TextArea/Select 按官方规范自绘，不维护第三方组件库主题适配层。
- 草稿编辑与发送审核视图已挂入邮件主界面；正文编辑使用插件内轻量块编辑器，不再依赖 `@matter/ui-matter`。
