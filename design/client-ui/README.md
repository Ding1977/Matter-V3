# Matter 前端 UI 设计稿

> 状态：设计稿（静态原型），不是生产实现，不接入 dsh 插件装配，也不参与构建与门禁。设计依据是[前端总体规划](../../.agents/notes/proposed/architecture/2026-12-14-client-ui-master-plan.md)。现行实现已迁到中央面板三入口（工单、项目、文档）与按需显示的右栏详情，右栏只保留启动入口；本稿画的是此前「主面板列表 + 右栏详情」的布局，仅留作视觉参照。

## 打开

直接用浏览器打开 [index.html](index.html)，无依赖、离线可用。可点三处：

- 主标签：项目 / 工单 / 文档 / 交付物 / 成员
- 视图条：工单的 列表 / 看板
- 右下角设计稿控件：浅色 / 深色

URL 参数：`?tab=issues&view=board&theme=dark&capture=1`。`capture=1` 会隐藏设计稿控件，仅供截图使用。

## 截图

| 文件 | 内容 |
| --- | --- |
| [screenshots/01-issues-list-light.png](screenshots/01-issues-list-light.png) | 工单列表（浅色）+ 右栏详情 |
| [screenshots/02-issues-board-light.png](screenshots/02-issues-board-light.png) | 工单看板（浅色）+ 右栏详情 |
| [screenshots/03-docs-light.png](screenshots/03-docs-light.png) | 文档：左树右内容 |
| [screenshots/04-issues-list-dark.png](screenshots/04-issues-list-dark.png) | 工单列表（深色） |
| [screenshots/05-members-light.png](screenshots/05-members-light.png) | 成员主标签 |
| [screenshots/06-projects-light.png](screenshots/06-projects-light.png) | 项目主标签 |
| [screenshots/07-deliverables-light.png](screenshots/07-deliverables-light.png) | 交付物主标签 |

截图由 Chrome headless 在 1440×1024、1x 下渲染（命令见文末）。

## 画面与规划的对应

| 画面 | 规划出处 |
| --- | --- |
| 侧栏只有一个 Matter 入口，在 Plugins 下方、会话列表上方 | D2、D4 |
| 面板头照官方插件页：标题 20 + 副标题 13 + 右侧刷新 / 新建工单分段按钮；下一行五个主标签（`SegmentedTabs` 默认档）；内容内缩 `clamp(24px, 4vw, 48px)` | D2、D3、D8 |
| 工单视图条：列表 / 看板 | D2、D3 |
| 分组头 + 计数、行高 44、选中行浅底、行尾优先级与头像 | D3、D8 |
| 右栏详情：页头 → 会话标签条 → 字段区（标签列 112、行高 28） → 描述 / 交付物 / 活动 / 评论 | D3 |
| 会话标签条：本会话 / 历史会话 2 / 相关 1 | D3 |
| 评论区：官方消息气泡几何（`--dsw-specific-bubble`、20px 圆角、10px 16px 内边距、14px 字号、22px 行高、`min(内容轴×0.702, 82%)` 最大宽度），左对齐、作者在上、回复缩进 24 | D3、D8 |
| 文档：左树右内容，树节点行 30px | D3 |
| 交付物带「关单缺口」提示 | D9 |
| 成员区分 Human / Agent | D2、D9 |

## 用了哪些真实的东西

- **主题 token**：`design-platform.css` 与 `base.css` 取自 dsh 桌面端 0.3.0-rc.1 的 `@deepseek-ai/dsh-client-ui-theme`，原样内嵌；深色通过官方 `body[data-ds-dark-theme]` 切换。
- **布局常量**：侧栏 280（官方 `SIDEBAR_DEFAULT`）；右栏 420 是设计稿取值（官方最小 300，默认比例 0.45）。
- **几何**：列表行高 44 / 紧凑 32、字段行 28、评论气泡取值来自规划 D3/D8 与官方 `MessageItem.module.css` / `UserMessageBubble.module.css`。
- **面板头**：标题 / 副标题 / 按钮 / 标签条的尺寸与颜色取自官方 `PluginManagerPage.module.css`、`SegmentedTabs.module.css` 与 `Button.module.css`（标题 20/500/28、副标题 13/20、按钮 md 36 高、标签 34 高、容器内边距 4 / 圆角 16）。

## 占位与未做

- 所有业务数据是样例文本；文案是设计稿文案，未走 locale 字典，不能当作字典真源。
- 品牌标记与图标是手绘 SVG 占位，不是官方 primitives 的图标字形。
- 侧栏的「新建会话」、会话列表与设置入口只是示意，没有交互。
- 会话标签条与评论区属于 F3/F4，设计稿提前画出来是为了评审完整形态；P3 的详情页没有这两段。
- 未做响应式收窄（固定桌面宽度）、真实键盘走位、焦点环与浮层行为。
- 设计稿未接入 dsh 插件系统，不保证与真实渲染逐像素一致；它表达的是结构、层级与几何取值。

## 重新生成截图

```sh
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
  --user-data-dir=/tmp/chrome-dsh-mockup --window-size=1440,1024 --force-device-scale-factor=1 \
  --screenshot="$PWD/design/client-ui/screenshots/01-issues-list-light.png" \
  "file://$PWD/design/client-ui/index.html?tab=issues&view=list&theme=light&capture=1"
```

换成 `view=board`、`tab=docs`、`theme=dark`、`tab=members` 等参数即可得到其余截图。
