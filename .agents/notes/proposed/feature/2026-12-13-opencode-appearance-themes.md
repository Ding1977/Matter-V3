# Agent Note: OpenCode 外观设置与配色主题接入方案

Status: proposed

## Problem

Matter V3 的桌面设置目前只提供 Models 页；外观仍由 DSH 客户端负责。DSH 客户端已有浅色、深色、跟随系统和三种字体，但没有配色主题。OpenCode 提供 47 个具名配色主题，以及把配色方案、主题、字体、缩放和减弱动态效果放在一起的外观页；在两个产品之间切换的用户会期待同样的主题选择。

DSH 当前的主题服务只把 `light / dark / system` 作为持久偏好。第三方主题可以注册，但主题 id 不进入 Host 设置 schema，不能跨重启保留，Host 渲染 index 时也无从得知。若在 Matter V3 内直接加一个选择器并用 localStorage 记住选择，会失去 Host 设置边界：两个窗口可能不一致，首屏无法避免先闪默认色。

DSH 的颜色体系也与 OpenCode 不同。DSH 在静态色阶之上拥有 135 个语义 alias；其中很多 alias 为边框、hover、菜单、语法高亮、JSON 树和 diff 写死了 rgba 值。OpenCode 主题提供 11 个调色板种子和按 token 的 override，并期待 OpenCode 自己的推导引擎。没有桥接层就把种子搬进 DSH，会让界面的大片区域继续停留在 DSH 蓝色上。

因此需要在 Matter V3 内建立自己的外观插件和设置持久化，同时复用 DSH 官方的颜色 token 与 `ctx.theme` 覆盖层，避免形成第二套 token 体系。

## Decision

### D1 · 落点：Matter V3 自建 `@dsh/ui-appearance`

新增 `@dsh/ui-appearance`，一个包两个入口：

- Host 入口负责 `ui-appearance` 设置 namespace、`theme` 字段和首屏注入；
- Client 入口负责主题目录、OpenCode→DSH 桥接、设置行和 `ctx.theme` 覆盖层；
- 共享的 settings schema、catalog、materializer 放在 `src/`，Host 与 Client 共同引用，禁止各写一份。

不 fork `@deepseek-ai/dsh-client-ui-theme`，也不复制 `--dsw-*` 色阶。官方包继续拥有颜色 token、`ThemeRuntime` 和 `preference`；本地插件只新增“配色主题”维度，并通过官方公开的 `ctx.theme.overrideTokens(source, pairs)` 应用主题。

这是 A2 选择：外观能力留在 Matter V3，可以按自己的节奏发布 8 套主题、加自定义导入和调整 UI，不必等上游版本；代价是 Matter V3 要维护主题目录、桥接和 Host 首屏注入，并跟随 DSH 版本验证公开 API。

**前置门禁**：实现前在 Matter V3 消费的 DSH 版本上确认 `ctx.theme.overrideTokens` 和 `webserver/index-inject` 均可用。若任一不存在，停止 A2 实现，回到“上游扩展”或固定 fork 方案；不允许退化成 localStorage 或第二套 token。

### D2 · 设置模型

新增 `ui-appearance` 设置 namespace：

```ts
interface AppearanceSettings {
  /** 选中的主题 family id，默认 'dsh'。 */
  theme: string
}
```

- `theme` 默认 `'dsh'`，最长 64 个字符；旧文档缺少该字段时由 schema default 补齐。
- 官方 `ui-theme` 的 `preference`、字体和字号完全不动；本地插件不写 `ui-theme` 的字段。
- 设置走 Host-backed `ctx.configForms`，与现有 Matter V3 设置持久化一致；不新增 localStorage 主题状态。
- `dsh` 表示不应用任何覆盖层，即当前 DSH 默认配色。

### D3 · 应用主题：使用官方覆盖层

`ctx.theme.overrideTokens` 接受 `{ light, dark }` 成对值，并按当前解析出的配色方案折叠到活动主题上。这正是本地主题需要的形状：同一个 OpenCode 主题同时提供浅色与深色 token，官方运行时继续负责 `system` 跟随和 `active.colorScheme`。

应用规则：

1. `theme === 'dsh'`：dispose 本地覆盖层，不产生任何 token 差异。
2. 其他 theme：materialize 该 family 的 light/dark token 对，调用 `overrideTokens('ui-appearance', pairs)`；再次调用同一 source 会替换并重新堆叠。
3. 选择变化时只替换这一层；插件卸载时 dispose，恢复官方主题。
4. 不调用 `ctx.theme.register`，不改 `ThemeSnapshot.themes`，不改 `setTheme` 语义。

覆盖层按注册顺序堆叠；如果其他动态插件在之后注册同一 token 的覆盖，仍按既有扩展契约由后者胜出。本地层不拥有更高优先级。

### D4 · 主题目录与首批 8 套

首批只发布 8 套 OpenCode 主题，DSH 默认单列。Dune 是必选项：

| # | 主题 | id |
|---|---|---|
| 1 | DSH 默认 | `dsh` |
| 2 | OpenCode | `opencode:oc-2` |
| 3 | Dune | `opencode:dune` |
| 4 | Nord | `opencode:nord` |
| 5 | Catppuccin | `opencode:catppuccin` |
| 6 | Tokyo Night | `opencode:tokyonight` |
| 7 | Gruvbox | `opencode:gruvbox` |
| 8 | Solarized | `opencode:solarized` |
| 9 | GitHub | `opencode:github` |

首批共 9 行（DSH + 8 套 OpenCode）。后续按同一 catalog 扩到 47 套，不需要改运行时或设置模型。

主题文件以 OpenCode Desktop 2.5.1 为来源，vendor 到 `packages/client/ui-appearance/themes/opencode/` 或当前包约定的数据目录。同步脚本记录来源版本或 commit、校验 schema、生成带内容哈希的 catalog；仓库检查在 vendor 文件与 catalog 不一致时失败。主题 id 统一 `opencode:<file.id>`，显示名保留 OpenCode 名称。

OpenCode 以 MIT 许可分发这些主题定义；vendor 评审在主题派生自上游项目时记录逐主题来源，包的第三方声明注明 OpenCode 与固定来源。功能不在运行时抓取主题。

### D5 · OpenCode 到 DSH 的桥接

桥接是一个纯函数：

```ts ignore-check
materializeOpenCodeTheme(theme: OpenCodeThemeFile): ThemeTokenOverrides
```

返回值是 `Record<token, { light, dark }>`，直接交给 `overrideTokens`。它合并三层，后面的层覆盖前面的层。

#### 调色板种子到 DSH 静态色阶

第一层从 OpenCode 种子重建 DSH 静态色阶。引用 `--dsw-static-*` 的 DSH alias 随后自动跟随。

| OpenCode 种子 | DSH 静态族 | 预期用途 |
|---|---|---|
| `neutral` | `neutral-bluish-*`、`neutral-*` | 背景、层、卡片、菜单、滚动条 |
| `ink` | 中性色阶端点、文本与边框锚点 | 主文本、反色表面、边框 |
| `interactive` | `deepseek-*`、`blue-*` | 主操作、链接、焦点、选中 |
| `primary` | 强调与高亮步进 | 标题、强调、品牌强调色 |
| `accent` | `violet-*` | 完成态、图表、装饰强调 |
| `success` | `green-*` | 成功态与 diff 新增 |
| `warning` | `amber-*` | 警告态 |
| `error` | `red-*` | 错误态与 diff 删除 |
| `info` | 蓝或青方向 | 信息态 |
| `diffAdd`、`diffDelete` | diff 填充、gutter 与 marker alias | 代码 diff |

色阶使用 DSH 现有步进锚点和 `color-mix(in oklab, ...)` 表达式，不新增颜色引擎。浅色与深色色阶分别把 `neutral` 锚定在背景步、把 `ink` 锚定在前景步，从而保持现有 `bg-base`/`label-primary` 关系。`green-500-a08` 这类 alpha 变体由同一种子生成，避免字面量 alpha token 继续停留在 DSH 绿色上。绝对锚点保持绝对：演示舞台仍为黑色，彩色背景上的标签仍为白色，由第二层重新钉住，而不是继承主题化后的中性端点。

桥接不得把 OpenCode `primary` 直接映射到 `--dsw-alias-brand-primary`：DSH 的 `brand-primary` 是黑白单色品牌 token。OpenCode 的操作色是 `interactive`；该种子映射到 `brand-primary-new-color`、`link`、`state-business-*` 和主按钮 token。

#### DSH 字面量 alias 补丁

第二层覆盖不引用静态色阶的 alias。它们包括 `border-l1` 到 `border-l4`、交互 hover 与 active 填充、遮罩、菜单表面、hovercard、toast、tooltip 表面、滚动条颜色、JSON 树颜色、文件 diff 填充、图表颜色和外观选中填充。这一层还把 `--dsw-alias-bg-presentation-stage` 与 `--dsw-alias-label-on-color` 重新钉回绝对黑白约定。每个补丁都是桥接层中的具名条目，而不是开放式 token 遍历，因此漏掉 alias 会在评审中可见。

菜单材质保留现有透明度与 backdrop-filter 约定；主题改变颜色，不改变模糊或层级。侧栏玻璃 token（`--dsw-specific-sidebar-glass-*`、`tint`、`wash-*`）只换色调，保留 alpha 和组件的 backdrop-filter，不把玻璃效果改成不透明表面。macOS 侧栏的最终颜色是桌面 vibrancy、tint 与 wash 的叠加，不是单个 alias：桥接把默认蓝紫 wash 换成主题操作色/强调色，但保留 DSH 原生的浅色 40%、深色 50% tint alpha，让主题给玻璃染色而不遮住桌面；完全平整的侧栏必须放弃 vibrancy，不在本方案内。除非主题自身的 override 另有规定，toast、tooltip 和 hovercard 在两种配色下都保持深色表面。

#### OpenCode overrides

第三层映射作者显式意图：

- `text-strong`、`text-base`、`text-weak`、`text-weaker` 映射到 primary、secondary、tertiary 和 caption 标签。
- `border-weak-base`、`border-weaker-base` 映射到最弱的两级边框。
- `surface-base`、`surface-raised-base` 映射到 base 和 layer-1 背景。
- `syntax-comment`、`syntax-keyword`、`syntax-string`、`syntax-primitive`、`syntax-property`、`syntax-type`、`syntax-constant` 映射到对应 `--shiki-token-*` 变量。
- `syntax-diff-add`、`syntax-diff-delete` 映射到代码 diff alias。

`v2Overrides` 不是第二套公开 token 词汇。桥接只消费少量在 DSH 中有直接对应项的键，例如对比表面色；其余 `v2-*` 条目忽略。未知 override 名称同样忽略，不会作为任意 CSS 变量注入。

#### 默认恒等与对比度

`dsh` 不调用 materializer，也不注册覆盖层；快照测试断言选择 `dsh` 不产生任何 token 差异。

每个首批主题的浅色/深色对在进入 catalog 前都通过对比度检查：primary 与 secondary 标签在 base 和 layer-1 背景上，状态色在对应表面上，语法色在代码背景上。失败的主题会被排除或修正桥接条目；检查不按主题豁免。

### D6 · 首屏与持久化

Host 入口从 `ui-appearance` 设置读取 `theme`，在 index 渲染时 materialize 选中主题，并注入 token 声明：

- 固定 `light` 或 `dark`：为该变体写入一个 `body { ... }` 块；
- `system`：写入浅色块，再写入深色变体的 `@media (prefers-color-scheme: dark)` 块。

注入必须排在官方 `ui-theme` 的 head 样式之后，确保本地主题 token 覆盖默认色阶。body bootstrap 写入 `data-ui-appearance-theme`；Client 入口读取该属性初始化 `theme`，并立即应用同一覆盖层，首屏与运行时一致。

Host 入口必须挂进 Matter V3 的 DSH host composition；如果某个 profile 没有挂载它，首屏只能显示官方 DSH 配色，等 Client 加载后再应用主题。这是 A2 的已知限制，验收时必须检查目标 profile 的 host composition，而不是假设注入一定存在。

index 只包含选中主题的 token，而不是全部首批主题。Host 按 `(themeId, preference)` 缓存 materialize 后的 CSS。未知或已移除的主题 id 回退到 `dsh`；下一次被接受的设置写入会替换过期 id，使 index 与 Client 收敛。

主题选择按已认证浏览器保存，沿用 Matter V3/DSH 的 Host 偏好策略。不引入跨设备同步。

### D7 · 外观设置 UI

第一阶段在现有 General 外观卡片和字体行之后新增一个 `settings.general.item`：

```text
Theme
Choose a color theme; the DSH default palette stays unchanged    ● ● ●  Dune  v
```

该行读取 `ui-appearance` store，写入 `theme`，不触碰官方 `ui-theme` 的 `preference`。点击后打开 `MenuSurface` 或 Matter V3 当前可用的等价内联菜单，包含搜索框和两个分组：DSH 与 OpenCode。每个选项显示三色 swatch（背景、前景、强调色）和主题名。选择立即生效，写入设置，并替换 `ui-appearance` 覆盖层。

`system` 下的 swatch 使用当前解析出的方案；官方运行时负责实际明暗切换，本地层只提供成对的 light/dark token。选择器读取本地 `theme`，不读取 `active.colorScheme` 决定持久值。搜索无结果时显示简短空状态。视口宽度不超过 767 CSS px 时，该行把标题、描述和控件纵向堆叠，与现有字体行一致。

独立外观设置分区、hover 预览和全局缩放不属于第一阶段。hover 预览后续可以用第二个覆盖 source（如 `ui-appearance-preview`）叠加同一套 materialize 结果，离开时 dispose，点击时写入设置；不能复用正式层 source，否则预览取消会清掉已选主题。

### D8 · 交付阶段

1. **前置验证：** 在 Matter V3 当前 DSH 版本上确认 `ctx.theme.overrideTokens`、`webserver/index-inject` 和 `configForms` 的实际签名；确认 Host 入口能挂进目标 profile。
2. **Host 设置与首屏：** `ui-appearance` schema、`theme` 字段、index 注入、缓存、未知回退。
3. **Client 目录与桥接：** 首批 8 套 OpenCode 主题（含 Dune）、同步脚本、materializer、对比度与覆盖测试、`dsh` 恒等。
4. **设置行：** General 主题行、搜索、swatch、locale key、响应式、覆盖层应用与 dispose。
5. **全量目录：** 扩到 47 套、搜索打磨、设计评审。
6. **延后：** 全局缩放、显式减弱动态效果开关、独立外观分区、自定义主题导入。

## 验收标准

- 没有存储 `theme` 时，客户端渲染当前 DSH 配色，token 零差异。
- 选择 `opencode:dune` 后，两种方案下的背景、文本、边框、菜单、hover、代码高亮、JSON 树和 diff 都改变；选择在重启和第二个窗口后保留。
- 在 `system` 模式下，同一主题随系统方案在浅色与深色 token 间切换；官方 `preference` 仍是唯一明暗来源。
- Host profile 挂载入口时，index 在应用脚本运行前包含选中主题的 token，无 DSH 默认色首屏闪烁；未挂载时明确记录降级路径。
- 选择器列出 `dsh` 加首批 8 套 OpenCode 主题，支持搜索和键盘选择，并在窄宽度下正确堆叠；Dune 必须在列表中。
- 未知或已移除的主题 id 回退到 `dsh`，不抛异常。
- 每个发布主题通过对比度检查；每个 materialize 值通过颜色与注入校验；覆盖测试把每个 `--dsw-alias-*` 标记为静态色阶支撑、显式补丁或有意继承，新 alias 不能悄悄逃出主题化范围。
- 官方 `ui-theme` 的 Appearance 卡片、字体、字号和 `setTheme` 行为不变；不新增本地 token 层，不注册重复的 `ThemeRuntime`。
- `pnpm run check:docs`、`pnpm run typecheck` 和新增包的测试通过。

## Alternatives considered

**上游 `ui-theme` 实现（A1）。** 把主题维度直接加进官方包，Matter V3 只升级版本。它避免本地包和 Host 首屏接线，但发布节奏受上游约束，首批只放 8 套、Dune 优先和后续自定义导入都要排队。本提案选择 A2，保留 Matter V3 的发布控制权。

**只做 localStorage 主题选择。** 实现最快，但两个窗口可能不一致，重启后 Host 首屏无从得知，且无法复用 `ctx.configForms`。已否决。

**完整 fork `ui-theme`。** 把官方 `ThemeRuntime`、设置 schema、首屏和样式全部复制进 Matter V3。控制力最强，但会形成第二套 token 和主题权威，后续 DSH 升级要持续合并。已否决；本方案只新增覆盖层。

**用主题 CSS class 代替覆盖层。** 按 body 属性加载每套主题样式很容易编写，但会绕过 `ThemeSnapshot`，形成第二套颜色权威，并让 canvas、图表和 JavaScript 消费者拿不到主题值。已否决。

**首版直接上 47 套。** 数据上可行，但首批视觉评审、对比度门禁和失败主题处理面过大。先上 8 套（Dune 必选），稳定后再扩量。已否决首版全量。

**第一阶段就建独立外观设置分区。** 把现有外观与字体行搬进新分区能更早匹配 OpenCode 页面，但这是与配色主题无关的信息架构变更。第一阶段保留 General 分组；分区迁移可以和缩放、减弱动态效果一起发布。本阶段否决。

## Consequences

- Matter V3 获得主题能力的发布控制权；代价是新增一个 Host + Client 双入口包，并维护 OpenCode 主题数据、桥接和首屏注入。
- 官方 `ui-theme` 仍是颜色 token 与 `preference` 的所有者；本地层只是覆盖，不复制色阶，因此 DSH 升级时只需要验证 `overrideTokens` 和 index 注入契约。
- 首屏依赖 Host 入口被挂进目标 profile；未挂载的 profile 会出现“加载后换主题”的降级，必须在验收中显式检查，而不是假装不存在。
- 首批只发 8 套 OpenCode 主题，Dune 必选；其余 39 套是数据扩展，不改变运行时和设置模型。
- OpenCode 主题不是像素级复刻，DSH 的组件结构、层级和字体保持不变；设计评审按“可识别主题身份”验收，而不是按 OpenCode 截图逐像素对比。
- 默认 `dsh` 仍然零覆盖，现有用户首屏不变；新增 `theme` 字段由 schema default 补入，不需要迁移会话或持久化格式。
- 每个 literal alias 都需要在桥接表中有归属；新增 DSH alias 如果没有静态色阶或补丁，覆盖测试会要求补决定。
- 自定义主题导入不在首版，后续仍要按不可信 CSS 输入处理：严格颜色语法、固定 token 名、长度和数量限制，并禁止 `url()`、`var()` 与破坏声明的字符。
