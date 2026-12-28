# @matter/dsh-code-explainer P0 实施与验收报告（2026-12-26）

任务：为 DSH 编辑器设计并实现「代码中文讲解助手」插件（正式规格 + P0 可用版本）；P1（问题清单/改代码风险摘要）与 P2（随手问/影响分析）先写进规格，不在本项实施。

- 基线：`main` = `8c6052c8`（S6/S7 DSH 插件与 llm-gateway）
- 工作分支：`Ding1977/dsh-code-explainer-p0`（worktree `/Users/dylan/orca/workspaces/matter-v3/code-explainer`）
- 规格：`.agents/specs/2026-12-26-dsh-code-explainer-design.md`
- 插件：`plugins/dsh-code-explainer/`（包名 `@matter/dsh-code-explainer`，Cordis 行 `dsh-code-explainer`）
- 证据：`plugins/dsh-code-explainer/audit-evidence-2026-12-26-p0/`

## 1. 实现内容

### Host 侧

- `src/host/analyzer.ts`：语言识别、文件分类（入口/核心/测试/配置/样式/文档/数据/资源/构建/未知 + 中文理由与入口/主干/边角徽标）、JS/TS/Python 顶层函数/类/方法/类型/常量/导入/导出/注释/核心段落解析（1-based 起止行、稳定 block id、签名、导出标记、文件内引用关系）、术语首次出现行号与次数、选区到最紧 block 的定位。纯正则/括号与缩进扫描，不联网、不猜语义。
- `src/host/rules.ts`：文件卡片三档（一句话/打个比方/详细）与 block 卡片（负责什么/何时被用到/和谁配合/依据）的规则兜底中文文案；仅基于解析证据，带行号与引用行。
- `src/host/model.ts`：DSH LLM 结构化适配（`ctx.get('llm')` + `agentDefaultModel`，与 dsh-mail 同款 prepareCall/stream，`purpose: 'code-explainer'`，取最低推理档，拒绝 tool-call/截断/空响应）；本地 OpenAI 兼容网关适配（默认 `http://127.0.0.1:4320/v1`，Bearer key 仅从 `MATTER_GATEWAY_KEY` 环境变量读取）；脱敏（`vk-`/`sk-`/Bearer/api_key 等）；严格 JSON 提示词与解析校验（只接受已解析 blockId，证据/行号由分析器拥有，模型不能新增 block 或改行号）；模型不可用/失败/非法输出 → 规则降级。
- `src/host/cache.ts`：磁盘缓存，`cacheDir`（默认 `$DSH_HOME/cache/dsh-code-explainer`）、key=`sha256(contentHash\n modelIdentity\n promptVersion\n analysisVersion)`、条目级 path/hash/model 校验、临时文件+rename 原子写、0600/0700；只存讲解 JSON，不存源码。
- `src/host/workspace-map.ts`：结构地图（项目→目录→文件→文件内主要部分；中文角色；入口/主干/边角；跳过依赖/构建/隐藏/二进制/锁文件；maxDepth/maxFiles 上限与截断）。
- `src/host/tour.ts`：逛一遍路线（入口识别评分 → 入口主函数 → 本地 import 主模块 → 入口其他主段落 → 补齐 ≥5 步且 ≤10 步；无入口/无代码时如实给 note）；每步含依据行范围与路径。
- `src/host/explainer.ts`：引擎编排（读文件与错误映射、解析、模型链、缓存读写、选区、只读源码、结构地图、路线、术语表、状态）；只读文件、不写源码。
- `src/host/remote.ts` + `index.ts`：Typert `dshCodeExplainer` owner-only Remote（`getFileCard`/`explainSelection`/`getFileSource`/`getWorkspaceMap`/`getTour`/`getGlossary`/`getStatus`）；`RemoteErrorDetailsMap` 扩展；Host 入口 `name/inject/Config/apply`，可选服务惰性读取。
- `src/host/config.ts`：schemastery Config（modelMode auto/off、useDshModel、gatewayUrl/gatewayModel/gatewayKeyEnv、cacheDir、maxFileBytes、maxWorkspaceFiles、maxBlocksPerFile、超时）。
- `src/shared/glossary.ts`：约 70 条维护中的英文术语中文表（function=函数=一段能重复用的指令 等）。

### Client 侧

- `src/client/index.tsx`：
  - 左侧栏入口「代码中文讲解助手」(`sidebar.panellist`) + 全局面板 (`main` key `code-explainer`)；
  - 右侧栏页类型 `code-explainer`（`sidebarRightTabs.register`，含 guide 入口）+ `sidebar.right.pane.tab` 主体；
  - `documentPreviews` extension 渲染器 `@matter/dsh-code-explainer/code`（`priority:'extension'`, `loading:'text-pages'`, `wrap:true`, `sourceLines:true`）与 `sidebar.right.tab.document` 渲染体；
  - `sidebar.right.tab.document.actions` 工具栏按钮「结构地图与讲解」（打开面板并定位当前文件）；
  - Remote 挂载（`TYPERT_REMOTE` + `$mount` + `dshCodeExplainer` 命名空间，失败/缺失降级为 unavailable）；locale 字典 zh/en；所有注册均在 `ctx.effect` / `ctx.inject` 生命周期内。
- `src/client/components/DocumentBody.tsx`：文件预览内嵌讲解（顶部三档文件卡片；左侧官方只读 `code.viewer` Factory 经 `renderFactorySlot`，透传 `scrollportRef`，失败回退纯文本；右侧段落清单/悬停摘要浮卡/点击完整段落卡片/术语首次出现清单；依据行号跳转 `revealLine` + `params.line`；浏览器 `window.getSelection()` 选段讲解卡片；模型徽标/缓存标记/降级原因）。
- `src/client/components/PanelView.tsx`：独立面板 4 个 tab（结构地图 / 逛一遍 / 文件讲解 / 术语表）；根目录输入/加载；结构树展开/收起与点击打开（会话中走 `sidebarRight.openResource` 带行，无会话内联文件讲解+内置只读源码高亮）；路线步骤跳转；文件卡片/段落卡片/术语/源码高亮；「在 DSH 编辑器中打开」；错误/加载/空态/未连接重试。
- `src/client/components/Basic.tsx`：三档文件卡片（详细档仅激活时渲染）、BlockList/BlockCard（悬停+点击）、GlossaryHits、GlossaryBook（输入过滤）、SourceLines（行号+区间高亮+滚动）、StructureTree、SelectionCard、错误/加载组件。
- `src/client/file-address.ts` / `copy.ts` / `runtime.ts` / `explainer.css`：vendored file 地址编解码、界面文案 zh/en + 兜底、Remote 状态/调用封装、前缀 `dsh-ce-` + `--dsw-alias-*` token 样式（无字面颜色/全局规则）。

### 构建与测试

- `scripts/generate-typert.mjs`（与 dsh-bots 同款隔离临时 workspace 生成 5 个 Typert 产物）、`scripts/build.mjs`（Typert → tsc host → esbuild client CJS + ModuleLoader meta stylesheets；禁止 Harness Client import、禁止懒加载/源映射；CSS 作用域/token/无字面颜色验证）、`scripts/typert-protocol-shim.d.ts`。
- `test/` 35 个 `node:test` 用例：`analyzer.test.ts`（结构与行号、分类、Python、选区、import）、`workspace-tour.test.ts`、`explainer.test.ts`（规则降级/缓存/DSH LLM fake/非法 JSON/本地 HTTP 网关/无 key 不请求/选区/源码截断/错误码/状态/提示词脱敏/JSON 解析）、`real-file.test.ts`（真实 `plugins/dsh-bots/src/host/index.ts` 与 `remote.ts` + 结构地图 + 路线）、`client-logic.test.ts`（地址/文案/runtime）、`client-dom.test.tsx`（jsdom + React：文件三档、hover/click 段落卡片、术语过滤、结构树、源码高亮、DocumentBody 选段卡片与降级、PanelView 全流程与不可用态）、`package-manifest.test.ts`（包清单/导出/生成产物/Client bundle 与 CSS 约束）。
- 关键修复记录：Client 的 `translator(props.t)` 每次渲染新建函数曾导致 effect 依赖循环（DOM 测试发现），已用 `useMemo` 稳定并保持 effect 依赖安全；`GlossaryBook` 输入改为受控 `onInput` 以覆盖浏览器与测试；结构地图文件内部分优先函数/类/方法再常量；路线优先本地 import 模块；解析器避免把后续声明误算入上一无花括号表达式；缓存写前重新 mkdir 容错。

## 2. 验收结果

### npm ci + npm run check

- `npm ci --legacy-peer-deps`：added 72 packages，通过（package-lock.json 已生成；无 repo-local/link 依赖）。
- `npm run check`（`build && typecheck && typecheck:test && test`）：
  - Typert：写出 5 个产物（`typert.host.js/.d.ts`、`typert.remote-client.js/.d.ts/.d.ts.map`）；
  - Host tsc 产物 + Client esbuild bundle `lib/client.js` = 102 KiB（含注册 meta stylesheet）；
  - `typecheck`（Host+Client+test）0 错误；`typecheck:test` 0 错误；
  - 单测 **35 pass / 0 fail**（约 0.68s）。
- 完整命令输出副本：`audit-evidence-2026-12-26-p0/check-output.txt`。

### 隔离 DSH 0.4.0-alpha.1 实测

- 临时 DSH_HOME、临时 profile（bundles `@deepseek-ai/dsh-base,@deepseek-ai/dsh-web-app,@matter/dsh-code-explainer`，node_modules 链接本 worktree 插件，cordis.patch 固定 `modelMode: off`）、临时 Chrome profile + headless CDP；未改真实 `~/.dsh` profile、未改主 worktree 在途改动；验收后已清理临时目录/进程。
- 页面加载：插件激活正常，左侧栏出现「代码中文讲解助手」；`[data-slot-error]=0`；无插件 error；DSH 启动日志无插件 warning/error。
- 主面板：真实 Matter 文件夹 `plugins/dsh-bots`（135 文件/14 目录/60 核心入口文件）结构地图、`src/host/remote.ts` 文件卡片三档（详细档才展开）、段落卡片（BotAdminServiceDeps 97–125 行）与依据高亮、10 步逛一遍路线及跳转 `src/shared/constants.ts` 第 1 行、70 条术语表——全部通过（`main-panel-output.txt`、截图 02–09）。
- 右侧栏页面：从右栏 guide 入口「代码中文讲解助手」打开 `variant=sidebar` 面板（420px 右栏内真实渲染），加载同一真实目录与结构树——通过（`10-rightbar-panel.png`）。
- DSH 编辑器文件预览（真实 `documentPreviews` 扩展）：点击结构树 `remote.ts` 经 `sidebarRight.openResource(...,{params:{line}})` 打开真实右侧栏预览 tab；中文文件卡片 + 官方只读 CodeMirror（`[data-code-viewer]` 真实渲染）+ 65 段落卡片/29 术语 + 工具栏「结构地图与讲解」按钮均出现；段落卡片点击与依据行高亮触发 CodeMirror mark；在 CodeMirror 行内用浏览器 Selection 选中 `export class BotAdminService …` 触发选段讲解卡片（角色/依据 132–491 行/note）；点击工具栏按钮打开面板并定位到当前文件（`file` tab + 文件输入绝对路径）——全部通过（`rightbar-output.txt`、截图 10–15）。
- 磁盘缓存：临时 DSH_HOME cache 下生成 2 个 0600 JSON（`rules:rule-explainer-v1`，remote.ts 与 constants.ts，降级原因为 `未接模型：配置为 modelMode=off，使用基于结构规则的讲解。`）；二次打开 remote.ts 命中缓存显示「来自磁盘缓存」。
- **首次运行事故（如实披露）**：第一次隔离启动时用默认 `modelMode: auto`，打开主面板触发了真实模型链：DSH 默认 `deepseek-official/deepseek-flash` 对 `shared/constants.ts` 生成了一次真实模型讲解成功写入缓存；本地网关 `127.0.0.1:4320/v1` 返回空响应导致 remote.ts 的 DSH 请求 `max-tokens` 未完成并回退规则。发现后立即停止服务、删除缓存、在隔离 profile 固定 `modelMode: off`（并 `env -u MATTER_GATEWAY_KEY`）、重启清浏览器存储重跑；最终交付证据均来自规则降级，未再调用真实模型/网关。该一次真实模型调用已记录在 `audit-evidence-2026-12-26-p0/outputs.txt`。
- 宿主非插件 warning：右侧栏重排时控制台出现宿主布局 warning「Measure loop restarted more than 5 times」（reset 时连接重试 warning 为重启瞬间瞬态）；无 slot error/无插件异常；已记录于 outputs 与 run 日志。

## 3. 未做到 / 与 DSH 编辑器能力的差异（如实声明）

1. DSH 0.4 的编辑器是右侧栏只读 CodeMirror 文档预览；**没有**编辑器内联装饰/悬停 provider/CodeMirror 扩展注入/选区回调公开 API。因此：
   - 段落「悬停/点击」在右侧段落清单实现（悬停摘要浮卡、点击完整卡片），不是代码内逐 token 悬浮层；
   - 选段讲解通过浏览器 `window.getSelection()` 选中文字交 Host 定位，不读取 CodeMirror 内部 DOM、不注入装饰；
   - 术语首次出现标注为可点击行号清单，不在源码里内联变色/角标；
   - 行跳转复用官方 `params.line`/`revealLine`（0.6s 高亮）；独立面板内置只读源码行高亮用于无会话/全局面板场景。
2. 文件预览正文由本插件扩展接管代码后缀（viewer 菜单可切回内置「代码」纯查看器）；未修改官方 `ui-sidebar-documentpreview`/`ui-code-viewer`。
3. 原生目录选择器/桌面壳未自动化（不属于插件逻辑，headless 无法驱动）；隔离验收用临时工作区种子 + 右侧栏 guide + 结构树 `openResource` 完成真实 DSH 预览/会话链路。
4. 最终隔离验收固定 `modelMode: off` 以避免真实模型成本；DSH LLM 与本地网关真实调用链由 fake DSH LLM 与本地 fake OpenAI HTTP server 单测覆盖，未在最终证据中调用真实模型/网关。
5. P1（问题清单/改代码风险摘要）与 P2（随手问/影响分析）未实施，仅完整规格（含分期、验收、证据门槛、隐私成本、兼容性与风险）。

## 4. P1/P2 剩余项

- P1：检查/测试命令执行审批与权限、🟡/🔵 规则库、🔴 证据聚合（tsc/lint/test/日志）、中文问题卡片五字段、一键修白名单+diff 预览+回滚、改代码风险摘要（import 反向依赖/测试映射/风险等级）；验收标准见规格 §8.3。
- P2：随手问（多轮/引用/预算/降级）、影响分析（反向 import/测试/配置/入口引用、动态引用诚实标注、缓存）；依赖 P0 结构图/import 图；验收标准见规格 §9。

## 5. 改动范围与仓库状态

- 仅新增：`plugins/dsh-code-explainer/**`（忽略 node_modules/lib）与 `.agents/specs/2026-12-26-dsh-code-explainer-design.md`；未修改其他插件、主 worktree 在途改动、根配置/门禁/文档。
- 已在工作分支提交；不推送远程（除非协调者另行要求）。
