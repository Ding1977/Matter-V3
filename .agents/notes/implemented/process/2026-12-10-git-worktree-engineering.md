# Agent Note: Git repository and linked worktrees

Status: implemented

## Problem

仓库未纳入版本控制，并行任务没有隔离的 checkout；共享默认 hook、跨树复用一个依赖目录、以及只在某个工作区里的未提交改动都会互相污染。

dsh-forge 曾同时保留 45 个工作树，回收判据只有分支名和印象，差一点删掉未提交的工作。

依赖声明里出现本机绝对路径，CI 的冻结安装无法在另外三台机器上复现。

## Decision

单仓、`main` 主干。每个任务一个 linked worktree，默认放在仓库外 `~/wt/<仓库名>/<slug>`，分支 `wt/<slug>`。

仓库升到 format 1 并启用 `extensions.worktreeConfig`。`scripts/install-git-hooks.mjs` 把当前工作树的 `core.hooksPath` 指向仓库内 `.githooks`；CI 直接跳过安装。

`scripts/wt.sh` 只提供 `create`、`list`、`rm`、`archive`、`prune`。`rm` 要求分支已并入 `main` 且工作区干净；未合并的用 `archive` 先删树再改名保留提交；不提供 `--force`，也不删除未合并分支。

`.gitattributes` 固定 LF；worktree 目录、本地状态与依赖图里的研究草稿忽略。依赖使用 registry 版本，锁文件可跨机器冻结安装。

依赖图查询入口留在 `default-workspace/`，由根 `AGENTS.md` 指向。

## Alternatives considered

**仓内 `.worktrees/`**：路径短，但门禁与编辑器会递归扫描仓库；默认放仓外，仍允许用 `WT_ROOT` 覆盖。

**共享默认 `.git/hooks`**：任一工作树的 `pnpm install` 会改写所有树的 hook，拒绝。

**复制 dsh-forge 的租约与 `ws.sh`**：租约跨 `DSH_HOME` 会分家；45 个工作树说明缺的是回收纪律，不是更多锁。

**`git branch -D` 或 `worktree remove --force`**：未合并或未提交的工作会不可恢复，因此不提供。

**submodule 引入 DSH 源码**：锁文件、构建与权限割裂，保持单仓。

## Consequences

每个工作树独立 `pnpm install` 与构建产物；pnpm store 共享，磁盘成本低。

移动 checkout 后必须重跑 `pnpm run postinstall`，否则 hook 路径指向旧位置。

未合并分支只能以 `archive/<slug>-<date>` 保留，`wt/*` 分支随任务收尾清空。

默认从 `origin/main` 拉分支；没有远端时退化为本地 `main`。回收前先 `git fetch`，否则合并判断基于旧 ref。
