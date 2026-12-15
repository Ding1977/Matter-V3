# GitHub 同步

## 职责

把 Matter 的工单单向镜像到可配置的 GitHub 仓库：outbox 驱动的出站创建与更新、回填 issue number 与 `sync_hash`、轮询校准并记录外部改动。仓库与凭据都由调用方配置，包里没有写死的仓库，也不读取或存储 token。

## 类型定义

`@matter/sync-github` 提供：`GitHubRepoSettings`（`owner` / `name`）、`GitHubClient`（`createIssue` / `updateIssue` / `getIssue` / `listIssues`）、`createGhCliClient({ command? })`（走本机已登录的 `gh`）、`syncOutbound` 与 `pollInbound`。迁移 v8 建 `external_link` 表，存储端口 `externalLinks` 按实体与远程对象双向唯一。

## 语义

**出站是 outbox 的投影。** `syncOutbound` 从调用方持有的游标读 outbox，逐个 issue 计算投影哈希；无 link 则 `createIssue` 并写 link，有 link 且哈希未变则跳过，变了才 `updateIssue`。跳过意味着重跑不会二次写。

**防环靠投影哈希，不靠时间戳。** `projectionHash` 覆盖 title、body（去掉锚点块后）、排序去重后的 labels、原生 assignees 与 state/state_reason。`pollInbound` 用同一函数哈希远端：等于 link 的 `sync_hash` 就是自己的写入回声（不产生 activity；也不二次写）。

**Matter 是主源。** 远端哈希与 `sync_hash` 不同即外部改动：记一条 `issue/external-conflict` activity，不覆盖本地字段；同一远端 revision 只记一次。

**assignees 双通道。** 原生 assignees 只放 `external_identity` 里绑定了 GitHub 的成员；正文底部 `<!-- matter:sync:start --> … <!-- matter:sync:end -->` 锚点块列出全部 Matter 负责人（含未绑定者与 Agent）。

**状态映射。** `done → closed/completed`、`canceled → closed/not_planned`、`duplicate → closed/duplicate`，其余 `open`。

**远端无 link 的 issue 计数为 unknown，不导入**（外部新建导入是后续切片）。

## 已知限制

- 只做 issue 出站 + 轮询；PR 投影（官方 `ctx.forge`）与外部新建 Import 未做。
- 没有常驻轮询器：`syncOutbound` 的 outbox 游标与 `pollInbound` 的 `since` 由调用方保存与传入。
- assignees 原生通道不校验 GitHub 协作者权限，只看是否绑定了账号。
- `external_link` 未接 `issue` 的读面 DTO：前端要显示 `#N` 链接需另接。
- 未处理 milestone、issueType 原生字段、Sub-issues 父子的远端投射（标签与状态优先）。
- 并发写同一 issue 无冲突保护：同步假定单写者。
