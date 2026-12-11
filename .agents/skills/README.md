# Skills

> 定位：可复用工作流与专门决策标准。Skill 回答「怎么做」，契约仍留在 `docs/` 或源码。

## 目录约定

每个 skill 一个目录：

```
.agents/skills/<skill-name>/
  SKILL.md          # 必需：name / description / 工作流
  references/       # 可选：按需加载的细节
  scripts/          # 可选：可执行辅助脚本
```

`SKILL.md` 开头必须是 YAML frontmatter：

```yaml
---
name: <skill-name>
description: <一句话说明何时使用；写触发场景，不写实现细节>
---
```

## 本地 Skill

- [`dsh-package-graph`](dsh-package-graph/SKILL.md) — 改包依赖、新增/移动包、选 bundle 或评估影响面时，查生成依赖图的 1-hop 卡片。

## 已引入的 DSH Skills

22 个 skill 已从 `deepseek-ai/deepseek-harness`（tag `v0.2.3-alpha.4`）引入，**22 / 22 已完成本地化**。来源、逐项状态与限制见 [`IMPORTED.md`](IMPORTED.md)。

本地化基线：

- 中文权威；代码、命令、配置键与错误码保留原文。
- 路径指向本仓真实文件；DSH 专有路径已删除或改为待建说明。
- 未建立的门禁标注「待建」，不假装已生效。
- 运行时设施（Cordis、Computer Use、Web/UI、Session projection）未落地时，skill 开头明确标注。

## 边界

- Skill 不复制产品契约、类型定义或运行时行为；需要时链接到 `docs/` 的归属页。
- 能被门禁表达的规则优先做门禁，不写成「请记得」。
- 工作流步骤要能照着执行；每步写清输入、动作、可观察结果。
- 一个 skill 只解决一类任务；公共规则抽到独立 skill 并互相链接。
