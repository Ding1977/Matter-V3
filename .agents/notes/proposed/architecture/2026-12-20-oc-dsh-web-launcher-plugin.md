# Agent Note: OpenCode Matter v3 自动打开插件

Status: proposed

## Problem

在 OpenCode Desktop 内使用 DSH Web 目前需要手工启动 `dsh web --no-open`、从日志中复制带一次性令牌的 URL，再手动在内置浏览器打开；同时 DSH Web 默认使用 `~/.dsh/profiles/web`（只有官方基础 bundle），看不到桌面端 `~/.dsh/profiles/desktop` 的插件与配置。需要把「启动 DSH Web → 获取令牌 → 内置浏览器打开」做成独立插件，并把桌面端配置**在允许的边界内**同步给 DSH Web。

DSH 的架构边界来自 `apps/desktop/README.md`：Desktop 独占 `$DSH_HOME/profiles/desktop`，Electron 壳还独占进程级单实例锁；CLI 与 Desktop 共享 `$DSH_HOME` 下的会话、工作区、账号、附件等产品数据，但**不共享**可执行包、插件激活、lockfile 与 `node_modules`。`@deepseek-ai/dsh-desktop-host` 只在 Electron 壳内可用。因此不能把桌面 profile 整目录当成 Web profile 启动，也不能共用 `node_modules`。

## Decision

新增独立插件包 [`plugins/oc-dsh-web`](../../../../plugins/oc-dsh-web/README.md)（包名 `@matter/matter-v3`，显示名 `Matter v3`，清单 id 仍为 `dsh-web` 以保持信任与插件数据目录），只实现 OpenCode GUI 窗口半（`entry = "init.js"`），不并入 `plugins/oc-matter`，也不引入服务端部分或 Matter 依赖。

### 进程与令牌

- `plugin.toml` 声明 `id = "dsh-web"`、`contract = "1.22"`、`capabilities = ["process", "embeds"]`：`Process` 启动 / 监督子进程，`embeds` 能力经 `Contracts.browser` 打开会话侧栏内置浏览器；首次加载需要用户批准能力。
- 窗口加载时默认 `autoStart`：用宿主 `Process.Spawn` 执行 `dshApp dshBin web --no-open --port 0 ...extraArgs`，环境加 `ELECTRON_RUN_AS_NODE=1` 和可选 `DSH_HOME`。子进程运行的是应用的 Electron Node 模式，不依赖系统 Node。
- 监听 `ProcessHandle.Output` 的 stdout，清除 ANSI 后匹配 `https?://...?token=...`；令牌 URL 只保存在插件闭包内存里，不写配置、Store、日志或 Toast。`baseUrlOf` 用纯字符串解析去掉 `token` 参数（不使用窗口环境不一定提供的 `URL` 全局）。
- 拿到令牌后，仅当窗口处于会话路由（`App.Route().kind === "session"`）时调用 `Contracts.Use("browser")` 的 `attached(session)` / `open(session, url)`；不走 `Browser.OpenAsync`，因为后者在内置 browser 插件已附着当前会话（浏览器 RPC attach 或 `BrowserGrant::Held`）时会被抑制并稳定返回 `null`。宿主对 `Contracts.browser.open` 只允许当前路由会话与窗口所属服务器；没有会话路由或契约尚未 ready 时按秒重试最多 120 秒，同时监听 `Sessions.RoutedChanged` 与 `App.RouteChanged`。打开成功后记录会话；切换到未打开的新会话用已登录根地址自动补开，已打开过的会话不重复打开。同一窗口用 `preparing` 与 `autoOpening`/generation 避免并发同步 / 重复启动 / 重复打开标签页。进程退出后清空令牌与已打开会话记录，下次菜单或 `/matter-v3` 重新启动。
- 插件在会话侧栏的 `AddMenuItem("session.panel")` 中注册「打开 Matter v3」（图标 `globe`），同时注册 `/matter-v3` 命令复用已有进程或重新启动；两者都对当前路由会话调用 `Contracts.browser.open`。`ctx.Disposing` 时取消等待任务并 `Kill()` 子进程，宿主也会在插件卸载 / 退出时回收。
- 插件只影响当前路由会话的内置浏览器，不调用系统浏览器；`autoOpen: false` 时只启动并等待 `/matter-v3`。
- DSH Web / Desktop 挂载的 `@matter/ui-appearance` Host 入口经 `webserver/index-inject` 注入脚本，把浏览器标签标题固定为 `Matter v3`（覆盖客户端 `DocumentTitle` 写入的产品标题）；不改变 DSH 的内容或路由。

### 桌面配置白名单同步

- 默认 `syncProfile: true`。同步脚本 [`scripts/sync-web-profile.mjs`](../../../../plugins/oc-dsh-web/scripts/sync-web-profile.mjs) 在构建时内嵌进 `gui/init.js`（`__OC_DSH_WEB_SYNC_SCRIPT__`），启动前由 `App.WriteDataFileAsync` 写入插件数据目录，再用 `Process.RunAsync` 以同一 Electron Node 模式运行；`syncScript` options 可覆盖为外部脚本，`syncProfile: false` 可关闭。
- 脚本只读 `profiles/desktop`，写 `profiles/web`：
  - `WEB_BUNDLE_ALLOWLIST` 是唯一准入点：默认保留 `dsh-base`、`dsh-web-app`，排除 `@deepseek-ai/dsh-desktop-host` 及白名单外的桌面 bundle；Web 原有的 Web-only bundle 保留。
  - 顶层 `dependencies` 只保留白名单 bundle 与 Web 原有依赖，桌面独占依赖不进入 Web。
  - `cordis.patch.yml` 从桌面同步到 Web，旧文件备份为 `cordis.patch.yml.bak-oc-dsh-web`；`cordis.yml` 与 `pnpm-workspace.yaml` 缺失时补默认值。
  - `node_modules` 整棵复制（保留 symlink）到 Web profile，避免共享目录被插件管理器互相修改；桌面 profile 不被改写。
- 同步失败只 Toast 报错，不阻止 DSH Web 启动；同步脚本单独运行也支持 `--desktop` / `--web` 覆盖目录。
- DSH 会话、工作区、账号等产品数据继续靠同一个 `DSH_HOME`（默认 `~/.dsh`）自动共享；不把桌面 profile 复制成 Web profile。

## Alternatives considered

- **并把功能并入 `plugins/oc-matter`**：会让 Matter 工单插件额外承担进程与浏览器能力，且两者失败面无关，故独立成包。
- **启动脚本 / 系统快捷键代替 OpenCode 插件**：拿不到当前路由会话，无法把页面放进会话侧栏内置浏览器，也无法随 OpenCode 生命周期回收进程。
- **整体复制桌面 profile 或让 Web 直接指向桌面 `node_modules`**：违反 DSH 的 Desktop 独占与可执行依赖隔离约束，会把 `dsh-desktop-host` 等 Electron 专属项带坏 Web，也可能让两个插件管理器互相覆盖。
- **把令牌放进 Store / 配置文件供多窗口复用**：违反令牌不落盘约束；多窗口各自启动独立进程是可接受代价。
- **用 app half 单例 + Contracts 共享令牌**：能避免多窗口各自启动，但需要跨半共享一次性令牌和会话间协调，复杂度高于当前单窗口需求，暂不采用。

## Consequences

- 插件首次加载需要用户批准 `process` 与 `embeds` 能力；改过插件后需要重启 OpenCode Desktop 才能加载新能力。
- 白名单是静态列表：DSH 桌面端新增 Web 兼容 bundle 或桌面专用配置段时，需要同步更新 `WEB_BUNDLE_ALLOWLIST` / 配置同步逻辑；否则新 bundle 不会出现在 Web。
- 桌面 `cordis.patch.yml` 是整体快照，包含的桌面壳配置在 Web 端可能不生效；若 DSH 升级引入不兼容配置，需在同步脚本层剔除或拆分。
- 同步覆盖 Web profile 的 bundle / patch / `node_modules`，Web 侧手工修改会被下次同步覆盖（保留 patch 与 package.json 备份）。
- 每个 OpenCode 窗口各自运行一个 DSH Web 子进程（随机端口）；单窗口自动启动与打开路径满足需求。
- 依赖 `MATTER_TOKEN` 等 MCP / 控制器环境时，令牌必须由 OpenCode 进程环境继承，插件不读取也不保存这些值。
