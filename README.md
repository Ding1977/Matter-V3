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
pnpm run typecheck:llm
pnpm run test:llm
pnpm run check-all
```

完整门禁说明见[开发手册](docs/development.md)；工作树与分支流程见[工作树操作指南](docs/cookbook/worktree-workflow.md)。

## 分支与 PR

`main` 只接受 PR。每个任务用 `scripts/wt.sh create <slug>` 建独立工作树，分支 `wt/<slug>`；PR 描述按 `.github/PULL_REQUEST_TEMPLATE.md` 的四个小节填写，合并前必须通过 CI。

## 插件索引

[`index.json`](index.json) 列出 `plugins/` 与 `packages/` 下声明 `dsh.bundle` 的全部组合包：`plugins/` 的独立插件，以及 `packages/client/` 的界面插件。格式为 DSH 的插件索引 format 1。在 DSH 的「插件 → 发现 → 添加索引源」中添加 `https://raw.githubusercontent.com/Ding1977/Matter-V3/main/index.json` 即可浏览；也可以添加 Git 仓库地址 `https://github.com/Ding1977/Matter-V3`，索引文件路径填 `index.json`。

插件有新版本时，先升该包 `package.json` 的 `version` 并提交插件改动，再运行 `pnpm run plugin-index` 并提交生成结果。各组合包在 Git 安装时都由自身的 `prepare` 构建；首次安装需要在 DSH 中允许该包运行构建脚本。
