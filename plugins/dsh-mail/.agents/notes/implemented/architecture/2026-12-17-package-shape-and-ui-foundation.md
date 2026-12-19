# Agent Note: 邮件插件的包形态与界面基础

Status: implemented

## Problem

邮件插件是一个独立的 DSH bundle 包，不在任何工作区里。它需要决定三件事：包放在哪、宿主侧与浏览器侧怎么分、界面用什么打底。这三件事都会影响以后每次改动的成本，但代码本身只体现结果，看不出取舍。

## Decision

**保持独立单包 `@local/dsh-mail`。** DSH 插件是终端产物，通过 `install_bundle` 安装，宿主只认 `dsh.bundle.patch`、`exports` 与 `engines.dsh`。没有下游包 import 它的类型，因此不需要 `.d.ts`，构建用 esbuild 直出、`tsc --noEmit` 只做类型检查。

**宿主侧与浏览器侧同包，靠 `exports` 的两个子路径区分。** `.` 指向 `lib/index.js`（宿主），`./client` 指向 `lib/client.js`（浏览器）。两侧共用同一个 `MailService` 权威实例，界面和助手都不各自连 IMAP 或改库。

**界面以 DSH 语义令牌、CSS Modules 与官方浮层为准，不引入组件库。** 视图样式按组件拆在各自 `*.module.css`，颜色、字体、圆角、阴影与滚动条都消费 `--dsw-*` 令牌；不引入整包组件 CSS。撰写与审核的正文编辑是唯一例外：复用 `@matter/ui-matter/editor` 的 `BlockBodyEditor`，BlockNote/Mantine vendor 样式随编辑器挂载注入文档 head（按引用计数在最后一个编辑器卸载时移除），局部适配规则限定在编辑器容器内，见 [邮件正文块树与编辑器复用](2026-12-19-mail-block-body-and-html.md)。构建时 esbuild 用 `local-css` 产出 CSS Modules 类名和样式表，`scripts/build.mjs` 把编译后的样式文本放在 `lib/client.js` 的模块入口里；`apply` 在自身的 `ctx.effect` 中安装一个 `<style>` 节点并在卸载时移除，不把全局样式写入模块加载副作用。

**主题外壳负责把宿主高度传到底。** `MailTheme` 的 `.scope → .surface` 两层都保持 `height: 100%` 与 flex 列布局；页面内部的三栏、列表和阅读区只消费剩余高度并各自滚动，不再依赖宿主 slot 包装恰好给高。主题变化由宿主令牌自动传递，不读取 `body[data-ds-dark-theme]`，也不在组件 render 中注册 `MutationObserver`。

**浮层复制官方的 `useModalLayer`，不自己写焦点陷阱。** 该钩子用文档级层栈判断谁在最上层，只有栈顶元素响应 Escape 和 Tab；关闭时只在焦点仍留在该浮层内才还给打开者。确认框走这一个实现。

## Alternatives considered

- **搬进 Matter-V3 的 `packages/*/*`，拆成 `@matter/mail` 与 `@matter/ui-mail`。** 放弃。Matter 的 `packages/*/*` 是它自己的 pnpm workspace 布局，那套门禁约束的是 Matter 内部互相引用的包，套到一个终端产物上只会增加维护面。
- **继续用 Mantine 作为组件库与主题映射。** 放弃。DSH Web styling 明确要求 CSS Modules 且不新增组件库；Mantine 的全量 CSS 会随视图注入，深色调色板映射还会把输入框背景解析成浅色文字色，导致深色主题不可读。
- **把 React 与 Mantine 运行时打进浏览器产物。** 放弃。React 与 JSX runtime 由 DSH 加载器提供，绝不打包第二个实例；构建插件会拒绝源码直接 import 官方私有模块。
- **自己从零写一套焦点陷阱。** 放弃。官方实现已经覆盖输入法组合、嵌套菜单、键盘焦点环抑制与层栈归属。

## Consequences

- 改包契约时以 DSH 官方 bundle 文档为准，不要拿工作区的包门禁来要求它。
- 浏览器产物从约 837 KB 降到约 188 KB：Mantine 运行时、全量 CSS 与主题映射都不再进入产物；客户端样式文本约 40 KB。
- 浮层的 Escape 与焦点行为由一份复制来的实现决定。升级 DSH 时如果官方改了这个钩子，需要重新对照一次；复制处已标注来源版本。
- 界面控件仍需自写 DSH 规范的几何与状态，但不再需要维护一套组件库主题适配层。
- 草稿编辑与发送审核的视图已挂入邮件主界面，外壳与其它控件仍按 CSS Modules 与 DSH 语义令牌实现；正文编辑改用复用编辑器，见 [邮件正文块树与编辑器复用](2026-12-19-mail-block-body-and-html.md)。
