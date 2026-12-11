# 创建与回收 Git 工作树

> 目标结果：每个任务一个独立 checkout，分支 `wt/<slug>`，主 checkout 不受影响；回收时可证明没有丢工作。

## 你会得到

一个位于 `~/wt/<仓库名>/<slug>` 的 linked worktree，分支 `wt/<slug>`；主 checkout 仍停在 `main`。

## 前置条件

- Git 2.26 或更新；仓库已初始化并启用 `extensions.worktreeConfig`（`pnpm install` 会做）。
- 本 worktree 已运行 `pnpm install`，pre-push 依赖 `node_modules/.bin/tsx`。
- Windows 用 Git Bash 或 WSL 运行 `scripts/wt.sh`；pre-push 由 Git 的 shell 执行。

## 步骤

1. 创建：`scripts/wt.sh create <slug>`。默认从 `origin/main` 拉分支；也可显式传 base，例如 `scripts/wt.sh create fix-gate origin/main`。
2. 查看：`scripts/wt.sh list`。输出路径、分支、未提交文件数、是否已并入 `main`。
3. 进入并安装：`cd ~/wt/deepseek-harness/<slug> && pnpm install`。
4. 回收已合并且干净的树：`scripts/wt.sh rm <slug>`。
5. 回收未合并但不再继续的树：`scripts/wt.sh archive <slug>`，分支改名为 `archive/<slug>-<yyyyMMdd>`。

## 验证

1. `git worktree list` 多出一行，`git -C ~/wt/deepseek-harness/<slug> branch --show-current` 输出 `wt/<slug>`。
2. `scripts/wt.sh list` 对新树显示 `dirty=0`、`merged=no`。
3. 新树内 `pnpm run check:docs` 通过。
4. `scripts/wt.sh rm` 成功后，`git worktree list` 少一行，`git branch --list 'wt/<slug>'` 为空。

## 失败与恢复

- 路径或分支已存在 → 换一个 slug，或先 `scripts/wt.sh list` 确认。
- `rm` 报未合并 → 先合入 `main`，或改用 `archive`；脚本没有 `--force`。
- `rm` 报有未提交改动 → 提交或转移到别处后再删。
- `rm` 和 `archive` 会删掉整棵目录，包括被忽略的 `.env` 与 `node_modules`；需要保留的本地文件先复制出去。
- 目录被手动移动 → 跑 `git worktree repair <path>`，再在新位置跑 `pnpm run postinstall`。
- 残留登记 → `scripts/wt.sh prune`。

## 延伸

- 设计与取舍：[Git 与工作树工程](../../.agents/notes/implemented/process/2026-12-10-git-worktree-engineering.md)
- 环境与 CI：[开发手册](../development.md)
- 推送前最小检查：[dsh-pre-push-checks](../../.agents/skills/dsh-pre-push-checks/SKILL.md)
