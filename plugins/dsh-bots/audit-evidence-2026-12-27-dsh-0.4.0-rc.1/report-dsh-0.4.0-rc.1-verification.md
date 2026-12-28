# DSH 0.4.0-rc.1 隔离升级验收报告（matter-v3，2026-12-27）

基线：`d99b2a3b`（`origin/main`）。环境：临时 `/tmp/dsh-rc1-upgrade-7609cf74`（rc.1 CLI 由 npm 官方 registry 安装；独立 HOME/DSH_HOME/临时 profiles/Chrome headless）；未改用户 `~/.dsh`、未安装/替换 `DeepSeek Harness.app`、未合并任何 PR。

## 已完成并验证
- **S1/W1**：`plugins/dsh-bots/src/host/wake.ts:29`、`worker-dsh.ts:37` 改为 `declare module '@deepseek-ai/dsh-llm/types'`；全局 grep 无旧写法；rc.1 下 build/typecheck/229 tests 全过。
- **S2/W2+W6**：`dsh-bots`、`dsh-mail`、`dsh-calendar` pin 对齐 `0.4.0-rc.1`/cordis `4.3.0`/schemastery `3.21.0`；dsh-mail peer `schemastery >=3.20.1 <3.22.0`；`package-lock.json` 从官方 registry 重生成（无 alpha.1）；engines.dsh 放宽 `>=0.4.0-alpha.1 <0.5.0`（兼容仍运行 alpha.1 的真实 profile，0.4.0 正式版仍有效）；断言测试同步。
- **S3/W7**：`ui-agent-channel`/`ui-gateway`/`ui-workspace-hub` engines.dsh `<0.5.0`；10 controller + 2 tool 包 peer `<0.5.0`；cordis `~4.3.0`；llm-agent/llm-e2e、ui-matter/ui-gateway/ui-appearance/ui-llm/auth-host/identity/llm-catalog/sync-github/storage-sqlite/matter-server devDeps/deps 对齐 rc.1；根 `pnpm-lock.yaml` 更新；`dependency-catalog.md` 重生成；保留根 `dsh-typert-generator 0.3.0-rc.2`（未重生成 controllers `lib/typert.*`）。
- **S4/W4**：`ui-workspace-hub` 双分支：`typeof ctx.sessions.searchStream === 'function'` 走流式（累积 `matches`、读 `done` hasMore/available/complete、按 archivedFilter 传 archived scope），否则回退旧 `sessions.search`；新增 2 条 rc.1 流式单测；8 个测试文件 54/54 通过。
- **S5**：`dsh-bots` 自定义壳向 `sidebar.workspaces` 补传 `collapsed`；client-shell 断言更新。
- **S6**：dsh-bots 229/229、dsh-mail 206/206、dsh-calendar 209/209；根 `typecheck`、`typecheck:packages`、`packages`、`hygiene`、`catalogs` 均过；`check-all` 仅 `test` 门因 `packages/pm/project/tests/updates.spec.ts` 预先存在的 SQLite UNIQUE 失败（未修改 main 工作树同样复现）。
- **S7**：rc.1 CLI `dsh --version=0.4.0-rc.1`；`--dump-config` 无 compatibility 警告；最小 profile 与全 profile 真实启动，chrome headless 下 `[data-slot-error]=0`、console error=0、pageerror=0；createBot 真实写入、Bots 看板/折叠/插件面板/日历/邮件/主页正常；官方壳回退 `DSH_BOTS_SIDEBAR_SHELL=official` 正常且官方搜索流式命中；Home 搜索 `session/searchStream` 流式命中（WS `matches` 帧 + 渲染结果行）；`llm-pi-ai` → 本地 fake OpenAI 端点完成真实模型回合（`FAKE_RC1_REPLY`）；matter/ matter-worker 预设加载且工具面 31/14；dshBots Remotes 抽查全部 ok；webhook POST 401/200/幂等/413/405/503；用户 `matter-gateway` 配置块 rc.1 `--dump-config` 与 catalog 接受。

## 与报告不一致（以代码为准）
- 该基线无 `plugins/dsh-code-explainer`、`plugins/dsh-browser`（`dsh-browser` 在主工作树 untracked 且不在本 worktree）→ W6 中这两项未做。
- 该基线 `dsh-bots` 客户端无 `UnifiedSearch.tsx`/`sessions.search`（属后续 R1 分支 `c2cdc251`）→ W5 不适用；dsh-bots 测试数 229 而非报告 279。

## 阻塞/待确认
- 真实 `matter-gateway`（127.0.0.1:4320）无虚拟 key → 401 `missing_key`；用 fake OpenAI 端点完成 rc.1 `llm-pi-ai` 真实调用链，真实网关调用需带用户 key（未伪造成功）。
- 桌面 App/rc.1 GUI（`dsh-desktop-host`、`desktopBrowserHost`、`dsh-browser`）未安装验证（S8 不做）。
- rc.1 `searchStream` 首次调用处于 `indexing` 时返回 `done(available:true, complete:false, progress.state=indexing)`，Home 不自动重试（用户重输可命中）；是否在主站迁移加入 retry 待确认。
- `plugins/dsh-bots/README.md` 等文档基线仍写 alpha.1（W9，P2，未做）。
