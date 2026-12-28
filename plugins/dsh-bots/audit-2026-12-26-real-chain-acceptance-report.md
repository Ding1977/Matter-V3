# Matter Bots 真实链路只读核对与隔离实测报告（2026-12-26）

任务：Matter Bots 真实链路与真机使用验收的先期准备与安全实测。基线为 main HEAD `fb4aa770`（含 S0–S7c、S6 UI、S8b、S8c 设计、代码讲解助手 P0）；本工作分支 `Ding1977/matter-bots-acceptance-prep` 已重置到该基线，未触碰主 worktree `/Users/dylan/projects/matter-v3`（66 条在途改动）、真实 `~/.dsh/profiles`、生产 Matter 数据、launchd 服务或付费模型调用；未读取或打印任何令牌值。配套真机验收清单独家维护在 [audit-2026-12-26-real-chain-acceptance-plan.md](audit-2026-12-26-real-chain-acceptance-plan.md)，原始证据在 [audit-evidence-2026-12-26-real-chain-acceptance/outputs.txt](audit-evidence-2026-12-26-real-chain-acceptance/outputs.txt)。

## 1. 结论摘要

- **本机真实服务均可达，但 Bots 插件尚未挂载到真实 profile**：`matter-server`（192.168.3.153:3211）、本地 `llm-gateway`（127.0.0.1:4320）与 Orca 桌面（pid 63795，HTTP/Unix socket/WebSocket）只读探测通过；四个真实 DSH profile（desktop/web/staging/acp）均无 `@matter/dsh-bots` 依赖、bundle、patch 行或链接。
- **Matter 真实数据与路由存在**：未认证 GET 证明 `/api/v1/agent-channels`、频道详情、`/api/v1/events` 需要认证（401），`POST /mcp`、`POST /api/v1/agent-worker`、`POST /api/v1/agent-register` 路由由方法提示确认存在；DB 只读计数显示真实频道 `CHN-1`/`CHN-2`、4 条参与者记录、1 条 `orca-bridge-worker` 记录（runtime `orca`，最后心跳 2026-12-24 03:49:09 +0800，已陈旧）、7 条 Handoff、15 条消息。
- **网关可用模型明确**：`/healthz` 显示 `@matter/llm-gateway` 0.1.0，9 家 provider 全部 enabled/credential ready；目录快照 738 个模型、served 734、selectable 25，与 desktop/web 真实 profile 的 `matter-gateway` 25 个模型 id 完全一致；未使用虚拟 key、未调用任何 chat 端点。
- **Orca 协议边界确认**：`GET :6768/` 为 Orca Web 静态页；Unix socket NDJSON 以 invalid-probe token 调 `status.get` 返回 `unauthorized`（说明 RPC 入口可达且鉴权生效）；WebSocket 连接被 `4001 Invalid e2ee_hello` 关闭（需设备配对握手）；`orcad.lock` 由 desktop 占用。真实 `orca-orcad` 的 `orcad` 模式仍需部署决定，`matter-handoff` 是更低风险的首期真机路线。
- **可在隔离环境安全完成的部分已通过**：在 `fb4aa770` 上 `plugins/dsh-bots` `npm run check` 全绿（279/279，client 497 KiB）；用安装版 DSH 0.4.0-alpha.1 启动临时隔离 profile（bundles 含 base/web-app/timeline/`@matter/dsh-bots`/client-ui-exec-host，临时 HOME 假 SSH alias，`matter.baseUrl` 指向真实 Matter 地址但无凭据、无真实模型），通过真实已认证 HTTP Remote 走通 `createBot`（Home ready）、group room、@mention 消息、Schedule automation 创建/删除、S8b hostId 错误分类，并通过 headless Chrome 验证真实页面 `.dsh-bots-root`/S7c 分组/S6 群聊/搜索/账户/rail 全部渲染且 0 slot error/0 console error。
- **未发生生产写入**：隔离实测前后生产 Matter DB 的 channel/worker/participant/handoff/message/approval/webhook/usage 计数完全一致；未读取真实 `~/.dsh/.credentials.yaml`、Matter PAT、Orca authToken、gateway 虚拟 key；未重启任何服务。
- **仍需老板批准后才能继续**：修改并备份真实 desktop profile、提供真实 Matter PAT 与指定验收频道/assignee、批准真实模型回合付费调用、指定 S8b 真实 SSH 目标与指纹、确定 Orca `matter-handoff`/`orcad` 路线并恢复桥 worker。

## 2. 只读环境核对结论

### 2.1 Matter server

- 进程 pid 9485 监听 `192.168.3.153:3211`，argv 指向主 worktree `/Users/dylan/projects/matter-v3/packages/api/matter-server/lib/cli.js`，DB `/Users/dylan/.dsh-matter-v3/data/matter.sqlite`、`--workspace default`、`--repo-root /Users/dylan/projects/matter-v3 --repo-id matter-v3`。
- 版本：无独立 HTTP 版本端点；`GET /healthz` 返回 `200 {"ok":true}`；DB `matter_meta` 为 `singleton=1, version=33`（布局 v33）。运行代码来自主 worktree 当前编译产物，未重启服务。
- 路由只读核对：`GET /api/v1/agent-channels`、`GET /api/v1/agent-channels/CHN-1`、`GET /api/v1/events` 均 401（认证路由存在）；`GET /api/v1/agent-worker`、`GET /api/v1/agent-register`、`GET /mcp` 返回 404 并提示只接受 `POST /mcp`、`POST /api/v1/agent-worker`、`POST /api/v1/agent-register` 或 `GET /api/v1/agent-channels...`（路由存在、方法受限）；`GET /channels` 返回 200 匿名参考面板；未知 `/api/nonexistent/x` 返回 `http/not-found`。
- 真实数据只读计数：`agent_channel=2`（`CHN-1`「协作频道」、`CHN-2`「生产验收-2026-12-23 桥 worker 端到端」）；`agent_channel_participant=4`（两频道均为 USR-1 owner、USR-3 worker）；`agent_channel_worker=1`（`orca-bridge-worker`，runtime `orca`，最后心跳 2026-12-24 03:49:09 +0800）；`agent_channel_handoff=7`、`agent_channel_message=15`、`agent_channel_approval=1`、`webhook=0`、`usage=0`。
- 缺口：正式认证读写前需老板提供 `MATTER_BOT_PAT` 凭据引用与 scope（`resource.view`/`issue.write`/`channel.read`/`channel.post`）；桥 worker 记录心跳已陈旧，真实 `matter-channel`/`orca-orcad` Handoff 前需确认并恢复桥 worker 进程或起新的 worker；验收应指定专用频道/派发目标，避免污染现有频道历史。

### 2.2 本地 llm-gateway

- 进程 pid 63092（launchd `com.matter.llm-gateway`）监听 `127.0.0.1:4320`，配置 `~/.matter-llm-gateway/gateway.json`。
- `GET /healthz` 返回 200：`@matter/llm-gateway` 0.1.0，9 家 provider enabled/ready/stale=false：opencode-go 34、commandcode 105、zai 13、deepseek 2、openrouter 458、minimax 11、qoder-agent 16、trae-agent 25、workbuddy-agent 50；keys total 8、active 6、revoked 2。
- 无虚拟 key 调 `GET /v1/models` 返回 401 `missing_key`；只读 `gateway-catalog.json`（非秘密目录快照）：738 models（inCatalog 734/served 734）、overlay 后 selectable 25（含 zai 2、deepseek 1、minimax 2、trae-agent 1、workbuddy-agent 3、qoder-agent 4、commandcode 3、opencode-go 5、openrouter 4；volcengine 20 全 hidden），与 desktop/web profile 的 `matter-gateway` 25 个模型 id 完全一致。
- 缺口：真实模型回合验收需老板选定模型与预算上限并批准付费调用；本轮未读取 gateway key、未请求 `/v1/chat/completions`。

### 2.3 Orca orcad / 桌面

- Orca.app pid 63795（版本 1.4.322）监听 `*:6768`；`GET http://127.0.0.1:6768/` 200 Orca Web HTML，`GET /health` 404；`orca-runtime.json` 声明 transports：Unix socket `/Users/dylan/Library/Application Support/orca/o-63795-94ea.sock` 与 WebSocket `ws://0.0.0.0:6768`；authToken 存在（未读取/打印）；`orcad.lock` 为 pid 63795 role desktop。
- Unix socket 只读协议探测（invalid-probe token，无真实 token）返回 `{"id":"probe-1","ok":false,"error":{"code":"unauthorized","message":"Invalid auth token"},...}`，证明 NDJSON RPC 端点可达并鉴权；WebSocket 连接被 `4001 Invalid e2ee_hello` 关闭，说明该入口要求设备配对握手而非直接 authToken NDJSON。
- 缺口：插件 `orca.orcadUrl=http://127.0.0.1:6768` 的 `orcad` 模式需要明确 transport/凭据接线（Unix socket + owner authToken 或 HTTP 桥/设备配对 token），且本机 Node v24.13.1 低于 S5b 已核对的 `orcad.js` Node 24.16+/26.1+ 要求；`orcad.lock` 由 desktop 占用。建议首期真机验收用 `matter-handoff`（依赖正在运行的 `orca-bridge-worker`）而不是 `orcad`。

### 2.4 DSH 安装版与真实 profile

- 安装版 `DeepSeek Harness.app` 版本 0.4.0-alpha.1；`runtime/cli/bin/dsh --version` = 0.4.0-alpha.1。
- `app.asar` 字符串：`@matter/dsh-bots` 0 次、`@matter/dsh-calendar` 0 次（外部插件不随安装版打包）；`@deepseek-ai/dsh-exec-host` 448 次、`@deepseek-ai/dsh-client-ui-exec-host` 121 次、`@deepseek-ai/dsh-timeline` 122 次、`@deepseek-ai/dsh-schedule` 184 次（宿主能力已在安装版内；exec-host UI bundle 需 profile 显式启用）。

| profile | bundles | timeline | `@matter/dsh-bots` | exec-host bundle | Matter remote | llm-pi-ai gateway | node_modules/@matter | ui-sidebar |
|---|---|---|---|---|---|---|---|---|
| desktop | 20（含 desktop-host、实验、calendar、mail、workspace-hub） | 有 | 无（deps/bundles/patch/link 均无） | 无 | 8 处 `http://192.168.3.153:3211` | `127.0.0.1:4320/v1`，25 models | 24（无 dsh-bots） | patch 无覆盖行（官方壳默认启用） |
| web | 21（desktop 差异 + inspector/read-aloud 等） | 有 | 无 | 无 | 8 处 3211 | 4320/v1，25 models | 24（无 dsh-bots） | 无覆盖行 |
| staging | 21 | 有 | 无 | 无 | 7 处 3211 | 无 gateway4320 | 22（无 dsh-bots） | 无覆盖行 |
| acp | 2（base + acp-app） | 无 | 无 | 无 | 无 | 4320/v1，25 models | 5（无 dsh-bots） | 无覆盖行 |

- 真实 profile 与本次隔离 profile 的差异：真实 profile 有 20+ bundles、其它插件/真实 Matter remote 配置、真实 DSH 会话/存储与 `~/.dsh/.credentials.yaml`（未读）；隔离 profile 仅临时 DSH_HOME + 临时 HOME、bundles `[base, web-app, timeline, @matter/dsh-bots, @deepseek-ai/dsh-client-ui-exec-host]`、无真实凭据、临时工作目录/假 SSH alias、`wake.pollMs`/`scheduler.pollMs` 拉长到 3600000。
- 缺口：挂载 `@matter/dsh-bots` 到真实 desktop profile 需先备份 `package.json`/`cordis.patch.yml`，在 `dsh.profile.bundles` 末尾加入 `@matter/dsh-bots`（及 S8b 的 `@deepseek-ai/dsh-client-ui-exec-host`），用 `dsh plugin --profile desktop add link:<批准路径>` 或等价依赖/链接，并确认 `--dump-config` 中只有一份有效 `ui-sidebar`（插件 bundle 默认覆写停用官方壳；回退见 [README](README.md) 部署步骤）。

## 3. 已执行的安全实测与结果

### 3.1 插件门禁（fb4aa770）

在 `fb4aa770` 工作树（从主 worktree 只读复制 `plugins/dsh-bots/node_modules` 到本 worktree，未改主 worktree）执行 `npm run check`：`generate-typert` 5 产物、host + Typert + client shell 497 KiB、typecheck 通过、`node:test` **279/279 通过**（0 fail）。说明 fb4aa770 的 S0–S7c/S8b 测试基线与当前分支代码一致。

### 3.2 隔离 DSH 0.4.0-alpha.1 端到端

- 临时 DSH_HOME + 临时 HOME（`~/.ssh/config` 仅假 alias `s8b-fake`，未连接）+ 临时 profile `accept`（bundles base/web-app/timeline/`@matter/dsh-bots`/`@deepseek-ai/dsh-client-ui-exec-host`），`--dump-config` 244 行含 dsh-bots 配置与 exec-host 四行；启动日志仅 web URL（token 脱敏）与 DSH 内置 deepseek 模型列表探测行，无 `dsh-bots` warning/error。
- 通过真实已认证 HTTP Remote（`POST /api/dshBots/<method>`）实测：`getBotsSnapshot` 初始 revision 0 → `createBot` 本地 Bot `hostId:'local'`、`homeSessionState:'ready'`、`agentPreset:'matter'`、`homeDir` 临时目录 → `getBot` rev2 → `getBoard` 7 列 total 0 → `listWorkerRuns []` → `createGroupRoom` 房间 `rev1/default settings mentions maxDepth4` → `sendGroupMessage` seq1 按显示名解析 `@验收助手` mention 并生成 `mail_outbox`（`owed`，pollMs 拉长未投递）→ `listGroupMessages`/`listGroupRooms`/`listGroupRequests` 读取一致 → `createAutomation` 真实 `ctx.schedule` 返回 `scheduleId`（`scheduleAvailable:true`）→ `deleteAutomation` 删除后 `listAutomations []` → `createBot hostId:'ssh:other'` 返回 `bots/invalid alias-not-allowed`、`runtime:env1` 返回 `bots/invalid unsupported-host` 且不落库。
- 隔离 profile 同时设置 `matter.baseUrl=http://192.168.3.153:3211`（无凭据）与 `orca.mode='orcad'`（无凭据）；启动/运行无告警，也未发起任何认证 Matter 或 Orca 请求（未读令牌）。
- 真实已认证页面（系统 Chrome headless，1440x900 dark，playwright-core）：`.dsh-bots-root` 1 个（280x900）、`[data-slot-error]=0`、console error/warning=0、pageerror=0；页面呈现 S7c 项目/对话分组、S6 群聊分组（验收群聊与消息预览）、Bots 分组（验收助手）、搜索框、账户按钮、后退/前进按钮、rail（对话/Bots 看板/群聊/插件/自动化任务/更多/账户与设置）；截图见 [01-isolated-web-home.png](audit-evidence-2026-12-26-real-chain-acceptance/01-isolated-web-home.png)。
- 生产 DB 复核：隔离实测前后 DB 计数一致（channel 2、worker 1、participant 4、handoff 7、message 15、approval 1、webhook 0、usage 0），证明无生产 Matter 写入。

### 3.3 只读真实服务探测

- Matter、gateway、Orca 的只读 GET / invalid-token 协议探测结果见 §2 与证据文件；未认证、无真实令牌、无数据修改。

## 4. 缺口与仍需老板批准/配合项

1. **真实 desktop profile 修改与重启**：备份并改 `~/.dsh/profiles/desktop`（`package.json` 的依赖/`dsh.profile.bundles` 加 `@matter/dsh-bots`；`cordis.patch.yml` 加 `- id: dsh-bots` 配置；S8b 还要加 `@deepseek-ai/dsh-client-ui-exec-host` bundle 与 `execHost` 配置），经老板批准后重启 DSH 桌面应用；此前仅在隔离 profile 验证。
2. **真实 Matter 凭据与验收数据**：提供 `MATTER_BOT_PAT`（scope 至少 `resource.view`/`issue.write`/`channel.read`/`channel.post`；桥 worker 另需 `channel.work`）的真实凭据引用（不得写入 Config 或仓库）；确认验收用频道（`CHN-1`/`CHN-2` 还是新建测试频道）、`channelId`/`assigneeId`、是否允许在真实频道写入测试消息/工单/评论及清理约定；确认并恢复 `orca-bridge-worker`（当前心跳 2026-12-24 已陈旧）。
3. **真实模型回合付费调用**：选定低费用模型（25 个 selectable 中）与 token/费用预算上限；批准一次 Home 唤醒/Bot 回合、Worker `dsh-session` 回合、Automations 手动/定时投递的付费模型调用；验收期间保持预算护栏/手动触发，不让轮询自动触发付费回合。
4. **S8b 真实 SSH 目标**：提供安全 SSH alias、目标主机指纹 `SHA256:`、目标机 SSH server/登录 shell/Node 版本（`^24.22.3 || >=26.13.1` 或 provider 引导）/Linux sandbox runner 条件与验证窗口；批准远程写入临时 home/worktree 及清理。
5. **Orca 真链路线路**：决定首期走 `matter-handoff`（已有桥 worker/频道，风险更低）还是 `orcad`（需解决 Unix socket/owner authToken 或设备配对 WebSocket/HTTP 桥与 Node 24.16+/bun-aot、`orcad.lock` 占用）；本项未向 Orca 派发任务或写 RPC。

## 5. 本任务产出

- 真机验收清单：[audit-2026-12-26-real-chain-acceptance-plan.md](audit-2026-12-26-real-chain-acceptance-plan.md)
- 证据：[audit-evidence-2026-12-26-real-chain-acceptance/outputs.txt](audit-evidence-2026-12-26-real-chain-acceptance/outputs.txt) 与 [01-isolated-web-home.png](audit-evidence-2026-12-26-real-chain-acceptance/01-isolated-web-home.png)
- 规格依据：[2026-12-24-dsh-orchestration-bot-plugin-design.md](../../.agents/specs/2026-12-24-dsh-orchestration-bot-plugin-design.md)（§16.8/§16.9/§16.10/§16.19/§16.20/§18）、[README.md](README.md)、[S5b 报告](audit-2026-12-26-s5b-report.md)、[S6 报告](audit-2026-12-26-s6-report.md)、[S6 UI 报告](audit-2026-12-26-s6-ui-report.md)、[S7c 报告](audit-2026-12-26-s7c-report.md)、[S8b 报告](audit-2026-12-26-s8b-report.md)。
