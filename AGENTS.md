# AGENTS.md

本项目遵循 DSH 的 14 层文档架构。**一个事实只有一个家**；其他地方只放链接。

- 改任何文档前，先读 [`docs/AGENTS.md`](docs/AGENTS.md)。
- 常驻规则每条 1–3 行，并链接其归属文档；不写故事、示例或步骤。
- 文档只写当前状态；历史进 [Agent Notes](.agents/notes/README.md) 或 [postmortem](docs/postmortem/README.md)。
- 事故复盘只在 [`docs/postmortem/`](docs/postmortem/README.md) 写叙事；其他层不写战争故事。
- 代码事实、生成的目录、包契约各有唯一出处，禁止手写第二份。
- 改包依赖、新增/移动包、选 bundle 前，先看[依赖图入口](default-workspace/README.md)，用 `node default-workspace/dsh-deps.mjs impact <group/dir>` 查 1-hop；不要整图阅读。
- 改 `packages/` 先读[架构地图](docs/architecture.md)与目标包 README；提交前跑 `pnpm run typecheck:packages` 与 `pnpm run test:packages`。
- 新开发的功能先上 dev：先在 Harness Dev.app / DSH 开发构建启用与验收，生产版保持官方能力（[决策](.agents/notes/implemented/process/2026-12-29-dev-first-feature-channel.md)）。
