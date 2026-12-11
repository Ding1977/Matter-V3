---
name: dsh-merging-stacked-prs
description: 落地依赖链 PR（A ← B ← C，每层基于下一层）时使用；也用于合并 base 是另一个开放 PR 分支的 PR，或请求提到 stacked PRs、PR 栈、依赖 PR、按顺序合并多个相关 PR。要求同仓依赖链先使用 GitHub 官方 stacked-PR 功能，由 GitHub 负责栈级规则、CI、顺序、重定向与合并状态。
---

# 落地 GitHub 官方 PR 栈

通过 GitHub 原生 stack 对象与 `gh stack merge` 落地依赖 PR。**不要**用 `gh pr merge` + `gh pr edit` 逐个合并、重定向来复刻栈语义。仓库默认 rebase-with-rerere；只有作者明确要求时才用 merge-forward。

## 要求原生栈支持

改 GitHub 状态前先跑 `gh stack --version`。官方扩展或服务端栈功能不可用时**硬停**，不要退回手动逐个合并、重定向。GitHub 栈要求每个 head 分支在同一仓库；跨 fork 链硬停。

用干净的专用 worktree。拉当前 PR 元数据与确切 head OID，不要信任分支名或早先报告：

```sh
gh pr view <pr> --json number,author,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository,state,isDraft,reviewDecision,mergeStateStatus,statusCheckRollup
```

对每条疑似链至少查一个 PR 的 `PullRequest.stack` 与 `stackEntry.position`；官方 stack 对象才是成员资格权威，不能只靠 base 分支推断。`size` 超过返回页时给 `entries` 分页：

```sh
gh api graphql -F owner=<owner> -F name=<repo> -F number=<pr> -f query='
query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      number
      author { login }
      baseRefName
      headRefName
      stackEntry { position }
      stack {
        number
        baseRefName
        size
        entries(first: 100) {
          nodes {
            position
            pullRequest { number author { login } baseRefName headRefName state isDraft }
          }
        }
      }
    }
  }
}'
```

从实时 PR base 建立期望的自底向上顺序：最底层指向主干，每层指向紧邻下一层的 head。

## 补齐缺失的栈成员

先把既有 stack entry 与期望链对比。一个既有栈可能包含请求链的有序子集；多个 stack 号、意外 entry 或冲突顺序，都要先问用户再改。

有依赖 PR 尚未进入官方栈时：

1. 逐个精确比较 `author.login`。
2. 作者全相同，按自底向上顺序自动链接：

```sh
gh stack link --base <trunk> <bottom-pr> <next-pr> ... <top-pr>
```

3. 作者不同或有作者不可用，先问用户是否链接，再改 GitHub 状态。
4. 重新查询 GraphQL，要求一个 stack 号、期望主干、完整 PR 集、期望位置与 base 链。

**绝不自动解散、重排或重建既有栈**；`gh stack link` 是增量操作，已合并或已排队的 entry 无法 unstack。

## 只在需要时刷新

不要因为「有刷新机制」就重写分支。实时合并状态或仓库规则要求更新主干时，先开 rerere（`git config rerere.enabled true`），再 rebase；每个重放解冲突都要看过再 stage。只有 PR 作者明确要求时才 merge-forward：

- **原生级联 rebase**：本地未跟踪时 `gh stack checkout <pr-or-stack>`，再 `gh stack sync`。该命令可能在本地验证前 rebase 并 lease-protected force-push 每个活跃层。立即检查重写范围，对每层跑相关检查，全部通过前不要合并或声称就绪。sync 报 rebase 冲突时用 `gh stack rebase`，解决并验证后用 `gh stack push` 发布。checkout/sync 报本地与远端栈组成分歧时，取消并询问，不要自动删除或重建远端栈。
- **增量 merge-forward，仅在作者明确要求时**：把主干合进最底层受影响分支，再自底向上把更新后的父层合进子层，正常 push。合并进行中 base 前进时，先保留检查点再合并更新的 tip。

评审后允许重写历史，但它使 commit-OID 假设失效。push 后重新拉确切 head，重新审未解决线程、批准、可合并性与检查。**绝不用裸 `--force`，绝不覆盖并发前进的远端 head。**

## 合并前预检

合并前立刻重查官方栈。要求每个选中 PR 是 open、非 draft、顺序正确，并满足仓库评审与检查要求。每个 PR 的状态独立判断；顶层就绪不证明依赖就绪。

「落地整个栈」选择整栈。部分落地必须给明确边界 PR，并包含从底到该边界的每一层。

## 通过栈 API 合并

整栈按官方 stack 号合并：

```sh
gh stack merge <stack-number> --yes --merge
```

明确要求部分落地时，通过边界 PR 合并：

```sh
gh stack merge <boundary-pr> --yes --merge
```

不要传 `--delete-branch`、手动重定向依赖或逐 PR 发合并命令。GitHub 自底向上合并选中范围，并重定向/rebase 剩余上层。直接栈合并是全有或全无；主干使用 merge queue 时，GitHub 把选中范围一起排队，但可能分组合落地。

不要绕过合并要求。原生合并报阻塞时，检查并通过拥有该问题的 PR 解决，或停下报告；**绝不退回 `gh pr merge`。**

## 验证落地状态

等每个选中 PR 都报 `MERGED`；排队请求不等于已落地：

```sh
gh pr view <pr> --json number,state,mergedAt,mergeCommit,baseRefName,headRefName
```

部分落地后重查官方栈，确认剩余 PR 仍按期望顺序链接，并指向栈主干或下一层。GitHub 可能已 rebase 剩余层，要重新核对 head、评审状态与 CI。

只在与 PR 报 `MERGED` 后的独立最终阶段删分支。删每个分支前，要求 GitHub 报告没有开放 PR 仍以它为 base：

```sh
gh pr list --state open --base <branch> --json number --jq length
```

结果不是 `0` 就禁止删除。

## 检查清单

- [ ] `gh stack` 原生支持可用；每个 PR 分支都在同一仓库。
- [ ] 实时 PR base 与确切 head 建立了一条自底向上依赖链。
- [ ] GraphQL 报告一个官方栈，主干、entries、顺序符合；符合同作者条件的未入栈链已自动链接。
- [ ] 被重写的层通过了相关验证；之后重新审了线程、批准、可合并性与检查。
- [ ] 整栈或明确边界前缀通过 `gh stack merge --yes --merge` 提交。
- [ ] 每个选中 PR 报 `MERGED`；剩余上层仍构成期望的官方栈。
- [ ] 只在确认 merged 且零依赖后才删分支。
