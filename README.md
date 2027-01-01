# Matter V3 · deepseek-harness workspace

DSH 的 LLM 域工作区：模型目录、价格与活动、账目、上游用量，以及桌面端「设置 → 模型」页面。

## 快速开始

```sh
corepack enable
corepack pnpm install
```

## 常用检查

```sh
pnpm run check:docs
pnpm run typecheck
pnpm run typecheck:packages
pnpm run test:packages
pnpm run check-all
```

完整门禁说明见[开发手册](docs/development.md)；工作树与分支流程见[工作树操作指南](docs/cookbook/worktree-workflow.md)。

## 分支与 PR

`main` 只接受 PR。每个任务用 `scripts/wt.sh create <slug>` 建独立工作树，分支 `wt/<slug>`；PR 描述按 `.github/PULL_REQUEST_TEMPLATE.md` 的四个小节填写，合并前必须通过 CI。
