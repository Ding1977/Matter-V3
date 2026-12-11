---
name: dsh-pre-push-checks
description: 推送、force-push、标记 ready for review 或声称检查通过前使用；也在重写历史后立即验证被改写的层。目标是选出覆盖本次 diff 的最小检查集，而不是反射式跑全仓套件。
---

# 推送前检查

推送前跑一次相关本地证据。唯一顺序例外是级联 rebase 类操作：它可能在验证前发布重写分支；返回后立即验证，通过前不要合并。CI 负责穷尽覆盖与平台矩阵。

## 检查出站变更

1. 确认 checkout 与分支：

```sh
git status --short --branch
git rev-parse --show-toplevel
```

2. 确认实时 PR base 或栈父层，fetch 该 ref，检查完整范围：

```sh
git fetch origin <base>
git diff --stat <base>...HEAD
git diff <base>...HEAD
```

不要猜 base。合并了变化的 base 后，重跑范围报告，重新评估组合范围能影响什么，只重跑被合并失效的检查。

## 选择相关证据

除了 hook，没有通用本地基线。每个行为变更都要有最窄的、会因该回归失败的测试或专用检查；只有 diff 真触达的表面才加更宽的检查。

出站变更新增或修改资源、异步测试、fixture、helper 或 CI 执行路径时，先用 [dsh-ci-test-reliability](../dsh-ci-test-reliability/SKILL.md) 判断是否需要恢复、负向对照、静默销毁或并发进程证据。本 skill 仍负责选命令，并避免重复已通过的证据。

- **包或脚本行为**：跑拥有该行为的测试文件或聚焦用例名。共享契约变化时加相邻包测试；真正的跨切面变更或用户要求时才跑全仓。
- **文档、Agent Notes、目录或文档链接的注释**：跑文档检查（链接、wrap、预算）；门禁未建时人工核对并在报告写明。
- **用户可见 UI**：用 [UI 变更工作流](../dsh-client-ui-ux/SKILL.md#ui-变更工作流)与[最小检查](../dsh-client-ui-ux/SKILL.md#受影响-ui-的最小检查)核对必需检查与新累计效果。披露缺失检查；可选文档不能替代看结果。复用有效证据；普通变更推送时不需要完整审计报告。既有测试、GUI GIF 与设计/产品批准仍适用。测试本身不建立视觉验收。
- **模型、编辑器、CLI 或终端可见输出**：跑拥有该输出的聚焦快照或真实可运行示例。
- **期望输出位置**：录制会话重放与持久化输出属于顶层快照；ARIA、几何、生成器、CLI 与单元期望留在拥有测试旁。按拥有者的 test lane 选。
- **包 manifest、公开导出、构建配置、worker/bin 入口或构建后运行时路径**：跑构建、相关 hygiene 检查与拥有者的构建产物 smoke。
- **仓库测试与脚本类型**：`build:check` 只读既有产物，不重建；TypeScript 变更声明完成前先跑最新构建与 `build:check`。
- **真实提供方或 agent 行为**：凭据可用时跑相关 e2e；绝不打印 secret。

不要因为接下来要 commit/push 就重复已通过的检查。

### 把单元覆盖聚焦到受影响源

测试选择与覆盖选择是两回事。文件过滤决定跑哪些测试，覆盖率配置否则会量所有源码。需要单元覆盖时，同时点名拥有测试与必须证明覆盖的源文件：

```sh
pnpm exec vitest run packages/<group>/<package>/tests/<behavior>.spec.ts \
  --coverage \
  --coverage.include='packages/<group>/<package>/src/**/*.ts'
```

行为确实局限在一个模块时用精确源文件。多个受影响文件/包重复 `--coverage.include`，并传齐拥有测试。配置的 per-file 100% 阈值仍在所选范围内生效。

拥有测试不清楚时，可用依赖图找候选，再人工检查选中测试：

```sh
pnpm exec vitest related packages/<group>/<package>/src/<changed>.ts \
  --run --coverage \
  --coverage.include='packages/<group>/<package>/src/<changed>.ts'
```

`vitest related` 发现不了只经配置、动态加载、子进程、worker、构建产物或外部提供方到达的行为；这些要显式选拥有测试。不要用 `--passWithNoTests`、降低阈值或缩窄 include 来掩盖未覆盖的受影响文件。

## 完整本地演练

只在用户明确要求、诊断 CI 失败，或变更横跨全仓到没有更窄可信集合时，跑完整本地近似。用当前 workflow 与包脚本作清单，不要重建已删除的聚合命令。

## 保护重写历史的推送

rebase 是独立与栈分支的默认刷新方式，评审后也一样。独立重写前 fetch 当前远端分支并记录确切 OID，用 `--force-with-lease=<branch>:<observed-oid>` 发布，让并发更新中止推送。受管栈分支由栈工具提供 lease 保护。**绝不允许裸 `--force`。**

任何重写推送后，重新 fetch 实时 head，重审未解决线程、批准、可合并性与检查。重写前的 commit 哈希与行内评论锚点不是当前证据。

### 级联 rebase 后的验证

级联 sync 把 fetch、rebase、push 合成一个操作，无法在重写与发布之间插入本地验证。运行前要求干净 worktree，记录栈顺序与确切远端 head。返回后：

1. 重查每个分支 head 与官方栈顺序。
2. 对每个被重写层，按其实时 PR base 检查变更范围。
3. 对每个受影响层跑本 skill 选出的相关证据。
4. 所有选中检查通过前，保持 PR 不合并，验证状态报 pending。

验证失败时保留 lease 保护的已发布 head，修复、验证修复，再发布纠正。命令成功不等于栈就绪。

## 处理失败

普通推送前相关检查失败：停下，修复或说明阻塞。不要推上去赌 CI 不同。

失败看起来是环境特定时，先证明：

- 记录确切命令、失败测试与平台差异。
- 确认相关的非平台证据。
- 必需检查优先修跨平台不确定性。
- 只有用户明确要求或同意才绕过本地 hook，并报告具体失败与为什么预期 CI 不同。

## 推送流程

1. 跑一次选中的相关检查。
2. 正常 commit；检查 pre-commit fixer 改过的文件后再继续。
3. 正常 push，或对授权重写分支用确切 lease，让增量类型检查 hook 运行。
4. 验证远端 ref 与本地 `HEAD` 一致：

```sh
git rev-parse HEAD origin/$(git branch --show-current)
```

GitHub PR push 后检查远端 CI：

```sh
gh pr checks
```

pending 就报 pending。归因分支或环境前先看失败。

`gh pr checks` 报「no checks reported」且 `/actions/runs?head_sha=<sha>` 返回 `total_count: 0` 时，先读可合并性：

```sh
gh pr view <number> --json mergeable,mergeStateStatus
```

PR 为 `CONFLICTING`/`DIRTY` 时 GitHub 不创建 `pull_request` workflow run，所以缺信号的原因是冲突，不是基础设施。解决冲突是唯一修复；空 commit、`--allow-empty`、draft/ready 切换、revert 再恢复都不会改变 `total_count`，只增加垃圾历史。分支还不能本地合并时，用 `git merge-tree --write-tree HEAD origin/<base>` 确认冲突路径。
