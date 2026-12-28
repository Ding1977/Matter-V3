# 让合并后的 Matter 代码在可点实例里可见

## 你会得到

一个独立目录里的 DSH Web 预览进程：它检出 `origin/main`（或 `--ref`）的最新提交、安装依赖、构建 `@matter/ui-matter` 浏览器 bundle，并用隔离的 `DSH_HOME`（在 `<worktree>/.preview/dsh-home`）启动；脚本打印带一次性登录 token 的 URL、端口、PID 与日志路径，并确认页面的 `__DSH_BOOT__` 条目含 `@matter/ui-matter`。不写 `~/.dsh`、不动主工作树；再次运行先停旧进程再起新进程。

## 前置条件

- 仓库可 `git fetch origin`；Node 24+ 与 pnpm 10.34.9 可用；本机能解析 `origin/main`。
- 一个 `dsh` CLI：默认用 `/tmp/dsh-bots-rc1-cli/node_modules/.bin/dsh`（0.4.0-rc.1），也可用 `--dsh-bin <path>` 或 `DSH_BIN` 指向 `DeepSeek Harness.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`。
- Matter 读写令牌按 `MATTER_TOKEN` 环境变量、`/bin/launchctl getenv MATTER_TOKEN` 或 `--token-file <0600 文件>` 提供；控制器 Host 默认连 `http://192.168.3.153:3211`，可用 `--matter-url` 覆盖。
- 目标目录应为专用预览目录（默认 `~/orca/workspaces/matter-v3/matter-preview`）；不要指向主工作树、当前工作树或已存在的分支工作树。

## 步骤

1. 在任意一个包含本脚本的仓库工作树里刷新预览：`node scripts/preview/refresh.mjs`。它依次执行 `git fetch origin`、新建或 `reset --hard` 一个 detached 工作树、`pnpm install --frozen-lockfile --ignore-scripts`、构建 `@matter/ui-matter` 及其依赖包、写隔离 profile、停旧进程、启动 `dsh preview --no-open --port 0`。
2. 需要指定版本或目录时传参，例如 `node scripts/preview/refresh.mjs --ref origin/main --dir ~/orca/workspaces/matter-v3/matter-preview --port 0`。`--no-install` / `--no-build` 复用已安装、已构建的工作树；`--dsh-home <dir>` 可把 profile 放到别处（仍须是隔离目录）；`--profile <name>` 只改隔离 `DSH_HOME` 内的 profile 名。
3. 打开脚本打印的 URL 完成一次性 token 登录；之后用不带 token 的同源地址刷新即可。运行状态文件在 `<worktree>/.preview/dsh-web.pid`、`dsh-web.log`、`build.log`，权限均为 0600。

## 验证

1. 脚本退出码 0，末尾输出 `boot check: N entries, @matter/ui-matter=yes, @matter/client-data=yes`，并给出 `URL`、`port`、`PID` 与 `worktree: <dir> @ <sha>`（`<sha>` 等于 `git rev-parse origin/main`）。
2. 在浏览器控制台执行 `window.__DSH_BOOT__.entries.map(e => e.id).filter(id => /matter/.test(id))`，应看到 `@matter/ui-matter` 与 `@matter/client-data`；侧栏有「工单 / 项目 / 文档 / 成员 / 团队」入口，工单页列出 Matter 远端数据。
3. 脚本打印的 `boot entry @matter/ui-matter ... -> HTTP 200` 表示按登录后的 Cookie 取到了浏览器 bundle；`ls -l <worktree>/packages/client/ui-matter/lib/client.js` 的修改时间晚于本次运行。
4. 再跑一次 `node scripts/preview/refresh.mjs --no-install --no-build`：日志先出现 `stopping previous dsh web pid=<旧PID>`，随后新 PID 与端口不同，旧 PID 已不存在（`ps -p <旧PID>` 无输出）。

## 失败与恢复

- `找不到 dsh CLI` → 用 `--dsh-bin` 或 `DSH_BIN` 指定可执行文件或 `lib/bin.js`。
- `dsh web exited before printing a login URL` 或 `timed out ... waiting for the dsh web login URL` → 看脚本打印的脱敏日志尾部，或 `<worktree>/.preview/dsh-web.log`；常见原因是 profile 里的 Host 包未构建或被兼容校验禁用。
- `page booted but __DSH_BOOT__ entries ... do not include @matter/ui-matter` → 检查 `<worktree>/.preview/dsh-home/profiles/preview/package.json` 的 `dsh.profile.bundles` 是否含 `@matter/ui-matter`，以及 `node_modules/@matter/ui-matter` 是否为指向已构建包的链接。
- `target ... is an existing branch worktree` 或 `uncommitted tracked changes` → 换一个 `--dir`，或先清理该 detached 预览工作树；脚本不会对分支工作树或脏工作树执行 `reset --hard`。
- 工单/项目/文档页为空或报 401 → `MATTER_TOKEN` 缺失或过期；用 `--token-file` 指定 0600 文件，或确认 `launchctl getenv MATTER_TOKEN` 有值。
- 脚本提示旧 PID「is not this preview's dsh web」→ 该 PID 已被其他进程复用，脚本不杀它，仅清理了 pid 文件。

## 延伸

- 预览脚本源码：[scripts/preview/refresh.mjs](../../scripts/preview/refresh.mjs)
- 桌面 profile → Web profile 的白名单同步与 `@matter/ui-matter` 相关包：[plugins/oc-dsh-web/README.md](../../plugins/oc-dsh-web/README.md)、[plugins/orca-matter-panel/README.md](../../plugins/orca-matter-panel/README.md)
- 手工在隔离 profile 装配 Matter Host 与控制器：[在隔离 profile 里验证 Matter Remote](matter-host-smoke.md)
- Orca 启动器与原 profile 同步：[在 Orca 中接入 Matter v3 并验证安全闭环](orca-matter-v3.md)
