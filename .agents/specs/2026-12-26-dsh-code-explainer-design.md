# DSH 代码中文讲解助手（@matter/dsh-code-explainer）设计规格

- 日期：2026-12-26
- 状态：P0 已实现并完成隔离实测；P1 / P2 仅规格，未实施
- 基线：`main`（2026-12-26，含 S6/S7 DSH 插件与 llm-gateway）
- 交付目录：`plugins/dsh-code-explainer/`（包名 `@matter/dsh-code-explainer`，Cordis 行 id `dsh-code-explainer`）
- 证据：`plugins/dsh-code-explainer/audit-evidence-2026-12-26-p0/`

## 1. 目标与用户

目标读者是**不懂英文、不懂编程**的使用者：要在 DSH 里看懂代码「由哪些部分组成、各自干什么、彼此怎么配合」，并且能看出代码里**有证据的问题**。

原则：

1. **只读讲解，不改被讲解代码**。P0 不提供任何源码写入路径。
2. **每条结论带依据**：段落/文件/路线/术语均给出 1-based 行号范围或明确的结构依据，可点击跳转到代码。
3. **不猜**：本地结构解析为主；模型只能改写已解析对象的讲解文字，不能新增段落或改行号；无证据时写「依据不足，未判断」。
4. **降级必须可见**：模型不可用时仍能用，但文件卡片明确标「未接模型」并说明原因，不伪装成模型输出。
5. **成本与隐私可控**：优先用宿主已有模型能力；模型只收到脱敏后的结构摘要和短摘录，不收到整文件；缓存按文件内容 hash + 模型版本落盘。
6. **中文优先、面向非程序员**：大白话 + 生活化比喻 + 术语表；英文术语首次出现处给中文注释。

## 2. 名词与范围

| 名词 | 含义 |
|---|---|
| 文件中文卡片 | 打开/选中一个文件后展示的「一句话 / 打个比方 / 详细」三档讲解；详细档点击后才展开 |
| 段落卡片 | 函数/类/方法/类型/常量/导入/注释/代码段等已解析 block 的中文讲解：负责什么、何时被用到、和谁配合、依据行号 |
| 结构地图 | 中文树：项目 → 文件夹 → 文件 → 文件内主要部分；每层中文角色；入口/主干/边角徽标；可点击 |
| 逛一遍 | 从入口文件顺着本地 import 与主要段落生成的 5–10 步中文路线，每步带依据与代码位置 |
| 术语表 | 维护中的小型英文→中文白话词典；按文件列出首次出现行号与释义 |
| 选段讲解 | 在代码里用鼠标选中一段文字后弹出的中文卡片，映射到最紧的已解析段落 |
| 未接模型 | 文件卡片上的模型徽标状态：当前讲解由本地规则生成，不是模型生成 |

P0 范围（本项交付）：上述 6 项功能 + 独立面板 + 右侧栏页面 + 文件预览内嵌讲解 + 文件预览工具栏入口 + 磁盘缓存 + 规则降级 + owner-only Remote + 结构解析/路线/术语单测 + 隔离 DSH 实测。
P1 范围（仅规格）：问题清单与改代码风险摘要。
P2 范围（仅规格）：随手问与影响分析。

## 3. DSH 0.4 编辑器能力与真实扩展端口（已实测核对）

DSH 0.4.0-alpha.1 的「编辑器」是**右侧栏只读文档预览**：`@deepseek-ai/dsh-client-ui-sidebar-documentpreview`（文本/代码/Markdown/图片/PDF/HTML/Office/Excel 预览）配合 `@deepseek-ai/dsh-client-ui-code-viewer`（只读 CodeMirror 6），不是可编辑 IDE。安装版 `app.asar` 与源码核对结果：

| 公开端口 | 用法 | 本插件使用 |
|---|---|---|
| `ctx.documentPreviews.register(definition)` + keyed `sidebar.right.tab.document` 槽位 | 按文件后缀注册渲染器；`priority: 'extension'` 优先于内置 `code`（builtin）；`loading: 'text-pages'` / `'bytes-complete'`；`sourceLines` | **使用**：注册 `@matter/dsh-code-explainer/code` 接管代码后缀（见 §5.1），渲染体为 `DocumentBody` |
| `code.viewer` Component Factory（`renderFactorySlot('code.viewer', { code, path, wrap, partial, scrollportRef, onLoadFailure }, { fallback })`） | 复用官方只读 CodeMirror 高亮/搜索/复制；入参仅 code/path/wrap/partial/scrollportRef/onLoadFailure | **使用**：`DocumentBody` 通过 `renderFactorySlot` 渲染并透传 `scrollportRef`；失败或缺失时回退纯文本 `<pre>` |
| `sidebar.right.tab.document.actions`（list 槽，owner `{ absolutePath }`） | 文件预览工具栏贡献按钮 | **使用**：注册「结构地图与讲解」按钮，点击 `sidebarRight.openTab('code-explainer', { params: { path } })` |
| `ctx.sidebarRight.openResource(address, { params: { line }, revealIfOpened })` | 打开/聚焦文件预览并传 1-based 行跳转；`dsh-resource://file/session/<sessionId>/<path>` | **使用**：结构树/路线点击在编辑器打开文件并跳行；文档内依据跳转复用 `params.line` 与 `revealLine` |
| `ctx.sidebarRightTabs.register({ id, kind, patterns?, priority?, title, guide?, ... })` + `sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` | 注册右侧栏页类型、guide 入口与主体 | **使用**：注册 kind `code-explainer` 页面与 guide 卡片，主体为 `PanelView` |
| `sidebar.panellist`（list，需要 id/order/label）+ `main`（keyed） | 左侧栏入口 + 全局面板 | **使用**：独立主面板（无会话时也能用，适合等宽/浏览器场景） |
| `sidebar.right.tab.guide.entry` | guide 卡片（图标/标题/描述） | 仅用标准卡片（`guide` 定义），未自定义卡片 |
| `ctx.locale.register` / `ctx.slots` / `ctx.inject` | 文案、槽位、可选服务 | **使用** |

**不存在/未暴露的端口（不得假装有）**：

- 没有编辑器内联装饰（decorations）、hover provider、CodeMirror 扩展注入接口：`code.viewer` Factory 只接收 `code/path/wrap/partial/scrollportRef/onLoadFailure`，无装饰/悬停/选区回调参数。
- 没有可编辑写入接口；官方预览是只读的，本插件也保持只读。
- 没有从浏览器直接读文件系统的公开 API（文件读取必须走 Host）；本插件通过自己的 owner-only Remote 在 Host 侧读绝对路径/工作区。
- 没有“当前打开文件列表/当前 tab 选择变化”的跨插件公开回调；本插件的文件联动通过「打开文件时 documentPreviews 渲染体自动生效」与「结构树/工具栏调用 `openResource` / `openTab(params.path)`」实现。

因此 P0 的「编辑器旁讲解」采用**同屏文档渲染体扩展**（在文件预览正文区显示卡片 + 官方源码查看器 + 右侧讲解栏），而不是伪造编辑器内悬浮层；术语标注以「首次出现行号清单 + 跳转」实现；段落悬停/点击讲解在右侧「函数/段落讲解」清单实现；选段讲解通过浏览器 `window.getSelection()` 读取用户选中文字再交给 Host 定位，不读取 CodeMirror 内部 DOM 或估算位置。差异如实写入 README 与审计报告。

## 4. 总体架构

```text
plugins/dsh-code-explainer/
├─ package.json            @matter/dsh-code-explainer，dsh.bundle.patch / dsh.client / exports
├─ cordis.patch.yml        - insert: id dsh-code-explainer
├─ locale/{zh,en}.json     插件元数据
├─ src/shared/
│  ├─ remote-types.ts      DTO / 请求类型 / RemoteErrorDetailsMap augmentation
│  └─ glossary.ts          维护中的术语表（约 70 条，zh + 白话解释）
├─ src/host/
│  ├─ analyzer.ts          语言识别、文件分类、顶层段落解析（含 1-based 行号）、术语首次出现、选区定位
│  ├─ rules.ts             规则兜底文案（文件卡片 + 每个 block：负责/何时/伙伴/依据）
│  ├─ model.ts             DSH LLM 结构化适配 + 本地 OpenAI 兼容网关适配 + 脱敏 + 提示词 + JSON 校验
│  ├─ cache.ts             磁盘缓存（sha256 key、原子写、0600）
│  ├─ workspace-map.ts     中文结构地图（项目→目录→文件→文件内部分）
│  ├─ tour.ts              逛一遍路线（入口 → 本地 import → 主要段落）
│  ├─ explainer.ts         引擎编排：读文件、解析、模型链、降级、缓存、workspace map/tour/selection/source/status
│  ├─ remote.ts            `dshCodeExplainer` TypertRemoteService（全部方法 owner-only）
│  ├─ config.ts            schemastery Config
│  └─ index.ts             Host 入口（apply/name/Config/inject）
├─ src/client/
│  ├─ index.tsx            Client 入口：locale、Remote 挂载、槽位/页面/文档预览注册
│  ├─ runtime.ts           Remote 挂载状态、status、root、方法调用封装
│  ├─ copy.ts              界面 chrome 文案（zh/en）+ translator 回退
│  ├─ file-address.ts      `dsh-resource://file/...` 地址编解码与绝对路径解析
│  ├─ components/Basic.tsx 文件卡片三档、段落清单/卡片/悬停浮卡、术语清单/词典、只读源码高亮、结构树、选段卡片
│  ├─ components/DocumentBody.tsx 文件预览渲染体（同屏讲解 + code.viewer）
│  ├─ components/PanelView.tsx    独立面板（结构地图/逛一遍/文件讲解/术语表）
│  └─ explainer.css        仅 `.dsh-ce-*` 前缀 + `--dsw-alias-*` token
├─ scripts/                build.mjs（Typert + tsc + esbuild client）、generate-typert.mjs、typert-protocol-shim.d.ts
├─ test/                   35 个 node:test 用例（host/解析/缓存/模型/网关/选区/真实仓库文件/客户端 DOM/构建产物）
├─ README.md               使用、配置、能力边界与真实差距
├─ audit-evidence-2026-12-26-p0/  隔离实测证据
└─ audit-2026-12-26-p0-report.md  审查/验收报告
```

数据流：

```text
浏览器 UI（DocumentBody / PanelView）
  └─ 读取 workerFiles/DOM 展示（只读）
  └─ runtime（dshCodeExplainer Remote 已挂载）
        └─ Typert Remote（owner-only）
              └─ ExplainerEngine（Host）
                    ├─ fs 只读指定绝对路径/工作区根
                    ├─ analyzer.ts（结构 + 行号证据；不联网）
                    ├─ rules.ts（兜底中文文案）
                    ├─ model.ts：DSH ctx.llm/agentDefaultModel → 本地网关 /v1 → 不可用
                    └─ cache.ts（~/.dsh/cache/dsh-code-explainer）
```

## 5. P0 功能规格（已实现）

### 5.1 文件预览内嵌讲解（documentPreviews 扩展）

- 注册 id `@matter/dsh-code-explainer/code`，后缀：`ts,tsx,mts,cts,js,jsx,mjs,cjs,py,pyi,rs,go,java,kt,kts,swift,c,h,cc,cpp,cxx,hpp,hh,cs,rb,php,sh,bash,zsh,fish,sql,vue,svelte,graphql,gql,proto,html,htm,xml`；`priority: 'extension'`；`loading: 'text-pages'`；`wrap: true`；`sourceLines: true`。
- `DocumentBody` 布局：顶部文件中文卡片；下面双栏——左栏为 `code.viewer`（官方只读 CodeMirror，经 `renderFactorySlot`；不可用/加载失败回退 `<pre>` 纯源码，并标「代码高亮组件不可用，已回退为纯文本源码」）；右栏为「函数/段落讲解」与「术语中文注释」。窄屏（≤900px）单栏。
- 文件卡片三档：`role="tablist"` 三个 tab「一句话 / 打个比方 / 详细」，默认「一句话」；只有「详细」激活时才渲染详细长文（`data-ce-detail-expanded`）；模型徽标：有模型时「已接模型 · provider/model」，降级时「未接模型」；命中磁盘缓存时显示「来自磁盘缓存」；卡片底部「依据：第 1–N 行（文件整体）· 点击跳到代码」可点击。
- 段落清单：每项显示类型、名称、行号范围；`onMouseEnter/onFocus` 显示摘要浮卡（role="tooltip"，role 摘要 + 依据，`pointer-events:none` 不抢交互）；点击展开完整中文卡片（role="dialog"）：负责什么、何时被用到、和谁配合、规则/模型分类徽标、可点击「依据：第 a–b 行（点击跳到代码）」；× 关闭。
- 依据跳转：优先调用捕获的 `code.viewer` `revealLine(startLine)`，并调用当前 tab `actions.openResource(resourceAddress, { params: { line } })` 让官方预览记录导航并滚动/高亮（CodeMirror 0.6s 渐隐高亮）；若 viewer 尚未就绪仍由官方 `navigation.params.line` 生效。
- 术语中文注释：列出本文件术语首次出现行号 + 英文术语 + 中文 + 白话解释 + 全文出现次数；点击跳到该行。
- 选段讲解：在源码容器 `onMouseUp` 读取 `window.getSelection().toString().trim()`（2–2000 字符，同一选区去重）→ `explainSelection({ path, selectedText })`；Host 在全文定位选中文字首处，计算行范围，取最紧覆盖 block；显示选段卡片（选区引用、负责/何时/伙伴、依据、note 说明选区落在哪个 block 范围 / 多次出现定位说明 / 空白差异说明）；支持关闭与依据跳转；无覆盖 block 时给出基于选区行号的诚实回退文案。
- 降级：Remote 未连接/调用失败显示错误条 + 重试，不崩溃；源码仍尽量显示；`slot entry crashed` 必须为 0；文档预览头部查看器菜单允许切回内置「代码」查看器。

### 5.2 独立面板（主面板 + 右侧栏页面）

- 主面板：`sidebar.panellist`（id `code-explainer`, order 45，label「代码中文讲解助手」）+ `main` key `code-explainer`；无会话也可用（用于浏览器/隔离验收/免会话查看）。
- 右侧栏页面：`sidebarRightTabs.register({ id:'@matter/dsh-code-explainer/panel', kind:'code-explainer', priority:'extension', title, guide:[{ id:'code-explainer', order:35, title, description }] })` + `sidebar.right.pane.tab` key；接收 `params: { path? }`；在会话中 `onOpenLocation` 调用 `sidebarRight.openResource(sessionFileAddress(sessionId, path), { params: { line }, revealIfOpened: true })`，返回 true 则不在面板内联打开；失败/无会话时内联切到文件讲解。
- 顶部：标题「代码中文讲解助手」、副标题「把代码讲成人话：只读讲解，不改代码」、Host 状态胶囊（`data-ce-runtime-phase`：ready / connecting / unavailable；模型模式：关闭模型=规则讲解，自动=DSH 模型→本地网关→规则降级）；根目录输入框 + 「加载这个目录」按钮（绝对路径校验；会话中默认预填 `workingDirectory` 或 session cwd）。
- 4 个 tab：
  1. **结构地图**：加载后显示统计（文件/目录/核心入口数、截断、已跳过目录）与中文树；节点：目录（展开/收起按钮、中文角色、徽标、子节点）、文件（名称、徽标、中文角色、行数、文件内部分子节点）、文件内部分（第 a–b 行 · 类型，点击带行号打开）；点击文件/部分→`openLocation`；根目录 / `.git`、`.hg`、`.svn`、`node_modules`、`.pnpm-store`、`.turbo`、`.next`、`.nuxt`、`coverage`、`dist`、`build`、`out`、`target`、`.cache`、`.parcel-cache`、`__pycache__`、`.venv`、`venv`、`.idea`、`.vscode`、点开头目录跳过；符号链接跳过；二进制/锁文件跳过；单文件读取分析上限 262144 B；`maxDepth` 默认 5（1–12），`maxFiles` 默认 180（10–500），每文件部分默认最多 6 个（优先函数/类/方法，再导出/类型，再代码段，最后常量），截断时 `stats.truncated=true` 并显示；目录角色基于目录名映射（src/plugins/packages/docs/test/scripts/assets/…）与子节点构成；文件角色与徽标来自 `analyzer.classify`（入口/主干/边角 + 中文理由）。
  2. **逛一遍**：切换即按需生成（按钮也可重试）；5–10 步（`maxSteps` 5–10，默认 10）：入口文件识别规则见 §6.2；第 1 步入口主函数/主导出，随后沿入口本地相对 import（解析 `.ts/.tsx/.js/.jsx/.mjs/.cjs/.py` 与 `/index.*`、`__init__.py`）逐个模块的主函数/类/导出，再补入口其他主段落、导入模块额外段落、必要时补齐到至少 5 步（用 imports/基础块）；无常规入口时按导出数/代码量列主要文件并给 note「未识别到常规入口文件…」；无代码文件时 `steps=[]` + note；每步含 order/title/description/evidence（`第 a–b 行 · 文件名`）/path/startLine/endLine/kind；点「跳到这一步的代码」走 `openLocation(path, startLine)`（面板内联高亮或打开 DSH 编辑器带行）。
  3. **文件讲解**：文件绝对路径输入 + 「加载文件讲解」；加载 `getFileCard` 与 `getFileSource`；展示文件卡片（同 5.1）、段落清单/卡片（同 5.1）、术语首次出现清单、内置只读带行号源码（`SourceLines`，最多显示 2000 行，超出/截断提示），点段落/依据/术语行在源码中高亮并滚动到首行；会话中存在「在 DSH 编辑器中打开」按钮（带当前高亮行）。错误/加载/空态齐全；路径非绝对报错。
  4. **术语表**：`getGlossary`（失败回退本地内置表并显示表），搜索框按英文/中文/释义过滤（`onInput` 受控输入），表格列：英文术语/中文/白话解释；70 条。
- 响应式：窄屏（≤900px）单栏；`prefers-reduced-motion` 禁用过渡/动画；`pointer: coarse` 提高按钮最小高度；所有交互控件 `:focus-visible` 描边；颜色全部 `--dsw-alias-*`/`--dsh-*` token，无字面 hex/rgb/hsl；不写 `document.body`/全局 DOM/不 import Harness Client 包。

### 5.3 模型生成、降级与缓存

- 模型链（仅 `modelMode: 'auto'`）：
  1. **DSH 现有 LLM**（`useDshModel: true`，默认）：按 `dsh-mail` 同款结构化适配调用 `ctx.get('llm')` 与 `ctx.get('agentDefaultModel')`：`listProviders/listModels/prepareCall/stream`，默认选中 `currentSelection()` 的 provider/model，否则首个有模型的 provider；`purpose: 'code-explainer'`（声明 `LlmRequestPurposeMap`）；推理档取模型声明中最低（off）；`maxTokens` 1536（限制 256–4096）；超时 `dshModelTimeoutMs` 默认 45s；只接受 text-delta/block-start(text)/finish(stop)；拒绝 tool-call / 截断(max-tokens) / aborted / 错误。
  2. **本地 OpenAI 兼容网关**：默认 `http://127.0.0.1:4320/v1`（`gatewayUrl`，末尾自动补 `/v1`）；Bearer key 只从环境变量 `gatewayKeyEnv`（默认 `MATTER_GATEWAY_KEY`）读取，不进配置/日志/缓存/界面；先用 `GET /v1/models` 探活并选 `gatewayModel`（空则第一个），再 `POST /v1/chat/completions`（temperature 0，max_tokens 1536，stream false）；超时 `gatewayTimeoutMs` 默认 20s；校验 `choices[0].message.content` 非空；错误分类为稳定原因串（`gateway-key-missing`、`gateway-unreachable`、`gateway-models-http-<status>`、`gateway-chat-empty-response`、`gateway-invalid-json` 等）。
  3. **规则降级**：两者不可用/失败/输出校验失败 → `model = { provider:'rules', model:'rule-explainer-v1', isModel:false, label:'未接模型' }`；`degradedReason` 写入失败原因链（如 `未接模型：dsh:dsh-llm-finish:max-tokens；gateway:gateway-chat-empty-response；已降级为基于结构规则的讲解。`，或 `未接模型：配置为 modelMode=off，…`）；`modelMode:'off'` 直接规则，不探测模型、不发网络请求。
- 提示词与输出：
  - 只发结构摘要 + 每 block 的首行脱敏摘录，总 prompt ≤ 约 6000 字符：文件名（不含完整绝对路径）、语言、总行数、分类角色/依据、导入前 12、导出前 20、最多 36 个已解析 block（id/kind/name/行号范围/签名/首行摘录）；**不发整文件、不发凭据**。
  - 脱敏 `redactSensitive`：`vk-…`、`sk-…`、`Bearer …`、`api_key/secret/password/token: '...'`、40+ 位十六进制串 → `[redacted]`。单测断言真实密钥样例不出现在 prompt。
  - 系统提示要求严格 JSON `{oneLiner,analogy,detail,blocks:{<blockId>:{role,whenUsed,partners}}}`，只用给定 blockId，中文白话，禁止猜测；`parseModelExplanation` 去掉代码围栏、截取首个 `{` 到末个 `}`、校验三字段非空且有界（160/260/1400 字符）、`blocks` 仅接受已存在 blockId（未知忽略）、字段截断（320/320/240），`partners` 接受字符串或字符串数组；**证据行号始终由分析器拥有，模型不能改 startLine/endLine/evidence/kind**；未提供的 block 保留规则文案并标 `classifiedBy:'rule'`；校验失败整体回退规则并记 `dsh:invalid-json` / `gateway:invalid-json`。
- 缓存（`src/host/cache.ts`）：
  - 目录：`cacheDir` 非空用它；否则 `dshPath({ category:'cache' }, 'dsh-code-explainer')`（即 `$DSH_HOME/cache/dsh-code-explainer`，默认 `~/.dsh/cache/dsh-code-explainer`）；目录 0700，文件 0600；不存源码，只存讲解 DTO。
  - key：`sha256(contentHash + '\n' + modelIdentity + '\n' + promptVersion + '\n' + analysisVersion)`；`contentHash = sha256(文件文本 UTF-8)`；`modelIdentity`：`dsh:<provider>/<model>` / `gateway:<baseUrl>|<model>` / `rules:rule-explainer-v1`；`promptVersion=1`、`analysisVersion=1`（常量 `EXPLAINER_PROMPT_VERSION/ANALYSIS_VERSION`）。
  - 条目 schema `{ version:1, contentHash, modelIdentity, path, dto }`；读取校验 version/字段与 `entry.path === 请求 path`、hash、modelIdentity 一致否则 miss；写入 temp 文件 + `renameSync` 原子替换，失败静默清理 temp（不使讲解失败）；读失败/损坏忽略并覆盖；命中返回 `fromCache: true`（保留原 generatedAt），卡片显示「来自磁盘缓存」。
  - 模型回退链下只有在模型成功后才写对应模型身份的缓存；全都失败则写 rules 身份缓存（下次在模型仍不可用时也能命中；若模型恢复则按新身份 key 未命中 → 重新尝试模型并写新条目）。

### 5.4 规则兜底文案

- 文件卡片：`ruleSummary` 基于文件名/上级目录/分类 kind/理由/导入导出/主要 block 行号生成 oneLiner/analogy/detail；不同 kind（entry/code/test/config/style/doc/data/asset/build/unknown）有专门的中文模板与比喻；`detail` 列出行数、语言中文名、分类依据、导入/导出数量与名字、主要部分（block 名/类型/行号范围，最多 8 条，超出注明）、首末函数/类行号范围；≤1200 字符。
- block 卡片：按 kind 给出 role（函数/方法/类/类型/常量/导出/注释/代码段/导入/顶部说明；带依据行号范围与签名摘录）；`whenUsed` 基于同文件其他 block 对它的引用（`references`/`usedBy` 带行号）、export 行号、入口 apply 约定（入口文件导出函数名 `apply/main/start/run`）或「文件内未发现直接引用」的诚实说明；`partners` 由本 block 内实际引用到的其他 block / 导入名 / 类内方法生成（带行号），无则空列表（UI 显示「暂无」）；所有规则文案均带「依据：第 a–b 行」。单测覆盖样例与真实 `plugins/dsh-bots/src/host/*.ts`。

### 5.5 远程接口（Host `dshCodeExplainer`，全部 owner-only）

错误码常量 `EXPLAINER_ERROR_CODES`：`code-explainer/invalid`（参数非法）、`not-found`、`too-large`、`unsupported`（二进制/目录/非普通文件）、`forbidden`（非 owner）、`unavailable`（其他 IO/服务失败）；`RemoteErrorDetailsMap` 已扩展 details 形状；每个方法首行 `requireOwner()`（`principalOf(this.ctx.invocation) !== undefined` → forbidden）。

| 方法 | 请求 | 返回 | 说明 |
|---|---|---|---|
| `getFileCard` | `{ path: 绝对路径, sessionId? }` | `FileExplanationDto` | 解析+模型/降级+缓存；文件不存在/目录/二进制/超过 `maxFileBytes` 映射稳定错误 |
| `explainSelection` | `{ path, selectedText }` | `SelectionExplanationDto` | 复用文件卡片（含模型增强）并定位最紧覆盖 block；选段卡片 DTO |
| `getFileSource` | `{ path, maxBytes? }` | `FileSourceDto` | 只读源码预览，截断安全（maxBytes 夹在 1024..maxFileBytes），二进制/目录拒绝 |
| `getWorkspaceMap` | `{ root, maxDepth?, maxFiles? }` | `WorkspaceMapDto` | 结构地图；root 必须存在且为目录 |
| `getTour` | `{ root, maxSteps? }` | `TourDto` | 5–10 步路线 |
| `getGlossary` | — | `GlossaryListDto` | 术语表 |
| `getStatus` | — | `ExplainerStatusDto` | 模型模式、网关 key 是否配置（只布尔）、缓存目录、版本、DSH LLM 可用性 |

DTO 全部 JSON-safe、camelCase、epoch ms、只含讲解所需字段；不暴露凭据/完整环境/会话日志。路径参数校验非空 ≤4096、无 NUL、必须是绝对路径（Client 负责把 session 相对路径用 workingDirectory/session cwd 解析成绝对路径后再传）。

### 5.6 Host 入口与配置

- `src/host/index.ts`：`name='dsh-code-explainer'`、`inject=[]`（可选服务惰性读取，缺失不阻止激活）、`Config`、`apply(ctx, input)`；`apply` 只在 activation 解析配置并在请求时读盘（不在激活时扫描文件）；`llm`/`agentDefaultModel` 通过 `ctx.get` 惰性读取，缺失时走网关/规则降级；`enabled:false` 直接退出。
- `Config` 字段（默认值）：`enabled=true`、`modelMode='auto'`、`useDshModel=true`、`gatewayUrl='http://127.0.0.1:4320/v1'`、`gatewayModel=''`、`gatewayKeyEnv='MATTER_GATEWAY_KEY'`、`cacheDir=''`、`maxFileBytes=262144`、`maxBlocksPerFile=120`、`dshModelTimeoutMs=45000`、`gatewayTimeoutMs=20000`。
- Client `inject=['slots','locale']`，其余（`remote`、`documentPreviews`、`sidebarRightTabs`、`sidebarRight`）用 `ctx.inject` 惰性挂载；Remote 挂载失败显示不可用并保留重试；所有注册/locale/监听都在 `ctx.effect`/`ctx.inject` 生命周期内清理；Client bundle 不 import 任何 Harness Client/私有包。

## 6. 结构与解析规则（P0 已实现）

### 6.1 解析器（`analyzer.ts`）

- 行号一律 1-based；`contentHash` 为文本 UTF-8 SHA-256；语言按后缀表（ts/tsx/js/jsx/py/rs/go/java/kt/swift/c/cpp/cs/rb/php/sh/sql/vue/svelte/graphql/proto/json/yaml/toml/md/css/html/xml/csv/二进制等）。
- JS/TS(X)：括号配对扫描块尾（忽略行注释/块注释/字符串内容）；处理 header 注释、import 组（`import`/`require`/`export … from`）、函数声明（含 async/generator，导出标记）、箭头/函数表达式 const/let/var、class 及其方法（方法名 `Class.method`）、interface/enum/type、export default/export 清单、常量、文档注释（向上附着到声明，计入 block startLine）、独立注释块、剩余语句按空行分段的 section；顶层声明仅取缩进 ≤1 的行，类方法在类体内单独扫描。
- Python：模块级 `def`/`async def`/`class` 按缩进求块尾（含装饰器/文档注释），顶层名字计为导出，import 组/注释同样处理。
- 每个 block 拥有稳定 id `b<start>-<end>-<kind>-<slug(name)>`（重复加序号）、`startLine/endLine`、`signature`（≤140 字符）、`exported`；同文件内按名字边界匹配其他 block 名字生成 `references`（带行号，最多 8 个）。
- 文件分类 `classify()`：先 test（`test/tests/__tests__` 或 `*.test.*`/`*.spec.*`）→ config（package.json/tsconfig*/cordis.patch.yml/*.config.*/.env*/.yaml/.toml/.ini/点文件）→ style（css/scss/less）→ doc（md/txt/rst/markdown）→ data（json/csv/tsv/xml）→ asset（二进制/图片/html/svg）→ build（dist/build/generated/out，不在 src 下）→ entry（文件名 index/main/app/server/cli/entry/bin 且有导出/代码/位于 bin）→ code（有函数/类：核心；仅类型：类型约定 peripheral；否则辅助 peripheral）→ unknown。理由均写明路径/文件名/行号证据；badges 为 `entry/core/peripheral`。
- 术语命中 `findGlossaryHits`：对术语表逐项用 `(?<![A-Za-z0-9_$])term(?![A-Za-z0-9_$])` 全文匹配，记录首次出现行号与总次数，按行号排序最多 30 条。
- 选区定位 `locateSelection`：全文查找选中文本（ISO 行尾归一化），返回首处起止行、出现次数、最紧覆盖 block；未命中时按首行文字尝试定位并标 `occurrenceCount=0`；`explainSelection` 只有在选中文字确有证据（全文命中或目标行含首行文字）时才匹配 block，否则诚实回退。

### 6.2 结构地图与路线细则

- 结构地图：`buildWorkspaceMap` 见 §5.2；目录/文件排序目录优先、名称 localeCompare；节点 id 为相对 POSIX 路径（文件内部分加 `#section:<blockId>`）；文件节点 `children` 为选取的部分（按函数/类优先排序截取后按原行号顺序展示）；`stats.files/directories/codeFiles/truncated/skipped`；`maxFiles` 到达后跳过剩余文件并置 truncated。
- 路线：`walkCodeFiles` 跳过测试/夹具/dist/build/coverage/node_modules/out/target 与 `.d.ts`、`.test.*`/`.spec.*`、二进制、>262144 B 文件、最多 400 个代码文件；入口候选文件名 `index|main|app|server|cli|entry|bin|__main__` + 有导出/代码；评分偏好浅层、`/host/index|main`、`/src/index|main`，降低 `/client/` 权重；同分按路径排序。分析后步骤按 §5.2；每条 `description` 明确带「依据：第 a–b 行」，`evidence` 字段为 `第 a–b 行 · 文件名`；所有步骤路径必须真实存在（单测断言）。无入口/无代码时如实给 note，不伪造步骤。

## 7. 界面文案、无障碍与视觉规范

- 可见 chrome 文案走 `ctx.locale.register('codeExplainer', { zh, en })`，组件用 locale 提供的 `t`；内置 zh 兜底，英文只覆盖界面 chrome；功能讲解内容按产品定位为中文（`oneLiner/analogy/detail` 等）。
- 所有控件可键盘操作：按钮/tab/树节点/清单项使用 `<button>`/role=tablist/role=tab aria-selected/aria-expanded/role=tooltip/role=dialog/role=alert/role=status；焦点可见；模态卡片有 aria-label 与关闭按钮；悬停卡片 pointer-events:none 且点击后才打开完整卡片（触屏友好）；源码区可聚焦滚动。
- 视觉：仅 `--dsw-alias-*` / `--dsw-elevation-panel` / `--dsw-radius-md` / `--dsw-font-family` token；无字面颜色；响应式单栏；reduced-motion/coarse-pointer；构建脚本强制检查 CSS 不得含全局选择器、字面颜色、可执行内容、`</style>` 等。
- DOM 标记（用于单测/验收）：`[data-ce-panel]`（`data-ce-panel-variant`、`data-ce-runtime-phase`、角色 tab 按钮 `data-ce-panel-tab`/`aria-selected`、内容 `data-ce-panel-content`）、`[data-ce-document]`（`data-ce-document-path`、`data-ce-document-phase`）、`[data-ce-file-card]`（`data-ce-content-hash`、`data-ce-model-state=model|fallback`、`data-ce-model-label`、`data-ce-from-cache`、`data-ce-tab`、`data-ce-one-liner`、`data-ce-analogy`、`data-ce-detail-expanded`、`data-ce-degraded-reason`、`data-ce-evidence`）、`[data-ce-block-list]`/`[data-ce-block-item]`/`[data-ce-hover-card]`/`[data-ce-block-popover]`/`[data-ce-block-card]`/`[data-ce-block-role]`/`[data-ce-block-when]`/`[data-ce-block-partners]`/`[data-ce-block-evidence]`/`[data-ce-classified-by]`、`[data-ce-selection-card]`/`[data-ce-selected-text]`/`[data-ce-selection-role]`/`[data-ce-selection-when]`/`[data-ce-selection-partners]`/`[data-ce-selection-evidence]`/`[data-ce-selection-note]`、`[data-ce-tree-kind]`/`[data-ce-tree-file]`/`[data-ce-tree-leaf]`/`[data-ce-tree-path]`、`[data-ce-tour-step]`/`[data-ce-tour-jump]`/`[data-ce-tour-evidence]`、`[data-ce-glossary-book]`/`[data-ce-glossary-term]`/`[data-ce-glossary-hit-btn]`、`[data-ce-source-lines]`/`[data-ce-line]`/`[data-ce-highlight=true]`、`[data-ce-document-action]`、`[data-ce-root-input]`/`[data-ce-load-root]`/`[data-ce-file-input]`/`[data-ce-load-file]`/`[data-ce-load-tour]`。

## 8. P1：问题清单与改代码风险摘要（仅规格，未实施）

### 8.1 问题来源与证据门槛

- **证据流**（全部 Host 侧本地执行/读取，仅 owner 触发；P1 不自动运行任何命令）：
  1. 静态检查：`analyzer` 的结构规则（如空 catch、未使用变量候选、TODO/FIXME 等仅作为线索，不能单独定 🔴）；类型检查（项目 `tsconfig` / `package.json` scripts 的 `tsc --noEmit`、`npm run typecheck`）；lint（配置存在的 `eslint`/`biome` 等）需用户点击「运行检查」后执行；执行前展示将运行的命令与工作目录，执行在 Host/沙箱按 DSH 权限（只读/workspace-write）限制，输出截断。
  2. 测试：`npm test`/`node --test`/`vitest` 等，仅用户显式触发；记录命令、退出码、stdout/stderr 末尾摘要，失败用例对应文件与断言行（若输出可定位）。
  3. 运行日志：用户粘贴或指定日志文件，按规则关联错误行/堆栈文件路径；不做外部抓取。
- 严重度：
  - 🔴 **必须有问题证据**：可由编译器/类型检查器错误、测试失败断言、lint error、运行日志/堆栈定位到当前文件（或明确关联文件）并带原始输出摘要 + 行号（若有）。**没有工具证据不得标 🔴**；规则启发式最高只能 🔵 或 🟡 且注明「待验证」。
  - 🟡 **风险**：结构/调用分析能证明的潜在风险（例如 `await` 漏用、错误被吞的空 catch、外部输入未校验且流向危险调用），必须给代码行号范围 + 推理依据；标「风险」而非「已发生错误」。
  - 🔵 **建议**：可维护性/命名/重复/测试覆盖/结构拆分建议，必须给行号范围与理由。
- 每条问题卡片字段（全中文）：`哪里不对`（事实 + 证据来源+行号/日志片段）、`后果`（对用户/程序行为的影响，避免恐吓与猜测）、`严重度`（🔴/🟡/🔵）、`怎么改`（可操作的中文步骤/代码位置）、`能否一键修`（`可自动修复（展示 diff 后确认）` / `否，需要人工判断` / `仅格式化类` 等；P1 默认没有自动应用的修复，按钮仅打开 diff 预览，用户确认才写；每类允许的一键修必须有确定性规则与测试，且改动前备份/diff/可撤销）。
- 分组与过滤：按文件/严重度/来源筛选；计数摘要；空态说明「尚未运行检查」而非伪造 0 问题；检查失败（命令不存在/超时/权限不足）单列为「检查未完成 + 原因 + 重试」，不当作通过。

### 8.2 改代码风险摘要

- 针对当前文件或选中文件：
  - 基于 P0 的本地 import 图（反向依赖）、结构地图、路由/配置引用、测试文件映射（`*.test.*`/`*.spec.*` 对源文件名的映射）计算**受影响文件清单与行号证据**；标注入口/主干/边角、被多少模块引用、是否有对应测试。
  - 风险等级：高（入口/被多个模块引用/无测试覆盖/存在未解决的 🔴 证据）/ 中（核心文件、有部分测试）/ 低（边角/文档/样式/仅类型）；每个等级必须解释理由并给证据行号，不输出无依据分数。
  - 显示「改动前建议」：先补测试/先跑哪些命令/需要同步修改的调用点列表（带行号可跳转）；与 P1 问题清单联动。
- 写代码边界：P1 的「改代码」只限用户在 diff 预览中确认的低风险确定性修复（如补类型注解、去掉未使用导入、加 await 等白名单），每次写前读取最新内容 hash 防过期，写后重新运行相关检查；模型不得直接改文件；默认只给出修改建议。P1 需单独评审 host 写权限与审批策略后再实现。

### 8.3 P1 验收标准

- 用假诊断夹具（tsc/lint/test/日志）验证：所有 🔴 条目必含来源命令+原始证据摘要；无证据输入不产生 🔴；🟡/🔵 每条带行号依据；检查失败不伪装通过；一键修默认只预览 diff，确认后写入并重新运行检查；风险摘要给出受影响文件与依据；全程 owner-only；不影响 P0 只读行为（P0 模式下不执行命令）。

## 9. P2：随手问与影响分析（仅规格，未实施）

### 9.1 随手问

- 入口：面板与文档预览的「随手问」输入框/按钮；默认上下文 = 当前文件路径 + 选区/当前 block（若有）+ P0 文件卡片与结构地图摘要；用户可用自然语言问「这个函数什么时候会被调用？」「改这一行会影响哪些文件？」（后者转影响分析）。
- 回答必须带可点击依据行号；模型只基于提供的结构摘要/片段回答；无依据时回答「根据当前结构未发现证据」，禁止编造；模型不可用时显示「未接模型：无法生成问答，仍可查看结构地图/段落卡片」，不伪造答案。
- 多轮上下文只保留最近 N 轮与引用位置；不写会话日志、不注册 agent 工具；缓存问答可选（按问题+上下文 hash+模型版本，P2 评审）；每次调用有 token 预算与超时；隐私同 P0（只发脱敏结构/选区片段）。

### 9.2 影响分析

- 对当前文件/选区/符号：构建工作区内反向引用（本地 import/require、动态 import 可识别部分、测试文件映射、配置文件引用、入口/路由注册调用点），输出中文影响清单：`直接影响文件（带行号）`、`间接影响（2 跳内）`、`测试覆盖`、`入口/发布面`，每项证据行号可跳转；复用 P0 的 import 图并缓存按目录 mtime/内容 hash。
- 与 P1 风险摘要共享计算但范围更广（跨文件）；对无法确认的动态引用明确标「未确认（动态引用/字符串拼接）」，不猜。
- 验收：真实 Matter 样例（`plugins/dsh-bots/src/host/remote.ts` 等）反向 caller 列表与 `grep` 结果对照一致（或差异说明）；每项有证据；限制扫描上限并显示截断；不能修改代码。

## 10. 分期与验收

| 阶段 | 内容 | 状态 | 验收 |
|---|---|---|---|
| P0 | 6 项功能 + 面板/右栏/文件预览扩展/工具栏入口/Remote/缓存/规则降级/文档/测试 | **已实现** | `npm ci && npm run check` 全绿（35 tests）；隔离 DSH 0.4.0-alpha.1 加载插件 active 无 slot error/crash，真实 Matter 文件验证并留 audit-evidence（截图+文本）；代码只读；不修改其他插件/主 worktree 在途改动；详见审计报告 |
| P1 | 问题清单（🔴/🟡/🔵 + 五字段 + 一键修门禁）+ 改代码风险摘要 | 仅规格 | 见 §8.3；需单独评审命令执行权限与写入审批后再排期 |
| P2 | 随手问 + 影响分析 | 仅规格 | 见 §9；依赖 P0 结构/import 图；需模型预算与隐私评审 |

P0 具体验收清单：

1. 打开代码文件（documentPreviews 扩展）看到中文卡片三档（详细才展开）、官方只读 CodeMirror 同屏、段落清单/术语清单；卡片标「未接模型」当模型不可用时。
2. 悬停/点击段落出现中文卡片（负责什么/何时被用到/和谁配合/依据行号可跳转）；选段讲解通过浏览器选区触发并弹卡片；依据点击能跳转/高亮。
3. 术语表维护 + 文件首次出现行号清单可跳转。
4. 结构地图中文树每层有中文角色和入口/主干/边角徽标，点击节点打开文件/跳到行（主面板内联源码高亮；会话中打开 DSH 编辑器并带行）。
5. 逛一遍 5–10 步，每步有依据与跳转链接。
6. 本地解析 + 模型链（DSH LLM→本地网关）+ 降级 + 磁盘缓存 key 规则 + 不改代码；只读；owner-only。
7. `npm ci` + `npm run check` 全绿；隔离 DSH 实测证据保留；清理临时环境。

## 11. 隐私、成本与安全边界

- **读取范围**：Host 只读取请求的单个文件或用户指定根的目录树（结构地图/路线），拒绝相对路径、目录冒充文件、二进制/超大文件；不遍历工作区之外路径；不读取 `node_modules`/隐藏/构建目录；不把读取内容写入源文件。
- **模型出站**：仅 `modelMode:auto` 时发生；只出站结构摘要 + 脱敏短摘录（≤约 6000 字符），绝不出站整文件、凭据、环境变量、配置密钥；脱敏测试覆盖 `sk-`/vk-/Bearer/键值/长 hex。
- **本地网关**：默认 127.0.0.1:4320/v1；Bearer key 仅来自环境变量；不写配置/日志/缓存/UI。
- **缓存**：仅本地磁盘，只存讲解 DTO（不含源码），目录 0700 文件 0600 原子写；用户可删目录；`cacheDir` 可配置。
- **权限**：Remote 方法全部要求 owner（`principalOf(ctx.invocation) === undefined`），非 owner 返回 `code-explainer/forbidden`；不注册模型工具、不写会话日志、不加入 agent preset/system prompt；浏览器不直接读文件系统。
- **成本**：按文件一次模型调用（≤1536 max_tokens，输入 ≤约 6000 字符）；缓存命中不调用模型；`modelMode:'off'` 零模型成本；每个文件仅用一个模型身份缓存，换模型/改内容才重新生成；无后台轮询/定时模型调用。隔离验收固定 off 避免费用；默认 auto 在生产按用户已配置模型/网关产生调用。
- **威胁模型**：恶意文件内容只能通过短摘录进入模型提示（已限制长度/脱敏），模型返回只能得到有界字符串并绑定已有 blockId；文件名/签名不参与 shell 执行；模型返回不写入源码；Host 读取不跟随符号链接（结构地图跳过符号链接）；路径穿越通过 `resolve` + 绝对路径校验阻断（P0 读取单文件接受用户指定绝对路径，属 owner 本机文件读取能力；不向非 owner 暴露）。

## 12. 与现有 DSH 插件架构的兼容性

- **遵循现有范式**：Host 入口导出 `name/inject/Config/apply`（同 dsh-bots/dsh-calendar）；Remote 用 Typert `TypertRemoteService` + `@Remote` + 生成产物（同 dsh-bots，`generate-typert.mjs` 隔离临时 workspace 运行官方 generator；`exports ./typert ./remote ./types`）；DTO 共享在 `src/shared/remote-types.ts`；Client 为 ModuleLoader lazy factory（`window.__ModuleLoader__.load` + `meta().stylesheets`），不 import `@deepseek-ai/dsh-client-*`，react/react-dom/jsx-runtime/zod 由宿主模块表提供（同 dsh-bots build 约束）；locale 通过 `ctx.locale.register`；槽位全部 `ctx.slots.inject` + `ctx.effect` 生命周期；CSS 仅 `--dsw-alias-*` token 且前缀 `dsh-ce-`。
- **配置与激活**：`inject=[]` Host/`['slots','locale']` Client，缺少 `llm`/`gateway`/`remote`/`documentPreviews`/`sidebarRightTabs` 时降级或不注册对应表面，不让插件抛错；`enabled:false` 不注册 Remote；不依赖其他插件（不依赖 dsh-bots、dsh-mail、dsh-calendar 运行）；不改其他插件包、`cordis.patch.yml` 只新增自己的 insert 行；不修改主 worktree 在途改动（独立 worktree + 分支）。
- **不重复造轮子**：文件读取/资源模型沿用官方 `documentPreviews`/`code.viewer`/`sidebarRight`/`workspaceFiles` 语义；`file-address.ts` 仅按官方 `dsh-util-workspace-path` 规则在插件内 vendor 编解码，避免 import Harness Client 包；数据/源码/缓存事实各自唯一出处（代码/规格/README/证据不重复事实清单）。
- **版本目标**：`engines.dsh >=0.4.0-alpha.1`、Node ≥24；依赖 `@deepseek-ai/cordis 4.2.1`、`@deepseek-ai/schemastery 3.20.2-alpha.3`、`@deepseek-ai/dsh-typert-protocol 0.4.0-alpha.1`、`@deepseek-ai/dsh-home-paths 0.4.0-alpha.1`、`@deepseek-ai/dsh-error 0.4.0-alpha.1`、`zod 4.6.6`；devDeps 用 `@deepseek-ai/dsh-llm 0.4.0-alpha.1`、`@deepseek-ai/dsh-typert-generator 0.4.0-alpha.1`、Typescript 5.9.3、esbuild 0.28.2、tsx 4.23.16、jsdom 26、React 19.3。
- **升级注意**：若 DSH 将来公开编辑器装饰/hover/选区 API，`DocumentBody` 可替换为内联扩展而不改 Host/引擎；若 `documentPreviews` 或 `sidebarRight` 内部契约变化，插件有降级回退（Remote 悬停不可用时显示源码/不可用提示）；若 `dsh-typert-protocol`/generator 升级，按 dsh-bots 方式更新 shim 与生成脚本。

## 13. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 正则/括号解析器误判（非标准语法、模板字符串、JSX、畸形文件） | 行号/段落不准，讲解误导 | 证据始终带实际行号；解析失败不出崩溃（回退 section/文件级）；单测覆盖 TS/Python/真实 dsh-bots 文件；后续 P1 可换 AST（如 TypeScript compiler API）保持接口 |
| 模型幻觉/编造 | 不实讲解 | 提示词约束 + 严格 JSON + 绑定已有 blockId + 证据行号由分析器拥有 + 未知/为空回退规则；界面上规则文案标「规则生成」，模型文案标「模型生成」 |
| 隐私/密钥外泄 | 敏感信息进入模型或日志 | 只发摘要+短摘录+脱敏；网关 key 仅环境变量；不记录原始 prompt/响应/内容；缓存只存 DTO；验收确认 `REAL_SECRET` 不出现 |
| 成本失控 | 大量模型调用 | 缓存 key=内容 hash+模型身份；`modelMode:'off'`；单请求输入/输出上限与超时；无后台轮询；网关探活失败/无 key 不调用；默认筛选/目录上限 |
| 大仓库性能 | 结构地图/路线卡顿或过大 | 跳过依赖/构建/隐藏目录/二进制/大文件；maxFiles/maxDepth/maxBlocks 上限与 truncated 标记；路线最多扫 400 代码文件、10 步；服务端只读请求、无 watcher |
| DSH 私有/实验 API 变动 | 插件加载失败/槽位冲突 | 对齐已安装 0.4.0-alpha.1 源码与 dsh-bots 范式；每步 `ctx.inject` 可选降级；无 Harness Client import；真实隔离 DSH 实测 |
| 只读承诺被破坏 | 用户不信任 | P0 没有任何写源码 Remote/工具；写权限仅 P1 单独评审；实际测试断言源码文件未改；README/规格明示 |
| 隔离验收覆盖差异 | 真机交互与自动化不同 | 已在真实安装版 DSH + 真实 Chrome 页面验证主面板、右侧栏页面、文档预览（CodeMirror 真实渲染）、工具栏动作、选区与跳转；原生目录选择/桌面壳未自动化（不属于插件逻辑）；首次 auto 验收误触真实模型已在证据与报告披露并重跑 |
| 多实例/重渲染 | 面板与文档同时存在时选择器/状态冲突 | 组件内状态独立、runtime 共享 Remote/status/root；测试/证据脚本按页面重置后分场景执行；`useMemo` 稳定 translator 避免 effect 循环（已在 DOM 测试中发现并修复） |
| 术语表/规则文案质量 | 非程序员仍可能困惑 | 术语表约 70 条白话解释、模板生活化比喻；说明界面标「规则生成/模型生成」；P1/P2 可扩充词表与用户反馈 |

## 14. 未决问题与后续

- P1/P2 立项：P1 需决定是否允许 Host 执行检查命令（权限/沙箱/审批）以及一键修白名单/写入审批；P2 需确定随手问上下文范围、预算、是否缓存问答。
- 解析器是否在 P1 升级为 TS Compiler API/AST（保持 block DTO 与行号证据不变）；当前正则解析对模板字符串/JSX 复杂语法有边界，已在测试与规格中声明。
- DSH 若提供编辑器装饰/悬停 API 或可编辑文本编辑器，再评估把段落/术语卡片内联到 CodeMirror 而不只是旁侧清单。
- 结构树/路线对 monorepo 多层入口（host/client、多个 packages）的路线选路可按根目录配置权重；当前以 host/src 入口优先并通过单测确定排序。
- 隔离验收初始事故（默认 auto 在临时 DSH_HOME 下调用了一次 `deepseek-official/deepseek-flash` 生成 constants.ts 讲解；本地网关返回空响应）已改为 `modelMode: off` 并复测；生产默认 `auto` 的成本策略建议在发布说明中明确提示用户可设 off。
