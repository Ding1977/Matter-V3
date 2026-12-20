# Matter v3

OpenCode Desktop 的轻量 GUI 插件（包名 `@matter/matter-v3`，目录 `plugins/oc-dsh-web/`，清单 id 沿用 `dsh-web`）：启动 DeepSeek Harness（DSH）Web 并在会话侧栏的内置浏览器打开 Matter v3，同时把桌面端的 profile 配置按白名单同步到 DSH Web 使用的 `profiles/web`。浏览器标签标题由同步 profile 里的 `@matter/ui-appearance` 固定为 `Matter v3`。

## 它能做什么

- **自动启动 DSH Web**：插件在窗口加载时默认启动 DSH，使用应用自带的 Electron 以 Node 模式运行内置 `bin.js web --no-open --port 0`，端口由系统分配，避免和已有的 Web 进程冲突。
- **自动打开内置浏览器**：只从子进程 stdout 中读取 `dsh web: http://…/?token=…` 这一行；令牌只留在插件内存中，拿到带令牌的 URL 后在会话侧栏的内置浏览器里打开一次，不写入配置、Store、日志或 Toast。启动早期或窗口停在首页 / 新建草稿时，会等 `App.Route()` 切到会话路由；`Browser.OpenAsync` 对第三方插件偶尔返回 `null` 时按秒重试，最多 120 秒。打开成功后记住当前会话；切换到尚未打开过的新会话时用已登录的根地址自动补开（已打开过的会话不重复打开），且不显式传 `sessionId`，由宿主按当前路由会话打开。首次打开后 DSH Web 用该令牌换取会话 Cookie。
- **侧栏菜单与命令入口**：会话侧栏「＋ / 新标签」菜单里有一项「打开 Matter v3」，命令面板与斜杠命令 `/matter-v3` 也可触发；首次自动打开失败时手动补开带令牌地址，之后打开不带令牌的根地址。进程随插件卸载或热重载被宿主回收；进程退出后再次触发入口会重新启动并获取新令牌。
- **桌面配置白名单同步**：默认在启动 DSH Web 前，把桌面端 `profiles/desktop` 中适用于 Web 的 bundle 与配置同步到 `profiles/web`，保留 Web 自己的基础层，排除 `@deepseek-ai/dsh-desktop-host` 等桌面壳专用项；详见下文。
- **固有共享**：DSH Desktop 与 DSH Web 使用同一个 `DSH_HOME`（默认 `~/.dsh`），所以会话、工作区、账号、附件等产品数据自然共享，不需要同步。

## 安装与配置

1. 把插件目录加入 OpenCode 配置（全局或项目 `opencode.json(c)`）：

   ```jsonc
   {
     "plugins": [
       {
         "package": "./plugins/oc-dsh-web",
         "options": {
           "autoStart": true,
           "autoOpen": true,
           "syncProfile": true
         }
       }
     ]
   }
   ```

2. 插件声明 `process` 与 `embeds` 两个宿主能力：前者用于启动并监督 DSH Web 子进程，后者用于会话侧栏的内置浏览器。插件首次加载时 OpenCode 会列出能力请求，需要用户确认。
3. 启动 OpenCode Desktop 前，如果需要使用同步过来的 Matter 控制器，确保 `MATTER_TOKEN` 在应用环境里可用（例如 macOS 的 `launchctl setenv`，或由启动器注入）。插件不读取、不保存令牌值；DSH Web 继承 OpenCode 进程环境并按桌面配置里的 `tokenEnv` 读取。

### 插件 options

| 键 | 默认值 | 说明 |
|---|---|---|
| `dshApp` | 本机 `/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness` | DSH 应用的 Electron 可执行文件 |
| `dshBin` | 由 `dshApp` 推导 | `app.asar` 内的 `@deepseek-ai/dsh/lib/bin.js` |
| `dshHome` | 不设置，继承应用环境 | 设置后作为 `DSH_HOME` 传给 DSH Web 与同步脚本 |
| `port` | `0` | 传给 `dsh web --port`；`0` 表示由系统分配 |
| `autoStart` | `true` | 窗口加载时自动同步并启动 DSH Web |
| `autoOpen` | `true` | 拿到令牌并在有路由会话时自动打开内置浏览器 |
| `syncProfile` | `true` | 启动前执行白名单同步；设为 `false` 跳过 |
| `syncScript` | 内置脚本 | 显式指定外部同步脚本路径，覆盖内置脚本 |
| `extraArgs` | `[]` | 追加到 `dsh web` 的参数 |
| `env` | `{}` | 追加到子进程环境的变量（不要在这里放令牌明文） |

## 配置同步的做法与边界

DSH 明确区分“共享产品数据”和“不共享可执行包 / 插件激活 / lockfile / `node_modules`”；CLI 也不能启动桌面独占的 `profiles/desktop`。因此插件不整体复制桌面 profile，而是把同步脚本 `scripts/sync-web-profile.mjs` 内嵌进构建产物，启动前写入插件数据目录并通过宿主 `Process.RunAsync` 执行。脚本只读桌面 profile，不改它：

1. **bundle 白名单**：保留 Web 自己的 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` 基础层，只接纳白名单里的桌面 bundle；`@deepseek-ai/dsh-desktop-host` 以及白名单外的桌面新 bundle 被排除。Web 原有的 Web-only bundle 保留。
2. **依赖过滤**：只保留白名单 bundle 对应的顶层依赖和 Web 原有依赖；桌面独占依赖不进入 Web。
3. **配置层**：桌面 `cordis.patch.yml` 写入 Web profile，修改前在 `cordis.patch.yml.bak-oc-dsh-web` 留一份备份；`cordis.yml` 不存在时写入 `[]`，`pnpm-workspace.yaml` 不存在时写入 `packages:\n  - .\n`。
4. **隔离的 `node_modules`**：整棵复制桌面 profile 的 `node_modules` 到 Web profile（保留 symlink 指向），而不是让两个 profile 共享同一个目录，避免插件管理器互相改写。桌面 `package.json` 或 `cordis.patch.yml` 发生变化后，下次启动同步会重新刷新。

当前白名单位于 `scripts/sync-web-profile.mjs` 的 `WEB_BUNDLE_ALLOWLIST`，包含 DSH 官方 Web 兼容 bundle、`@deepseek-ai/dsh-linear`、`dshmarket`、`dsh-mermaid-pele`、`@matter/dsh-calendar`、`@local/dsh-mail`、`@matter/ui-workspace-hub`。DSH 桌面端新增 bundle 时，需要把它核实并加入白名单后才会同步到 Web。

> 同步后的 `cordis.patch.yml` 会包含桌面端所有配置段。桌面壳专用配置（如 `ui-cua`）在 Web 端可能不激活或退化，但不会阻止启动；如果 DSH 升级后某个桌面配置只适用于桌面壳，应把对应段从同步脚本里剔除，而不是整体复制。

## 结构与接口

```text
plugins/oc-dsh-web/
├── gui/                     纯窗口插件文件夹
│   ├── plugin.toml          清单：capabilities = ["process", "embeds"]
│   ├── init.js              构建产物，内嵌同步脚本源码
│   └── locales/             中英文词典
├── gui-src/
│   ├── core.ts              options 解析、进程参数、令牌 URL 提取、根 URL 去除令牌
│   ├── init.ts              defineWindow：同步、启动、监听 stdout、打开内置浏览器、/matter-v3 命令
│   └── env.d.ts             构建时内嵌脚本的类型声明
├── scripts/
│   ├── build-gui.mjs        esbuild 打包 gui/init.js
│   └── sync-web-profile.mjs 白名单同步脚本（也可单独运行）
└── test/                    核心逻辑、打包冒烟、同步脚本测试
```

- 插件只实现窗口半（`entry = "init.js"`），没有服务端部分，也不需要 `src/` 或 `server-rpc`。
- 进程参数固定为 `[dshBin, "web", "--no-open", "--port", "<port>", ...extraArgs]`；环境注入 `ELECTRON_RUN_AS_NODE=1`，不通过 Shell 拼接。
- 子进程 stdout 缓冲最多保留 8192 字符，去除 ANSI 转义后匹配带 `token` 的 HTTP(S) URL；重复输出不会重复打开标签页。
- 自动打开监听 `Sessions.RoutedChanged` 与 `App.RouteChanged`，并以 `App.Route().kind === "session"` 判断当前确实处在会话路由：宿主只允许第三方插件在会话页面调用 `Browser.OpenAsync`，首页 / 新建草稿 / 设置页会返回 `null`。打开前调用 `Browser.Prepare(60)` 预热浏览器引擎；`Browser.OpenAsync({ url })` 不传 `sessionId`，由宿主按当前路由会话打开（显式传 `sessionId` 在 OpenCode 2.6.5 会返回 `null`）。拿到令牌后在会话路由上按秒重试（最多 240 次）；打开成功后记录该会话，切换到未打开过的新会话时用已登录根地址自动补开，已打开过的会话不重复打开。

## 开发与验证

```sh
npm install
npm run check      # GUI + Node 类型检查、构建、全部测试
npm run sync       # 手动执行一次桌面 → Web 配置同步
```

- 修改 `gui-src/` 或 `scripts/sync-web-profile.mjs` 后必须运行 `npm run build` 重新生成 `gui/init.js`；`npm test` 会先自动构建。
- 同步脚本单独运行时可带 `--desktop <dir>`、`--web <dir>` 覆盖默认的 `$DSH_HOME/profiles/{desktop,web}`。
- 真机验收需要重启 OpenCode Desktop，让新插件加载并批准能力请求；处于旧桌面会话中的插件不会热载入新的 `Process` / `embeds` 能力。

## 已知限制

- 窗口不在会话页面（首页 / 新建草稿 / 设置页）时，第三方插件调用 `Browser.OpenAsync` 会被宿主拒绝并返回 `null`；自动打开会等待切到会话后再开，超过 120 秒则需用侧栏菜单或 `/matter-v3` 手动打开。
- 只针对 macOS 与本机 DSH 应用路径验证；其他平台需要配置 `dshApp` / `dshBin` 并重新验证。
- 窗口半按窗口执行：打开多个 OpenCode 窗口会各自启动一个 DSH Web 进程（端口互不冲突）。单窗口使用不受影响。
- `dsh web` 的登录令牌只在启动行打印一次；如果 `Browser.OpenAsync` 持续失败或进程退出，需要 `/matter-v3`（或侧栏菜单）重启 DSH Web 进程获取新令牌（当前实现会等待并发，避免同一窗口重复启动）。
- 同步是“桌面配置快照到 Web”的单向覆盖；Web 侧对 bundle 或 `cordis.patch.yml` 的手工修改会在下次同步时被覆盖（会保留 `.bak-oc-dsh-web` 备份）。
- 同步后 DSH Web 中的桌面专用配置段是否生效取决于 DSH 自身；本插件只负责 bundle 白名单、依赖和配置文件的搬运。
