# Matter Bots 真实挂载（Orca Matter v3 / DSH Web）验收报告（2026-12-26）

## 结论

`@matter/dsh-bots` 已挂载进真实 DSH desktop profile，并通过 `syncWebProfile()` 同步到真实 web profile；Orca 的 Matter v3 页面（DSH Web，pid 92499，端口 63560）已加载新的 Matter 壳侧栏（Bots / 群聊分组、Bots 看板、群聊入口、新建 Bot），原有 Matter 页面（工单 45 条、项目、文档 88 篇、成员、团队、模型网关、代码评审、邮件、日历）全部正常加载。已在真实页面新建本地测试 Bot「验收测试 Bot」并可见，未接 Matter 凭据、未跑模型；页面 `[data-slot-error]=0`。未出现需要回退官方壳的冲突；未重启桌面 DSH、未动网关 63092、未改 `staging`/`acp` profile。

## 代码改动

- 工作分支：`Ding1977/feat-matter-bots-dsh`（worktree `/Users/dylan/orca/workspaces/matter-v3/sunfish`），代码 commit `3940af9d`（未合 main、未 push）。
- `plugins/orca-matter-panel/src/worker.ts`：`WEB_BUNDLE_ALLOWLIST` 增加 `@matter/dsh-bots`（Web 同步会把 desktop 的 bundle、`link:` 依赖和 `node_modules/@matter/dsh-bots` 链接带进 web profile）。
- `plugins/orca-matter-panel/src/helpers.test.ts`：新增单测 `syncWebProfile carries the allowlisted dsh-bots link bundle, dependency and node_modules link into web`。
- `plugins/orca-matter-panel/README.md`：更新 `WEB_BUNDLE_ALLOWLIST` 说明（含 `@matter/dsh-bots` link 接入方式）。
- 验证：`orca plugin validate .`、`orca plugin test .`（28 项全过）、`orca plugin check .`（`ok: true`，无 errors/issues/warnings）在 sunfish 与主 worktree 的插件目录均通过。
- 主 worktree `/Users/dylan/projects/matter-v3` 的 `plugins/orca-matter-panel` 三个文件已同步为同等内容但**未提交**（保护该 worktree 其它 66 条在途改动；插件为 dev 插件，从主 worktree 加载新代码）。建议由协调者在主 worktree 执行 `git checkout -- plugins/orca-matter-panel && git cherry-pick 3940af9d`，或保留这三个文件的本地修改即可。
- dev 插件 `local.matter-v3` 重载后为 `already-approved`（权限仍只有 `workspace:read` + `trusted-worker`，指纹无需更换、无新权限）。

## 真实 profile 改动

- desktop `~/.dsh/profiles/desktop/package.json`：
  - `dependencies` 增加 `"@matter/dsh-bots": "link:/Users/dylan/projects/matter-v3/plugins/dsh-bots"`；
  - `dsh.profile.bundles` 末尾增加 `"@matter/dsh-bots"`；
  - `cordis.patch.yml`、`pnpm-lock.yaml` 未改。
- desktop `node_modules/@matter/dsh-bots` 新增符号链接 → `/Users/dylan/projects/matter-v3/plugins/dsh-bots`。
- web profile 由 `matter.open` 触发 `syncWebProfile()` 同步：
  - `~/.dsh/profiles/web/package.json` 的 `dependencies`、`dsh.profile.bundles` 加入 `@matter/dsh-bots`（保留 web-only bundles `dsh-experimental-inspector-profile`、`dsh-read-aloud-bundle`）；
  - `~/.dsh/profiles/web/node_modules` 从 desktop 复制（含 `@matter/dsh-bots` 符号链接）；
  - `~/.dsh/profiles/web/cordis.patch.yml` 从 desktop 复制（既有同步行为），同步前文件保留为 `cordis.patch.yml.bak-matter-v3`；随 desktop 复制带来的两处既有差异：`welcomeNoticeVersion` 由 `2026-09-28.1` → `2026-08-13.1`，默认模型 `trae-agent/deepseek-v4.1-flash` → `commandcode/deepseek/deepseek-v4.1-flash`。
  - 未在 desktop/web `cordis.patch.yml` 额外添加 `ui-sidebar` 禁用或 `dsh-bots config.ui.sidebarShell` 覆盖：`@matter/dsh-bots` 自带 bundle patch 已按 `DSH_BOTS_SIDEBAR_SHELL !== 'official'` 默认禁用官方 `ui-sidebar`。
- 未改 `staging`/`acp` profile。

### 备份位置

- 完整临时备份：`/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/backup-20261226-mount-bots/`（`desktop/`、`web/`、含 web `node_modules-full/` 与 `profile-full-before/`、`worktree/plugin-before/`）。
- 便携备份：`plugins/dsh-bots/audit-evidence-2026-12-26-real-mount-web/profile-backup-20261226/`（desktop/web `package.json`、`cordis.patch.yml`、node_modules 清单与链接清单）。
- 主 worktree 在途改动备份：`/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/worktree-{status,diff-stat,untracked,HEAD}-20261226.txt` 与 `worktree-inprogress-20261226.patch`（HEAD `86e4d58a`）。

### 恢复步骤

```sh
BK=/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/backup-20261226-mount-bots

# 还原 desktop profile
cp "$BK/desktop/package.json" ~/.dsh/profiles/desktop/package.json
rm -f ~/.dsh/profiles/desktop/node_modules/@matter/dsh-bots

# 还原 web profile（先让插件 worker 停止它启动的 DSH Web）
cp "$BK/web/package.json" ~/.dsh/profiles/web/package.json
cp "$BK/web/cordis.patch.yml" ~/.dsh/profiles/web/cordis.patch.yml
rm -rf ~/.dsh/profiles/web/node_modules
cp -a "$BK/web/node_modules-full" ~/.dsh/profiles/web/node_modules

# 还原主 worktree 未提交的插件改动（若未 cherry-pick）
git -C /Users/dylan/projects/matter-v3 checkout -- plugins/orca-matter-panel
```

恢复后重新打开 Matter v3（`orca plugin dev request local.matter-v3 matter.open --json --timeout-ms 120000`）即可重新同步/启动。`profile-backup-20261226/` 中有同样的小文件备份。

## DSH Web 与 Orca 标签

- 旧 DSH Web pid 71317（端口 60711）在 dev 插件 reload 时由插件正常退出并清理状态文件；其 Orca 标签 `f722c716-ee47-46bf-bd12-7fc90f1619cb` 已导航到 `http://127.0.0.1:63560/`，标题 `Matter v3`，active/focused（宽屏 1265x1219），当前停在 Bots 看板。
- `matter.open` 启动的新 DSH Web：pid `92499`，端口 `63560`；状态文件 `/Users/dylan/Library/Application Support/orca/matter-v3-panel/dsh-web.json` 为 `{"pid":92499,"port":63560,"startedAt":1798261155187}`；无 token 访问根地址返回 401（正常）。
- `matter.open` 临时新建的重复标签 `5966154a-...` 已关闭，避免旧 60711 死页与新页重复。
- 插件状态：`local.matter-v3` status `running`，`matter.status` 返回 `dsh: running, tab: open, detail: null`；`orca plugin logs local.matter-v3` 为空。
- 桌面 DSH（pid 35874）、Matter 网关（pid 63092）保持运行未重启。

## 真机验收

证据目录：`plugins/dsh-bots/audit-evidence-2026-12-26-real-mount-web/`（详见该目录 `README.md` 与截图）。

- 真实 Orca 内置浏览器已认证页面（Orca `browser eval/screenshot/capture/exec` 驱动，非隔离）：
  - 初始加载、`[data-slot-error]=0`、`.dsh-bots-root=1`；网络捕获 25 个请求全部 200（仅 `127.0.0.1:63560`），`orca browser exec console` 与 `errors` 均为 `[]`。
  - Matter 壳侧栏（窄屏抽屉与宽屏均验证）：Bots 分组、群聊分组、项目、对话、已完成、完整工作区浏览器、账户；rail：对话、Bots 看板、群聊、插件、主页、自动化任务、工单、更多面板与入口；头部：新建 Bot、新建群聊、搜索、添加项目等。
  - 「更多面板与入口」列出的原有 Matter 入口：项目、文档、成员、团队、模型网关、代码评审、邮件、日历；逐一点击实测全部加载真实数据且 `[data-slot-error]=0`（见 `matter-pages.txt`；工单 45 条、项目 3 个、文档 88 篇、成员 3 人+2 Agent、日历视图等）。
  - Bots 看板与群聊空态正常；新建 Bot 对话框填写「验收测试 Bot」并创建成功：toast「已创建 Bot「验收测试 Bot」」，侧栏 Bots 组出现该项（主聊天时间「现在」），对话列表自动出现 Home 会话；Bots 看板筛选出现「验收测试 Bot」。全程未配置 Matter 凭据、未触发模型。
  - 业主随后自行在页面创建了 Bot「Vela」（13:05，本地存储 `~/.dsh/storages/dsh_bots/bots/bot_6957b2a2-...`），不在本次自动化验收步骤内。
- 隔离同 profile + 真实 Chrome 无头（1440x900 暗色，复制真实 web profile，临时 DSH_HOME/HOME）：
  - `[data-slot-error]=0`、`.dsh-bots-root=1`、rail/头部入口齐全；
  - 工单/看板/群聊切换后仍 `[data-slot-error]=0`；
  - console error/warning `[]`、pageerror `[]`、failed requests `[]`、4xx/5xx `[]`；
  - 服务端日志无 `dsh-bots` warning/error（仅 `dsh web` 一行、DeepSeek 模型列表探测一行、以及因临时目录相对 symlink 深度失效导致的 `dsh-mermaid-pele` skip 一行；真实 web profile 下该链接有效）。
  - 证据：`isolated-playwright-check.json`、`isolated-server-log.txt`、`09..12-isolated-*.png`。

## 壳与回退说明

- 当前实际运行：Matter 壳（`@matter/dsh-bots` 默认）。官方 `ui-sidebar` 行由 `@matter/dsh-bots/cordis.patch.yml` 禁用；Matter 的 5 个 `sidebar.panellist` 入口以及日历/邮件/工作区中心/网关等入口在 dsh-bots 壳的 rail 与「更多面板与入口」菜单中正常出现，未发现 slot 冲突或页面回归。
- 无需在 desktop profile 的 `cordis.patch.yml` 额外禁用 `ui-sidebar` 行（bundle patch 已做）；本次未改 desktop `cordis.patch.yml`。
- 桌面 profile 已加 `@matter/dsh-bots`：下次桌面 DSH 重启会加载 Bots 与 bundle patch（默认替换为 Matter 壳）。本次未重启桌面 DSH 验证桌面窗口；若希望桌面保持官方壳，启动前设 `DSH_BOTS_SIDEBAR_SHELL=official`。
- 官方壳回退方式（如需）：给启动 DSH 的进程设 `DSH_BOTS_SIDEBAR_SHELL=official`（bundle patch 使官方 `ui-sidebar` 行恢复启用，Host 默认 `ui.sidebarShell='official'`），或在该 profile `cordis.patch.yml` 覆盖 `ui-sidebar disabled: false` 并在 `dsh-bots` 配置 `ui.sidebarShell: official`；官方壳下 `sidebar.panellist` 仍提供「Bots 看板」「群聊」入口（S7c 隔离已验）。注意 web profile 的 `cordis.patch.yml` 下次同步会被 desktop 复制覆盖。

## 遗留问题

1. 主 worktree `plugins/orca-matter-panel` 的三个文件是未提交本地修改（与 `3940af9d` 同等内容）；协调者 cherry-pick 即可统一。主 worktree 其它 66 条在途改动未被修改。
2. 真实 DSH Web 的 stdout/stderr 由插件 worker 持有，`orca plugin logs` 不转发子进程日志，无法直接读取真实进程的服务端告警；页面 console/errors 为空，隔离同 profile 的服务端日志无 dsh-bots 告警，功能实测正常。如需真实进程级日志，可后续给插件加脱敏启动日志转发。
3. 桌面 profile 的 dsh-bots 挂载未在桌面 DSH 进程上重启验证（按任务要求不重启桌面端）；下次桌面重启将出现 Matter 壳/Bots UI。
4. 真实 web 的 `cordis.patch.yml` 被 desktop 同步覆盖（`welcomeNoticeVersion` 与默认模型两处变化，属既有 sync 设计）；如需保留 web 原值需调整同步策略或手工恢复备份。
5. 测试 Bot「验收测试 Bot」保留给业主查看；删除可在 Bots 设置中移除或清理 `~/.dsh/storages/dsh_bots/bots/bot_f08d6a10-...` 与其 Home 会话。
