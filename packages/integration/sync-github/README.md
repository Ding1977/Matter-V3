# @matter/sync-github

## Summary

把 Matter 工单单向镜像到可配置的 GitHub 仓库：outbox 驱动出站创建与更新、`sync_hash` 回填与回声忽略、轮询记录外部改动。仓库与凭据都是配置项，包内不写死仓库也不存取 token。

## Use this package

```ts
import { createGhCliClient, syncOutbound, pollInbound } from "@matter/sync-github"

const client = createGhCliClient() // 走本机已登录的 gh
const options = { db, workspaceId: "WS-1", repo: { owner: "acme", name: "mirror" }, client }

let cursor = 0
const out = await syncOutbound(options, { since: cursor })
cursor = out.next

const report = await pollInbound(options, { since: lastPollIso })
```

## Understand the implementation

`projection.ts` 是唯一投影定义：状态映射、标签（仓库现有的 `enhancement` / `bug` / `task`、`area/*`、`priority/p0`–`priority/p3` 与自由标签）、正文锚点块与 `projectionHash`。`kind` 在仓库没有 `kind/*` 标签时不投射，保留在 Matter 侧。原生 assignees 只放绑定了 GitHub 的成员，全部负责人在锚点块里。

`sync.ts` 的 `syncOutbound` 读 outbox → 对每个 issue 算哈希 → 无 link 创建、与 link 记录的远端快照哈希一致跳过、不一致更新。`link.syncHash` 在出站写入后是投影哈希，导入后是远端原状哈希；`pollInbound` 用远端哈希与它比较，一致即回声，不同则记一条 `issue/external-conflict` activity，不改本地字段，同一远端 revision 只记一次。无 link 的远端 issue 会被导入为 Matter 工单并挂外链（`requestId = github-import:<number>`，幂等）；带旧格式标签或没有类型标签的导入仍以远端原状哈希作回声基准，下一轮出站把远端标签收敛为规范投影并回填投影哈希。

`loop.ts` 的 `createSyncLoop` 用一个定时器依次跑出站与轮询；`host.ts` 是 Cordis host 插件，`repo` 来自配置且必填。

`pull-request.ts` 投影 `ctx.forge` 的 PR 快照到 `external_link(kind='pr')`（`owner/name#number` 为键，`pullRequestsForIssue` 按 closing issues 反查）；`forge-host.ts` 是 `inject = ["matterDb", "forge"]` 的 Cordis 插件，`syncForgePullRequests` 经 `listForViewer` + `fetchChecks` 拉取并投影。

`client.ts` 的 `createGhCliClient` 用 `gh api` 并借助宿主已有登录；测试注入内存 client，两者实现同一个 `GitHubClient` 接口。

## Model Experience

#### What the model sees

无。本包不产生提示词内容。

#### Token effect

无。

#### KV Cache effect

无。

## Known Limitations and Deferred Work

- PR 投影只存快照，不驱动工单状态、不存 Diff 与审批分。
- 导入的 issue 从类型标签解析 `issueType`；没有类型标签时回落 `task`，不解析 GitHub 原生 Issue Type。
- 常驻轮询器游标在内存里。
- 原生 assignees 不校验 GitHub 协作者权限。
- 未投射 milestone、原生 issueType 与 Sub-issues 父子关系。
- 并发写同一 issue 无冲突保护，假定单写者。
