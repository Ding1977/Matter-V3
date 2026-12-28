# Matter Bots 真实挂载验收证据（2026-12-26）

本目录记录 `@matter/dsh-bots` 挂载到真实 DSH 并接入 Orca Matter v3 页面（DSH Web）的证据。

## 环境事实

- 代码工作分支：`/Users/dylan/orca/workspaces/matter-v3/sunfish`，分支 `Ding1977/feat-matter-bots-dsh`，代码 commit `3940af9d`。
- 主 worktree `/Users/dylan/projects/matter-v3` 的 `plugins/orca-matter-panel` 三个文件已同步为 commit `3940af9d` 同等内容（未提交，保护其它在途改动）。
- 真实 DSH Web：pid `92499`，端口 `63560`，状态文件 `/Users/dylan/Library/Application Support/orca/matter-v3-panel/dsh-web.json` 为 `{"pid":92499,"port":63560,...}`；无 token 访问根地址返回 `401`（正常）。
- Orca 标签：`f722c716-ee47-46bf-bd12-7fc90f1619cb`（原 60711 标签，已导航到 `http://127.0.0.1:63560/`，标题 Matter v3，active/focused）。旧 pid `71317`/60711 已退出。
- 真实桌面 DSH 进程（`35874`）、Matter 网关（pid `63092`）、`staging`/`acp` profile 未改动；未使用任何 Matter 写操作或新凭据。
- 页面新建的测试 Bot「验收测试 Bot」保存在真实本地存储：`~/.dsh/storages/dsh_bots/bots/bot_f08d6a10-9b1e-4907-8829-b05b914fd6d0.json`（文件夹 `~/.dsh/bots/bot`，`homeSessionId=session-c073c3d6-9f54-44cb-941c-ec6b1a0e1558`，未关联 Matter，未跑模型）。13:05 另有业主自行创建的 Bot「Vela」（`bot_6957b2a2-...`），不是本验收脚本创建。

## 真实 profile 改动

- desktop `~/.dsh/profiles/desktop/package.json`：`dependencies` 增加 `"@matter/dsh-bots": "link:/Users/dylan/projects/matter-v3/plugins/dsh-bots"`；`dsh.profile.bundles` 末尾增加 `"@matter/dsh-bots"`。
- desktop `~/.dsh/profiles/desktop/node_modules/@matter/dsh-bots` 符号链接指向 `/Users/dylan/projects/matter-v3/plugins/dsh-bots`。
- desktop `cordis.patch.yml` 与 `pnpm-lock.yaml` 未改。
- web profile 由 `syncWebProfile()` 同步：`package.json` 的 deps/bundles 包含 `@matter/dsh-bots`（web-only bundles `dsh-experimental-inspector-profile`、`dsh-read-aloud-bundle` 保留）；`node_modules` 从 desktop 复制（含 `@matter/dsh-bots` 链接）；`cordis.patch.yml` 从 desktop 覆盖（`cordis.patch.yml.bak-matter-v3` 与 `package.json.bak-matter-v3` 为同步前备份）。
- `cordis.patch.yml` 随 desktop 复制带来的既有同步差异：`ui-settings-general.welcomeNoticeVersion` 由 `2026-09-28.1` 变为 `2026-08-13.1`，`agent-default-model.model` 由 `trae-agent/deepseek-v4.1-flash` 变为 `commandcode/deepseek/deepseek-v4.1-flash`。
- 未在 desktop/web 的 `cordis.patch.yml` 额外禁用 `ui-sidebar`：`@matter/dsh-bots` 自带 bundle patch 默认按 `DSH_BOTS_SIDEBAR_SHELL !== 'official'` 禁用官方 `ui-sidebar`。Matter 壳下未发现冲突，原 Matter 页面全部可用；官方壳回退见报告。

## 备份位置

- 完整临时备份目录：`/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/backup-20261226-mount-bots/`
  - `desktop/`：改动前 `package.json`/`cordis.patch.yml` 及 `node_modules` 清单、symlink 清单。
  - `web/`：改动前 `package.json`/`cordis.patch.yml`、完整 `node_modules-full/` 与 `profile-full-before/`。
  - `worktree/plugin-before/`：主 worktree 插件改动前的备份（`*.githead` 为 86e4d58a 原版）。
- 仓库内便携备份：`profile-backup-20261226/`（desktop/web 的 `package.json`、`cordis.patch.yml`、node_modules 清单与 symlink 清单）。
- 主 worktree 在途改动清单与 patch：`/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/worktree-status-20261226.txt`、`worktree-diff-stat-20261226.txt`、`worktree-inprogress-20261226.patch`、`worktree-untracked-20261226.txt`、`worktree-HEAD-20261226.txt`（HEAD `86e4d58a`）。

## 恢复命令

```sh
BK=/private/var/folders/6w/l4tvly9x0539jskvr31w_1mm0000gn/T/opencode/backup-20261226-mount-bots

# 还原 desktop profile（移除 dsh-bots 依赖、bundle 与链接；cordis 未改）
cp "$BK/desktop/package.json" ~/.dsh/profiles/desktop/package.json
rm -f ~/.dsh/profiles/desktop/node_modules/@matter/dsh-bots

# 还原 web profile（先让或重启插件 worker 停止它启动的 DSH Web）
cp "$BK/web/package.json" ~/.dsh/profiles/web/package.json
cp "$BK/web/cordis.patch.yml" ~/.dsh/profiles/web/cordis.patch.yml
rm -rf ~/.dsh/profiles/web/node_modules
cp -a "$BK/web/node_modules-full" ~/.dsh/profiles/web/node_modules

# 还原主 worktree 插件目录的未提交改动（若已 cherry-pick 则不执行）
git -C /Users/dylan/projects/matter-v3 checkout -- plugins/orca-matter-panel
```

恢复后经 `orca plugin dev request local.matter-v3 matter.open --json --timeout-ms 120000` 重新同步/启动 DSH Web；若只回滚 dsh-bots 功能，去掉 desktop 的 dsh-bots 后重启 DSH Web（插件会重新同步 web）。

## 本目录文件

- `matter-pages.txt`：真实 Orca 内置浏览器（已认证 63560 页面）逐一打开原有 Matter 面板的 DOM 结果，全部 `slotErrors=0`。
- `isolated-playwright-check.json`：隔离复制真实 web profile + 真实 Chrome 1440x900 暗色验收结果（console error/warning、pageerror、失败请求、4xx/5xx 均为空）。
- `isolated-server-log.txt`：隔离实例服务端 stdout/stderr（已脱敏 token；无 dsh-bots warning/error；`dsh-mermaid-pele` skip 仅因临时目录相对 symlink 深度失效）。
- `scripts/isolated-check.js`、`scripts/check-matter-pages.py`：可复现检查脚本（令牌只在内存中传递，不落盘；日志脱敏）。
- `profile-backup-20261226/`：便携备份。
- 截图（PNG）：
  - `00-narrow-initial.png` 真实 Orca 标签初始窄屏（侧栏折叠）
  - `01-matter-shell-sidebar-expanded-narrow.png` 展开 Matter 壳侧栏（Bots/群聊/项目/对话）
  - `02-issues-page.png` 工单（45 条）
  - `03-projects-page.png` 项目
  - `04-bots-board.png` Bots 看板（空）
  - `05-bots-groups.png` 群聊
  - `06-create-bot-dialog.png` 新建 Bot 对话框
  - `07-bot-created-sidebar.png` 创建「验收测试 Bot」成功（toast、Bots 分组、对话出现）
  - `08-bots-board-with-bot.png` Bots 看板含「验收测试 Bot」
  - `09-isolated-real-profile-1440-dark.png` 隔离同 profile 1440 暗色首页
  - `10-isolated-issues-1440-dark.png` 隔离 1440 工单
  - `11-isolated-bots-board-1440-dark.png` 隔离 1440 Bots 看板
  - `12-isolated-groups-1440-dark.png` 隔离 1440 群聊
  - `13-final-boss-tab-bots-board-wide.png` 最终业主标签（1265x1219 宽屏）停在 Bots 看板，侧栏含「验收测试 Bot」
