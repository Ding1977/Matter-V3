# Agent Note: 块树的邮件 HTML 渲染子路径

Status: implemented

## Problem

Matter 的块树（`blocks_json`）是编辑器拥有的文档正文真相，`exportMarkdown` 提供纯文本投影，但核心块包没有 HTML 投影。独立邮件插件需要把正文块树转成能在各种邮件客户端里排版的 HTML，并让 Node 寄信与浏览器预览共用同一个纯函数；同时这块能力不应把邮件语义、网络访问或额外依赖带进核心块包，也不应让主入口变重。

## Decision

在 `packages/storage/blocks` 增加独立子路径 `./render-html`（`package.json` 的 `exports` 与 `./parse-md` 一样指向源码入口 `src/render-html.ts`），导出 `renderEmailHtml(blocks, options?)`、`EmailRenderOptions` 与 `EmailTheme`。渲染器零依赖、纯同步，不读 `md`、不访问网络或存储，直接遍历 `Block[]`。

输出完整 HTML 文档：`<!DOCTYPE html>`、`meta charset`、`meta viewport`、`title`，table 布局，外层 `role="presentation"` 满宽表格居中放 600px 容器，只写内联 `style`，不输出 `<style>`、`<script>`、`class`，不引用外部样式、字体、iframe 或跟踪像素。默认配色固定为中性浅底深字，不跟随宿主主题；`options.theme` 只能覆盖受控颜色项，非法颜色退回默认值。

全部 28 种块都有映射：段落、标题、无序/有序列表、待办、引用、分隔线、代码、图片与表格完整排版，`callout` 渲染为带色调卡片，容器类块顺序展开子块，代码类块显示等宽源码，媒体类块输出链接卡片，引用/附件/目录类块输出可读文字，未知类型降级为纯文本段落；行内 mark、链接、`mention`、换行与行内代码各有映射。所有文本、属性与 URL 转义 `& < > " '`；链接只允许绝对地址的 `http:`、`https:`、`mailto:`、`tel:`，图片允许绝对地址的 `http:`、`https:` 与 `cid:`；相对地址仅在提供 `resolveUrl` 且解析结果仍通过白名单时生成链接，非法值保留文字。HTML 只是渲染产物，永不落库。

## Alternatives considered

- **在邮件插件或各消费方各自实现块树到 HTML 的渲染。** 放弃。28 种块与内联节点的语义归 `@matter/blocks`，多份实现会漂移；浏览器预览与 Node 寄信共用同一函数才能保证预览和实发一致。
- **引入 MJML 等邮件模板库。** 放弃。需要运行时依赖与额外工具链，且无法直接以 Matter 块树为输入；table 布局与内联样式规则有限，自写纯函数更可控。
- **把 HTML 存进数据库或随块树缓存。** 放弃。HTML 是派生投影，块树是唯一真源；落库会引入同步与失效问题，且发送快照只需冻结块树。
- **从根入口 `@matter/blocks` 导出。** 放弃。渲染器只服务出站邮件，与 `./parse-md` 保持同样的子路径拆分，浏览器只读块树时不额外加载。
- **让渲染器适配收信侧净化或跟随主题。** 放弃。收信 HTML 属邮件插件阅读侧的净化路径；出站 HTML 需在收件人客户端保持中性稳定的观感，不读取宿主主题。

## Consequences

- `@matter/blocks` 新增一个公开子路径；块 schema 增加类型或行内节点时，需要同步补 `render-html.ts` 映射与测试。
- `renderEmailHtml` 只负责出站邮件 HTML：不做收信净化、不抓取远程图片、不内嵌附件、不接受任意 CSS 或类名。
- 回归测试在 `packages/storage/blocks/tests/render-html.spec.ts`（9 个用例），覆盖 28 种块、行内样式与链接、转义、协议拒绝、相对地址解析、空树、主题覆盖与文档结构（DOCTYPE、table、600px、无 `<style>`/`<script>`/`class`）。
