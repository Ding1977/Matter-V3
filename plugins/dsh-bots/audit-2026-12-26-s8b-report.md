# Matter Bots S8b 审查报告（2026-12-26）

任务：Matter Bots S8b —— 执行主机 SSH（L2）。依据规格 `.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md`（§16.19 跨设备 Bot 与执行主机、§16.20 工作树与 host-qualified 身份、§16.6/§16.11/§16.12/§16.14、§18.2 S8b 行、§18.5）。**规格正文未修改**；改动仅限 `plugins/dsh-bots/`（源码、测试、README、本报告与证据目录），未改根配置/门禁脚本/其它插件/主 worktree 在途改动。

> 基线说明：本 worker worktree 分支 `Ding1977/bots-s8b-exec-host` 初始 HEAD 为旧线 `28613f9`（不含 `plugins/dsh-bots` 与规格文件）；按任务基线 `main HEAD = 8c6052c8` 将该**新建 worktree 分支**重置到 `8c6052c8` 后开始工作，未触碰主 worktree（`/Users/dylan/projects/matter-v3`）任何在途改动。当前 worktree 的 `plugins/dsh-bots/node_modules` 从主 worktree 同目录只读复制用于离线执行基线/新增测试，随后 `npm install` 按新增 DSH 依赖更新了当前 worktree 自己的 `package-lock.json` 与 `node_modules`。

## 1. 做了什么

- **Config 与预检**：`src/host/config.ts` 保留 `execHost = { enabled: false, aliases: [] }` 默认兼容；新增 `validateExecHostConfig`（具体 SSH alias 正则 `[A-Za-z0-9][A-Za-z0-9._@-]{0,127}`、拒绝空白/控制字符/前导 `-`/重复），`apply` 在非法配置时抛错阻止激活，`enabled=false` 但配置 aliases 时告警。`aliases` 语义为可选允许清单：为空允许任意已注册 `ssh-<alias>` handle，非空时必须包含目标 alias。
- **hostId 与 host-qualified identity**：新增 `src/shared/host-identity.ts`（`LOCAL_HOST_ID='local'`、`parseHostId`/`normalizeHostId`/`validateHostId`、`botHostKey`、`worktreeHostKey`、`worktreeIdentityKey` = `wt2:<hostId>:<instanceId>`、`sshHostId`、`execHostHandleForAlias` 默认 `ssh-<alias>`）；`CreateBotRequestDto.hostId?` 加入 `src/shared/remote-types.ts`（默认 `local`），DTO/Remote/Typert 重新生成同步；`BotRecord.hostId`（旧记录缺失/空归一为 `local`）；`BotRegistry.getBotByHost(hostId,botId)` 跨主机不命中，`botsByHost` 索引按 `botHostKey`，folder 占用按 hostId 过滤；`WorktreeManager` 的 `worktrees` 持久 key（非 local 含 host）、`WorktreeInfo.hostId/identity`、`list(repoPath,{hostId})`、`preflightRemove/remove({hostId})` 全部 host-qualified；缺少 hostId 的破坏性操作不命中其他主机的行（显式 `worktree/not-found`）。
- **远程家目录 / Home 会话**：新增 `src/host/exec-host.ts`，经安装版 DSH `ctx.execHosts`（`@deepseek-ai/dsh-exec-host`）与 `ExecHostFiles`（`@deepseek-ai/dsh-fs-exec-host`）访问执行主机；不 spawn ssh、不复刻 SSH 协议。远程 Bot 家目录为执行主机 home 下 `.dsh/bots/<folder>`，`SOUL.md`/`MEMORY.md`/`memory/`/`skills/` 通过 `ExecHostFiles` 创建（`createIfAbsent` 不覆盖）与读取投影；`mkdir/chmod/realpath/stat/rm/unlink/独占写锁` 通过官方 `ctx.execHosts.define()` 远程函数调用 daemon 的 `host.fs`，不绕过 DSH 服务。远程 Home 会话经 `execHostOption.createWorkspace(handle, remoteHomeDir, signal)` 取得 DSH 本地占位 workspace 作为 `sessionController.create({ cwd })` cwd，再以 `execHostPolicy.setAllowedHosts` + `setCurrentHost` 将 Session 限定为唯一 `{kind:'exec-host', id:handle, cwd:remoteHomeDir}`；若未实际选中该 host/cwd 则抛 `remote-host-not-selected`/`exec-host-policy-unavailable` 并使 `homeSessionState='missing'`，绝不回落 local。远程 prompt section 为会话配置时的远程读取快照（`getBot` 读取投影时刷新缓存）；远程投影读取在 DTO/快照中带 5s 超时降级为空，不阻塞 origin。
- **创建/禁用/越权失败**：`resolveBotHost` 按顺序校验格式/`execHost.enabled`/alias 允许清单/`execHosts` 与 `ssh-<alias>` 注册/远程会话所需 `execHostPolicy`+`execHostOption`；disabled → `bots/invalid {field:'hostId',reason:'exec-host-disabled'}`；非法/未支持 → `bots/invalid`；alias 不允许 → `reason:'alias-not-allowed'`；服务或主机缺失 → `bots/not-ready {service,reason}`；连接/打开失败 → `bots/upstream-unavailable {causeCode}`；均发生在本地家目录/会话写入之外，且不默默 local 执行。Worker 侧同步映射 `exec_host_unavailable` / `exec_host_unsupported`。
- **Worktree 与 Worker**：`WorktreeManager` 增加 `WorktreeRuntime`（local 与 exec-host 远程），远程主机经 `resolveHost`+`ctx.execHosts.capabilities` 检查（Windows 远程明确 `worktree/host-unsupported`），远程 basePath 为 `<home>/.dsh/bots/worktrees`（`~` 按远程 home 展开），git 与目录/锁文件经 `ctx.execHosts.define()` 远程 `host.exec(['git','-C',...])`/`host.fs` 执行；`create/list/preflight/remove` 全部支持 hostId 与远程路径、保留 host-qualified 存储与身份，跨主机保护不误操作。Worker `startRun`/`executeJob` 对非 local hostId 仅允许 `dsh-session`（其他 adapter 明确 `exec_host_unsupported`），禁用/非法/未注册主机直接失败；`WorkerRuns` 用远程 worktree 或远程 Bot home 经 `execHostOption.createWorkspace` 得到本地占位 cwd，`WorkerAdapterStartContext` 携带 `hostId`/`execHostHandle`/`remoteCwd`，`DshAdapter.start` 在解析 Agent 后 `applyRemoteSessionPlacement` 写入唯一 host/cwd（失败即 Worker 失败、不落 local），`WorkerHandle.worktree` 保留远程路径，远程 worker 跳过本地 `git diff --stat` 证据采集。
- **状态留 origin**：`BotRegistry`、`Activity`（sidecar/events/links/usage）、`mail_outbox`、`scheduler_jobs`、`worker_runs`、`worktrees` 元数据仍全部写 origin `dsh_bots` domain；远程只承载文件/命令/git/会话执行；`worker_runs.hostId`/`ActivitySummaryDto.hostId`/`WorkerRunDto.hostId`/`Bot*Dto.hostId` 可见，结算事件、outbox 唤醒与 usage 归属留在 origin；权限只收窄，仍 owner-only（非 owner `bots/forbidden`），未新增共享/租户实现。
- **测试/文档/证据**：新增 `test/exec-host-support.ts`（fake `execHosts` 注册表在当前测试进程内对临时本地目录执行真实 `ExecHostFiles` + 远程函数，提供 fake `execHostPolicy`/`execHostOption`）、`test/exec-host.test.ts` 7 项；`test/worker-support.ts` 增加 `execHost` 配置项与 FakeAdapter 远程 worktree 句柄语义；README 新增 S8b 节、配置/身份/远程 Home/Worker/Worktree/profile 部署/边界/隔离结果/测试计数 236；证据写入 [audit-evidence-2026-12-26-s8b/outputs.txt](audit-evidence-2026-12-26-s8b/outputs.txt)。未创建独立 Agent Note：本任务范围约束仅允许 `plugins/dsh-bots/`（`.agents/notes` 在范围外），且长期契约/部署边界已在 README S8b 节与规格中承载（与 S6/S7 报告先例一致）。

## 2. DSH 0.4.0-alpha.1 安装版包核对结果

只读核对 `/Users/dylan/AItools/apps/DeepSeek Harness.app/Contents/Resources/app.asar` 的 `dsh/node_modules/@deepseek-ai/`（`dsh --version` = `0.4.0-alpha.1`）：

| 包 | 结论 | 本插件使用 |
|---|---|---|
| `@deepseek-ai/dsh-exec-host` | 存在 0.4.0-alpha.1 | `ctx.execHosts`：`list()` 主机发现、`capabilities(handle)` 取 platform/home/cwd、`define()` 远程函数（`host.fs`/`host.exec`）；package.json 固定依赖 |
| `@deepseek-ai/dsh-fs-exec-host` | 存在 0.4.0-alpha.1 | `ExecHostFiles(execHosts).files(handle)` 做远程家目录/文件读写（resolve/stat/lstat/listDir/readText/writeText createIfAbsent）；package.json 固定依赖 |
| `@deepseek-ai/dsh-exec-host-policy` | 存在 0.4.0-alpha.1 | `ctx.execHostPolicy` 服务：`setAllowedHosts(session,[host])` + `setCurrentHost(agent,host)` + `currentHost(session)` 校验；可选读取，不进入 inject |
| `@deepseek-ai/dsh-exec-host-ssh-config` / `dsh-exec-host-ssh` | 存在 0.4.0-alpha.1 | 由 profile bundle 启用的 SSH 发现与 OpenSSH 传输；本插件仅消费注册后的 `ssh-<alias>`；不改源码/不绕过 |
| `@deepseek-ai/dsh-client-ui-exec-host` | 存在 0.4.0-alpha.1，**shipped 默认禁用**；README 要求 profile `dsh.profile.bundles` 显式加入；bundle `cordis.patch.yml` 插入 `exec-host`/`exec-host-ssh-config`/`exec-host-policy`/`client-ui-exec-host` 四行，并提供 Host Remote `execHostOption`（`createWorkspace(handle,cwd,signal)` 返回占位目录）与 Client 远程 workspace UI | 部署时由 profile 启用；本插件通过可选 `ctx.get('execHostOption')` 使用 `createWorkspace`，通过 `ctx.get('execHostPolicy')` 放置远程 Session；未改其源码或真实 profile |
| `@deepseek-ai/dsh-api-remote-access` / `dsh-api-remotes` / `dsh-client-remote-connection` | 存在 0.4.0-alpha.1 | 仅核对；owner-only 仍由既有 `requireOwner()`/RemoteAccess 保持，未新增非 owner 共享（L3 未做） |

安装版 `dsh-exec-host-ssh-config` 默认 `handlePrefix: ssh-`（alias `dev` → handle `ssh-dev`），`exec-host-ssh-config` 只贡献具体 `Host` alias（wildcard/negated/Match 不产生）；SSH daemon 默认远端 `~/.cache/dsh/daemon/daemon-1.js`，需要远端 Node `^24.22.3 || >=26.13.1` 或由 provider 引导；`known_hosts` 默认 `$DSH_HOME/state/exec-host-ssh/known_hosts`，未知主机须 `hostKeys` 固定指纹或人工确认，变更密钥拒绝；remote `workspace-write`/`read-only` 的 `bash` 需要可用 sandbox runner（如 Linux bwrap），否则 `SANDBOX_UNAVAILABLE`；Windows 远程执行主机不在 DSH 0.4 组合覆盖范围，本插件对其 `WorktreeManager` 明确 `worktree/host-unsupported`。

**部署准备（不修改真实 profile/ssh 配置；由后续 follow-up 执行）**：desktop 与 web profile 的 `dsh.profile.bundles` 追加 `@deepseek-ai/dsh-client-ui-exec-host`；准备 `~/.ssh/config` 具体 alias、目标指纹进 `known_hosts` 或 `ssh.hostKeys`、目标机 SSH server/受支持登录 shell/Node 前置；在 profile `cordis.patch.yml` 的 `- id: dsh-bots` 增加 `execHost: { enabled: true, aliases: ['<alias>'] }`（可选 `- id: exec-host-ssh-config` `hosts: [alias]` 收窄）；验证 `dsh --profile <name> --dump-config` 含 exec-host 四行与 dsh-bots 配置，启动日志无 `dsh-bots` warning/error，再用真实 alias 创建远程 Bot/Worker 并核对远程 home/worker_runs.hostId/Activity/outbox 位置。**仍缺**：老板/协调者需提供真实安全 SSH alias、主机指纹（`SHA256:`）与可登录目标机的验证窗口；本机未发现已授权安全 SSH 目标，未做真实连接。

## 3. 规格/S8b DoD 对照与差异

| 项 | 结果 | 实现与依据 / 差异 |
|---|---|---|
| `Config.execHost`（enabled 默认 false、aliases?） | 完成 | schema/default 兼容；`validateExecHostConfig` 预检；非法配置抛错、disabled+aliases 告警；默认 local 行为/既有 229 tests 保留 |
| `BotRecord.hostId` 默认 local/`ssh:<alias>`、旧记录补 local、DTO/Remote/Typert 携带 hostId | 完成 | `host-identity.ts`、`remote-types.ts` `CreateBotRequestDto.hostId?`（重生成 Typert 产物）、旧行 `hostId` 归一 `local`（domain default + registry `normalizeHostId`）；测试覆盖 old row missing hostId 读回 local |
| host-qualified identity（`botHostKey`、家目录/工作树/Registry 隔离） | 完成 | `botHostKey`/`worktreeHostKey`/`worktreeIdentityKey`；Registry `getBotByHost` 与 `botsByHost`；folder 占用按 host；Worktree storage key/identity/list/preflight/remove 按 host；跨主机破坏操作 `worktree/not-found` |
| 越权/不支持主机明确失败、不默默 local | 完成 | disabled/unsupported/alias-not-allowed/missing policy/option/host-not-registered/unreachable 全部明确 RemoteError/WorkerRunError；远程 home/session 准备失败不回退 local；Home 会话失败仅标 `missing` |
| 远程家目录读写与 Home 会话 cwd 经 DSH `dsh-fs-exec-host`/exec-host | 完成 | `ExecHostFiles`（SOUL/MEMORY/skills/投影） + 官方 `ctx.execHosts.define`（mkdir/chmod/fs 辅助） + `execHostOption.createWorkspace` 占位 cwd + `execHostPolicy` 唯一主机放置；安装版契约与包核对见第 2 节 |
| 创建 Bot 选择 host 并持久化；UI 入口取舍 | 能力层完成，UI 延后 | Registry/Remote/Typert `createBot` 接受并持久化 `hostId`；Bot 详情页已有 hostId 只读展示；**新建 Bot 对话框未加主机选择器**（当前 UI 创建仍省略 hostId = local）。原因：已配置 alias 列表需要新增 owner-only 主机发现契约，避免把 DSH profile/ExecHostOptions 私有结构硬写进 Client；按任务「UI 入口若范围过大可先能力层+契约测试」处理并报告 |
| Worktree host-qualified 身份与远程 git 工作树 | 完成 | 远程 git/文件操作经 `ctx.execHosts.define()`（`host.exec`/`host.fs`）在 exec-host 连接上执行，不 spawn ssh；远程 basePath 展开远程 home；Windows 远程明确拒绝；预检/删除携带 hostId |
| Worker 启动/结算/usage 写 origin、回调/Activity/outbox 一致 | 完成 | 远程仅 `dsh-session`；`worker_runs.hostId=ssh:alias`、结算事件/outbox/usage 留 origin；外部 CLI 与 Orca/Matter 在非 local hostId 明确 `exec_host_unsupported`；远程 DshAdapter 不落 local |
| 状态留 origin、权限只收窄不扩大 | 完成 | 所有 domain 表仍在 origin；无新共享/租户实现；owner-only 不变；远程 sandbox policy 权限说明见 README |
| Profile/部署说明（exec-host bundle、execHost、ssh config/known_hosts/hostKeys） | 完成（文档+隔离激活） | README S8b 节列 desktop/web 增补、四行 bundle、SSH alias/known_hosts、Node 前置、验证步骤；未改真实 profile/ssh 配置；隔离 profile 已验证激活（见第 4 节） |
| 测试与验收 | 完成 | 新增 7 项 S8b 集成/契约测试 + fake exec-host 驱动；`npm run check` 236/236 通过；build/typecheck 通过；根 `verify-md-wrap`/`verify-md-links`/`verify-doc-budgets` 全通过；隔离 DSH 0.4 启动 active 无告警；证据 `outputs.txt` |
| 真实 SSH 冒烟 | 未做（如实记录） | 本机无已提供且安全的真实 SSH 目标；未连接真实主机/未改 sshd/known_hosts/生产 profile；需真实 alias+主机指纹+验证窗口后补做，步骤已列 README/本节 |

### 差异/约定补充

- `CreateBotRequestDto.hostId` 是 §16.1 草稿未列但 §16.19 明确要求的字段扩展；未修改 spec，DTO/Typert 已同步生成；无新增 `dshBots` Remote 方法（不做主机发现 Remote，这是 UI 选择器延后的原因）。
- 远程 worktree 的远程函数通过官方 `ctx.execHosts.define()` 执行 `host.exec`/`host.fs`，`dsh-fs-exec-host` 用于家目录/文件规则；这与「经 DSH `dsh-fs-exec-host`/exec-host 能力」一致，不伪造 SSH，也未假设未安装包（核对版本均为 `0.4.0-alpha.1`）。
- 远程家目录根固定为执行主机能力报告的 `<home>/.dsh/bots/<folder>`（沿用 §16.11 默认 `~/.dsh/bots` 约定），未新增远程 botsRoot 配置项。
- 远程 prompt section 用配置时远程读取快照并在 `getBot` 投影读取时刷新；不能像 local 一样同步实时读文件（system prompt section 文本函数是同步的）。
- 远程错误码复用 §16.14 既有 `bots/invalid`/`bots/not-ready`/`bots/upstream-unavailable`（details 带 `field/reason/service/causeCode`），Worker 错误新增内部码 `exec_host_unavailable`/`exec_host_unsupported`；未改 §16.14 表。
- 权限/越权：远程执行主机只被列为一个 Session 的唯一 allowed host；`applyRemoteSessionPlacement` 先 `setAllowedHosts([host])` 再 `setCurrentHost` 并校验 `currentHost`；缺 policy/option 时明确失败；非 owner Peer 仍由 `requireOwner()` 拒绝 `bots/forbidden`；未实现 L3 `bot_shares`/Relay（按约束不做 S8c）。
- 远程 `WorktreeManager` v1 限制：POSIX 远程 only（Win32 检测 `worktree/host-unsupported`）、无 CoW/sparse/setup hooks/子模块递归等与 §16.20 的 v1 差距一致；远程 lock/retired 逻辑复用并落在远程 basePath 下；预检/删除必须携带 hostId。
- 远程 Worker 不支持外部 CLI/Orca/Matter adapter（显式 `exec_host_unsupported`）；`OrcaAdapter` 远程边界未做，按任务「按 spec 的 OrcaAdapter 边界处理并明确拒绝不支持路径」拒绝非 local hostId。

## 4. 测试、门禁与隔离验收证据

- **插件门禁**：`plugins/dsh-bots npm run check` 全绿（`generate-typert` 5 产物；`tsc host`；esbuild Client；`tsc --noEmit -p tsconfig.test.json`；`node:test` **236/236 pass**）。原有 229 项全部保留；新增 `test/exec-host.test.ts` 7 项覆盖 host identity/Config 校验、远程创建失败分类（disabled/invalid alias/unregistered/no policy/unreachable）、远程家目录/Home 会话放置/旧记录 local/host 隔离/Remote facade `hostId` 与错误码、远程 worktree 创建/preflight/删除/host 保护/禁用与 Windows 拒绝、DshAdapter 远程放置/缺 policy 拒绝、远程 Worker 工作树/占位 cwd/异常 adapter 拒绝/origin 状态（`worker_runs`、`activity_events`、`mail_outbox`）。`test/exec-host-support.ts` 的 fake `execHosts` 在当前测试进程对临时本地目录执行真实 `ExecHostFiles` 与远程函数，验证调用契约与错误分类，不连接真实 SSH。
- **根门禁**：`pnpm -s run verify-md-wrap`、`verify-md-links`、`verify-doc-budgets` 全部 `ok`（见证据文件）。
- **隔离 DSH 0.4.0-alpha.1 验收**：临时 `DSH_HOME` + 临时 `HOME`（独立 `~/.ssh/config` 仅假 alias `s8b-fake`），profile bundles 加 `@matter/dsh-bots`（当前 worktree link）与 `@deepseek-ai/dsh-client-ui-exec-host`；`--dump-config` 确认四行 exec-host bundle + dsh-bots 配置；web 启动日志仅 `dsh web: http://127.0.0.1:<port>/?token=<redacted>` 一行，无 `dsh-bots` warning/error；临时 probe 确认 `execHosts.list()` 发现 `ssh-s8b-fake`（未连接 SSH）、`execHostPolicy`/`execHostOption`/`dshBots` 服务激活；真实 `dshBots.createBot` 本地 Bot 返回 `hostId:'local'`、`homeSessionState:'ready'`、homeDir 为临时 botsRoot；远程 hostId 预检 `ssh:other` → `bots/invalid {field:'hostId',reason:'alias-not-allowed'}`、`runtime:env1` → `unsupported-host`、`ssh:` → `missing-alias`；临时目录/进程已清理。完整原始输出见 `audit-evidence-2026-12-26-s8b/outputs.txt`。
- **未验证/真机步骤**：未做真实 SSH 连接、远程 daemon 引导、known_hosts 交互与目标机上的远程 Bot/Worker 冒烟；未改真实 `~/.dsh/profiles`/`~/.ssh/config`/`known_hosts`；需协调者/老板提供安全 SSH alias + 主机指纹 + 验证窗口后按 README S8b 部署步骤在隔离或受控 profile 实测（远程 home 写入、`worker_runs.hostId=ssh:<alias>`、Activity/outbox 留 origin、远程 git worktree 与 sandbox runner 条件）。

## 5. 改动文件

- 修改：`plugins/dsh-bots/package.json`、`package-lock.json`、`src/host/{config,home-dir,home-session,index,registry,worker,worker-dsh,worker-types,worktree}.ts`、`src/shared/remote-types.ts`、`test/worker-support.ts`、`README.md`
- 新增：`src/shared/host-identity.ts`、`src/host/exec-host.ts`、`test/exec-host-support.ts`、`test/exec-host.test.ts`、`audit-2026-12-26-s8b-report.md`、`audit-evidence-2026-12-26-s8b/outputs.txt`
- 未改：spec、根配置/门禁脚本、其它插件、`cordis.patch.yml`、`src/client/**`、真实用户 profile/ssh 配置、主 worktree 在途改动。
- 提交：worktree 分支 `Ding1977/bots-s8b-exec-host` 已提交（不合并 main；SHA 见最终回报）。
