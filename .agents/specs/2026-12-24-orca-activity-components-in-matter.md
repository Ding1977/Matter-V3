# Orca 活动组件移植到 Matter 活动 UI（含长文本收起） · 规格说明（Spec）

> 状态：待评审，2026-12-24。本文定义把 Orca 工单/事项详情里的活动流组件移植到 Matter 活动 UI 时「做成什么、不做什么、怎样算完成」。
> 包内目录、导出与构建细节在落地后进 `packages/client/ui-matter/README.md`；契约类型与事件字段进 `docs/subsystems/pm.md`；与 Orca 投影的边界进 `docs/subsystems/orca-interop.md`；实时失效语义进 `docs/subsystems/realtime.md`；操作与验收步骤进 `docs/cookbook/orca-matter-v3.md`；决策理由进 Agent Note。本文不重复这些层的细节。

## 1. 一句话

把 Orca 工单/事项详情里的活动流（rail 竖线 + 头像卡片 + 事件/评论/Worker/等待/问答，含长文本 3 行收起）按 Matter 的「纯 props + CSS Modules + `--dsw-*` token」重写并接进 `IssueActivityBlock` 与 `activity-registry`，替换当前 Linear 风格的事件行；本期只做视觉与结构移植，评论、Worker、问答与评论输入所需的数据契约按分期补齐。

## 2. 目标

- **外观与信息结构对齐 Orca**：rail 竖线从卡片头像列背后穿过；每行活动是 20px 头像 + 名字（或事件整句）+ 时间的卡片；事件句以 actor 开头；系统事件只在 rail 上留一行 muted 单行；`quiet` 变体用于已回答的事件与 Worker 结束卡；窄容器把时间换到名字/整句下面，而不是截断名字。
- **长文本收起**：正文超过 3 行时截断并给出「展开 / 收起」；隐藏不足 3 行不折叠、不显示按钮；折叠态 Tab 聚焦到被折起的链接时自动展开（逐条见 §5.7）。
- **Matter 现有行为不回退**：issue / project / document 三个 scope、`PAGE_SIZE = 8`、loading / unavailable / error / ready 四态、`beforeSeq` 分页「显示更早活动」、`subscribeChanges` 重读、60 秒相对时间刷新、未注册 kind 回落「暂不支持显示此活动类型」、现有 `data-activity-*` 锚点全部保留。
- **可扩展**：视图模型把 DTO 与展示组件隔开；kind 注册表保留插件式注册，未来的 `comment`、`ask`、`worker-start`、`worker-finish`、`wait` 与 Orca 侧投影（`source: "orca"`）只需补映射与注册，不改容器与卡片外壳。
- **可移植**：不引入 Tailwind，不 `import` Orca 源码，不依赖 Orca 运行时（Zustand、RPC、store、native-chat、store keys、shadcn 包装）；颜色、圆角、焦点环全部来自现有 `--dsw-*` token。

## 3. 范围

### 3.1 本次必须做

- 在 `packages/client/ui-matter/src/client/detail/activity/` 新增一组活动展示组件：卡片外壳、事件卡、评论卡（结构 + 收起）、ask 卡（结构 + 已回答折叠）、Worker 起/止、wait 卡、长文本收起、正文 Markdown 渲染，以及纯函数折叠判定。
- 新增 `detail/activity/activity-view-model.ts`：把 `IssueActivityItemDto`（`kind` / `eventType` / `payloadJson`）映射为 `ActivityViewEntry`，事件类走现有 `activity-events.ts` 的描述表与 actor/时间格式函数，不重写事件描述表。
- 替换默认 `event` 渲染器：`activity-registry.tsx` 内置注册从旧 `EventActivityRow` 换成 Orca 风格事件卡；同时注册 `comment`、`ask`、`worker-start`、`worker-finish`、`wait` 六个 kind 的渲染器（本期这些 kind 的数据尚未入活动，组件用 fixture / 单元测试验收）；未注册 kind 仍回落「暂不支持显示此活动类型」。
- 长文本收起组件 `ActivityClampedText` 按 §5.7 全量行为落地，并先接在评论卡正文上（评论数据 P2 才入活动，P1 用 fixture 与单元测试验收组件本身）。
- `IssueActivityBlock` 容器保持三 scope 读取、四态、分页、订阅重读、60 秒 `now`、文档摘要与全部 `data-*` 锚点；列表语义仍是 `<ol aria-label=…>` + `<li>`，每个 item 恰好一个 `data-activity-item={item.id}` 元素。
- 视觉契约：按 §5.6 的 token 映射表实现 rail、卡片、头像、胶囊、收起按钮与 `@container` 窄卡规则；不新增色值、不定义新的 `--dsw-*` 变量、不写 Tailwind utility；像素级对齐 Orca 4.2.214 的活动卡片（并排核对，见 §10）。
- locale：在 `packages/client/ui-matter/src/client/locale.ts` 的 zh/en 两处字典新增 `activityShowMore`（「展开」/「Show more」）、`activityShowLess`（「收起」/「Show less」）；本期组件用到的其他新文案（如 Needs you、Waiting、展开回答等）同样成对新增，不在 JSX 里硬编码中文或英文。
- 测试：扩展 `tests/activity-view.spec.tsx`，新增卡片、kind 注册、收起组件与交互测试；把 `tests/dom-env.ts` 的 no-op `ResizeObserver` 桩升级为测试可触发回调的桩。
- 门禁与生效：包类型检查、相关 vitest、`pnpm --filter @matter/ui-matter build`、`pnpm run check:docs`、`pnpm run doc-sync`、`pnpm run test:gates` 全部通过；构建 `lib/client.js` 后重启 DSH 桌面做三 scope 目视验收。

### 3.2 本次明确不做

- 不改数据库 schema 与迁移，不改 `activity` / `comment` 表结构；不改 `IssueActivityItemDto` 字段名或必填性（如要加可选字段，另立单据并同步 `docs/subsystems/` 与 type-equiv 围栏）。
- 不把评论接进活动流（P2）、不接 Worker / ask / wait 真实数据（P3）、不做底部评论框 / 乐观 pending 行 / 附件 / 提及 / 语音 / 快捷回答 / 失败重试（P4）；这些只做分期说明与组件结构预留。
- 不引入 Tailwind，不引入新的 Markdown、UI、状态管理或请求依赖；不复制 Orca 源文件，不引入 `@/` 别名或 Orca 仓库相对路径；不依赖 `@deepseek-ai/dsh-client-ui-primitives` 之外的宿主动态模块。
- 不做 Orca 详情页外框（`BotItemPane` 的返回 / 上下项 / 键盘漫游）、`BotItemHeader`、窗口化 hook `useBotItemActivityWindow`：Matter 的分页由 `PAGE_SIZE = 8` + `beforeSeq` 承担，外框是 Matter 详情页自己的事。
- 不改 BlockNote 描述编辑器，不给工单 / 项目 / 文档描述加 3 行收起（列为待确认项，默认不做）。
- 不保留旧 Linear 紧凑事件行作为可切换样式：直接替换，视觉回退靠 git 回滚。
- 不改 `packages/llm/llm-agent-*`；本期只新增本 spec 文件，不改任何代码、样式、locale、`package.json`、`docs/**` 或包 README。

## 4. 架构形态

```text
packages/client/ui-matter/src/client/detail/
  IssueActivityBlock.tsx            （保留）容器：三 scope 读取 · 四态 · beforeSeq 分页 · subscribeChanges · 60s now · 文档摘要
    │  items: IssueActivityItemDto[]（matter:activity:<seq>，当前 kind = event）
    ▼
  activity-view-model.ts            （新增）纯派生：DTO + payloadJson → ActivityViewEntry
    │  { kind, actor, heading?, body?, changes?, at, tone?, quiet?, tag?, clamp? }
    ▼
  activity-registry.tsx             （改）按 entry.kind 分派；registerActivityKind 保持插件式
    ├─ event         → ActivityEventCard        actor 开头的整句 + 状态/优先级/字段 diff + detail（替换旧 EventActivityRow）
    ├─ comment       → ActivityCommentCard      Markdown 正文 + ActivityClampedText 收起 + 引用/附件槽位（P2 才有数据）
    ├─ ask           → ActivityAskCard          Needs you 标签 + 问题组 + 已回答折叠（P3 才有数据）
    ├─ worker-start  → ActivityWorkerRow        rail 单行 worker 起（P3 才有数据）
    ├─ worker-finish → ActivityWorkerCard       quiet 卡 worker 止（P3 才有数据）
    ├─ wait          → ActivityWaitCard         谁在等 + 等什么 + shimmer 占位结构（P3 才有数据）
    └─ 未注册        → 「暂不支持显示此活动类型」（保留）
  组件层：纯 props（entry / t / now / 可选动作回调）· 无 store / RPC · CSS Modules · 现有 --dsw-* token
    └─ ActivityClampedText（新增）  3 行收起 · ResizeObserver 重测 · focus-visible 自动展开
          │
          ▼
  数据侧（分期，不在 P1 落地）
    P1: activity 表（已有）→ kind = event
    P2: comment 表 + 写侧补 activity/outbox（同事务）→ kind = comment（+ ask 配对）
    P3: worker/ask/wait 投影（Orca 投影 source:"orca" 或 Matter 侧事件投影，timeline_entry 启用）→ 其余 kind
    P4: 评论输入框 / 乐观 pending / 附件 / 快捷回答（通过注入动作接回组件，不改本图展示层）
```

- **展示层与数据层分离**：卡片只吃 `ActivityViewEntry`；`payloadJson` 的解析、容错与 kind 映射全部集中在视图模型，组件不直接读 DTO 原文、不解析 JSON、不调用 RPC 或 store。
- **容器唯一读取点**：`IssueActivityBlock` 仍是对 `MatterIssueSource` 的唯一读取处；不新增第二条读取路径，不改 `MatterIssueSource` 契约。
- **注册表不变形**：`registerActivityKind(kind, renderer)` 与 `activityKindRendererOf(kind)` 的语义不变，插件可以替换任一 kind；核心注册表只做默认装配。
- **数据缺口如实标注**：P1 交付的 `comment` / `ask` / `worker-*` / `wait` 是已注册、可渲染、有测试的展示组件，不是假数据功能；真实条目由 P2 / P3 的数据单据喂入，届时不改容器与卡片外壳。

## 5. 契约设计

### 5.1 Orca 侧来源清单（4.2.214 开发树）

真正对应「工单 / 事项详情里的活动流」的是 Orca 的 `src/renderer/src/components/bots/items/` 与 `src/shared/` 下的派生层；**不是** `src/renderer/src/components/activity/`（那是 Activity 收件箱 / 线程列表，81 个文件、约 1.0 MB，与 Matter 活动块无关，不参考）。

| 文件（相对 Orca 仓库） | 行数 | 职责 | 移植取舍 |
|---|---:|---|---|
| `src/renderer/src/components/bots/items/BotItemActivityList.tsx` | 340 | 活动流容器：rail 竖线、卡片列表、窗口化（`useBotItemActivityWindow`）、按 `entry.kind` 分派（Worker 起止行、事件卡、评论卡、wait 卡）；`latestBotCommentKey` 取最后一条 bot 评论；`wait` 卡放最后 | 取 rail、排序/分派语义与「最新 bot 评论不折」规则；窗口化不取，分页沿用 Matter 的 `beforeSeq` |
| `.../BotItemActivityCard.tsx` | 201 | 一行活动的统一卡片外壳：20px 头像 + 名字/整句 + 时间 + `quiet` 变体 + `grows` 展开动画；`BotItemActorAvatar`、own-face context；`AVATAR = 'size-5 rounded text-2xs'`，外框 `my-1.5 rounded-[12px] bg-sidebar`，内层 `rounded-[12px] px-4 py-3.5` | 取几何、层级、`quiet`/`grows` 与窄卡时间换行（`@max-[320px]/item-activity`）；头像图像生成不取，用 Matter `PersonAvatar` / 本地小标 |
| `.../BotItemEventCard.tsx` | 372 | 事件卡：句子以 actor 开头（各 locale 围绕它组句）、状态/编辑/链接/重指派/贪睡 diff；Orca 自己的系统事件不画成卡片，只在 rail 留一行 muted 单行（`OrcaEventRow`，`const orca = !showsBotItemSenderHeader(event.actor)`） | 取卡片结构与「系统事件单行」分支；diff 内容改用 Matter 的 `ActivityChangeView` 与现有胶囊 |
| `.../BotItemCommentCard.tsx` | 363 | 评论卡：Markdown 正文 + 图片 / 文件 + 回复引用 + ask 折叠 + Needs you 标签 + 失败/重试/拒收提示；普通旧评论用 `BotItemClampedText`（`max-h-[57px]`，`variant="underlined"`），最新 bot 评论、带问题或等待回答的评论整条显示 | 取结构、收起接入点、Needs you 槽位；图片/文件/重试/拒收留给 P4 |
| `.../BotItemClampedText.tsx` | 122 | 长文本收起：3 行截断、隐藏不足 3 行不折、ResizeObserver 重测、`underlined` 变体箭头、`:focus-visible` 自动展开 | 全文行为移植为 `ActivityClampedText`（§5.7） |
| `.../BotItemMarkdown.tsx` | 31 | 正文 / 评论 Markdown：`text-[13px] leading-[19px]`，标题、代码块收紧间距；标题与正文共用 | 取字号/行高与密度规则；Markdown 实现改用 Matter 现有 `domain/` 子集渲染，不接 native-chat |
| `.../BotItemQuestionLines.tsx` / `.../BotItemQuestionStep.tsx` | 298 / 406 | `--ask` 问题组：选项、推荐、多选、Other、发送、改写、跳过、已回答折叠、草稿与 held answers | 仅取 `ActivityAskCard` 的展示结构与「已回答折叠成一行摘要」；交互留 P3/P4 |
| `.../BotItemWaitCard.tsx` / `.../BotItemCommentWaitCard.tsx` | 67 / 74 | Waiting 卡（谁把事项移到 Waiting + 等什么）与「评论后等回复」的 shimmer 占位卡 | 取结构；shimmer 尊重 `prefers-reduced-motion`；数据留 P3 |
| `.../BotItemCommentBox.tsx` | 438 | 底部评论输入框（composer、附件、@、草稿、语音、发送抑制、离线提示） | P4 单独单据；本期只预留动作注入点，不实现 |
| `.../BotItemHeader.tsx` / `.../BotItemView.tsx` / `.../BotItemPane.tsx` | 178 / 422 / 283 | 头部、详情主体（描述 + 属性 + 活动 + 评论框）、外框（返回 / 上下项 / 键盘） | 不移植；只参考 `BotItemView` 里描述也用 `BotItemClampedText` 这一事实（Matter 本期不做描述收起） |
| `src/shared/bots/bot-item-activity.ts` | 237 | 纯派生层：`botItemActivity(item, events)` 把 `item_events` 映射为 entries（`kind: 'event' | 'comment' | 'worker'`，带 `waiting` / `answers` / `byOrder` / `ended` / `replyTo` / `beside`）；worker 起止从 dispatch 链接读；`botItemWorkerStopReason`；`asksWith()` 把同一 `at` 的 ask 评论与状态移动配成一条 | P1 的视图模型只覆盖 `event`；其余 kind 的派生规则写入 P2 / P3 单据，`asksWith()` 语义作为 `ask` 独立 kind 的依据 |
| `src/shared/list-overflow.ts` | 41 | 折叠规则：`textCollapses(fullHeight, clampedHeight, lineHeight, minHiddenLines = 3)`、`shownRowCount(total, limit, minHidden = 2)`、`visibleWithOverflow`；「隐藏不足 3 行就不折叠」 | 语义照搬到本地纯函数 `activity-clamp.ts` 并写单测，不直接引用 Orca 文件 |
| `src/shared/bots/bot-item-actor-name.ts` | 43 | `showsBotItemSenderHeader(actor)`（`orca` 系统事件不显示发送者头）、`botItemActorName`（You / Owner / Orca / bot / Another agent） | 取「`orca` 不画头像/卡片」规则；称呼映射改用 Matter 的 `activityActorOf` 与 locale |

### 5.2 不能原样拷的原因

- **样式体系不同**：Orca 组件是 React 19 + `lucide-react` + Tailwind utility class 与 Orca 主题 token（`bg-sidebar`、`text-foreground`、`text-muted-foreground`、`bg-agent-question`、`ring-ring/50`、`@container/item-activity`、`size-5`、`rounded-[12px]`、`px-4 py-3.5`、`motion-reduce:*`）。Matter 客户端是 **CSS Modules + `--dsw-alias-*` token**，已经有 `lucide-react`，**没有 Tailwind**。
- **运行时依赖不同**：Orca 组件内隐式依赖 Zustand（`@/store/use-app-store-keys`）、RPC（`@/runtime/rpc/...`）、`@/lib/bot-hosts`、i18n `useTranslate`、`@/components/ui/*`（shadcn / radix 包装）、`BotAvatarTile` 与头像生成请求、`NativeChatMessageTimestamp`、`NATIVE_CHAT_QUOTE_SOURCE_PROPS`、native-chat composer / 附件 / 提及 / 语音 / 链接预览、离线上下文、键盘 chord 与焦点契约、窗口化 hook。Matter 的这些能力要么没有，要么形状不同。
- **结论**：移植必须是「**按 props 传入（纯展示 + 注入动作）重写一层适配**」，不是 `cp -r`。可照搬的是：DOM 层级与语义、间距/尺寸/圆角数值、rail 与卡片的遮挡关系、文案语义、收起算法与无障碍契约；不可照搬的是 class 字符串、Orca 导入路径、store/RPC 调用与 native-chat 组件。

### 5.3 Matter 侧现状

| 位置 | 现状 | 本期处理 |
|---|---|---|
| `packages/client/ui-matter/src/client/detail/IssueActivityBlock.tsx`（212 行） | issue / project / document 三 scope 共用的活动块；`PAGE_SIZE = 8`（第 19 行）；读 `source.getIssueActivity` / `listProjectActivity` / `getDocumentActivity`；loading / unavailable / error / ready 四态 + `data-activity-state`、`data-issue-activity`、`data-project-activity-feed`、`data-document-activity`；`subscribeChanges`（issue / project / document / reset）触发重读；60 秒刷新 `now`；`beforeSeq` 分页「显示更早活动」；按 `item.kind` 找 `activityKindRendererOf(item.kind)`（第 160 行），未注册 kind 显示「暂不支持显示此活动类型」；外层 `<ol aria-label=…>` | 容器逻辑与全部属性原样保留；`renderItem` 改为把 `<li>` 与上下文交给渲染器；移除旧事件行专用样式引用 |
| `.../activity-registry.tsx`（164 行） | `registerActivityKind(kind, renderer)`（第 44 行）、`activityKindRendererOf`（第 57 行）；内置只注册 `event`（第 164 行）→ `EventActivityRow`：rail + 24px 圆形节点 + actor（agent/system/PersonAvatar）+ summary + `ChangePills` + `<time>` + detail | 渲染器 props 增加可选 `entry` 与 `actions`；内置注册 `event`、`comment`、`ask`、`worker-start`、`worker-finish`、`wait`；旧 `EventActivityRow` 由 `ActivityEventCard` 取代 |
| `.../activity-events.ts`（464 行） | `ACTIVITY_EVENT_DESCRIPTORS`（第 240 行）覆盖 `issue/created|changed|content|assigned|status|trashed|restored`、`link/created|removed`、`document/*`、`project/*`；`parseActivityPayload`、`describeActivityEvent`（第 414 行）、`activityActorOf`（第 421 行）、`formatActivityRelativeTime` / `formatActivityTime`、`ActivityIconKey` / `ActivityTone` / `ActivityChangeView` | 不改；视图模型与事件卡直接复用这些函数与类型 |
| `.../issue-activity.module.css`（74 行，约 5.2 KB） | Linear 风格紧凑 rail，全部 DSH token（`--dsw-alias-border-l2`、`--dsw-alias-bg-layer-2`、`--dsw-alias-label-primary/secondary/tertiary`、`--dsw-alias-state-*`、`--dsw-alias-interactive-bg-active/hover`、`--dsw-radius-sm`、`--dsw-focus-ring-width`） | 容器、空态、错误、分页、文档摘要、unsupported 样式保留；旧事件行节点/actor/summary/changes 样式移除，rail 与卡片样式放进 `detail/activity/activity.module.css` |
| 挂载点 `detail/issue-blocks.tsx`（`id: "activity"`, order 45, scope issue）、`detail/document-blocks.tsx`（约第 83–96 行）、`views/ProjectDetailView.tsx`（约第 985 行 project 活动 feed） | 三个入口都渲染 `IssueActivityBlock` | 不改挂载点；`data-project-activity` 等外层属性保留 |

**数据契约**：`packages/api/issue-controller/src/dto.ts` 的 `IssueActivityItemDto`（第 182 行）字段为 `id / source / kind / eventType / seq / actorId / actorName? / at / payloadJson?`，`source` 与 `kind` 开放；`toIssueActivityDto`（第 222 行）把本地 `activity` 行映射为 `kind: "event"`、`id: matter:activity:<seq>`；项目与文档各有同形 DTO + 分页 DTO。`kind` 注释里已经以 `comment`、`session`、`pull-request` 为例，新 kind 不需要改字段名。

**数据缺口（摘要，详见 §6.1）**：活动数据只有 `activity` 表里的显式事件；评论在独立的 `comment` 表且不写 `activity` / `outbox`；ui-matter 目前没有任何评论 UI；没有 worker 起/止、ask / Needs you、wait 活动类别；没有底部评论框、乐观 pending 行、附件草稿、问答步骤；`timeline_entry` 空转。

### 5.4 视图模型与 kind 契约

新增 `detail/activity/activity-view-model.ts`（纯函数，无 React、无 I/O）：

```ts ignore-check
// 示意，不是最终类型；字段名以实现单据评审为准
export type ActivityEntryKind =
  | "event" | "comment" | "ask" | "worker-start" | "worker-finish" | "wait"

export interface ActivityActorView {
  readonly label: string
  readonly avatarKind: "member" | "owner" | "agent" | "bot" | "system" | "orca"
  /** agent / bot 的显示名或类型标签；system / orca 不需要 */
  readonly agent?: string
}

export interface ActivityViewEntry {
  readonly key: string
  readonly kind: ActivityEntryKind
  readonly itemId: string
  readonly actor: ActivityActorView
  /** 事件卡是 actor 开头的整句；评论/ask/worker/wait 卡片留空，用 actor.label 作名字 */
  readonly heading?: string
  readonly body?: string
  readonly changes?: readonly ActivityChangeView[]
  readonly at: number
  readonly tone?: ActivityTone
  readonly quiet?: boolean
  /** Needs you 等标签 */
  readonly tag?: "needs-you"
  /** 是否套 3 行收起（仅 comment 有意义；ask 永远 false） */
  readonly clamp?: boolean
}
```

- **`ActivityEntryKind` 六个内置 kind**：`event`、`comment`、`ask`、`worker-start`、`worker-finish`、`wait`。`ask` 取**独立 kind**（不并入 `comment` 变体）：Orca 的派生层把同一 `at` 的 ask 评论与状态移动配成一条（`asksWith()`），数据来自评论 + 事件两类记录，且行为（整条显示、不折、Needs you 标签、已回答折叠成一行摘要）与普通评论不同；独立 kind 让插件可单独替换它，也让 `clamp` 只属于 `comment`。
- **映射规则**：
  - `event`：`item.kind === "event"` → 调 `describeActivityEvent(item, t)` 得 `summary / iconKey / tone / changes / detail`，调 `activityActorOf(item, t)` 得 `label / agent / system`；`heading = "${actor.label} ${summary}"`（与 `description.summary` 本地化一致，actor 在卡片里加粗），`body = description.detail`，`changes = description.changes`，`tone = description.tone`，`quiet = false`。系统事件（未来 `actor.avatarKind === "orca"`，即 `showsBotItemSenderHeader` 为 false 的 Orca 系统条目）不画成卡片：`quiet = true` 且视图模型标 `systemLine = true`（可另加字段），渲染为 rail 单行 muted，带 `<time>`。
  - `comment`：`item.kind === "comment"`，`payloadJson` 约定（P2 定稿）包含评论正文 `md`、可选 `commentId`、`parentId`、`attachedFiles`、`answered` 等；`clamp` 由视图模型按 §5.7 第 9 条判定（普通旧评论 `true`，最新一条 bot/agent 评论 `false`，等待回答的评论 `false` 并带 `tag: "needs-you"`）。
  - `ask`：`item.kind === "ask"`，`payloadJson` 约定（P3 定稿）包含 `askId`、`question`、`steps`、`answeredCount`、`total`、`state`；`clamp` 恒为 `false`；已回答时组件折叠成一行摘要，点击展开（回答交互 P3/P4）。
  - `worker-start` / `worker-finish`：`item.kind === "worker-start" | "worker-finish"`，`payloadJson` 约定（P3 定稿）包含 `workerTitle`、`agent`、`phase`；起是 rail 单行（`WorkerStartRow` 语义），止是 `quiet` 卡片（带时间、无正文时可只留标题行）。
  - `wait`：`item.kind === "wait"`，`payloadJson` 约定（P3 定稿）包含 `waitingBy`、`waitingFor`、`since` 等；卡片展示「谁在等 + 等什么」，可带 shimmer 占位结构（`prefers-reduced-motion` 下关闭）。
  - **容错**：`activityEntryOf(item, context)` 遇到未知 kind 或无法解析的 payload 返回 `undefined`，不抛异常、不显示原始 JSON / `eventType` / payload 字段；容器对 `undefined` 或 `activityKindRendererOf(kind) === undefined` 渲染「暂不支持显示此活动类型」，保留 `data-activity-item` 与 `data-activity-kind`。`event` 的未知事件继续走 `describeActivityEvent` 的 `activityUnknown` 兜底（现有测试「未知事件不泄露 eventType 与 payload」必须继续通过）。
- **上下文**：`activityEntryOf(item, { t, latestBotCommentId? })`。`latestBotCommentId` 由容器从当前已加载 items 派生（P2 起有意义；P1 传 `undefined`）。判定「最新一条 bot/agent 评论」使用已加载集合中 `at` 最大（同 `at` 以 `seq` 稳定比较）的 agent 评论；Matter 活动流最新在上，不依赖 Orca 的升序排列。
- **注册表**：`registerActivityKind` / `activityKindRendererOf` 签名不变；`ActivityKindRendererProps` 保留 `item`、`t`、`now?`，新增可选 `entry?: ActivityViewEntry` 与 `actions?: ActivityCardActions`。容器把 `activityEntryOf` 的结果传给渲染器，渲染器优先用 `entry`（缺失时自行派生一次），这样自定义 kind 也能只拿 `item` 工作。
- **不猜数据**：P1 的 `comment` / `ask` / `worker-*` / `wait` 映射只实现已知字段的直读与默认值，不编造缺失字段；P2 / P3 的单据在写入 `payloadJson` 前先更新 `docs/subsystems/pm.md` 与 `docs/subsystems/orca-interop.md`。

### 5.5 渲染契约、动作注入与 data 属性

- **组件 props**：每个卡片组件只接受 `{ entry, t, now, actions? }`（可选 `className` 不暴露，避免外部覆盖视觉契约）；`ActivityCard` 外壳接受 `avatar / name / heading / at / tag / quiet / grows / children` 等纯展示 prop。组件不得调用任何全局 store、RPC、`fetch`、`localStorage`、`window` 事件或 Orca 模块。
- **动作注入（`ActivityCardActions`）**：所有交互通过可选回调传入，P1 不传任何动作；预留形状 `onToggleAsk?(id)`、`onRetrySend?(id)`、`onToggleWait?(id)`、`onReply?(id)`（P4 定稿并写入类型）。组件在回调缺失时禁用对应按钮或只显示只读状态，不假装成功。
- **时间**：统一用 `<time dateTime={new Date(entry.at).toISOString()} title={formatActivityTime(entry.at)}>{formatActivityRelativeTime(entry.at, now, t)}</time>`；每条活动恰好一个 `<time>`（Worker 起止行、wait、ask 同样有）；相对时间随容器的 60 秒 `now` 刷新；窄卡把 `<time>` 换行到名字/整句下面（`@container`，见 §5.6），不截断名字、不丢时间。
- **列表语义**：`IssueActivityBlock` 保留 `<ol aria-label=…>`；每个 item 是 `<li>`，`data-activity-item={item.id}` 每个 item 恰好出现一次（建议放在 `<li>` 或卡片根，禁止内外重复）；旧事件卡上的 `data-activity-event`、`data-activity-source`、`data-activity-icon`、`data-activity-tone` 保留在卡片内层（测试仍可查询）；状态/优先级胶囊继续带 `data-activity-status` / `data-activity-priority`。
- **data 属性保留表**：

| 属性 | 位置 | 处理 |
|---|---|---|
| `data-activity-state`（loading / unavailable / error / empty / ready） | 容器根 | 原样保留 |
| `data-issue-activity`、`data-document-activity`、`data-project-activity-feed`、`data-activity-scope="project"` | 容器根 | 原样保留 |
| `data-document-activity-summary` | 文档摘要 | 原样保留 |
| `data-activity-item` | 每个 item | 原样保留，每 item 唯一 |
| `data-activity-event`、`data-activity-source`、`data-activity-icon`、`data-activity-tone` | 事件卡根 | 原样保留 |
| `data-activity-status`、`data-activity-priority` | 状态/优先级胶囊 | 原样保留 |
| `data-activity-kind` | 未注册 kind 兜底节点 | 原样保留；卡片根也可带同值 |
| `data-activity-card`（新） | 卡片外壳根，值 `event` / `comment` / `ask` / `worker-finish` / `wait` | 新增，便于测试与视觉验收 |
| `data-activity-clamped`、`data-activity-clamp-toggle`（新） | 收起正文容器 / 展开按钮 | 新增，便于测试；不得替代 `aria-*` |

- **未注册 kind 回落**：容器输出 `data-activity-item` + `data-activity-kind` + `t("activityUnsupportedKind")`，保持现有行为与测试。

### 5.6 视觉契约与 token 映射

数值与几何以 Orca 4.2.214 的 `BotItemActivityCard.tsx` 为准：list 上一条 1px rail（Orca `before:absolute before:inset-y-2.5 before:left-[25.5px] before:w-px before:bg-foreground/12`）；每个卡片外层 `relative my-1.5 rounded-[12px] bg-sidebar`（**不透明底，盖住 rail**，让 rail 只从卡片之间的间隙露出）；内层 `rounded-[12px] px-4 py-3.5`（16px 横内边距、14px 纵内边距、12px 圆角、6px 上下外边距）；quiet 卡 `bg-foreground/[0.032]` + 1px 内描边 `foreground/[0.045]`（Orca 深色还用 `dark:bg-muted`，Matter 用 `--dsw-alias-bg-layer-3` 类层级，实施时按主题核对）；卡片头部 `12px`、`gap-x-2 gap-y-0.5`（8px / 2px）、有正文时 `margin-bottom: 4px`；头像槽 20×20px；标题/名字 13px / 行高 20px、名字 `font-weight: 500` 单行省略并带 `title`；整句允许换行并 `overflow-wrap: anywhere`（长路径、URL 不把页面撑出横向滚动）；时间 11px（Matter 现有 `time` 字号，逐像素验收时与 Orca `text-2xs` 计算值对齐）、`margin-left:auto`、不换行；窄卡 `@container (max-width: 320px)` 时标题/名字行改为铺满、时间换到下一行。

| Orca class / 值 | Matter 映射（`--dsw-alias-*` 等） |
|---|---|
| `bg-sidebar`（卡片不透明底，盖住 rail） | `--dsw-alias-bg-layer-1` 或 `--dsw-alias-bg-base`（实施时与详情页底色核对后二选一；子卡片如 quiet 用 `--dsw-alias-bg-layer-2` / `--dsw-alias-bg-layer-3`） |
| `bg-foreground/[0.035]` + `inset-ring-border`（普通卡） | `--dsw-alias-bg-layer-2` + `0.5px solid var(--dsw-alias-border-l2)`（或按 Orca 两档都留 0.032/0.035 的层次：普通卡 `layer-2`，quiet 卡再降一档 `layer-3`，以并排核对为准） |
| `bg-foreground/[0.032]` + `inset-ring-foreground/[0.045]`（quiet 卡） | `--dsw-alias-bg-layer-2` + `0.5px solid var(--dsw-alias-border-l2)`，文字降为 `--dsw-alias-label-secondary` / `--dsw-alias-label-tertiary` |
| `text-foreground` / `text-muted-foreground` | `--dsw-alias-label-primary` / `--dsw-alias-label-tertiary`（正文次级文字用 `--dsw-alias-label-secondary`） |
| `border-border` / `bg-foreground/12`（rail 竖线） | `--dsw-alias-border-l2` / `--dsw-alias-border-l3`（1px 宽） |
| `bg-agent-question`（Needs you 标签） | `--dsw-alias-state-warn-primary` / `--dsw-alias-state-warn-label`（淡底用 `--dsw-alias-state-warn-tertiary` 或该色低透明度底；现有 `workspace.module.css` 已有 `warn-tertiary` + `warn-label` 的胶囊用法，优先照它，不发明新色值） |
| `focus:ring-2 ring-ring/50` | `outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary)`；按钮用现有 `focus-visible` 写法（`outline-offset: -1px` 或 `2px` 与现有按钮一致） |
| `rounded-[12px]` / `rounded`（头像圆角） | 卡片外框用局部变量 `--activity-card-radius: 12px`（或 `--dsw-radius-lg`，以现有 CSS 计算值为准）；头像与小胶囊按现有 `--dsw-radius-sm` / 999px 胶囊用法 |
| `text-[13px] leading-[19px]` | 新建局部变量 `--activity-line-height: 19px`；正文 `font-size: 13px; line-height: var(--activity-line-height)`；折叠高度 `max-height: calc(var(--activity-line-height) * 3)` |
| Tailwind `@container/item-activity` + `@max-[320px]/item-activity`（窄卡时间放到名字下面） | CSS Module 的 `@container` 查询：容器 `container-type: inline-size; container-name: matter-activity;`，`@container matter-activity (max-width: 320px)` 把标题/名字行与时间改为换行堆叠（仓库 `list-template.module.css` 已有 `container-name` 先例） |
| `motion-reduce:transition-none` / `motion-reduce:animate-none` | `@media (prefers-reduced-motion: reduce) { transition: none; animation: none; }` |
| `text-2xs`（时间、标签） | 11px（Matter 现有 `time` 字号；若逐像素核对要求 10px，改由局部变量 `--activity-small-font-size` 统一） |

- **禁止**：在 `ui-matter` 里定义新的 `--dsw-*` 变量或写死除现有 token 回退色以外的 hex/rgb 颜色；缺 token 时先请示（见 §12）。所有新增样式写进 CSS Module，JSX 不出现 Tailwind utility 字符串。
- 现有 `issue-activity.module.css` 里的 `node` 使用 `corner-shape: round` 等仓库既有约定，新样式沿用现有几何写法；圆角、字号、间距逐项以 Orca 计算值为准并排验收。

### 5.7 长文本收起（逐条可验收）

来源：Orca `BotItemClampedText.tsx`（122 行）+ `src/shared/list-overflow.ts`（41 行）。Matter 实现为 `detail/activity/ActivityClampedText.tsx` + `detail/activity/activity-clamp.ts`，行为逐条如下：

1. **常量与高度**：`CLAMP_LINES = 3`；折叠高度 = `3 × 行高`，行高从 Matter 正文 token `--activity-line-height: 19px` 读取（与 13px 正文、`leading-[19px]` 一致）；折叠样式写 `max-height: calc(var(--activity-line-height) * 3); overflow: hidden;`，**不得写死 `57px`**；`FALLBACK_LINE_HEIGHT_PX = 19` 只在 `getComputedStyle` 读不到有效行高时兜底，并在注释里指向该 token。行高从 `getComputedStyle(node.firstElementChild ?? node).lineHeight` 解析，非有限正数或 `normal` 回退 `FALLBACK_LINE_HEIGHT_PX`。
2. **折叠判定（隐藏不足 3 行不折）**：`textCollapses(scrollHeight, 3 * lineHeight, lineHeight)`，等价 Orca `shownRowCount(totalLines, visibleLines, 3)`：只有完整高度大于 3 行高度、且被隐藏的高度至少还有 3 行（即完整文本约 ≥ 6 行）时才折叠；`lineHeight <= 0`、`fullHeight <= clampedHeight`、隐藏行数不足 3 行（4 行、5 行文本）一律不折叠、不显示按钮。判定带与 Orca 相同的浮点容差（`FLOAT_EPSILON = 1e-6`），避免 3×19 边界抖动。算法在本地纯函数中重写并单测，不 import Orca 文件。
3. **重新测量时机**：`useLayoutEffect` 首次测量；`ResizeObserver` 同时 `observe(node)` 与 `observe(node.firstElementChild)`（图片加载、窗口变窄、字体变化、父容器切换宽度都重测），回调执行同一 `measure`；`open === true` 时停止测量并 `disconnect()`；effect 依赖 `[text, open]`。`text` 变化会重新测量，`open` 不因 `text` 变化自动重置；不同条目用 `key={item.id}` 隔离状态。
4. **状态与切换**：本地状态 `open`（默认 `false`）与 `clamped`（测量得出）；正文容器在 `clamped && !open` 时加折叠类，`open` 时去掉高度上限恢复全高；`clamped || open` 时显示切换按钮（展开后仍显示「收起」）；按钮 `type="button"`；折叠态文案 `t("activityShowMore")`，展开态 `t("activityShowLess")`。
5. **无障碍**：正文容器 `id={useId()}`；按钮带 `aria-expanded={open}` 与 `aria-controls={id}`；按钮可见文本就是可访问名称，不加会与文案冲突的 `aria-label`；如加 `title` 用同一字典 key。
6. **两个视觉变体**：
   - `default`：用于普通正文/描述，文本按钮，12px、字重 500、`color: --dsw-alias-label-primary`，hover 下划线，无箭头。
   - `underlined`：用于评论正文，12px、字重 600、下划线（`text-underline-offset: 2px`），右侧 `ChevronRight`（`lucide-react`，12px，`aria-hidden`，当前为 `text-foreground` 色）；`open` 时图标旋转 90°（`transform: rotate(90deg)`，有过渡）；`prefers-reduced-motion: reduce` 下无过渡。
7. **键盘与焦点自动展开**：仅 `variant === "underlined"`、`clamped && !open` 时为正文容器挂 `onFocus`：当 `event.target instanceof Element` 且 `event.target.matches(":focus-visible")`，并且目标已落在折起区域（`target.getBoundingClientRect().top >= node.getBoundingClientRect().bottom - 1` 或 `node.scrollTop > 0`）时，先调 `onToggle?.()` 再 `setOpen(true)`，保证 Tab 走到被折起的链接不会看不见。鼠标点击产生的普通聚焦（不匹配 `:focus-visible`）不触发；`default` 变体不自动展开。
8. **`onToggle` 回调**：在改变展开状态之前调用（Orca 描述用它把滚动位置留在顶部；`default` 变体可传）；Matter 组件保留该 prop，P1 内部不传。
9. **谁折叠（Orca 规则 → Matter 落地）**：
   - 普通旧评论：折 3 行，`variant="underlined"`。
   - 最新一条 bot / agent 评论：整条显示、不折（Orca `latestBotCommentKey = entries.findLast(comment && actor.kind === 'bot')`）。Matter 以「当前已加载活动流中 `at` 最大的 agent 评论」为准；`latestBotCommentKey` 变化时该条从 `clamp=false` 变为可折叠。
   - 带问题 / 等待回答的评论与 `ask` 的问题：整条显示、不折，并带 Needs you 标签；已回答的问题折叠成一行 `Answered` 摘要（`aria-expanded={false}`，摘要点击/键盘展开后恢复整条），属 `ActivityAskCard` 的结构，P3 接数据、P1 fixture 验收。
   - 事项 / 项目 / 文档描述：Orca 同样用 `BotItemClampedText` 折 3 行，但 Matter 描述在 BlockNote 编辑器里；本期不动编辑器、不做描述收起（见 §13）。
   - P1 期间评论尚未入活动：`ActivityCommentCard` 与收起组件通过 fixture / 单测验收；P2 接入真实评论后只换数据源，不改收起行为。
10. **边界**：空文本、单行文本不显示按钮；`open` 后正文全高显示、按钮留作「收起」；正文内图片 `max-width: 100%`，图片加载改变高度由 ResizeObserver 重测；组件卸载时断开 observer；`text` 为空串时按不折叠处理。
11. **文案字典**：在 `packages/client/ui-matter/src/client/locale.ts` 新增 `activityShowMore`（zh「展开」/ en「Show more」）与 `activityShowLess`（zh「收起」/ en「Show less」）；不复用 `createExpand` / `createCollapse`（新建工单弹层）或 `detailBlockExpand` / `detailBlockCollapse`（详情块）的 key，避免语义耦合。
12. **可验收测试**：按 §10 的长文本收起测试逐条断言（隐藏不足 3 行不显示按钮、6 行显示「展开」、`aria-expanded` 切换、`aria-controls` 指向正文 id、ResizeObserver 重测、`focus-visible` 自动展开）。

## 6. 数据、分期与回滚

### 6.1 数据缺口与归属

- **活动数据只有显式事件**：`activity` 表由写者同事务写 `activity` + `outbox`——`packages/pm/issue/src/index.ts` 的 `record()` 写 `issue/*` 与 `link/*` 事件，项目与文档控制器也写自己那部分。读侧 `toIssueActivityDto` 一律映射为 `kind: "event"`、`id: matter:activity:<seq>`。P1 只需这一条数据路径。
- **评论是独立 `comment` 表**：`packages/interaction/comment/src/index.ts` 的 `createComment` / `listComments` / `deleteComment`；记录形状见 `packages/storage/storage-sqlite/src/interaction.ts`（`id / entityKind / entityId / parentId / authorId / md / blocksJson / createdAt / …`）。评论**不写 `activity` / `outbox`**；`packages/client/ui-matter/src/client/contract/index.ts` 目前没有 comment 读取口，ui-matter 里也没有任何评论 UI。
- **没有的活动类别**：worker 起/止、ask / Needs you、wait 在 Matter 没有对应活动类别或派生层；`timeline_entry` 空转；没有底部评论框、乐观 pending 行、附件草稿、问答步骤。Orca 侧这些来自 `bot-item-activity.ts` 派生层（worker 从 dispatch 链接读、`asksWith()` 配对 ask 评论与状态移动）、dispatch / `item_links` 与 native-chat 交互栈，Matter 没有同等数据。
- **评论入活动的两种方案**（P2 先评审再实现，默认写侧）：
  - **写侧补 `activity` + `outbox` 同事务（默认）**：评论创建/删除时在 `@matter/comment` 同一事务里追加对应的 `activity` 行与 outbox 行，`kind` 在 DTO 映射为 `comment`，复用现有 `seq` 排序、`beforeSeq` 分页、`subscribeChanges` 失效与 SSE / outbox 推送；历史评论需要一次性回填（另立迁移单据，写入前先请示）。
  - **读侧合并**：控制器读活动时 join `comment` 表并合成 `IssueActivityItemDto`。需要为评论伪造稳定 `seq`、定义跨表游标与失效事件（评论写入不经过现有 outbox），跨表分页边界复杂；默认不选。
- **P3 数据来源**：Orca 投影（`source: "orca"` 或 Orca 桥把 item 事件投影为 Matter 活动项）或 Matter 侧事件投影（worker 起/止来自 dispatch 链接，ask 来自评论 + 状态移动配对 `asksWith()`，wait 来自 waiting 状态），`timeline_entry` 是否启用另议；新 kind 的 payload 字段必须先写进 `docs/subsystems/orca-interop.md` 与 `docs/subsystems/pm.md`，再写代码。
- **纪律**：不改 `activity` / `comment` 表结构与 `IssueActivityItemDto` 字段名；如确需加可选字段，先改 `packages/api/issue-controller/src/dto.ts`、同步 `docs/subsystems/` 与 type-equiv 围栏，另立单据。

### 6.2 分期

| 期 | 内容 | 数据前提 | 交付 |
|---|---|---|---|
| **P1（本期）** | 视觉/结构移植：`detail/activity/` 组件组、视图模型、六个内置 kind 注册（`event` 替换，其余组件落地并用 fixture 测）、长文本收起（§5.7）、容器与三 scope / 四态 / 分页 / 订阅 / 数据属性不回退、locale、测试与门禁 | 现有 `activity` 表的 `event` 条目 | 本 spec 对应的实现单据 |
| **P2** | 评论入活动：写侧在 `createComment` / `deleteComment` 同事务写 `activity` + `outbox`（`kind: "comment"`，稳定 `seq`）；控制器/DTO 映射；`ActivityCommentCard` 接真实评论与收起；历史评论回填如需要另立迁移单据 | `comment` 表写入改造 + 契约字段评审 | 后续单据 |
| **P3** | worker 起/止、ask / Needs you、wait 的数据投影与真实条目：`asksWith()` 配对、dispatch / session 链接、系统事件单行、Orca 投影 `source: "orca"`；`asksWith` / `waiting` 状态进入活动页 | Orca 投影或 Matter 事件投影；`timeline_entry` 启用评估 | 后续单据 |
| **P4** | 底部评论框、乐观 pending 行、附件、@ 提及、语音、草稿、快捷回答、失败/重试/拒收提示；动作注入回调补齐 | composer 能力与 RPC、离线上下文 | 后续单据 |

### 6.3 风险与回滚

- **视觉偏差风险**：Orca 与 Matter 的底色层级、字号（11px vs `text-2xs`）、圆角值可能不完全一致，容易「看起来像但差几像素」。对策：§5.6 映射表逐条实现；验收时与 Orca 工单活动流并排截图核对；只允许使用现有 token（缺 token 先请示）；验收发现差异在实现单据内修正，不扩大为改主题。
- **收起边界抖动**：3 行 × 19px 的分界、图片加载改变高度、字体切换重排都可能导致裁切异常。对策：`textCollapses` 带浮点容差并单测 4/5/6 行边界；ResizeObserver 同时观察节点与首子元素；展开态停止测量；图片限宽；Tab 聚焦自动展开兜底。
- **既有测试与 DOM 变更**：`tests/activity-view.spec.tsx` 依赖 `data-activity-item`、`data-activity-status`、`data-activity-scope`、`data-activity-state`、`<time>` 数量、分页 8 → 12 条等。对策：data 属性保留表（§5.5）先于组件改动落地；测试只同步结构与选择器，不删断言、不把硬编码文案写进断言；先红后绿。
- **三 scope 回归**：工单、项目、文档都复用 `IssueActivityBlock` 与 `activity-registry`，改样式可能只在一个 scope 看起来对。对策：容器逻辑不改；三 scope 都有测试与手工验收步骤；文档摘要与项目 `data-activity-scope="project"` 断言保留。
- **构建未生效**：DSH 加载主 worktree 的 `packages/client/ui-matter/lib/client.js`（`pnpm --filter @matter/ui-matter build`），profile 里 `@matter/ui-matter` 是指向主 worktree 的 symlink，只改源码不构建、不重启 DSH 桌面看不到变化。对策：验收流程固定为 build → 重启桌面 → 三 scope 目视；完成汇报写明已构建。
- **回滚**：P1 改动集中在 `detail/activity/`（新增目录）、`activity-registry.tsx`、`issue-activity.module.css`、`IssueActivityBlock.tsx`（少量）与 `locale.ts` 新增 key；无 schema、存储、DTO、依赖变化。回滚 = revert 实现提交即恢复旧 `EventActivityRow`，不涉及数据迁移；P2 起涉及 `activity` 回填的单据必须单独写回滚步骤。

## 7. 技术栈与命令

- React 19（包 `peerDependencies: react ^19.3.1`）、TypeScript strict、CSS Modules、现有 `lucide-react`（`ChevronRight`、`Play`、`UserRound` 等按需引入）、vitest + jsdom、`react-dom/client` 测试渲染；不新增第三方依赖、不引入 Tailwind、不引入 Markdown 库（评论正文复用 `domain/` 的 `markdownBlocks` 子集与轻量行内规则）。
- 样式只消费现有 `--dsw-*` / `--dsh-*` token 与局部几何变量（`--activity-line-height`、`--activity-card-radius` 等）；JSX 不写 Tailwind class。

| 目的 | 命令 |
|---|---|
| 构建 ui-matter 浏览器产物 | `pnpm --filter @matter/ui-matter build` |
| 包类型检查 | `pnpm --filter @matter/ui-matter typecheck` |
| 定向测试（活动块 + 卡片 + 交互 + 收起） | `pnpm exec vitest run packages/client/ui-matter/tests/activity-view.spec.tsx packages/client/ui-matter/tests/activity-cards.spec.tsx packages/client/ui-matter/tests/activity-cards.interactive.spec.tsx packages/client/ui-matter/tests/activity-clamped-text.spec.tsx` |
| 全量 ui-matter 测试 | `pnpm exec vitest run packages/client/ui-matter/tests` |
| 文档门禁 | `pnpm run check:docs`、`pnpm run doc-sync`、`pnpm run test:gates` |
| 生效 | 构建后重启 DSH 桌面；DSH 加载主 worktree 的 `packages/client/ui-matter/lib/client.js` |

## 8. 项目结构

```text
.agents/specs/2026-12-24-orca-activity-components-in-matter.md   本文（本期唯一新增文件）
packages/client/ui-matter/src/client/detail/
  IssueActivityBlock.tsx          改：容器逻辑/四态/分页/订阅/摘要/data 属性保留；renderItem 传 <li> 与上下文；移除旧行样式引用
  activity-registry.tsx           改：注册六个内置 kind；props 增加 entry/actions；未注册仍回落
  activity-events.ts              不改：事件描述表、tone、actor、时间格式继续被视图模型复用
  issue-activity.module.css       改：保留容器/空态/错误/分页/摘要/unsupported；删除旧事件行专用样式
  activity/
    activity-view-model.ts        新增：IssueActivityItemDto → ActivityViewEntry（纯函数、容错、latestBotCommentId 判定）
    ActivityRail.tsx              新增（可与 IssueActivityBlock 内联）：rail 竖线 + 列表语义容器（<ol>/<li> 仍由容器输出）
    ActivityCard.tsx              新增：卡片外壳（头像/名字或整句/时间/quiet/grows/窄卡时间换行）
    ActivityEventCard.tsx         新增：事件卡（actor 开头整句 + 变更胶囊 + detail；系统事件单行）
    ActivityCommentCard.tsx       新增：评论卡（Markdown 正文 + ActivityClampedText + 引用/附件槽位，P2 数据）
    ActivityAskCard.tsx           新增：ask 卡（Needs you 标签、问题组结构、已回答折叠，P3 数据）
    ActivityWorkerRow.tsx         新增：worker-start rail 单行与 worker-finish quiet 卡（P3 数据）
    ActivityWaitCard.tsx          新增：wait 卡（谁在等 + 等什么 + shimmer 占位，尊重 reduced-motion，P3 数据）
    ActivityClampedText.tsx       新增：3 行收起（§5.7）
    ActivityMarkdown.tsx          新增：正文渲染（复用 domain/ 的 markdown 子集与 13px/19px 密度）
    activity-clamp.ts             新增：textCollapses / shownRowCount 纯函数（与 Orca list-overflow 语义一致）
    activity.module.css           新增：rail、卡片、头像、胶囊、收起按钮、@container 响应式
  components/Capsule.tsx          不改；头像复用 PersonAvatar，agent/system 小标放 detail/activity/ 内部
locale.ts                         改：新增 activityShowMore / activityShowLess 及本期新文案（zh/en 两处）
tests/
  dom-env.ts                      改：ResizeObserver 桩可触发回调（保持 installDomShims 兼容）
  activity-view.spec.tsx          改：保留既有断言并按新结构适配
  activity-cards.spec.tsx         新增：事件卡、视图模型、kind 注册、各卡片结构（fixture）
  activity-cards.interactive.spec.tsx  新增：卡片内按钮/下拉/等待卡交互（完整指针序列）
  activity-clamped-text.spec.tsx  新增：长文本收起逐条验收
packages/client/ui-matter/README.md、docs/subsystems/{pm,orca-interop,realtime}.md、docs/cookbook/orca-matter-v3.md  实现单据落地后同步；本期不改
```

## 9. 代码风格

```ts ignore-check
// detail/activity/ActivityEventCard.tsx 风格示意，不是最终代码
function ActivityEventCard({ entry, t, now }: ActivityCardProps): ReactNode {
  return (
    <div className={css.card} data-activity-card="event" data-activity-item={entry.itemId}>
      <ActivityCard avatar={<ActorAvatar actor={entry.actor} />} heading={entry.heading} at={entry.at} now={now}>
        {entry.changes === undefined ? null : <ChangePills changes={entry.changes} t={t} />}
      </ActivityCard>
    </div>
  )
}
```

- 文件用短横线小写命名，组件 PascalCase；每个模块头写职责与限制的 JSDoc（例如「纯展示，所有动作经 props 注入，不读取 store/RPC」）；导出函数与类型带 JSDoc，与 `ui-matter` 现有风格一致。
- 视图模型、折叠判定是纯函数，不依赖 React / DOM（`getComputedStyle` 与 `ResizeObserver` 只在 `ActivityClampedText` 组件里）；组件里不写 `any`、不做未知类型断言、不嵌套三元。
- 样式一律 `import css from "./activity.module.css"` 用 `css.xxx`；不拼接 class 字符串、不引入 `clsx`（除非已有文件已在用，新文件保持 CSS Module 直接引用）；条件样式用 `data-*` 属性 + CSS 选择器（现有 `issue-activity.module.css` 的 `[data-tone]` 写法）。
- 文案全部走 `t("key")`，zh/en 成对新增；`data-*` 用 kebab-case；不写 Orca 源路径注释、不复制 Orca 文案常量。
- 测试用英文 describe/it 或现有仓库风格均可，断言用 data 属性与可访问名称，不依赖实现细节与硬编码中文字符串（除字典断言外）。

## 10. 测试策略

- **框架与基线**：vitest + jsdom（测试文件顶部 `// @vitest-environment jsdom`），沿用 `tests/activity-view.spec.tsx` 的 `installDomShims()`、`act`、`flush`、`click` 模式；每个测试新建容器与 root，afterEach unmount 并清理 DOM。
- **现有回归必须保留**（`tests/activity-view.spec.tsx`）：`ACTIVITY_EVENT_DESCRIPTORS` 覆盖全部本地事件与未知事件兜底（不泄露 `eventType` 与 payload 字段）、`data-activity-item` 数量、`data-activity-status`、`<time>` 相对时间与绝对时间 title、分页 8 → 点击「显示更早活动」→ 12 条与两次请求的 `beforeSeq`、project scope 的 `data-activity-scope="project"` 与 `data-activity-event`、文档 scope 与摘要、四态 `unavailable` / `empty` / `error`（含重试）/ 成功、`subscribeChanges` 的 issue / project / document / reset 重读、60 秒 `now` 刷新、未注册 kind 回落文案。结构或属性变化时同步选择器，不删断言。
- **视图模型与 kind 测试**（`tests/activity-cards.spec.tsx`）：
  - `event` 映射：actor、整句、changes、detail、tone、`data-activity-event`、`data-activity-icon`、`data-activity-tone`、胶囊上的 `data-activity-status` / `data-activity-priority`。
  - 容错：未知 `eventType` 走 `activityUnknown`；坏 `payloadJson` 不崩、不显示原始内容；未知 kind 返回 `undefined` 并走容器兜底；未注册 kind 仍显示「暂不支持显示此活动类型」。
  - 注册表：`registerActivityKind` 注册/替换/销毁、`activityKindRendererOf`；内置六 kind 都有渲染器。
  - 各卡片（直接传 `entry` fixture）：`quiet` 卡、系统事件单行（不画卡片）、`comment` 收起判定（旧评论 `clamp: true`、最新 bot 评论 `false`、等待回答 `false` + Needs you 标签）、`ask` 已回答折叠成一行 `Answered` 摘要、`worker-start` 单行与 `worker-finish` quiet 卡、`wait` 卡（谁在等 + 等什么）。
  - 每个 item 恰好一个 `data-activity-item`；每条渲染恰好一个 `<time>` 且带 `dateTime` 与 `title`。
- **长文本收起测试**（`tests/activity-clamped-text.spec.tsx`）：
  - jsdom 陷阱：`scrollHeight` 恒为 0、`getComputedStyle(...).lineHeight` 为空、`ResizeObserver` 是 no-op 桩 → 必须 stub：用 `Object.defineProperty(node, "scrollHeight", { configurable: true, get: () => value })` 控制被测正文高度；`vi.spyOn(window, "getComputedStyle")` 返回 `{ lineHeight: "19px" }`（并单独覆盖返回 `""` / `"normal"` 时回退 19 的分支）；`tests/dom-env.ts` 的 `ResizeObserver` 桩升级为可触发（记录观察到的元素与回调，导出 `triggerResizeObservers()` 或可注入的 `ResizeObserver` 子类，测试能在图片加载/容器变窄场景手动触发回调），保持 `installDomShims()` 对旧测试无副作用。
  - 断言条目：4 行（`4×19`）与 5 行（`5×19`）不显示按钮、无折叠；6 行（`6×19`）显示「展开」；3 行及以下不显示按钮；点击后 `aria-expanded` 从 `false` 变 `true`、按钮文案变「收起」、正文容器不再带折叠类/高度上限；再点回 `aria-expanded="false"` 且折叠类恢复；`aria-controls` 指向正文节点的 `id` 且该 id 在 DOM 中存在；折叠态触发 ResizeObserver 回调后按新高度重算（5 行 → 7 行出现按钮；7 行 → 5 行按钮消失）；`open` 态触发回调不再重算；`variant="default"` 不带箭头、不做 focus 自动展开；`variant="underlined"` 时 `Element.prototype.matches`（或具体元素）stub 为 `:focus-visible` 命中、目标 rect 位于正文底部之下（或 `scrollTop > 0`）→ 自动展开并调用 `onToggle`；不满足条件时不展开；`prefers-reduced-motion` 由样式断言或快照覆盖（按项目现有 CSS 断言方式）。
- **交互测试**（`tests/activity-cards.interactive.spec.tsx`）：卡片内按钮、下拉、菜单、等待卡展开等点击，必须发真实指针序列 `pointerdown → mousedown → pointerup → mouseup → click`（参照 `tests/popover-select-menu.interactive.spec.tsx` 的 `pointerClick`）；只发 `click` 会漏掉 Matter 面板 `Popover` 在捕获阶段监听 `document pointerdown` 造成的关闭/未挂载问题。收起按钮虽是原生按钮，也按完整序列测一遍防止未来包进弹层后回归。
- **静态约束检查**（可用测试或脚本门禁）：`detail/activity/**` 内不出现 `@/` 导入、`zustand`、`@/runtime/rpc`、`@/lib/bot-hosts`、`@deepseek-ai/`、`src/renderer/`、`src/shared/` 路径；不出现 Tailwind utility 风格的 `className="… bg-…"`（新组件只用 `css.*`）；不出现 `--dsw-` 变量定义（只消费不定义）；不出现 `@matter/ui-activity` 包名。
- **门禁**：`pnpm --filter @matter/ui-matter typecheck`、`pnpm exec vitest run packages/client/ui-matter/tests`、`pnpm --filter @matter/ui-matter build`、`pnpm run check:docs`、`pnpm run doc-sync`、`pnpm run test:gates`（文档门禁在实现改 `README` / `docs/` 后同样跑）。
- **手工验收（真实 DSH）**：构建后重启 DSH 桌面；分别打开工单详情活动块、项目详情活动 feed、文档详情活动块；与 Orca 工单活动流并排核对：rail 位置与遮挡、卡片圆角/内边距/头像 20px/名字与时间排布、quiet 卡、状态/优先级胶囊、字段 diff、detail 换行、相对时间与 title；把面板拉窄到 320px 以下核对时间换到名字下方；用带长评论的 fixture/样例源（或 P2 数据）核对 3 行收起、展开、收起、Tab 聚焦自动展开；确认 loading / empty / error / unavailable 四态与分页按钮外观未回退。若 P1 暂无评论数据，用测试 fixture 或本地开发展示页验收收起，fixture 不得进入生产路径。

## 11. 成功标准

1. `detail/activity/` 组件组落地：事件卡与 Orca 活动卡片在几何、层级、rail 遮挡、头像尺寸、时间位置、窄卡换行上逐项对齐（并排核对通过）；所有样式来自 CSS Modules + 现有 `--dsw-*` token；新增文件无 Tailwind class、无新色值、无 `--dsw-*` 定义。
2. `event` 渲染器已被替换；`comment`、`ask`、`worker-start`、`worker-finish`、`wait` 六个内置 kind 均已注册并可用 fixture 渲染；未注册 kind 仍显示「暂不支持显示此活动类型」且带 `data-activity-kind`。
3. 视图模型 `activity-view-model.ts` 为纯函数：`IssueActivityItemDto` → `ActivityViewEntry`；未知事件/坏 payload/未知 kind 不崩溃、不泄露原始 payload 与 eventType；`event` 复用现有 `activity-events.ts` 描述表，不新增第二份事件描述表。
4. 长文本收起逐条满足 §5.7：3 行截断高度为 `calc(var(--activity-line-height) * 3)`（无写死 57px）；隐藏不足 3 行（4 行、5 行文本）不折叠、无按钮；6 行显示「展开」；展开/收起切换 `aria-expanded` 与文案；`aria-controls` 指向正文 id；ResizeObserver 同时观察节点与首子元素并在 `open` 后停止；`underlined` 变体在 `:focus-visible` 聚焦被折起区域时自动展开；`default` 变体不做自动展开；zh 文案「展开 / 收起」，en 文案「Show more / Show less」，key 为 `activityShowMore` / `activityShowLess`。
5. 「谁折叠」规则落地：普通旧评论折 3 行；最新一条 bot/agent 评论不折；带问题/等待回答的评论与 ask 问题不折并带 Needs you 标签；已回答 ask 折叠为一行摘要并可展开；描述收起不做（见 §13）。
6. `IssueActivityBlock` 的三 scope（issue / project / document）、四态、`PAGE_SIZE = 8`、`beforeSeq` 分页 8 → 12、`subscribeChanges` 重读、60 秒 `now`、文档摘要全部保持；`<ol aria-label=…>` 与全部保留的 `data-*` 属性（§5.5 表）在 DOM 中可查到，每个 item 恰好一个 `data-activity-item`、每条活动恰好一个 `<time>`。
7. `activity-view-model.ts`、`activity-clamp.ts`、`activity-registry.tsx`、卡片组件中不出现 Orca 运行时依赖（Zustand / RPC / bot-hosts / native-chat / `@/` 别名 / shadcn 包装）与 Orca 仓库路径；不引入新第三方依赖与 Tailwind。
8. 测试全绿：既有 `activity-view.spec.tsx` 断言保留并适配通过；新增 `activity-cards.spec.tsx`、`activity-clamped-text.spec.tsx`、`activity-cards.interactive.spec.tsx` 通过（含 `scrollHeight` / `getComputedStyle` / 可触发 `ResizeObserver` 桩与完整 `pointerdown → mousedown → pointerup → mouseup → click` 序列）；`pnpm --filter @matter/ui-matter typecheck` 通过。
9. P1 不触碰数据层：不改 `activity` / `comment` 表结构、迁移、`IssueActivityItemDto` 字段、控制器读写、`MatterIssueSource` 契约、`docs/**` 与包 README（无关改动不混入）；实现只发生在 `packages/client/ui-matter` 的 `detail/`、`locale.ts`、`tests/`。
10. 构建与生效可复现：`pnpm --filter @matter/ui-matter build` 成功生成 `lib/client.js`；重启 DSH 桌面后，三 scope 活动块显示新卡片样式，收起交互在宽/窄容器下均正常。
11. 文档门禁通过：`pnpm run check:docs`、`pnpm run doc-sync`、`pnpm run test:gates` 全绿；实现单据落地时同步更新 `packages/client/ui-matter/README.md`、`docs/subsystems/pm.md`、`docs/cookbook/orca-matter-v3.md` 与必要的 Agent Note（P2/P3 涉及契约时再更新 `docs/subsystems/orca-interop.md`、`docs/subsystems/realtime.md`）。
12. 分期边界清晰：P2 评论入活动、P3 worker/ask/wait 投影、P4 评论输入的方案在实现时各有独立单据；本 spec 不被当作已实现记录，落地后细节迁往 `docs/` 与 README。

## 12. 边界

- **始终做**：展示组件纯 props、动作注入、无 store / RPC / `fetch`；样式只用 CSS Modules + 现有 `--dsw-*` token；保留既有 `data-activity-*` 锚点与四态 / 分页 / 订阅行为；每个新行为配 jsdom 测试；按 `pnpm --filter @matter/ui-matter typecheck`（含测试类型）与相关 vitest 验证；构建 `lib/client.js` 并在重启 DSH 桌面后目视验收；zh/en 文案成对新增；改动后跑文档门禁。
- **先请示**：任何 `activity` / `comment` 表结构或迁移变更（含历史评论回填）；修改 `IssueActivityItemDto` 字段名/必填性或新增 DTO；在 `ui-matter` 里新增或改写 `--dsw-*` token、引入新色值或新第三方依赖（Markdown、图标、动画库）；引入 Tailwind 或把展示组件抽成共享包；给 BlockNote 描述编辑器加收起；把 `comment` / `ask` / `worker-*` / `wait` 的真实数据写入或读侧合并方案定稿（P2 起）；改动 Orca 仓库源码。
- **绝不做**：复制粘贴 Orca 源码文件或其导入路径；在 `ui-matter` 中依赖 Zustand / RPC / Orca store keys / native-chat / shadcn 包装；在 JSX 里写 Tailwind class 或硬编码中英文文案；用假数据或 fixture 冒充评论/Worker/问答功能上线；删除或弱化现有活动测试断言；绕过 `IssueActivityBlock` 新增第二条活动读取路径；触碰主 worktree 里未提交的 `packages/llm/llm-agent-*` 或其他无关文件；把本 spec 写成实现进度记录。

## 13. 待确认问题（已给默认值，评审时如不同意再改）

| 问题 | 默认取值 | 说明 |
|---|---|---|
| 本期范围上限 | 只读展示（不含评论输入） | 评论框、乐观 pending、附件、快捷回答留给 P4；本期先把展示与收起做对，避免把 composer 的 RPC/离线/草稿契约提前拉进来 |
| `ask` 是否独立 kind | 独立 kind `ask`（不并入 `comment` 变体） | Orca 的 `asksWith()` 把同一 `at` 的 ask 评论与状态移动配成一条，数据跨评论与事件，行为（不折、Needs you、已回答摘要折叠）与评论不同；若评审选择并入 `comment`，只改注册表与 kind 常量，视图模型字段不变 |
| 是否保留现有 Linear 紧凑 rail 作为可切换样式 | 不保留，直接替换 | 旧行移动端/窄栏信息密度不够，且双样式的 CSS 与测试成本高；需要回退时用 git revert，不在运行时保留开关 |
| 评论进活动（P2）用写侧补 `activity` 还是读侧合并 | 写侧补 `activity` + `outbox` 同事务 | 复用现有 `seq` 排序、`beforeSeq` 分页、`subscribeChanges` 失效与 SSE/outbox 推送，无需跨表游标；代价是历史评论回填迁移另立单据并先请示 |
| 长文本收起是否也套在工单/项目/文档描述上 | 不套，只套评论正文（以及 ask/Workers 等卡片正文） | Matter 描述在 BlockNote 编辑器里，折叠会干扰编辑、选区与批注；需要时在 P4 之后单独评估只读态描述投影的收起 |
| 是否新建 `@matter/ui-activity` 共享包 | 不新建，先放 `ui-matter` 的 `detail/activity/` | 目前只有 Matter 一端有需求且依赖 `ui-matter` 的 `Translate`、`activity-events` 与 token；等 Matter 与 Orca 投影双端都稳定后再评估抽包与接口 |
| 系统事件单行（Orca `actor.kind === "orca"`） | 本期只预留视图模型字段与样式，不接数据 | P3 接入 Orca 投影时启用；P1 不新增 system 来源的假条目 |
| 评论正文 Markdown 渲染 | 复用 `domain/` 的 `markdownBlocks` 子集与轻量行内规则，不新增依赖 | Orca 用 native-chat Markdown；Matter 现有投影覆盖标题/段落/列表/代码/行内代码与强调，P2 评价链接、图片与代码高亮，需要新库先请示 |
