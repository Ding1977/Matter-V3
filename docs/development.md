# 开发手册

> 定位：贡献者环境、日常工作流与 CI 摘要。运行时/版本理由去 [Agent Notes](../.agents/notes/README.md)，逐项检查清单以 `package.json` scripts 为准。

## 环境要求

Node 24+、Corepack pnpm 10.34.9、Git 2.26+。Windows 用原生工具或 WSL 2，checkout、依赖与工具链放在同一文件系统。

## 首次设置

`corepack enable`，再跑 `corepack pnpm install`。`postinstall` 为当前 worktree 配置 `.githooks`；`pnpm run typecheck` 通过即完成。

## 日常命令

本地循环用 `pnpm run check:docs`；提交前 `pnpm run typecheck`。

Orca 插件：本机运行 `pnpm run check:orca-plugin`（需 Orca CLI；CI 不运行）。

`pnpm run typecheck:packages` 与 `pnpm run test:packages` 覆盖全部包；`smoke:llm-gateway`、`shadow:llm-gateway-dsh`、`project:llm-gateway-dsh` 验证网关与 DSH profile 投影；`smoke:qoder`、`smoke:trae`、`smoke:workbuddy`、`smoke:live-opencode` 验证真实上游。

## Git 与工作树

主干 `main`。每个任务用 `scripts/wt.sh create <slug>` 建独立 worktree，分支 `wt/<slug>`，默认路径 `~/wt/<仓库名>/<slug>`；步骤与回收见[工作树操作指南](cookbook/worktree-workflow.md)。

hook 按 worktree 隔离：pre-commit 查空白，pre-push 跑 `check:docs` 与 `typecheck`，CI 跳过安装。取舍见 [Git 与工作树 Agent Note](../.agents/notes/implemented/process/2026-12-10-git-worktree-engineering.md)。

## CI 摘要

`.github/workflows/ci.yml` 在 Ubuntu 与 macOS 上跑 `pnpm install --frozen-lockfile`，再执行 `check:docs`、`doc-sync`、`test:gates`、`hygiene`、`packages`、`catalogs`、`gate:tests`、`governance` 及 fixture 聚合；两条 lane 都是必需检查。Linux 补 macOS 大小写不敏感文件系统发现不了的回归；Windows 不在矩阵内，理由见 [CI 只跑 macOS 与 Linux](../.agents/notes/implemented/process/2026-12-12-ci-macos-linux-only.md)。

## 文档检查

```sh
pnpm run check:docs    # 11 个免构建文档门禁
pnpm run doc-sync      # check:docs + mermaid / doc-typecheck / 配对 / 链接 / 引用 / type-equiv / 子系统页 / doc-standard 自测
pnpm run hygiene       # 类型检查 + 9 个代码卫生门禁（含 duplication）
pnpm run packages      # 41 个包/架构门禁；packages/ 不存在时显式跳过
pnpm run packages:fixtures  # 用 fixture 语料（含 vendor 树）运行同一组包门禁
pnpm run catalogs      # 19 个生成目录门禁；与 --write 生成物比较
pnpm run catalogs:fixtures
pnpm run gate:tests    # 覆盖率 / 重文件豁免 / 期望输出 / 快照 / Node / 基准 / 构建产物 / CLI 懒加载 / Web 快照
pnpm run governance    # 升级指南 / 持久化历史 / 格式 / 发布 / session 状态 / 翻译 / 许可证 / installer / approval / issue / stale / release
pnpm run governance:fixtures
pnpm run test:gates    # 门禁自测（正例 + 负例）
pnpm run check-all     # 全部聚合 + build / build:web / contracts / compat / native / docs site / Windows 站点 / provider / lint / unit / test
```

门禁编写规则见 [`scripts/AGENTS.md`](../scripts/AGENTS.md)；完整引入路线见[DSH 门禁体系引入计划](dsh-gates-adoption-plan.md)，逐 ID 对照见[DSH 门禁 ID 映射](dsh-gate-parity.md)。

## 类型等价示例

以下围栏由 `verify-type-equiv` 对照 `scripts/run-gates.ts#Status` 校验：

```ts type-equiv
// from: scripts/run-gates.ts#Status
export type Status = 'passed' | 'failed' | 'skipped'
```

## 已知偏离

- `verify-mermaid` 使用完整 `mermaid.parse`（Node 侧由 jsdom 提供 DOM），覆盖流程图、时序图、饼图等全部已声明图类型。
- `verify-type-equiv` 与 `verify-translation-pairing` 都有正对象，并保留负例自测。
- `mermaid` 依赖从本机 bun 缓存安装（registry 吞吐不足）；换机器时需保证可安装到同版本。
