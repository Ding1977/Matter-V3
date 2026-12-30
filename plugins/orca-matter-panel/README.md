# Matter v3 Orca 启动器插件（`plugins/orca-matter-panel`）

Orca 的 **Matter v3** 标准启动器插件（形态 A：`trusted-worker` + components 启动器面板）：以 Orca 内置浏览器为外壳，一键启动 DeepSeek Harness（DSH）Web 并打开完整的 Matter v3 应用（工单、项目、文档、成员、团队等页面），不在右栏复制工单 UI，也不直连 Matter 后端或 SQLite。安装后的身份是 `ding1977.matter-v3`（catalog/Git 安装）；本机目录或 dev 加载为 `local.matter-v3`。清单见 [`orca-plugin.json`](orca-plugin.json)，发布目录见仓库根 [`orca-catalog.json`](../../orca-catalog.json)。

## Summary

- **右侧栏活动栏「Matter v3」启动器 / 状态页**：显示目标工作区、DSH Web 服务状态、内置浏览器标签页状态和 Matter 令牌状态；分别展示 **错误**（`danger`）与 **提示**（`warning`）；提供「打开 Matter v3」「刷新状态」「把当前工作区设为固定目标」以及保存 / 清除 `MATTER_TOKEN`（写入 `secrets:own`，不回显、不落日志）。
- **命令面板「打开 Matter v3」** 与 **状态栏项「Matter v3」**（左侧，`Mod+Alt+M`）：执行同一个打开流程；worker 推送状态到面板与状态栏。
- **默认在当前聚焦工作区打开**：`settings.worktree` 留空即跟随当前聚焦工作区；可在设置中固定目标工作区选择器（`identity:<id>`、`folder:<id>`、`id:<repo>::<path>`、`path:<abs>`），也可用面板按钮把当前工作区设为固定目标。选择器按 Orca workspace id 原样规范化，不凭 `kind === "folder"` 给 `<repoId>::<path>` 套 `folder:`。
- **只在目标工作区复用标签页**：只复用目标工作区的 Matter v3 标签页；没有就在目标工作区新建；其它工作区的 Matter v3 标签页不会被复用、聚焦或关闭，只在消息与 `warnings` 里提示「另有 n 个 Matter v3 标签页在其它工作区（未动它）」。标签页切换始终带 `--worktree <目标选择器>`，没有全局回退。
- **配置与令牌真正可用**：配置全部来自 `settings:own` 的 `contributes.settings`；令牌按 `secrets:own` 的 `MATTER_TOKEN` → 设置 `tokenFile`（权限 0600）→ macOS `launchctl getenv MATTER_TOKEN`（可选回退）解析。Orca worker 不继承 `MATTER_*`、`MATTER_PANEL_*`、`DSH_HOME` 等环境变量，插件也不读取它们。
- **安全的 profile 副作用**：`syncProfile` 默认 `false`；只有显式在设置中开启时，才会在启动 DSH Web 前把桌面 profile 白名单同步写入 `$DSH_HOME/profiles/web`（保留 `.bak-matter-v3` 占位跳过，不删除占位）。默认不写任何 DSH profile。
- **状态与日志**：当前 DSH Web 的 `pid` / `port` / `startedAt` 存在 Orca 插件自己的 `storage:own`（key `dsh-web`），位置由 Orca 管理；不再手写 `ORCA_USER_DATA_PATH` 下的状态文件。`orca.log` 记录 profile 同步 / 令牌解析 / DSH 启动与退出 / CLI 诊断，全部经 `redactSecrets` 脱敏，绝不记录 URL 或令牌。
- **结构化错误**：`matter.open` 返回 `code`（如 `selector_not_found`、`browser_tab_not_found`、`cli_timeout`、`cli_unavailable`、`dsh_start_failed`、`no_focused_workspace`）和可操作中文提示；目标解析失败时错误里带选择器与来源，不回退到无关工作区。

## 触发方式

1. 右侧栏活动栏点击 **Matter v3** 图标，打开启动器面板，点击 **打开 Matter v3**。
2. 命令面板执行 **打开 Matter v3**。
3. 点击底部状态栏左侧的 **Matter v3** 项。
4. 按快捷键 `Mod+Alt+M`（macOS 为 Option+Command+M）。
5. 面板里的「把当前工作区设为固定目标」可把当前聚焦工作区写入 `settings.worktree`。

首次点击会启动 DSH Web（若开启了 `syncProfile` 则先同步 profile），可能需要几秒钟；再次触发复用已运行的 DSH Web 进程与目标工作区里已打开的 Matter v3 标签页。操作与故障恢复步骤见[在 Orca 中接入 Matter v3](../../docs/cookbook/orca-matter-v3.md)，集成边界与理由见 [Orca 客户端接入 Agent Note](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)。

## 安装方式

安装前可先只读检查：

```sh
orca plugin validate plugins/orca-matter-panel
orca plugin inspect plugins/orca-matter-panel
```

### 1. 通过 catalog（仓库 monorepo 的标准方式）

仓库根有 [`orca-catalog.json`](../../orca-catalog.json)（`catalogVersion: 2`，`id: ding1977.matter-v3`，`source.path: plugins/orca-matter-panel`）。在 **Settings → Plugins → ⋯ → Catalog sources…** 添加仓库 URL 与 `main`：

```text
https://github.com/Ding1977/Matter-V3.git
```

或使用 CLI：

```sh
orca plugin catalog add https://github.com/Ding1977/Matter-V3.git --ref main
orca plugin install ding1977.matter-v3 --catalog https://github.com/Ding1977/Matter-V3.git
```

首次安装返回 `approval_required`（退出码 3），列出 `trusted-worker`、`workspace:read`、`settings:own`、`storage:own`、`secrets:own`、contributions 与指纹；确认后按提示加 `--approve <fingerprint>`。catalog 的 `releases` 固定到精确 commit 与 `contentHash`，由 `orca plugin release-entry plugins/orca-matter-panel` 生成。**`orca-catalog.json` 在 PR 合入默认分支后才对默认分支上的 catalog 生效**；未合入前可用本机目录或分支 ref 测试。

### 2. Git URL

`orca plugin install <owner/repo>` / Git URL 安装要求 `orca-plugin.json` 位于仓库根。本仓库是 monorepo，清单在 `plugins/orca-matter-panel`，所以直接对本仓库使用 Git URL 找不到清单；请用上面的 catalog（`source.path` 指向子目录）或本机目录安装。若把该插件目录发布为独立仓库，则在独立仓库根运行 `orca plugin install <owner/repo>` 即可；publisher 由仓库 owner 推导（`ding1977.matter-v3`）。

### 3. 本机目录（folder / dev 开发）

```sh
# 正式安装本机目录（publisher 为 local）
orca plugin install plugins/orca-matter-panel
# 开发加载（会以 local.matter-v3 覆盖同 key 的已安装副本）
cd plugins/orca-matter-panel
orca plugin dev load . --json
orca plugin open local.matter-v3 --panel matter-v3
```

首次同样需要主人批准指纹；自动化流程不得自行批准。`orca plugin validate` / `inspect` 只读检查，不加载插件。

## 设置（Orca 设置 → 插件 → Matter v3）

`orca-plugin.json` 的 `contributes.settings` 声明以下设置，worker 用 `settings.get` 读取，并在 `settings.onDidChange` 时刷新目标与状态：

| 键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `worktree` | string | `""`（当前聚焦工作区） | 固定目标工作区选择器：`identity:<id>`、`folder:<id>`（项目组 folder workspace）、`id:<repo>::<path>` 或 `path:<abs>`；留空跟随当前聚焦工作区。无效或找不到时报错（带选择器与来源），不回退无关工作区 |
| `dshApp` | string | 空（`$HOME/AItools/apps/DeepSeek Harness.app/...`） | DSH 应用可执行路径 |
| `dshBin` | string | 空（由 `dshApp` 推导） | DSH CLI `bin.js` 路径 |
| `dshHome` | string | 空（`$HOME/.dsh`） | DSH 数据目录（`DSH_HOME`）；影响 profile 同步与 DSH Web 子进程 |
| `tokenFile` | string | 空 | 可选：权限 0600 的令牌文件路径；优先级低于 `secrets:own` 的 `MATTER_TOKEN`，高于 macOS launchctl 回退 |
| `syncProfile` | boolean | `false` | 显式开启后才在启动 DSH Web 前同步桌面 profile 到 `$DSH_HOME/profiles/web`；保留 `.bak-matter-v3` 占位跳过 |

## 安全与令牌处理

- **不承担 Matter 数据访问**：插件不直读/写 `matter.sqlite`，不调用 Matter HTTP API，不持有业务 PAT，也不复制工单 UI；业务数据由 DSH Web 内的 Matter 面板按既有身份与授权访问（边界见 [`orca-interop.md`](../../docs/subsystems/orca-interop.md)）。
- **令牌来源**：解析顺序为 `secrets:own` 的 `MATTER_TOKEN`（面板「保存令牌」/「清除令牌」或 `orca plugin dev request . matter.saveToken --data '{"token":"..."}'`）→ 设置 `tokenFile` 指定的 0600 文件（仅属主可读写，否则忽略）→ macOS `launchctl getenv MATTER_TOKEN`（可选回退）。非 macOS 平台没有 launchctl 回退；都取不到时会明确提示 `需要配置 MATTER_TOKEN`。worker 环境变量 `MATTER_TOKEN`、`MATTER_PANEL_TOKEN_FILE` 等不会被继承或读取。
- **令牌只进入 DSH Web 子进程环境**：只放进 DSH Web 子进程的 `MATTER_TOKEN` 环境变量；不写入日志、状态、请求返回值、面板文本、README、源码或提交，也不出现在错误消息里。
- **登录地址只在 worker 内存中**：DSH Web 启动时打印的带 `token` 的一次性登录地址只保存在 Node worker 进程内存里，直接作为 Orca CLI 的本地参数传给 `tab create` / `goto`；不会写入面板渲染文本、返回值、日志、状态或仓库。所有错误/日志离开 worker 前都会用 `redactSecrets` 去掉 URL 与 `token=` 值。
- **状态存储**：`storage:own`，key `dsh-web`，只含 `{ pid, port, startedAt }`（无令牌、无 URL），位置由 Orca 插件存储管理。worker 被强制重启后据此清理上一次残留的 DSH Web（先用 `ps` 校验命令行确实是本插件的 `bin.js web --no-open --port`，无法确认的进程不会被杀掉）。
- **DSH profile 同步（显式开启才执行）**：与 `plugins/oc-dsh-web/scripts/sync-web-profile.mjs` 相同的白名单同步，只读桌面 profile，写 `$DSH_HOME/profiles/web` 前保留 `*.bak-matter-v3` 备份，不修改桌面 profile。用户在该目录放 `<file>.bak-matter-v3` 目录占位时整体跳过并且不删除、不改写占位。默认 `syncProfile: false`，不写任何 profile；同步失败/跳过会写入 `warnings`、`detail` 与 `orca.log`。
- **面板与命令返回值不含敏感信息**：`matter.status` / `matter.open` / 命令返回值只含状态、`warnings`、`detail`、`error`、结构化 `code` 与脱敏消息。

## 权限与批准（需要主人操作）

清单 `orca-plugin.json` 声明的访问遵循最小权限原则：

- **execution `trusted-worker`**：插件需要启动 DSH Web 子进程、运行 Orca CLI（当前 Orca host API 1.4.328 没有内置浏览器标签页方法）、读写插件自己的存储/设置/加密 secrets，因此必须使用 `trusted-worker`，在独立 Node 进程中以用户账号运行，需要主人明确批准并在指纹变化后重新批准。
- **capability `workspace:read`**：读取当前聚焦工作区与工作区列表，用于解析并校验目标工作区、订阅 `workspace.changed` 刷新目标/状态。
- **capability `settings:own`**：读取并在 Orca 设置中修改本插件设置（`contributes.settings`）。
- **capability `storage:own`**：保存 `dsh-web` 状态（pid/port/startedAt）。
- **capability `secrets:own`**：保存 `MATTER_TOKEN` 到插件自己的加密 secrets 文件。
- **contributions**：面板 `Matter v3`、命令 `打开 Matter v3`、事件订阅 `workspace.changed`、状态栏项 `Matter v3`、快捷键 `Mod+Alt+M`、设置项 `worktree` / `dshApp` / `dshBin` / `dshHome` / `tokenFile` / `syncProfile`。

指纹绑定插件版本、文件与访问项，文件或权限变化后需要重新批准；`orca plugin validate . --json` 与 `orca plugin inspect . --json` 是只读检查，不加载插件。不要在仓库或自动化流程里写死指纹。

## 验证与检查

本机有 Orca CLI 时，在仓库根目录运行完整本地检查（`types` → `tsc` → `validate` → `test` → `check`）：

```sh
pnpm run check:orca-plugin
```

逐项命令（在插件目录执行）：

```sh
cd plugins/orca-matter-panel
orca plugin types .
pnpm exec tsc -p .
orca plugin validate . --json
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
orca plugin release-entry . --json
orca plugin validate ../../orca-catalog.json --json
```

`orca plugin test .`（44 用例）覆盖：配置/设置默认值（`worktree` 空=聚焦、`syncProfile` 默认关闭）、workspace id 形状（folder-kind repo `<repoId>::<path>`、git worktree `identity:`、项目组 folder workspace `folder:<uuid>`、无效/找不到 selector 不回退）、令牌解析（secrets > 0600 文件 > macOS launchctl、env 不可见、非 macOS 明确提示）、profile 占位跳过与 warning、只复用目标工作区标签页与跨工作区提示、结构化错误码、workspace.changed 刷新与面板推送、状态保留 warnings。`orca plugin check .` 渲染 idle / running / busy / error 四个面板场景（busy/error 含 warnings）。

需要实测加载或截图时，先在**隔离的 dev profile**（或经主人批准）加载，不要写正式 Orca profile 或真实 `~/.dsh/profiles/web`。

## 扩展点

- `src/protocol.ts` 拥有面板 ↔ worker 的请求/事件契约（`matter.status` / `matter.open` / `matter.saveToken` / `matter.clearToken` / `matter.pinWorktree` 与 `matter.status.changed` 及状态结构）。
- `src/panel.tsx` 是启动器 / 状态页 UI；`src/worker.ts` 是配置解析、令牌解析、profile 同步、DSH Web 子进程与进程树结束、Orca CLI 调用、工作区选择器解析与状态栏/命令/事件接线；`src/panel.check.ts` 提供 `orca plugin check` 场景。
- `orca-plugin.json` 声明面板、命令、事件、状态栏项、设置与权限能力；新增能力或执行权限会改变指纹并要求主人重新批准。
- `WEB_BUNDLE_ALLOWLIST` 控制可进入 Web profile 的桌面 bundle（含 Matter Bots 的 `@matter/dsh-bots`）；`MATTER_WEB_BUNDLES` / `MATTER_WEB_PACKAGES` 让 `@matter/ui-matter` 与 `@matter/client-data`、各 controller 在桌面 profile 已安装时自动进入 Web 的 bundles 与 `link:` 依赖；DSH 升级后新增 bundle 需要在此补入。新增类型由 `orca plugin types .` 生成到被忽略的 `.orca/`，不要提交。
- 插件边界是启动器：需要 Matter 数据的扩展应另做 `worker-panel` 并持最小权限 PAT 经 Matter HTTP 代理，不把 PAT 放进沙箱面板、插件清单或本插件；命令模板见[在 Orca 中接入 Matter v3](../../docs/cookbook/orca-matter-v3.md)。

## Known Limitations

- 默认 DSH 应用路径是 macOS 本机 `$HOME/AItools/apps/DeepSeek Harness.app/...`；可用设置 `dshApp` / `dshBin` 覆盖，只支持本机工作区（远程主机工作区会报 `unsupported_host`）。
- 需要 Orca 桌面端与可执行的 Orca CLI；没有 CLI 时结构化返回 `cli_unavailable` 并在面板显示错误。
- 插件不自动在加载时启动 DSH Web，只有点击面板按钮、命令或状态栏项才启动；启动超时为 60 秒。
- **独立 DSH Web 实例，不与 OpenCode Desktop 的 `oc-dsh-web` 共享进程**：外部已运行的 DSH Web 使用它自己的随机端口与一次性登录令牌，Orca 侧无法取得该令牌；本插件启动自己管理的 DSH Web，并把目标工作区中已有的「Matter v3」标签页导航到自己的实例，而不是再开第二个标签页。它不读取、不附着、也不结束外部 DSH Web 实例（包括外部固定端口 63564 实例）。
- worker 被正常停止/卸载时会在 `deactivate` 里结束 DSH Web 进程树并清理 `storage:own` 中的状态；若 Orca 被强制结束，残留进程由下一次启动的状态清理逻辑识别（通过 `ps` 校验命令行）后替换。
- 标签页复用按内存中的 pageId、已知端口，以及「Matter v3」标题和本机回环地址匹配，并要求标签页的 workspace id 属于目标工作区；若用户把标签页标题改掉并关闭页面，可能新建标签页（仍复用同一 DSH Web 进程）。
- 目标工作区以外的 Matter v3 标签页不会被复用、聚焦或关闭，只在消息、`detail` 与 `warnings` 中提示「另有 n 个 Matter v3 标签页在其它工作区（未动它）」。Orca CLI 没有把标签页移到另一个工作区的命令，需要时手动关闭旧标签页后再点一次打开。
- Matter token 修改或保存后只对下一次启动/重启 DSH Web 生效；当前运行中的子进程环境不会热更新。`secrets:own` 依赖系统 keyring；若 Orca 在该环境报告 OS-backed encryption unavailable（无法保存 secret），请改用设置里的 0600 `tokenFile` 路径，面板会显示包含该指引的错误。
- 开发构建的默认引擎版本地板（`pluginHostVersion`）让 `engines.orca >=1.4.300` 能在 dev 加载；正式发布仍要求 Orca ≥1.4.300 的打包版。
- profile 同步默认关闭；开启后是白名单快照覆盖，`$DSH_HOME/profiles/web` 的手工修改会在下次启动时被覆盖（保留 `.bak-matter-v3` 备份）；`.bak-matter-v3` 目录占位可让同步整体跳过。DSH 升级后新增 bundle 需要补入 `WEB_BUNDLE_ALLOWLIST`。
- 不提供 SSE 健康轮询或后台自动重开；DSH Web 退出后状态显示「启动失败」，再次触发即可重启。
- 旧只读 Matter 数据面板与相关业务环境变量已移除；本插件只负责打开完整的 DSH + Matter v3 Web 应用。
