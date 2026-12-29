# Orca Matter v3 启动器插件（`plugins/orca-matter-panel`）

Orca 的 **Matter v3** 插件（`pluginKey: local.matter-v3`，`trusted-worker`）：以 Orca 内置浏览器为外壳，一键启动 DeepSeek Harness（DSH）Web 并打开完整的 Matter v3 应用（由 `@matter/ui-matter` 渲染的工单、项目、文档、成员、团队等页面），而不是在右栏复制工单 UI 或直连 Matter 后端。

## Summary

- **右侧栏活动栏「Matter v3」启动器 / 状态页**：显示当前目标工作区、DSH Web 服务状态（未启动 / 启动中 / 运行中 / 启动失败）与 Orca 内置浏览器标签页状态（已打开 / 未打开 / 未知）；提供「打开 Matter v3」主按钮和「刷新状态」按钮，并显示加载、空、错误与说明状态。
- **命令面板「打开 Matter v3」**：执行同一个打开流程，返回值直接显示在命令面板结果里。
- **状态栏项「Matter v3」**：位于状态栏左侧（`alignment: "left"`），点击打开或复用页面；状态文字显示服务与标签页状态，悬停提示「打开 Matter v3（固定开在设置的固定工作区，默认 Matter team）」。带 `contributes.statusBarItems` 的插件 worker 在启用期间保持常驻，因此 DSH Web 子进程与内存中的登录地址在插件启用期间一直可用。
- **启动并复用 DSH Web**：第一次点击时执行与 `plugins/oc-dsh-web` 相同的白名单 profile 同步，然后以 `ELECTRON_RUN_AS_NODE=1` 启动 DSH Web（`bin.js web --no-open --port 0`，随机端口）。之后复用同一进程；DSH Web 异常退出后再次点击会重新启动，并复用/导航已有的 Matter v3 标签页，不会每次重复启动。
- **在 Orca 内置浏览器中打开（固定工作区 + 只复用目标工作区的标签页）**：新标签页固定开在插件设置的固定工作区（默认 Matter team 群聊工作区 `folder:c7a869ef-7d44-4371-84f0-c95966918fce`，见下文「固定打开位置」）；worker 通过 Orca CLI（`orca browser tab list --worktree all` / `orca browser tab create --split right --focus --worktree <固定选择器>` / `orca browser goto` / `orca browser tab switch --focus --worktree <固定选择器>`）把带一次性登录令牌的 URL 交给 Orca 的内置浏览器。只有目标工作区里的 Matter v3 标签页会被复用并聚焦；其它工作区里残留的 Matter v3 标签页不会被复用、聚焦或关闭，只在打开结果与状态说明里提示「另有 n 个 Matter v3 标签页在其它工作区（未动它）」。打开后 DSH Web 用该令牌换取会话 Cookie，标签页标题由 Matter 应用固定为「Matter v3」。
- **明确的错误态**：找不到 Orca CLI、无法定位固定工作区且当前没有聚焦工作区、无法列出或创建标签页、DSH Web 启动失败/超时等都会以已脱敏的中文消息显示在面板、命令结果、日志与状态栏提示中。

## 固定打开位置

「打开 Matter v3」不依赖当前聚焦工作区，按以下顺序解析新标签页的目标工作区：

1. **插件设置**：`contributes.settings` 的 `worktree` 键（默认 `folder:c7a869ef-7d44-4371-84f0-c95966918fce`，即 Matter team 群聊工作区），可在 Orca 的「设置 → 插件 → Matter v3」中修改；环境变量 `MATTER_PANEL_WORKTREE` 优先级更高（见下文「配置」）。
2. **自动发现**（仅当 `worktree` 留空且未设置 `MATTER_PANEL_WORKTREE` 时）：用 `orca bot chats --bot <bot> --json` 找到 Home Chat（`home: true`，优先 `homeOf: "owner"` 且未关闭），再用 `orca agent list --json` 按 Home Chat 的 `orcaSessionId` 找到其 `worktreeId`，并转换为 `folder:<id>` / `id:<repo>::<path>` 选择器。bot 名取 `MATTER_PANEL_BOT` 环境变量 > 设置里的 `bot` 键 > `linmo`。
3. **回退**：若上述步骤都失败（没有配置、找不到 Home Chat 或没有关联工作区），回退到当前聚焦工作区，并在面板/命令结果/状态说明中给出中文提示，说明可在插件设置「固定目标工作区」或环境变量 `MATTER_PANEL_WORKTREE` 中配置固定位置。

复用已有 Matter v3 标签页时先以 `orca browser tab list --worktree all --json` 按端口、标题与本机回环地址匹配出 Matter v3 标签页，再只保留 `tab.worktreeId` 与目标工作区匹配的标签页。目标工作区没有 Matter v3 标签页时用 `orca browser tab create --split right --focus --worktree <固定选择器>` 新建；其它工作区的 Matter v3 标签页不全局复用、不聚焦、也不杀掉，只在结果消息与状态 `detail` 中提示。聚焦时执行 `orca browser tab switch --page <id> --focus --worktree <固定选择器>`，没有不带 `--worktree` 的全局回退。

## 触发方式

1. 右侧栏活动栏点击 **Matter v3** 图标，打开启动器面板，点击 **打开 Matter v3**。
2. 命令面板执行 **打开 Matter v3**。
3. 点击底部状态栏左侧的 **Matter v3** 项。
4. 按快捷键 `Mod+Alt+M`（macOS 为 Option+Command+M，由 `contributes.keybindings` 绑定到 `matter.open`）。

首次点击会同步 profile 并启动 DSH Web，可能需要几秒钟；同一插件运行期间再次触发会复用已运行的 DSH Web 进程与已打开的 Matter v3 标签页（用户关闭标签页后用已登录的根地址新开一个标签页，不重启 DSH Web）。操作与故障恢复步骤见[在 Orca 中接入 Matter v3](../../docs/cookbook/orca-matter-v3.md)，集成边界与理由见 [Orca 客户端接入 Agent Note](../../.agents/notes/implemented/architecture/2026-12-23-orca-client-integration.md)。

## 安全与令牌处理

- **不承担 Matter 数据访问**：插件不直读/写 `matter.sqlite`，不调用 Matter HTTP API，不持有业务 PAT，也不复制工单 UI；业务数据由 DSH Web 内的 Matter 面板按既有身份与授权访问。
- **旧只读面板配置已移除**：旧版的 `MATTER_URL` 与业务 PAT 路径读取已移除；本插件只把 `MATTER_PANEL_TOKEN_FILE` 当作可选的 0600 令牌后备文件（用于把 `MATTER_TOKEN` 传给 DSH Web 子进程），不读取旧 bot 目录下的业务 PAT 文件。
- **Matter token 只进入 DSH Web 子进程环境**：worker 启动 DSH Web 时按 `MATTER_TOKEN` 环境变量 → `/bin/launchctl getenv MATTER_TOKEN` → `MATTER_PANEL_TOKEN_FILE`（0600 文件）的顺序解析 Matter token，并只在 spawn 子进程时放进子进程的 `MATTER_TOKEN` 环境变量。该值不写入日志、状态文件、请求返回值、面板文本、README、源码或提交，也不会出现在错误消息里；token 文件只有拥有者可读写（0600）时才会被读取。若三种来源都取不到，面板会提示 Matter 的工单、项目与文档可能无法加载（不显示任何令牌内容）。
- **登录地址只在 worker 内存中**：DSH Web 启动时打印的带 `token` 的一次性登录地址只保存在 Node worker 进程内存里，直接作为 Orca CLI 的本地参数传给 `tab create` / `goto`。不会写入面板渲染文本、请求返回值、日志、README、源码、提交或状态文件。
- **返回值只含状态与脱敏消息**：面板与本插件命令只拿得到 `{ outcome, message, status }` 这类不含地址与令牌的结构；所有错误/日志在离开 worker 前都会用 `redactSecrets` 去掉 URL 与 `token=` 值。
- **状态文件**：`dsh-web.json` 只记录 `pid`、`port`、`startedAt`（无令牌、无 URL），权限 `0600`（目录 `0700`）。用于插件 worker 被强制重启后清理上一次残留的 DSH Web（先用 `ps` 校验命令行确实是本插件的 `bin.js web --no-open --port`，无法确认的进程不会被杀掉）。
- **profile 同步（历史遗留，只写 `profiles/web`）**：与 `plugins/oc-dsh-web/scripts/sync-web-profile.mjs` 相同的白名单同步，只读桌面 profile，写入 `$DSH_HOME/profiles/web` 前在 `cordis.patch.yml.bak-matter-v3` 等文件保留备份，不修改桌面 profile。DSH 只按 `$DSH_HOME/profiles/<name>` 解析 profile 且 `DSH_HOME` 同时决定 `<DSH_HOME>/data/matter.sqlite` 与 `storages/`，所以插件不能把 Web profile 放到任意目录（方案 A 不可行）；保持 `profiles/web` 为历史遗留目标。用户在 `profiles/web` 里放 `<file>.bak-matter-v3` 目录占位时，同步会整体跳过并且**不删除、不改写**这些占位；占位内容由用户自己维护。

## 设置（Orca 设置 → 插件 → Matter v3）

`orca-plugin.json` 的 `contributes.settings` 声明以下设置；worker 在 `activate` 时用 `settings.get` 读取一次。**环境变量优先于设置，设置优先于代码默认值**（旧环境变量仍可用于向后兼容）：

| 键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `worktree` | string | `folder:c7a869ef-7d44-4371-84f0-c95966918fce`（Matter team 群聊工作区） | 固定目标工作区选择器（如 `folder:<id>`、`id:<repo>::<path>`、`path:<abs>`）；**留空**时回退旧行为（自动发现 bot Home Chat / 聚焦工作区） |
| `bot` | string | `linmo` | 自动发现 Home Chat 工作区用的 bot 名（仅在 `worktree` 为空时用） |
| `dshApp` | string | 空（用内置默认路径） | DSH 应用可执行路径；空时用 `DEFAULT_DSH_APP` |
| `dshBin` | string | 空 | 覆盖 DSH CLI `bin.js` 路径；空时由 `dshApp` 推导 |
| `dshHome` | string | 空（用 `$HOME/.dsh`） | 覆盖 `DSH_HOME`；空时 `$HOME/.dsh` |
| `syncProfile` | boolean | `true` | 启动前是否同步 profile（对应现 `MATTER_PANEL_SYNC_PROFILE`） |

读取优先级：**环境变量（若设置）> settings 值 > 代码默认**。`settings.get` 不可用或抛错时降级为默认设置 + 环境变量，并在 `orca plugin logs` 里说明。

## 配置（环境变量，向后兼容）

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `MATTER_PANEL_DSH_APP` | 设置 `dshApp` 或内置默认 `$HOME/AItools/apps/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness` | 启动 DSH Web 所用的 DSH Electron 可执行文件（以 Node 模式运行）；支持 `~` 前缀，按当前用户 home 推导，可用此变量覆盖 |
| `MATTER_PANEL_DSH_BIN` | 由 DSH 应用路径推导 | `app.asar` 内的 DSH CLI 入口 `.../dsh/lib/bin.js`；可用此变量直接覆盖 |
| `MATTER_PANEL_DSH_HOME` / `DSH_HOME` | `$HOME/.dsh` | profile 同步与 DSH Web 的 `DSH_HOME` |
| `MATTER_PANEL_SYNC_PROFILE` | 开启 | 设为 `0` / `false` / `off` / `no` 可跳过启动前的 profile 同步 |
| `MATTER_TOKEN` | 未设置时回退到 `launchctl` | DSH Web 子进程所需的 Matter token；优先读取 worker 环境中的值 |
| `/bin/launchctl getenv MATTER_TOKEN` | 自动探测 | worker 环境的 `MATTER_TOKEN` 缺失时通过 launchd 环境读取（2 秒超时，失败忽略） |
| `MATTER_PANEL_TOKEN_FILE` | 未设置 | 可选后备：仅当上述两者都缺失时读取这个 0600 文件的 token |
| `MATTER_PANEL_STATE_DIR` | `<ORCA_USER_DATA_PATH>/matter-v3-panel`（未设置时为 `$HOME/.orca/matter-v3-panel`） | 存放 `dsh-web.json` 的目录（0600 文件） |
| `MATTER_PANEL_WORKTREE` | 未设置（用设置 `worktree`） | 覆盖设置 `worktree` 的 Orca 选择器，如 `folder:<id>`、`id:<repo-id>::<path>` 或绝对路径；设置后不再自动发现 Home Chat |
| `MATTER_PANEL_BOT` | 未设置（用设置 `bot`，默认 `linmo`） | 覆盖设置 `bot`，自动发现 Home Chat 工作区所用的 bot 名 |
| `ORCA_CLI_COMMAND` | 未设置 | Orca CLI 完整路径；优先使用 |
| `ORCA_CLI_BIN_DIR` | 未设置 | 若设置则取 `<目录>/orca` |
| `ORCA_USER_DATA_PATH` | 由 Orca 提供 | 用于确定默认状态文件目录 |

Orca CLI 解析顺序：`ORCA_CLI_COMMAND` → `ORCA_CLI_BIN_DIR/orca` → `PATH` 中的 `orca` → `/Applications/Orca.app/Contents/Resources/bin/orca` → `$HOME/AItools/apps/Orca.app/Contents/Resources/bin/orca`。固定目标通过设置 `worktree` / `MATTER_PANEL_WORKTREE`，或（`worktree` 留空时）`orca bot chats --bot <bot> --json` + `orca agent list --json` 解析为 `folder:<id>` / `id:<repo>::<path>` 选择器；只有回退时才用 `workspace.readContext` 与 `workspace.list` 读取当前聚焦工作区。面板与状态栏不显示任何 URL 或令牌；`Matter v3` 只是标签标题。

## 权限与批准（需要主人操作）

清单 `orca-plugin.json` 声明的访问：

- **execution `trusted-worker`**：插件 worker 在独立 Node 进程中以用户账号运行，因此需要审批；它需要启动 DSH Web 子进程、同步本机 DSH profile、运行 Orca CLI 并读写插件状态文件。
- **capability `workspace:read`**：读取当前聚焦的工作区与工作区列表（名称、分支、路径等），仅在无法定位固定工作区时用于回退到当前工作区（以及解析工作区名称/路径）。
- **capability `settings:own`**：读取（并在 Orca 设置中修改）本插件自己的设置（`contributes.settings` 必需）。
- **contributions**：面板 `Matter v3`、命令 `打开 Matter v3`、状态栏项 `Matter v3`、快捷键 `Mod+Alt+M`、设置项 `worktree` / `bot` / `dshApp` / `dshBin` / `dshHome` / `syncProfile`。
- 旧插件 `local.matter-panel` 已卸载；本插件使用新的 `pluginKey: local.matter-v3`，旧批准不能作为新权限的通行证。版本 `0.2.0` 新增 `settings:own` 与 `contributes.settings`，需要主人按新指纹重新批准。

### 正式安装（推荐）

Orca 的 `orca plugin install` 接受目录、Git 仓库或目录索引（catalog）条目。本插件位于 monorepo 的子目录 `plugins/orca-matter-panel`，仓库根目录没有 `orca-plugin.json`，所以**从 Git URL 直接安装会找不到清单**；正式安装有两条可用路径：

```sh
# 1) 从本机目录安装（推荐；先校验再安装）
orca plugin validate plugins/orca-matter-panel
orca plugin install plugins/orca-matter-panel
# 首次返回 approval_required（退出码 3），列出 grants 与指纹；主人确认后：
orca plugin install plugins/orca-matter-panel --approve <fingerprint> --json

# 2) 通过目录索引（catalog）安装子目录：条目里带 source.path，Orca 只检出并安装该子目录
#    { "id": "ding1977.matter-v3", "source": { "kind": "git", "url": "https://github.com/Ding1977/Matter-V3.git", "ref": "main", "path": "plugins/orca-matter-panel" } }
```

`orca plugin install` 首次运行（不带 `--approve`）会返回 `approval_required`（退出码 3），列出 `trusted-worker`、`workspace:read`、`settings:own`、contributions 与指纹；主人确认后加 `--approve <fingerprint>`，或执行 `orca plugin install <来源> --approve <fingerprint> --json`。Git 或 catalog 安装的 publisher 是仓库 owner（`ding1977.matter-v3`），本机目录安装是 `local.matter-v3`，两者 key 不同；指纹绑定插件版本、文件与访问项，文件或权限变化后需要重新批准；`orca plugin validate . --json` 与 `orca plugin inspect . --json` 是只读检查，不加载插件。不要在本仓库或自动化流程里写死指纹。

**dev 文件夹加载仅作开发用**（会以 `local.matter-v3` 覆盖同 key 的已安装副本）：

```sh
cd plugins/orca-matter-panel
orca plugin dev watch . --check --shot .orca/shots --json
```

首次运行返回 `approval_required`（退出码 3）并列出授权项与指纹；主人确认后加 `--approve <fingerprint>` 重新运行，或使用 `orca plugin dev load . --json --approve <fingerprint>`。加载成功后在右侧栏选择「Matter v3」，或执行 `orca plugin open local.matter-v3 --panel matter-v3`。

### 验证清单

1. `orca plugin validate plugins/orca-matter-panel`：ok；grants 含 `workspace:read` 与 `settings:own`，contributions 含 panels、commands、statusBarItems、keybindings 与 settings（输出里的 fingerprints 不入库、不写死）。
2. `cd plugins/orca-matter-panel && orca plugin test .`：全部通过（配置/设置、目标工作区解析、只复用目标标签、其它工作区提示、profile 占位跳过）。
3. `pnpm exec tsc -p .`：无错误（先 `orca plugin types .` 生成 `.orca/types`）。
4. `orca plugin check . --json`：`ok: true`，面板场景无 issues/warnings。
5. 安装后：设置 → 插件 → Matter v3 可见 `worktree`（默认 `folder:c7a869ef-7d44-4371-84f0-c95966918fce`）、`bot`、`dshApp`、`dshBin`、`dshHome`、`syncProfile`；点击状态栏/命令/面板「打开 Matter v3」会在该工作区打开标签页；在别的工作区残留 Matter v3 标签页时结果提示「另有 n 个 Matter v3 标签页在其它工作区（未动它）」且不会聚焦或关闭它。

## 检查与开发

本机有 Orca CLI 时，在仓库根目录运行完整本地检查（`types` → `tsc` → `validate` → `test` → `check`）：

```sh
pnpm run check:orca-plugin
```

该命令依赖本机 Orca Desktop 运行时与 CLI；GitHub CI 没有 Orca CLI，因此不运行它，插件也不在 `.github/workflows/ci.yml` 的 workspace 包 build 过滤器内。等价的逐项命令（在插件目录执行）：

```sh
cd plugins/orca-matter-panel
orca plugin types .
pnpm exec tsc -p .
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```

`orca plugin check` 会以不受沙箱方式渲染面板场景；只对受信代码运行。需要实测加载或截图时，先由主人批准，再执行 `orca plugin dev watch . --check --shot .orca/shots --json`，加载成功后在右侧栏选择「Matter v3」或执行 `orca plugin open local.matter-v3 --panel matter-v3`。

## 扩展点

- `src/protocol.ts` 拥有面板 ↔ worker 的请求契约（`matter.status` / `matter.open` 与返回状态）。
- `src/panel.tsx` 是启动器 / 状态页 UI；`src/worker.ts` 是配置解析、profile 同步、DSH Web 子进程、Orca CLI 调用与状态栏/命令接线，`src/panel.check.ts` 提供 `orca plugin check` 场景。
- `orca-plugin.json` 声明面板、命令、状态栏项、设置与权限能力；新增能力或执行权限会改变指纹并要求主人重新批准。
- `WEB_BUNDLE_ALLOWLIST` 控制可进入 Web profile 的桌面 bundle（含 Matter Bots 的 `@matter/dsh-bots`，桌面 profile 以 `link:` 依赖接入并在 `dsh.profile.bundles` 末尾声明）；`MATTER_WEB_BUNDLES` / `MATTER_WEB_PACKAGES` 让 `@matter/ui-matter` 与 `@matter/client-data`、`@matter/ui-appearance`、各 `@matter/*-controller` 在桌面 profile 已安装时自动进入 Web 的 bundles 与 `link:` 依赖；DSH 升级后新增 bundle 需要在此补入。新增类型由 `orca plugin types .` 生成到被忽略的 `.orca/`，不要提交。
- 插件边界是启动器：需要 Matter 数据的扩展应另做 `worker-panel` 并持最小权限 PAT 经 Matter HTTP 代理，不把 PAT 放进沙箱面板、插件清单或本插件；命令模板见[在 Orca 中接入 Matter v3](../../docs/cookbook/orca-matter-v3.md)。

## Known Limitations

- 仅支持 macOS 本机的默认 DSH 应用路径（可用设置 `dshApp` / `dshBin` 或 `MATTER_PANEL_DSH_APP` / `MATTER_PANEL_DSH_BIN` 覆盖），且只支持本机工作区；远程工作区会提示不支持。
- 需要 Orca 桌面端与可执行的 Orca CLI；没有 CLI 时面板会显示错误。
- 插件不自动在加载时启动 DSH Web，只有点击面板按钮、命令或状态栏项才启动；启动超时为 60 秒。
- **独立 DSH Web 实例，不与 OpenCode Desktop 的 `oc-dsh-web` 共享进程**：外部已运行的 DSH Web 使用它自己的随机端口与一次性登录令牌，Orca 侧无法取得该令牌；本插件启动自己管理的 DSH Web，并把 Orca 中已有的「Matter v3」标签页导航到自己的实例，而不是再开第二个标签页。它不读取、不附着、也不结束外部 DSH Web 实例（包括外部固定端口 63564 实例）；若今后需要跨应用共用一个 DSH Web，需要另行提供共享登录机制。
- worker 被 Orca 正常停止/卸载时会在 `deactivate` 里结束 DSH Web 进程并清理状态文件；若 Orca 被强制结束，残留进程由下一次启动的状态文件清理逻辑识别（通过 `ps` 校验命令行）后替换。
- 标签页复用按内存中的 pageId、已知端口，以及「Matter v3」标题和本机回环地址匹配；若用户在浏览器里把标签页标题改掉并关闭了页面，可能新建一个标签页（仍复用同一 DSH Web 进程）。
- 目标工作区以外的 Matter v3 标签页不会被复用、聚焦或关闭，只在打开结果与状态 `detail` 中提示「另有 n 个 Matter v3 标签页在其它工作区（未动它）」；Orca CLI 没有把标签页移到另一个工作区的命令，需要时手动关闭旧标签页后再点一次打开。
- 自动发现依赖 `orca bot chats --bot <bot> --json` 的 Home Chat 标记和 `orca agent list --json` 中该聊天的 `worktreeId`；`worktree` 留空且未配置 `MATTER_PANEL_WORKTREE` 时，Home Chat 尚未进入 agent 列表或列表不可读会回退到当前聚焦工作区并给出中文提示，可设置 `worktree` 或 `MATTER_PANEL_WORKTREE` 直接固定。
- 首次启动前的 profile 同步是白名单快照覆盖；`$DSH_HOME/profiles/web`（历史遗留目标）的手工修改会在下次启动时被覆盖（保留 `.bak-matter-v3` 备份）。在 `profiles/web` 放 `<file>.bak-matter-v3` 目录占位可让同步整体跳过，插件不会删除或改写这些占位。DSH 升级后新增的 bundle 需要补入 `WEB_BUNDLE_ALLOWLIST`。
- 不提供 SSE 健康轮询或后台自动重开；DSH Web 退出后状态显示「启动失败」，再次触发即可重启。
- Matter token 依赖本机 `MATTER_TOKEN` 环境变量、`/bin/launchctl getenv MATTER_TOKEN` 或 `MATTER_PANEL_TOKEN_FILE`（0600）三者之一；若 Orca worker 环境与 launchd 都不可用且未配置后备文件，面板会给出缺少 `MATTER_TOKEN` 的提示，需要主人通过环境变量或 0600 后备文件提供 token。
- 旧只读 Matter 数据面板与相关业务环境变量已移除；本插件只负责打开完整的 DSH + Matter v3 Web 应用。
