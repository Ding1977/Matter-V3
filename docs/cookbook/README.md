# 操作指南（Cookbook）

> 定位：带编号验证步骤的操作指南。读完能复现一个结果。 不放：设计理由（→ 每篇指南链接的 Agent Note）、类型定义（→ [`subsystems/`](../subsystems/README.md)）。

## 指南索引

| 指南 | 目标结果 |
|---|---|
| [创建与回收 Git 工作树](worktree-workflow.md) | 每个任务一个独立 checkout，可安全回收 |
| [在隔离 profile 里验证 Matter Remote](matter-host-smoke.md) | 一个挂着三个 Remote 命名空间的 `dsh` 进程，可经 `/api` 调用 |
| [在真实 profile 上验证权限矩阵](matter-permission-check.md) | 三个非 owner 成员的 PAT 走 `/api`，越权被拒、撤权生效 |
| [在本机验证 Agent Channel 真实 Worker 往返](agent-channel-live-smoke.md) | 真实 Matter HTTP Host + 独立 Worker PAT驱动 DSH ACP / OpenCode CLI 完成一条 Handoff；含远程注入失败重试 |
| [暂存部署 Air↔mini 的 Agent Channel Host 与 Worker](agent-channel-staged-deployment.md) | 双机 LaunchAgent、Keychain/过渡凭据、TLS、真实工具与重启恢复取证 |
| [部署统一模型网关](deploy-llm-gateway.md) | 本机 `127.0.0.1:4320` 常驻模型网关：虚拟 key/白名单、目录聚合、用量 JSONL，OpenCode 插件接入；含二期 DSH 只读影子对比与切换/回滚方案 |
| [部署 Matter 独立数据服务](deploy-matter-server.md) | mini 上一个独占 SQLite 的 HTTP/SSE/MCP 服务，Air 的 DSH 与 OC 读同一份数据 |
| [在 Orca 中接入 Matter v3 并验证安全闭环](orca-matter-v3.md) | Orca 启动器打开完整 DSH Web + Matter 应用；临时 loopback 服务验证 viewer 只读、撤权即时、scope 收窄与 CORS |
| [让合并后的 Matter 代码在可点实例里可见](preview-delivery.md) | 独立预览 worktree 检出 `origin/main`、构建 `@matter/ui-matter`，隔离 `DSH_HOME` 启动 DSH Web 并确认 boot entries 含新 bundle |
| [从 Orca 反向创建 Matter 工单并双向追踪](orca-matter-reverse-sync.md) | 真实 bridge MCP 在临时 loopback 服务建单/发 request/双向留链，幂等重试并回拉状态与失败事件 |
| [验证 Orca 桥 worker 端到端闭环与故障恢复](orca-bridge-worker-smoke.md) | 真实桥 worker 自动接单/回写，覆盖生产常驻、断线重连、重启去重、租约续租、死信与人工 retry |

## 模板

新建 `docs/cookbook/<verb>-<object>.md` 时按以下骨架写：

```markdown
# <做什么>

## 你会得到

一句话描述可观察的结果。

## 前置条件

- 需要的环境、权限、版本。

## 步骤

1. <命令或操作>
2. <命令或操作>

## 验证

1. <可观察的检查>
2. <失败时看到什么>

## 失败与恢复

- <常见失败> → <恢复步骤>

## 延伸

- <下一步读什么>
```

## 维护规则

- 每条命令都必须实际跑过；没跑过的写「未验证」或删掉。
- 步骤编号与验证编号分开；验证必须能判真假。
- 指南不解释「为什么这样设计」，只链接理由。
