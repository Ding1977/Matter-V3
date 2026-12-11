# Agent Note: 引入 DSH 门禁体系

Status: proposed

## Problem

本仓已有 `docs/`、`.agents/notes/` 与 `.agents/skills/`，但没有可执行的质量门禁：文档放置、字数、链接、Agent Note 格式、Skill 元数据都靠人工检查。DSH 官方仓库有一套经过 373 个包验证的门禁体系（101 个门禁 ID、24 个聚合模式、57 个校验器），但直接整体拷贝会因本仓缺少 `packages/`、tsconfig、Vitest、CI 而大量恒绿或恒红。

## Decision

按波次引入，先建统一调度器，再按被检表面逐层启用：

1. **P0**：`run-gates.ts` + 文档/Agent/Skill 门禁（10 个，免构建）。
2. **P1**：代码卫生门禁（空 catch、unknown cast、嵌套三元、顶层 await、导出 JSDoc、插件入口）。
3. **P2**：包/架构/构建门禁（manifest、依赖边、runtime closure、publint、node-next）。
4. **P3**：生成目录（dependency/module/tool/config/session/persistence/cordis）。
5. **P4**：测试、覆盖率、快照、基准、CI lane。
6. **P5**：i18n、升级指南、持久化历史、发布与治理。

执行细节、验收标准、工作量与首批 PR 拆分见[引入计划](../../../../docs/dsh-gates-adoption-plan.md)。

## Alternatives considered

- **整体拷贝 DSH 的 57 个校验器**：拒绝。脚本假设 workspace、tsconfig 聚合与构建产物；本仓无被检对象，门禁会恒绿或恒红。
- **只做人工检查，不建门禁**：拒绝。DSH 的经验是“有明文无门禁 = 规则会腐烂”；文档预算与 Agent Note 格式尤其容易漂移。
- **一次性建全部门禁再启用**：拒绝。无法区分“规则错误”与“对象缺失”，也拖慢首个可用反馈。
- **先写自研门禁框架**：拒绝。DSH 的调度器、`needs/after`、空语料防护与自测模式已被验证，移植语义成本更低。

## Consequences

- 每个阶段都必须提供负向 fixture；门禁不能失败就不算引入。
- 门禁规则写入 `docs/defensive-patterns/`，命令写入 `docs/development.md`，实现说明写入 `scripts/AGENTS.md`。
- P0 完成前，文档检查继续人工执行；`docs/AGENTS.md` 的“待建”状态保持准确。
- 工具链按 DSH 对齐：pnpm、tsx、mdast、全 TypeScript、per-file 100% 覆盖率；Windows 从进入 CI 起即阻断。
- 覆盖率是否照抄 per-file 100%、Windows 是否阻断、包管理器与脚本运行时已拍板，不再作为开放问题。
