# 子系统参考

> 定位：每个子系统一页 reference。写**类型定义与语义**，不写行为叙事（→ [`architecture.md`](../architecture.md)）。 一页只写一个子系统的自有契约；更底层细节链接到其归属页。

## 页面索引

| 子系统 | 页面 | 所属包组 |
|---|---|---|
| 门禁运行器 | [`gate-runner.md`](gate-runner.md) | `scripts/` |
| LLM 域 | [`llm.md`](llm.md) | `packages/llm`、`packages/api`、`packages/client` |
| PM 域 | [`pm.md`](pm.md) | `packages/storage`、`packages/pm`、`packages/kb`、`packages/api` |
| 身份与权限 | [`identity.md`](identity.md) | `packages/identity`、`packages/storage/vocab` |
| 实时协作 | [`realtime.md`](realtime.md) | `packages/interaction`、`packages/storage` |
| 仓库文档索引 | [`repo-docs.md`](repo-docs.md) | `packages/kb` |
| MCP 工具面 | [`mcp.md`](mcp.md) | `packages/agent` |
| Agent Channel | [`agent-channel.md`](agent-channel.md) | `packages/agent`、`packages/storage` |
| Orca 互通 | [`orca-interop.md`](orca-interop.md) | `plugins/orca-matter-panel`、`packages/agent`、`packages/integration` |
| 独立数据服务 | [`standalone-server.md`](standalone-server.md) | `packages/api/matter-server`、`packages/api/matter-http-client` |
| 团队 | [`teams.md`](teams.md) | `packages/identity/team`、`packages/api/team-controller` |
| GitHub 同步 | [`github-sync.md`](github-sync.md) | `packages/integration` |
| Bots 会话层 | [`bots.md`](bots.md) | `plugins/dsh-bots` |

## 页面模板

新建 `docs/subsystems/<subsystem>.md` 时按以下骨架写：

```markdown
# <子系统>

## 职责

一句话说明它负责什么、不负责什么。

## 类型定义

公开类型、字段语义、单位、默认值、不变量。能用代码块就用可编译的 `ts`。

## 语义

状态机、时序、失败模式、所有权边界。

## 生成的 Cordis API

由生成器产出，不手写；链接生成区。

## 已知限制

至少一条 `- ` bullet。
```

## 维护规则

- 改变已记录类型的同一变更里更新本页。
- 生成区不手改；中文对照只走配对。
- 索引表是导航，不是第二份目录：新增页时更新这里。
