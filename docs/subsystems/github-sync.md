# GitHub 同步

## 职责

把 Matter 的工单单向镜像到可配置的 GitHub 仓库：outbox 驱动的出站创建与更新、回填 issue number 与 `sync_hash`、轮询校准并记录外部改动。仓库与凭据都由调用方配置，包里没有写死的仓库，也不读取或存储 token。

## 类型定义

`@matter/sync-github` 提供：`GitHubRepoSettings`（`owner` / `name`）、`GitHubClient`（`createIssue` / `updateIssue` / `getIssue` / `listIssues`）、`createGhCliClient({ command? })`（走本机已登录的 `gh`）、`syncOutbound`、`pollInbound` 与 `createSyncLoop`；`@matter/sync-github/host` 是 Cordis host 插件（`inject = ["matterDb"]`），配置里的 `repo` 必填、没有内置默认仓库。迁移 v8 建 `external_link` 表，存储端口 `externalLinks` 按实体与远程对象双向唯一，并支持按实体列出（`listForEntity`）；`external_identity` 增 `findByLogin`。

## 语义

**出站是 outbox 的投影。** `syncOutbound` 从调用方持有的游标读 outbox，逐个 issue 计算投影哈希；无 link 则 `createIssue` 并写 link，有 link 且哈希未变则跳过，变了才 `updateIssue`。跳过意味着重跑不会二次写。

**防环靠投影哈希，不靠时间戳。** `projectionHash` 覆盖 title、body（去掉锚点块后）、排序去重后的 labels、原生 assignees 与 state/state_reason。`link.sync_hash` 是最近确认的远端快照指纹：出站写入后是投影哈希，导入后是远端原状哈希。`syncOutbound` 比较本地投影哈希与 `sync_hash`，一致跳过、不一致更新；`pollInbound` 比较远端哈希与 `sync_hash`，一致就是回声（不产生 activity；也不二次写）。

**Matter 是主源。** 远端哈希与 `sync_hash` 不同即外部改动：记一条 `issue/external-conflict` activity，不覆盖本地字段；同一远端 revision 只记一次。

**assignees 双通道。** 原生 assignees 只放 `external_identity` 里绑定了 GitHub 的成员；正文底部 `<!-- matter:sync:start --> … <!-- matter:sync:end -->` 锚点块列出全部 Matter 负责人（含未绑定者与 Agent）。

**状态映射。** `done → closed/completed`、`canceled → closed/not_planned`、`duplicate → closed/duplicate`，其余 `open`。

**外部新建自动导入。** `pollInbound` 见到无 link 的远端 issue 时将其导入 Matter：解析类型标签（`enhancement` / `bug` / `task` → `feature` / `bug` / `task`）、`area/*`、`priority/p0`–`priority/p3` 与自由标签，按 `state` / `state_reason` 映射状态，body 去掉锚点块后作为 `md`，assignees 按 `external_identity` 的登录名反查成员（查不到的忽略）。旧格式的 `kind/*` 与 `p0`–`p3` 只在导入时兼容识别，不再出站。导入后外链的 `syncHash` 取远端原状哈希、`externalUpdatedAt` 取远端时间戳：远端未改时后续轮询仍判为回声，即使本地解析出的规范标签与远端原标签不同（旧标签或无类型标签导入）。下一轮出站比较本地投影与 `syncHash`：规范投影已等价的导入跳过；旧标签或无类型标签的导入更新远端为规范标签并回填投影哈希，之后轮询仍为回声。`requestId = github-import:<number>` 保证崩溃重放不重复建单。

**读面 DTO 带外链。** `IssueDto.externalLinks`（`provider` / `kind` / `externalId` / `url`）在 `list` 与 `get` 填入；无外链时不出现该字段。

**PR 快照只读投影。** `@matter/sync-github` 的 `pull-request.ts` 把 `ctx.forge` 的 `ChangeRequestSnapshot`（结构子集）投影成 `external_link(kind='pr')`：`entity_kind = 'pull_request'`，`entity_id` 与 `external_id` 都是 `owner/name#number`；`state_json` 含 `state` / `draft` / `checksRollup` / `checks` / `reviewDecision` / `mergeability` / `mergeReady` / `additions` / `deletions` / `unresolvedThreads` / `closingIssues` / `updatedAt`。同一快照重复投影 `unchanged`，状态变了 `updated`。`pullRequestsForIssue(db, options, issueId)` 经 issue 的 GitHub 外链编号匹配 `closingIssues`。`forge-host.ts` 是 Cordis 插件（`inject = ["matterDb", "forge"]`，仓库必填）：用 `ctx.forge.listForViewer` 列出相关 PR，再 `fetchChecks` 逐个投影；`fetchChecks` 失败计数不抛错。Matter↔Orca 的 PR 键、字段归属与冲突规则见 [Orca 互通](orca-interop.md)。

**字段归属矩阵。** `@matter/vocab` 的 `ISSUE_GITHUB_FIELD_ALIGNMENT` 逐项决定每个 `ISSUE_PROPERTY_KEYS` 的 GitHub 归属：`title/status` 投射原生字段，`issueType/priority/areas/labels` 用仓库现有 label，`assignees` 双通道；`kind/startDate/dueDate/projectId/milestoneId` 保留 Matter-only，`milestone/parentId` 标为 deferred（尚无投射）。`kind` 不产生 `kind/*` 出站 label，旧格式只在导入兼容。

## 已知限制

- 导入的 issue 从类型标签解析 `issueType`；没有类型标签时回落 `task`，不解析 GitHub 原生 Issue Type。
- PR 投影不回写：不改工单状态（PR 打开 / 请求评审 / 合并驱动状态机是下一片），也不存 Diff 正文与加权审批分。
- PR 列表按 `listForViewer` 的 `involved` 过滤；没被登录用户参与的 PR 不在扫描范围。
- 常驻轮询由 `@matter/sync-github/host` 提供（默认 5 分钟）；游标在内存里，重启从 outbox 开头重放（靠投影哈希跳过未变项）。
- assignees 原生通道不校验 GitHub 协作者权限，只看是否绑定了账号。
- `external_link` 快照已随 `IssueDto.externalLinks` 返回给客户端；前端详情属性块渲染 `provider=github, kind=issue` 的 `#N` 链接。
- `kind` 暂不投射到 GitHub 标签（仓库现有标签没有 `kind/*`），保留在 Matter 工单字段中。
- 未处理 milestone、issueType 原生字段、Sub-issues 父子的远端投射（标签与状态优先）。
- 并发写同一 issue 无冲突保护：同步假定单写者。
