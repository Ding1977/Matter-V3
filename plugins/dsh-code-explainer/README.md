# @matter/dsh-code-explainer

DSH 的「代码中文讲解助手」插件。面向不懂英文、不懂编程的读者，在 DSH 内把代码讲成人话：文件中文卡片（一句话 / 打个比方 / 详细）、函数与段落中文讲解卡片（每条带可跳转的依据行号）、术语中文注释、结构地图、逛一遍路线，以及选中文字讲解。**只读讲解，不修改被讲解的代码。**

## 安装与运行

在 DSH 的「插件 → 添加插件」中输入本目录绝对路径（例如 `<repo>/plugins/dsh-code-explainer`），或把 `@matter/dsh-code-explainer` 加入 profile bundles。源码检出后先执行：

```sh
npm ci
npm run build       # Typert 产物 + Host tsc 产物 + Client bundle（生成 lib/）
npm run check       # build + typecheck + typecheck:test + 单测
```

`lib/` 不提交；需要 Node ≥ 24 与 DSH ≥ 0.4.0-alpha.1。`.npmrc` 设置 `legacy-peer-deps=true`。

## 在 DSH 里的入口

- **代码文件预览（编辑器）**：通过 `documentPreviews`（`priority: 'extension'`）为常见代码后缀接管右侧栏文件预览的渲染体。打开代码文件时显示：顶部中文文件卡片（默认「一句话」，点「打个比方」换比喻，点「详细」才展开长文），左侧保留官方只读 CodeMirror 代码查看器（`code.viewer` Factory），右侧是函数/段落清单与术语首现行清单；点段落弹讲解卡片，点依据行号跳到代码并高亮，用鼠标选中代码文字后松开弹出选中讲解卡片。预览标题栏的查看器菜单可切回内置纯代码查看器。
- **独立主面板**：左侧栏「代码中文讲解助手」（`sidebar.panellist` + `main`）打开面板，包含 4 个页签：结构地图（项目 → 文件夹 → 文件 → 文件内主要部分，中文角色、入口/主干/边角徽标、点击打开或跳转行）、逛一遍（从入口 5–10 步，每步带依据与跳转）、文件讲解（文件卡片 + 段落卡片 + 内置只读源码高亮 + 术语首次出现）、术语表（可搜索）。
- **右侧栏页面**：`sidebar.right` 的 guide 入口 `code-explainer` 打开与主面板同构的讲解面板；文件预览工具栏的「结构地图与讲解」按钮也会打开它并定位到当前文件。在会话中点击结构地图节点会调用 `sidebarRight.openResource(..., { params: { line } })` 在 DSH 编辑器中打开并跳到对应行。

## 生成方式、缓存与降级

- **本地结构解析**：Host 侧 `src/host/analyzer.ts` 用正则 + 括号/缩进配对解析 JS/TS/TSX/JSX、Python 及通用文本的文件分类、顶层函数/类/方法/类型/常量/导入/注释/代码段，所有结论都是 1-based 行号区间；不靠猜测语义。
- **模型讲解**：优先调用 DSH 已配置的 LLM 服务（`ctx.get('llm')` + `ctx.get('agentDefaultModel')`，与 `dsh-mail` 的 AI 适配同一套结构化调用方式），其次调用本地 OpenAI 兼容网关（默认 `http://127.0.0.1:4320/v1`，Bearer key 只从环境变量 `MATTER_GATEWAY_KEY` 读取，不写配置/日志/缓存）；`modelMode: 'off'` 或都不可用时降级为本地规则讲解，文件卡片标「未接模型」并在 `degradedReason` 写明原因。模型只能改写已解析 block 的讲解文字，不能新增段落或改行号证据；输出必须通过 JSON 形状校验，否则整体回退。发给模型的只有结构摘要与经脱敏的短摘录（最多约 6000 字符），不发整个文件、不发凭据。
- **磁盘缓存**：`~/.dsh/cache/dsh-code-explainer`（`DSH_HOME` 生效，也可用 `cacheDir` 覆盖），key = `sha256(文件内容 hash + 模型身份 + 提示词版本 + 分析版本)`，只存讲解 JSON，不存源码；原子写入（临时文件 + rename，0600）。同一文件同一模型第二次请求直接命中，卡片显示「来自磁盘缓存」。
- **只读**：只读取用户指定的绝对路径文件/目录；不写被讲解代码；不注册模型工具、不改会话日志；Remote 只有 owner 可调用（非 owner 返回 `code-explainer/forbidden`）。

## 配置（Host `Config`）

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 是否启用 |
| `modelMode` | `'auto'` | `auto` = DSH LLM → 本地网关 → 规则；`off` = 只用规则（未接模型） |
| `useDshModel` | `true` | 是否优先尝试 DSH LLM |
| `gatewayUrl` | `http://127.0.0.1:4320/v1` | 本地网关地址 |
| `gatewayModel` | `''` | 网关模型 id；空则取 `/v1/models` 第一个 |
| `gatewayKeyEnv` | `MATTER_GATEWAY_KEY` | 网关 Bearer key 所在环境变量名 |
| `cacheDir` | `''` | 空则用 DSH cache 目录 |
| `maxFileBytes` | `262144` | 单文件读取/分析上限 |
| `maxWorkspaceFiles` | `180` | 结构地图最多文件数 |
| `maxBlocksPerFile` | `120` | 单文件最多返回段落数 |
| `dshModelTimeoutMs` / `gatewayTimeoutMs` | `45000` / `20000` | 模型调用超时 |

## 与 DSH 编辑器能力的真实差距

DSH 0.4.0-alpha.1 的「编辑器」是右侧栏只读 CodeMirror 文档预览（`ui-sidebar-documentpreview` + `ui-code-viewer`），不是可编辑 IDE。公开端口只有：`documentPreviews` 后缀渲染器注册、`sidebar.right.tab.document.*` 槽位、`code.viewer` Component Factory（入参仅 `code/path/wrap/partial/scrollportRef/onLoadFailure`）、`ctx.sidebarRight.openResource(address, { params: { line } })`。**没有**编辑器内联装饰、hover provider、CodeMirror 扩展注入或选区回调 API；因此：

- 「悬停/点击任意函数/段落」通过右侧「函数/段落讲解」清单实现（悬停显示摘要浮卡，点击弹出完整中文卡片并带依据行号跳转），不是代码内逐 token 的悬浮层。
- 「选段讲解」读取浏览器 `window.getSelection()` 的选中文字，交给 Host 在全文定位对应段落并返回卡片；不读取 CodeMirror 内部 DOM，也不注入装饰。
- 「术语首次出现标注」以「首次出现行号 + 中文释义 + 点击跳转」的行清单呈现，不在 CodeMirror 源码里内联变色/角标。
- 行跳转复用官方预览的 `params.line` 与 `revealLine`（临时高亮 0.6 秒）；独立面板内置一份带行号只读源码视图用于无会话/主面板场景的高亮跳转。

设计规格见仓库 `.agents/specs/2026-12-26-dsh-code-explainer-design.md`。隔离 DSH 实测证据见 `audit-evidence-2026-12-26-p0/`，审查报告见 `audit-2026-12-26-p0-report.md`。
