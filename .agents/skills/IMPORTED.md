# 引入记录：DSH Skills

- **来源**：`deepseek-ai/deepseek-harness`（官方仓库，SSH 只读）
- **快照**：tag `v0.2.3-alpha.4`（2026-12-05，`dsh 0.2.3-alpha.4`）
- **方式**：`.agents/skills/` 整目录引入后逐项本地化
- **状态**：**22 / 22 已本地化**
- **体量**：22 个 skill，36 个 Markdown 文件，约 336 KB（另含 5 个 Python 脚本）

## 清单

| Skill | 状态 | 文件 | 说明 |
|---|---|---|---|
| `agent-experience` | ✅ | 1 | 工具定义、skill 设计、上下文加载与多步工作流 |
| `cordis-styling-nitpicking` | ✅ | 1 | 插件所有权与生命周期审计：单例、未反转副作用、清理依赖 |
| `dsh-archive-agent-notes` | ✅ | 1 | Agent Note 归档、裁剪与冻结 |
| `dsh-ci-test-reliability` | ✅ | 2 | CI 隔离、资源分配、时钟、销毁与 flaky 诊断 |
| `dsh-client-ui-ux` | ✅ | 4 | UI 对齐、间距、图标、几何与交互 |
| `dsh-code-review` | ✅ | 1 | PR 评审要求与人工检查 |
| `dsh-create-upgrade-guide` | ✅ | 1 | 破坏性变更的升级指南 |
| `dsh-cua-macos-signing` | ✅ | 4 | macOS Computer Use 固定签名（SKILL + 3 个脚本） |
| `dsh-doc-writing` | ✅ | 4 | 14 层定位、写作、审计与预算（SKILL + 3 个 reference） |
| `dsh-error-handling` | ✅ | 2 | 错误类型/码、工具失败、空 catch、可见报告 |
| `dsh-find-simplifications` | ✅ | 2 | 有证据的简化与删除 |
| `dsh-merging-stacked-prs` | ✅ | 1 | GitHub 官方 PR 栈落地 |
| `dsh-official-plugin-artwork` | ✅ | 1 | 官方插件图标与特性预览 |
| `dsh-pr-description` | ✅ | 1 | PR 四节结构与 AI Usage 披露 |
| `dsh-pre-push-checks` | ✅ | 1 | 推送前最小检查集、历史重写保护 |
| `dsh-prose-standard` | ✅ | 2 | prose 覆盖、编辑判断与示例 |
| `dsh-responsive-ui` | ✅ | 1 | 响应式布局、触控、截断与移动端交互 |
| `dsh-session-projection` | ✅ | 1 | Session projection 规则 |
| `dsh-speed-up-perf` | ✅ | 1 | 性能测量、基准、负向对照与交付 |
| `dsh-translate-docs` | ✅ | 1 | 双语文档工作流（中文单语阶段为未来流程） |
| `dsh-trim-cot-leakage` | ✅ | 3 | 思维链泄漏分类、示例与检索式 |
| `record-browser-gif` | ✅ | 3 | 浏览器 GIF 录制、编码与 `gh --attach` |

## 本地化内容

- **语言**：全部 SKILL 与 reference 改为中文；保留代码、命令、配置键、错误码与外部规范名。
- **路径**：删除 DSH 专有的 `packages/...`、`website/...`、`scripts/verify-*.ts`、`benchmarks/...` 等悬空引用；改为链接本仓真实存在的 `docs/`、`.agents/` 文件。
- **语言策略**：从「英文优先 + 双语配对」改为「中文单语权威」；`dsh-translate-docs` 改为未来启用双语时的流程，并明确当前态。
- **门禁**：未建立的门禁（`doc-sync`、`verify-doc-budgets`、`verify-translation-pairing`、`verify-upgrade-guides` 等）标注「待建」，校验改为 `git diff --check` + 人工核对。
- **DSH 专有类型**：`HarnessError`、`ToolArgsError`、`FsError` 等改为「项目统一错误基类」通用约定。
- **运行前提**：Cordis、Computer Use、Web/UI、Session projection 等设施尚未建立的 skill，在开头标注「设施落地后生效」，规则本身保留。
- **脚本**：`dsh-cua-macos-signing/scripts/` 与 `record-browser-gif/scripts/` 为原样引入的真实脚本，未改；SKILL 中的命令与脚本路径保持可用。

## 删除的文件

`dsh-doc-writing` 删除 10 个不适用文件：

- `references/metadata-links-i18n.md`：DSH 的 kind/frontmatter 系统，本仓未采用。
- `references/website-sync.md`：DSH 网站投影，本仓无网站。
- `templates/` 下 8 个包/持久化/升级模板：本仓尚无对应包结构；保留只会制造悬空规则。

需要时按本仓结构重写，不恢复原件。

## 当前限制

1. 本仓还没有 `packages/`、CI、文档门禁与 Web/UI 运行时；skill 里的命令示例是模板，执行前先确认对应脚本存在。
2. `dsh-cua-macos-signing` 的 `cordis.patch.yml`、`DSH_HOME` 与 `DSH Computer Use Dev.app` 属于 DSH 运行时假设；设施落地前只作准备说明。
3. `record-browser-gif` 的构建命令与 Playwright 依赖路径需按本仓实际配置替换。
4. `dsh-pr-description` 的 Issue 模板、字数预算清单与 GUI GIF 门禁尚未建立。

## 验证

- 22 个 `SKILL.md` 的 `name` 与目录名一致；22 个均含中文正文。
- 全仓 Markdown 相对链接：检查 134 条，**0 断链**（已排除代码块与行内代码中的示例占位符）。
- `dsh-cua-macos-signing`：25 个单元测试全部通过。
- `record-browser-gif`：5 个编码器测试因宿主缺少 `ffmpeg` / `ffprobe` 未运行（skill 已把媒体二进制列为前置依赖）；`py_compile` 通过。
- 两个脚本目录的 Python 文件语法检查通过。
