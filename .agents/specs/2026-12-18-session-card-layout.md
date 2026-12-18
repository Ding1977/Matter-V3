# 主页会话卡内容调研与布局设计草案

状态：第二版已实现（3×3 网格 + 官方对齐 Timeline，待评审）
日期：2026-12-18
目标：`@matter/ui-workspace-hub` 主页会话卡
范围：只讨论会话卡的信息内容、排序、几何与响应式布局；不改数据源、Timeline/Forge 读取、卡片 slot 契约或页面其他区域。

## 1. 调研方法与样本

- 在隔离 DSH `0.3.0-rc.3` Web 宿主 + Chrome 中打开主页，使用真实本地会话数据，视口 `1470×757`，主面板会话列宽约 `913px`，右栏收起。
- 样本共 36 张卡：状态 `new` 5、`idle` 31；其中 15 张有 Timeline 进度、7 张有活动徽标/子智能体、4 张有工作树。样本未包含运行中、等待审批/回答、失败待查看、已归档卡片，这些状态按代码与样式单独核对。
- 实测卡片高度只有三档：`75px`（5 张空白卡，2 行内容）、`95px`（19 张，3 行内容）、`117px`（17 张，4 行内容）。

## 2. 现有会话卡内容清单

卡根是 `workspaceHub.session.card` list slot 的 `base` 入口，指标行是子槽 `workspaceHub.session.card.metrics` 的 `official-stats` 入口；卡根同时是右键菜单触发器和 800ms 悬停卡锚点。

| 区域 | 内容 | 数据来源 | 显示条件 | 交互/备注 |
|---|---|---|---|---|
| 标题行左 | 状态点 + 状态文字 | `session.status` → `stateKey` | 始终 | `运行中/等待审批/计划待审/等待回答/等待处理/失败待查看/已完成未读/新会话/空闲`，空心点是装饰；文字最小宽度约 48px |
| 标题行中 | 会话标题 | `session.displayTitle`（空时回退 ID） | 始终 | 标题按钮，打开会话；归档时禁用；单行省略 + `title`；空白会话显示“新会话” |
| 标题行标签 | 已置顶、已归档标签 | `pinned`、`archived` | 条件 | 小标签，放在标题之后 |
| 标题行右 | 相对时间 | `updatedAt` | 始终 | `<time>`，`title` 显示绝对时间 |
| 标题行右 | 工作树图标、最高优先级变更请求 glyph | `worktree.worktree`、`worktree.changeRequests[0]` | 有工作树或 CR | `role=img` + 可读标签，显示分支存在与 CR 生命周期/检查结果 |
| 标题行操作 | 原生菜单 `...`、Pin/Unpin、Archive/Unarchive、展开/收起右栏 | `renderFactorySlot("contextMenu.button")`、`useSessionAccess`、rail | 菜单和展开常驻；Pin/Archive 仅悬停/聚焦出现，粗指针始终显示 | 权限过滤；归档标题和展开禁用；点击阻止冒泡 |
| 元信息行 | 项目图标 + 项目名 | `projectName`（工作区名或“未分组”） | 始终 | 单行省略 |
| 元信息行 | 最近使用模型 | `model.lastUsed.model` | 有 `lastUsed` | 显示 provider/model 中的 model；`≤800` 容器宽度隐藏 |
| 指标行 | 轮次/步数 | `sessionStats` | `steps > 0` | gauge 图标 + `16 轮 1058 步` |
| 指标行 | 总 token + 缓存命中率 | `tokenUsage` | 总 token > 0 | database 图标 + `594M tok · 缓存命中 98%` |
| 指标行 | 缓存读取/写入 | `tokenUsage.cacheObserved` | 存在缓存观测且总 token > 0 | 第三条 pill，即使写入为 0 也显示，如 `缓存读取 583M tok · 缓存写入 0 tok` |
| 指标行扩展 | 其他指标条目 | `workspaceHub.session.card.metrics` slot | 有贡献者时 | 真实 list slot，可增删卡片指标 |
| 工作信号行 | Timeline 进度条 + 百分比 + 当前任务 | `timeline.parts/progress/activeTask` | 有 Timeline 摘要 | 分段条 `done/active/pending/blocked`，104×6px；百分比；当前任务单行省略 |
| 工作信号行 | 阻塞提示 | `timeline.blockedTask` + `hasBlockedTasks` | 有阻塞任务 | `阻塞：任务名`，`title` 为备注 |
| 工作信号行 | 无 Timeline 时的活动回退 | `session.activities` 第一个 active | 无 Timeline 且有活动项 | 一行“活动标签 · 首项标题”，单行省略 |
| 工作信号行 | 活动徽标 | `jobs`、`agentTeam`、`subagent` | 有活动 | 如 `子智能体 2`；`≤800` 容器宽度隐藏 |
| 工作信号行 | 工作树分支 + 需处理 + 警告 | `worktree`、`hasAttentionChangeRequest`、`worktreeCheck` | 有工作树或检查错误 | 分支图标 + 分支名 + “需处理”标签/缺失/恢复/创建失败等文字 |
| 悬停卡 | 完整标题、缩略工作目录、相对时间、工作树分支与分叉基线、前 3 条 CR 及状态/检查、“+N 条”、状态行、归档状态 | session + worktree + homePath | 指针悬停 800ms（触屏不显示） | 绝对定位、`pointer-events: none`，内容与卡片多处重复 |
| 整卡状态 | 选中、归档、空白、悬停、聚焦 | rail 选择、archived、blank、context menu trigger | 对应状态 | 选中品牌色描边；归档虚线边 + 弱化；空白卡无菜单/快捷按钮；聚焦环 |

## 3. 现状问题

1. **层级几乎平权。** 标题 13px strong，其余项目名、模型、统计、进度、活动、分支几乎都是 11–12px 的弱化灰字；轮次/步数、token、缓存读写、进度条、当前任务互相争夺注意力，没有明确“第一眼 / 第二眼 / 细节”的层次。
2. **纵向行太多，宽屏空间浪费。** 913px 宽的卡片仍按 4 行左对齐堆叠；标题、项目、统计、进度各占一行，右侧除时间和操作外大量留白。36 张卡高度 75/95/117 三档，列表总高接近 3700px（不含 gap）；757px 高视口只能看到约 4 张半卡片。
3. **信息顺序倒置。** 最需要立刻看到的“当前任务进度 / 阻塞”被放在最后一行，而低频的 token 明细与缓存读写排在进度之上；无 Timeline 的卡片又把活动/分支放在第四行，扫描路径随卡片类型变化。
4. **重复与噪声。** 工作树在标题行有分支图标、在工作信号行又有分支名；变更请求在标题行有 glyph、行内又有“需处理”；悬停卡再次重复标题、时间、状态、工作树与 CR。`缓存写入 0 tok` 对每张卡都占一段宽度，完整值在右栏已有。
5. **悬停动作造成布局跳动。** 快捷 Pin/Archive 用 `display: none` 在悬停/聚焦时才插入操作组，会挤压标题或触发换行；触屏上又常驻显示，桌面与移动端几何不一致。卡片本身没有明确的悬停表面反馈，只有悬停卡出现。
6. **窄屏隐藏了工作信号。** `≤800` 容器宽度直接隐藏模型和活动徽标，且标题、时间、操作仍在同一行竞争；在 390/404px 实际宽度下，标题被压得过短，工作状态的可见性反而不如宽屏。
7. **状态语义不够突出。** 空闲会话和等待处理/运行中/失败使用同一套点 + 灰字布局，视觉差异主要靠点的颜色和文字长度；样本文本中大量“空闲”占据标题最左侧的固定宽度。

## 4. 设计目标与约束

- **3 秒扫描目标：** 先看到状态与标题，再看当前工作（进度/当前任务/阻塞/活动/工作树），最后才是统计与次要元信息；等待、失败、阻塞、需处理必须一眼可见。
- **一致节奏：** 普通卡最多 3 个信息带，宽屏稳定为 2–3 行，不因有无模型/活动/分支把低频信息插到进度之前。
- **宽屏利用、窄屏不丢主信息：** 宽屏用满水平空间；390px 下无横向滚动、主操作可达、标题可读，允许次要信息换行而不是隐藏核心状态。
- **不改变数据与契约：** 保留 `workspaceHub.session.card` 与 `workspaceHub.session.card.metrics` slot；不新增数据投影、不改变过滤/排序/选择行为；悬停卡继续作为细节溢出层。
- **DSH 视觉基线：** 只使用现有颜色、字体、圆角、焦点环、图标 sprite 与 token；触屏/键盘不依赖 hover 才能获取关键信息。

## 5. 方案比较

| 方案 | 做法 | 优点 | 代价 | 结论 |
|---|---|---|---|---|
| A. 三段式卡（推荐） | 标题带 + 可选工作信号带 + 元信息/指标带；去重、压缩缓存明细；宽屏 2–3 行 | 信息层级清晰、卡片高度降低约 20%、保留进度与工作树，兼容现有 slot | 仍需改多数卡片 CSS 与部分 JSX 顺序 | **推荐** |
| B. 紧凑列表行 | 最多两行，统计全部移入悬停卡/右栏，只突出标题、状态、进度 | 密度最高、最接近侧栏列表 | 丢失卡片扫描的统计/工作树上下文，与指标 slot 契约冲突，需要重设计 hover | 备选，仅适合高密度模式 |
| C. 宽屏双列卡 | 左侧标题/进度，右侧统计/分支，两列自适应 | 最充分利用 913px 宽屏 | 404px（右栏 push）时列折叠复杂，卡片高度仍随右侧内容变化，维护成本高 | 不推荐作为默认 |

## 6. 推荐布局：三段式会话卡

### 6.1 宽屏（容器宽度 > 640px）

示意（虚线表示可选段；分隔符仅为示意，实现用间距与对齐，不加竖线）：

```text
┌────────────────────────────────────────────────────────────────────────────────┐
│ ● 空闲  调研 dsh 的右侧栏布局是否可…  [已置顶] [已归档]    3 小时前  ⋯  ☆  ⇧  ▾ │ ① 标题带
│ ▓▓▓▓▓▓▓▓░░░░ 100%  调研dsh的右侧栏布局…      子智能体 2   ⑂ dsh-724… 需处理 │ ② 工作信号带
│ 📁 Matter-V3 · deepseek/deepseek-v4.1-flash   ↻ 16 轮 1058 步 · 594M tok · 命中 98% │ ③ 元信息/指标带
└────────────────────────────────────────────────────────────────────────────────┘
```

- **① 标题带（始终显示，固定第一行）**
  - 左侧顺序：状态点 + 状态文字 → 标题 → 置顶/归档标签。
  - 状态文字保持可见；空闲使用弱化色，运行/等待/失败/未读使用各自语义文字与颜色，不只靠圆点区分。
  - 标题 13px strong 主文字，最多 2 行截断（宽屏通常 1 行），完整标题仍在 `title` 属性、悬停卡与打开后的会话中可见；空白新会话标题正常显示“新会话”。
  - 右侧顺序：时间 → 常驻操作（`...` 菜单、展开/收起）→ Pin/Archive 快捷槽。快捷槽用预留宽度 + `visibility`/`opacity` 切换（不是 `display:none`），避免悬停时标题重排；粗指针设备常驻可见；权限不允许时仍保留或按槽位规则收缩但不影响其他控件位置。
  - 标题行不再放工作树分支图标与 CR glyph；工作树/CR 统一降到工作信号带。
- **② 工作信号带（有内容才显示，第二行）**
  - 优先放“现在/工作状态”：Timeline 进度条（104–120px 固定宽）+ 等宽百分比 + 当前任务标题（`flex: 1` 单行省略）；有阻塞时显式阻塞文字；无 Timeline 但有活动时显示活动回退文字。
  - 其后统一放徽标：活动徽标（如“子智能体 2”）、Forge 工作树 chip（分支图标 + 分支名 + CR glyph + 状态提示 + “需处理” + 检查警告）。
  - 工作树只在这一处出现，去掉与标题行图标的重复；悬停卡继续提供更详细的分叉基线与 CR 列表。
  - 内容不够时允许 wrap，不隐藏进度/阻塞/分支这些主工作信号；低优先级徽标在窄屏可换行或缩为紧凑计数。
- **③ 元信息/指标带（始终显示，第三行；无指标时第二行）**
  - 顺序：项目图标 + 项目名 → 模型（较弱）→ 指标 slot。
  - 卡片默认指标收敛为 2 组：`N 轮 M 步`、`总量 tok · 缓存命中 X%`；`缓存读取/写入`明细不再放卡片，完整值保留在右栏“运行统计”和（可选）悬停卡中。若决定保留，可在宽屏作为第三个低优先级 pill 并仅在非零或空间足够时显示，不显示 `写入 0 tok` 这类零值噪声。
  - `SessionCardMetrics` 仍由 `workspaceHub.session.card.metrics` slot 输出；其他贡献者条目在 footer 内自然换行，不撑破卡片。
  - `≤800` 可继续隐藏模型以节省宽度，但项目和指标摘要保留；`≤640` 允许项目行与指标换行成两行 footer。

### 6.2 紧凑/窄屏（容器宽度 ≤ 640px，含 390px）

```text
┌──────────────────────────────────────────────┐
│ ● 等待审批  很长的会话标题会在这里           │
│             自然换行到第二行…   3 小时前 ⋯ ▾ │
│ ▓▓▓▓▓░░░ 68%  当前任务标题…                  │
│ 阻塞：某任务    子智能体 2                    │
│ ⑂ dsh-branch… 需处理                          │
│ 📁 Matter-V3 · 16 轮 1058 步                 │
│ 594M tok · 命中 98%                          │
└──────────────────────────────────────────────┘
```

- 标题允许 2 行自然换行（`line-clamp: 2`），时间与操作尽量保持右上；当操作与时间无法同排时操作组换到下一行，不挤出横向滚动。
- 工作信号带允许 2–3 行换行；进度条宽可缩到约 80–96px，百分比仍等宽；阻塞/活动/工作树不被隐藏。
- footer 内项目与指标按可用宽度 wrap；模型在窄屏隐藏（右栏可查看）。
- 触屏（`pointer: coarse`）下主要操作与快捷按钮命中区不低于 36px；hover 不承担唯一信息通路。
- 390px 验收要求：无横向滚动、无裁切重要状态、标题/进度/主操作可见。

### 6.3 状态与变体

| 变体 | 规则 |
|---|---|
| 空白新会话 | 标题带（状态“新会话” + 标题）+ footer（仅项目）；无指标/工作信号/菜单/归档；高度最小 |
| 普通空闲会话 | 标题带 + footer 两行；无工作信号带时不显示空行 |
| 有 Timeline/活动/工作树 | 标题带 + 工作信号带 + footer 三行，最多 3 行 |
| 选中 | 品牌色描边保持；可在卡片表面加极轻的选中/悬停背景差异，不改变结构 |
| 归档 | 虚线边、弱化但仍可读；归档标签保留；标题与展开禁用；悬停/聚焦可 Unarchive |
| 悬停/聚焦 | 卡片表面有可感知的悬停态；快捷动作出现不改布局；悬停卡仍只展示溢出细节，不替代卡片主信息 |

## 7. 实施落点与验证计划（待确认后执行）

- 落点：`HomePage.tsx` 的 `SessionCard` / `SessionCardMetrics` 结构与 `HomePage.module.css` 的卡片规则；必要时补充 `locales.ts` 文案；不改 `model.ts` 数据模型与 `runtime.ts`。
- 预期效果：普通会话卡从当前 95px 降到约 72–76px，有工作信号的卡从 117px 降到约 94–100px，按 36 张样本总高度约减少 700px，视口内可见卡片约从 4.5 张提升到 5.5–6 张；所有卡片最多 3 个信息带。
- 验证：交互/SSR 测试覆盖空白、普通、进度、阻塞、活动、工作树、归档、选中、权限缺失与 slot fallback；真实 DSH 页面在 390/404/640/800/913/1470、浅色/深色、hover/focus/touch 下检查；门禁跑 client、CSS、i18n、locale、文档与 `git diff --check`。

## 8. 待确认决策（第一版按推荐项实现）

1. 第一版已采用方案 A（三段式卡）。
2. 第一版已将 `缓存读取/写入` 明细移出卡片（保留在右栏运行统计），卡片只显示轮/步与总量+命中率。
3. 第一版已让快捷 Pin/Archive 使用预留槽位、悬停/聚焦显现不跳动，粗指针常驻；窄屏允许换行。

## 9. 第一版实现记录（2026-12-18）

- 改 `HomePage.tsx` / `HomePage.module.css`：`SessionCard` 拆为 `.cardHead`、可选 `.sessionSignals`、`.cardFooter`；移除标题行工作树分支图标与 CR glyph，工作树/CR 合并为工作信号带里的 `.forgeBadge`（分支名 + CR glyph + “需处理”/检查警告）；`SessionCardMetrics` 删除缓存读取/写入 pill；项目、模型、指标 slot 合并到 footer；标题解除单行省略、改为最多 2 行；非空闲状态文字用主文字颜色和 500 字重；快捷 Pin/Archive 保留 `visibility` 槽位不改变标题行宽度，粗指针 36px 命中区；`≤800` 不再隐藏活动徽标；`≤640` 调整 title basis 与信号/footer 间距。
- 保持现有 `workspaceHub.session.card` / `workspaceHub.session.card.metrics` slot、悬停卡、筛选、排序、归档、菜单与数据读取不变；不改 `model.ts` / `runtime.ts`。
- 测试更新：`render.spec.tsx` 断言卡片不再含“缓存读取”；`native-actions.interactive.spec.tsx` 改断言合并后的 Forge 信号且无旧 trailingIcons；全部测试 51 项通过。
- 真实隔离 DSH Web + Chrome 验证（2026-12-18）：
  - 1470 视口收起右栏：36 张卡高度 `72/74/97/93`（原 `75/95/117`），空白卡 72、普通卡 72–74、带工作信号卡 93–97；浅色与系统深色均正常，无卡片纵向四行。
  - 展开右栏（卡片列宽 573px）：卡片仍保持 2–3 行，footer 单行可容纳项目/模型/指标；标题与操作无溢出。
  - 390×844：`scrollWidth === innerWidth`（390），卡片宽 353px，标题最多 2 行，工作信号与 footer 自然换行，进度/当前任务/活动/分支均保留；快捷槽位宽度 88px 在focus 前后不变（`hidden → visible` 无标题宽度变化）。
- 待评审：真实样本只有 `new`/`idle` 状态，运行中/等待/失败/已完成未读的视觉未用真实数据复核；触屏仅用 CSS 粗指针规则核对，未真机测试；包版本暂未 bump（仍 0.4.0），确认后再定。

## 10. 第二版实现记录（2026-12-18，3×3 网格 + Timeline 对齐）

- 卡片改为 `.cardGrid` 三列（状态 / 内容 / 操作）× 三行（标题 / 模型 / 内容时间线），DOM 顺序对应 1–9：
  1. 会话状态：仅 StateDot 原生状态图标（`role=img` + 可读标签/tooltip），移除可见状态文字。
  2. Timeline 开始/暂停/完成图标：官方 `play-outline` / `pause-outline` / `check-outline` 图标，按树状态设置 `data-action`（active=pause/warn，done=done/success，其余=resume/success），对齐官方 `TaskActions` 整树播放控制语义。
  3. Git 状态图标：原生 Forge 行尾图标几何（13px `branch-outline` + 14px `ChangeRequestGlyph`），open/draft/unknown 用弱化色、merged/closed 用状态色，保留 checks 填充；分支名称收进 tooltip/悬停卡。
  4. 标题 + 置顶/归档标签 + 项目名称（项目标签紧随标题，不再单占一行）。
  5. 模型 + `workspaceHub.session.card.metrics` slot（轮/步与总量+命中率）。
  6. Timeline：分段进度条 + 百分比 + 当前任务（无 active 时回退树标题）+ 阻塞提示 + 活动徽标 + 最近报告行（进展摘要与时间）；无 Timeline 时保留活动回退。
  7. 快捷 Pin/Archive ghost 槽（位于原生 `...` 左侧，固定预留宽度、悬停/聚焦显现不跳动，粗指针 36px 命中区）+ 原生 `contextMenu.button`。
  8. 时间：采用官方侧栏紧凑相对时间格式（`刚刚`/`3分钟`/`3小时`/`3天`/`3个月`/`3年`，英文 `now`/`3min`/`3h`…），样式弱化到 11px tertiary；悬停卡使用 `time.ago` 模板（`3小时前`/`3h ago`）。
  9. 跳转展开时间线侧栏：点击选中会话并直接打开右栏 `timeline` 标签（无 `timelineView` 时退回 `overview`）；已选中且时间线标签打开时再点收起。
- `TimelinePanel` 按官方 `dsh-timeline` 几何重做：头部间距、20px 间距 tabs、44px 树导航（选择器 + 前后按钮 + 序号）、状态着色的进度概览（30px 播放图标、8px 分段条、大号百分比、完成/已用时间）、带树形连线的任务行（状态胶囊 Tag、优先级胶囊、备注、40px 小进度条、done check 叶片）、任务详情（图标返回、状态 Tag、进度/权重/完成单位指标卡、正文、折叠历史、讨论/回复）、报告卡片（level 颜色/左侧 3px 边条、圆角卡片、level 点/级别/区间/摘要/来源/工具调用）、报告详情（title/period/meta、进展/待确认/可执行事项带左侧色条、折叠下级报告、讨论）以及全部讨论。新增时间线文案键（上一棵/下一棵树、时长权重、已完成单位）。
- 修复 `model.ts` 的 `measureTimeline`：为叶片任务也写入度量结果，避免任务树所有叶片回退显示根进度；Timeline 概览完成数改为 leaf 任务口径（与官方 `leaves` 一致）。
- 测试更新：卡片 ARIA 展开标签改“展开时间线侧栏”、英文 now 文案、网格单元格与暂停图标断言、Forge 图标移入状态列断言；Timeline 完成数改 `1/2`、任务详情去掉“详情”标题断言并改用返回图标 aria-label。全部测试 51 项通过。
- 真实隔离 DSH Web + Chrome（深色/浅色、1470/390）：3×3 网格在 1470 与右栏展开（573px）正常；390 无横向滚动；卡片贴图/指标/时间线/最近报告与状态列三组图标无重叠；点击展开按钮直接选中 `时间线` 标签，Timeline 头部/树导航/概览/任务树/任务详情/报告列表渲染正常；第一张样例的 level 列表与状态色、任务行各自进度正确显示。
- 版本：`@matter/ui-workspace-hub` bump 到 `0.5.0`。仍限制：任务树暂停/继续按钮仅只读显示；报告 tab 仍为按 level 着色的倒序卡片列表而非官方 Schedule 多列缩放时间轴；未实现 Timeline 设置读取或交互写入。

## 11. 项目栏幽灵菜单、幽灵滚动条与桌面避让（2026-12-18）

- 项目栏工作区行：会话数字移出筛选按钮，放入行尾 `.projectTrailing` 槽；数字默认可见，数字槽悬停或键盘焦点进入时数字淡出让位给幽灵 `...` 菜单按钮（`opacity` 过渡，不改变行宽）；粗指针（`hover: none`）下数字与菜单同时可点，菜单按钮常显。全部项目行只有数字，不渲染菜单。行激活背景改为 `.projectRow[data-active]`，避免按钮与数字拆分后背景只覆盖按钮。
- 幽灵滚动条：`@matter/ui-right-rail` 导出 `useGhostScrollbar`，在滚动时写入 `data-scrolling` 并约 900ms 后清除；主页主区（`RightRailLayout` `.main`）、共享右栏 `.body`、主页横向项目条 `.projectList`、只读 Timeline `.timeline` 均套用。样式沿用 ui-theme 的双路径：WebKit 走 `::-webkit-scrollbar`（5px 宽、透明轨道、透明圆角 thumb，`--dsh-scrollbar-thumb-border`/`track-margin`/`thumb`/`thumb-hover` token），静止时 thumb 透明，滚动中或 `:focus-within` 显示，悬停 thumb 使用 hover token；Firefox 由 `@supports not selector(::-webkit-scrollbar)` 走 `scrollbar-width: thin` + 透明 `scrollbar-color`，滚动/聚焦时显现。
- macOS 桌面避让：`html[data-platform='darwin']` 下项目栏按 `min(var(--dsh-frame-top-clearance, 0px), var(--dsh-frame-leading-clearance, 0px))` 计算顶部避让（对应 Forge `ReviewPage.module.css` 的侧栏叠层/红绿灯契约）；`.page` 的 `--hub-page-top` 已占 24px（窄屏 16px），项目栏用 `padding-top: max(0px, clearance - --hub-page-top)` 补齐差值，sticky `top` 同步为 clearance；应用侧栏展开或 Web 端变量缺失时 clearance 为 0，不产生额外偏移。
- 测试：`right-rail.spec.tsx` 覆盖主区/右栏 `data-scrolling` 计时与重置，`timeline.interactive.spec.tsx` 覆盖 Timeline 滚动计时，`native-actions.interactive.spec.tsx` 断言工作区行数字/菜单同处 trailing 槽且全部项目行无菜单。`pnpm exec vitest run packages/client/ui-workspace-hub/tests packages/client/ui-right-rail/tests` 53 项通过；`typecheck:llm` 范围外仅跑本包 `typecheck` 与 `build`、client/CSS/i18n/locale/docs 门禁及 `git diff --check`。
