# @matter/ui-matter

## Summary

Matter 的 dsh 客户端插件：把整个 Matter 工作区注册成官方右栏的一个页面 `matter`。页内是工单列表/看板与工单详情两个状态；列表几何由列表模板持有，详情由详情模板持有，数据经 `MatterIssueSource` 端口读取。

## Use this package

包的 `dsh.client` 声明让 `dsh plugin add` 把它当做客户端插件层；`cordis.patch.yml` 把 `@matter/ui-matter` 插进 profile：

```yaml
- insert:
    - id: matter-ui-matter
      name: "@matter/ui-matter"
```

`apply` 注册一个右栏 page 类型（`id` `matter-ui-matter`、`kind` `matter`）与它的 pane 体，两条注册各包一层 `ctx.effect`；引导页用 `guide` 里的 `Matter` 条目进入。文案走 `matter.panel` 字典。

```ts
import { apply, inject, ListTemplate, DetailTemplate } from "@matter/ui-matter/client"
```

## Understand the implementation

- `contract/` 声明 `MatterIssueSource` 与区块、视图类型。
- `domain/` 是纯函数：按共享词表的状态顺序分组、优先级色调、把 Markdown 投影拆成简单块，以及列表/看板共用的筛选与排序。
- `apply/` 是装配点：注入 `matterData`，有宿主时读源建在 `@matter/client-data` 的查询缓存上；无宿主服务时用内置样例源。
- `views/MatterPage.tsx` 是页面本体：工作区（`WorkspaceView`）与详情（`IssueDetailView`）是同一页面的两个状态；打开详情时工作区保留挂载，返回列表不丢当前段、视图与滚动位置。
- `views/WorkspaceView.tsx`：页头（标题 20 / 副标题 13 / 刷新与新建按钮）、五个分组标签（只有工单有内容，其余是空状态）、列表/看板共用的搜索、状态/优先级/类型/项目筛选与排序，加载/空/错三态。
- `views/IssueDetailView.tsx`：字段区、描述投影、关联文档；项目和文档显示来源提供的标题，查不到时回落 id。
- `views/IssueForms.tsx`：新建工单、属性编辑、Markdown 正文编辑三个表单；新建使用一次表单会话内稳定的 `requestId`，属性与正文分别带 `rev` / `contentRev` 保存，失败或冲突时保留草稿。
- `views/IssueStatusControl.tsx`：状态写入统一走 `setStatus`；拖到 `done` 不乐观完成，服务端返回 `issue/deliverable-required` 时打开关单引导，可挂交付物或填写无交付物理由。每张看板卡片始终保留原生状态菜单，供键盘与触屏使用。
- `views/IssueLinksEditor.tsx`：详情内添加/移除关联文档并选择角色；写后重读工单再开放下一步操作。
- `templates/`：列表模板与详情模板各拥有一套几何，变体只填插槽。断点按容器宽度（`container-type: inline-size`）：页面 480 / 360px、列表折行 380px、详情单栏 900px。
- P3.5c 的 `panel.tsx`、`cells.tsx`、`detail.tsx`、`toolbar.tsx` 与 `templates/detail/` 仍保留在包内并有单测，当前挂载的右栏页不加载它们。

单页设计的原因：全局面板激活时官方右栏隐藏且 `sidebarRight.openTab` 抛 `no session surface is mounted`，因此 Matter 不注册主面板；右栏只在主栏是会话（`activePanelId === null`）时可见。数据层只有一条端口 `MatterIssueSource`；页面不直接 fetch，也不直接取 `ctx.remote`。

构建不是 `tsc` 的职责：`tsc -b` 只出声明与 `lib/client/*.js`，浏览器 bundle 由 `scripts/build-client.mjs` 生产，产物形状对齐官方 `@deepseek-ai/dsh-client-*` 包。

## Model Experience

#### What the model sees

面板标题、分组名、字段标签、状态与优先级文案来自 `matter.panel` 字典；列表与详情的值是 Host 返回的工单数据。

#### Token effect

所有颜色、字号、圆角都来自 `--dsw-*` 与 `--dsh-*`，切换主题不需要改模板。

#### KV Cache effect

无。客户端插件不参与提示词。

## Known Limitations and Deferred Work

- 有 `matterData` 时走共享查询缓存与生成的 Remote，无该服务时走内置样例源并显示「示例数据」提示。
- 只有工单段有内容；项目、文档、交付物、成员是空状态。
- 详情只有字段、描述与关联文档；评论、活动时间线、会话标签条依赖 P5/P6。
- 新建、属性/正文编辑、状态流转、关联文档与关单已接入真实宿主；类型只在新建时可选，负责人仍只读显示已有 id。
- 属性与正文分两次保存，不假装是一次原子写入；冲突时先重新读取最新版本，再决定是否保存草稿。
- 看板拖放只改状态，不提供栏内手动排序或回收站；评论、活动、会话标签仍等后续阶段。
- 筛选只覆盖列表返回的 id、标题、状态、优先级、类型、项目；没有分页、服务端搜索或全文搜索。
- 容器自适应覆盖 390px（头部竖排、标签条滚动、看板单列、行折行、详情单栏）；尚未在真实触屏设备上验收。
