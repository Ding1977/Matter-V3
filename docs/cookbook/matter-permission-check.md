# 在真实 profile 上验证权限矩阵

## 你会得到

一个隔离 `DSH_HOME` 的 `dsh` 进程，装着 Matter 的存储与三个控制器；用三个非 owner 成员的 PAT 走 `/api`，能观察到「viewer 越权被拒、member 与 agent 同权、撤权后同一令牌立即失效」。

## 前置条件

- 桌面端 `DeepSeek Harness.app` 自带 `dsh`；`DSH_APP` 为应用内可执行文件，`DSH_BIN` 为 `Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`。
- 五个包已构建：`@matter/storage-sqlite`、`@matter/auth-host`、`@matter/project-controller`、`@matter/issue-controller`、`@matter/document-controller`。
- 桌面端升级后 `dsh` 版本可能变（脚本不写死版本号，只看 `--version`）。

## 步骤

一键跑完（推荐）：

```sh
node --import tsx packages/identity/auth-host/scripts/profile-check.ts
```

脚本做四件事：

1. 建隔离 `DSH_HOME` 与 `profiles/web`，`package.json` 只声明两个官方 bundle。
2. `cordis.patch.yml` 用 insert 挂 `@matter/storage-sqlite/host`、`@matter/auth-host` 与三个控制器，全部 `workspaceId: WS-1`。
3. 对同一数据库文件建 owner + 三个成员（viewer、member 人、member Agent），各发一个 PAT。
4. 启动 `dsh --profile web --no-open --port 3877`，用 `Authorization: Bearer <pat>` 逐个调 Remote。

手工等价步骤见[在隔离 profile 里验证 Matter Remote](matter-host-smoke.md)，差别只有两点：patch 里多一条 `@matter/auth-host`；调用带 `Authorization: Bearer` 而不带 Cookie。

## 验证

1. 输出逐项列出七次调用与判定，末尾 `passed: 7  failed: 0`。

   ```text
   viewer 读列表 → ok
   viewer 建单（应拒） → denied remote-access/denied · role viewer may not call matterIssues/create
   member 建单 → ok
   member 移入回收站（应拒） → denied remote-access/denied · role member may not call matterIssues/trash
   agent 建单 → ok
   agent 移入回收站（应拒） → denied remote-access/denied · role member may not call matterIssues/trash
   撤权后 member 读列表（应拒） → denied no-result 401 unauthorized
   ```

2. 加 `-- --json` 得到同一结果的机器可读版本。
3. 失败时脚本以非零退出码结束，并列出未通过项。

## 失败与恢复

- 启动超时 → 看脚本抛出的 profile 日志；常见是 `plugin add` 那一步的包路径不对。
- 越权返回 `gateway/arguments-invalid` 而不是 `remote-access/denied` → 参数写错了，权限检查在参数校验之后，这时断言「被拒」是假阳性。
- 撤权后仍是 200 → 成员缓存没失效，检查 `addMember` / `setRole` / `removeMember` 是否调了 `invalidate`。

## 延伸

- 授权矩阵与角色定义：[`docs/subsystems/identity.md`](../subsystems/identity.md)。
- 策略的端点映射：`@matter/auth-host` 的 `ENDPOINT_ACTIONS`；新加 Remote 方法不带映射会被测试判红。
