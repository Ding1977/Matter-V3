# @matter/ui-matter

## Summary

Matter 的 dsh 客户端插件：把工单面板注册成官方右栏 (`sidebar.right.pane.tab`) 的一个 tab 类型。列表几何由 `templates/list-template.tsx` 持有，业务变体只填插槽；样式用 CSS Module，构建时由 `scripts/build-client-bundle.mjs` 作用域化并交给 dsh 的 `meta().stylesheets` 注入。

## Use this package

包的 `dsh.client` 声明让 `dsh plugin add` 把它当做客户端插件层；`cordis.patch.yml` 把 `@matter/ui-matter` 插进 profile：

```yaml
- insert:
    - id: matter-ui-matter
      name: "@matter/ui-matter"
```

`apply` 注册 tab 类型与面板体，两条注册各包一层 `ctx.effect`。文案走 `matter.panel` 字典，不写裸字面量。

```ts
import { apply, inject, ListTemplate } from "@matter/ui-matter/client"
```

## Understand the implementation

三处事实分开住：

1. `templates/list-template.tsx` + `.module.css` 拥有页面头、行高、分组头、三态位置；颜色与字号只消费 `--dsw-*` alias token。
2. `panel.tsx` 是业务变体，只填 `leading` / `title` / `trailing` 插槽，不复制模板样式。
3. `apply.ts` 是唯一装配点：注册 tab 类型（`guide` 供「+」菜单）与 pane 体（key 等于 tab id）。

构建不是 `tsc` 的职责：`tsc -b` 只出声明与 `lib/client/*.js`，浏览器 bundle 由 `scripts/build-client-bundle.mjs` 生产，产物形状对齐官方 `@deepseek-ai/dsh-client-*` 包。

## Model Experience

#### What the model sees

面板标题、分组名与计数来自 `matter.panel` 字典；行内字段（编号、标题、优先级、指派人）由变体注入的数据决定。

#### Token effect

所有颜色、字号、行高都来自 `--dsw-*` 与 `--dsh-*`，切换主题不需要改模板。

#### KV Cache effect

无。客户端插件不参与提示词。

## Known Limitations and Deferred Work

- 数据源尚未接线：`panel.tsx` 与 `detail.tsx` 渲染固定样例，端口在后续切片接入。
- 工具条只有搜索、状态筛选与密度；视图切换、条件筛选与新建要等写端口。
- 缺行右键菜单与批量操作；勾选状态只在面板内存里。
- 详情正文是只读 Markdown 渲染，编辑器包（BlockNote 链）未引入。
- 面板可见性依赖一个打开的会话与右栏；在空态首页看不到 tab。
- 窄容器（≤440px）下 `trailing` 折到第二行，行高从 44 变 64。
