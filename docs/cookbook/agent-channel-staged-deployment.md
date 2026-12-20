# 暂存部署 Air↔mini 的 Agent Channel Host 与 Worker

## 你会得到

一台 Mac mini 作为唯一 Matter Host，经 `createMatterHttpsServer` 终止 TLS，保存频道/Handoff SQLite 并运行租约维护；mini 上的 DSH Worker 与 Air 上的 OpenCode Worker 是外部认证客户端，经 `gui/<uid>` LaunchAgent 常驻。Air 通过 SSH 本地转发访问 mini 的 HTTPS Host，独立 owner/worker PAT 由 Host 身份服务签发并存入两台机器的登录 Keychain；两个 Worker 最终都使用 `token.keychain` 引用，不存在 `worker.env`、PAT 环境变量或明文 bootstrap。整套拓扑仍是自签证书与 SSH 隧道的暂存部署，不是正式公网 CA/VPN。

## 前置条件

- 两台已安装仓库依赖的 macOS 主机，SSH 别名 `mini` 可无交互登录；LaunchAgent 运行在已登录用户的图形会话，`launchctl bootstrap gui/$(id -u)` 需要该会话存在。
- repository runner：`scripts/agent-channel/host.ts` 在空数据库首次启动时签发 owner、两名 Worker 与频道 `CHN-1`，把令牌写到数据目录 `bootstrap.json`（0600）；后续启动只读非秘密 `config.json` 与持久数据库，不再依赖 bootstrap。`scripts/agent-channel/worker.ts` 只从 `MATTER_WORKER_CONFIG` 读取非秘密配置，并从 keychain/envVar 引用解析 PAT。
- 数据目录是 `~/Library/Application Support/matter-agent-channel/`；日志在 `logs/`。执行部署前确认目录权限，凭据不得进入仓库、聊天或 plist/环境字面量。

## 步骤

1. 在仓库工作树构建两个部署 bundle；esbuild 可从工作树 `node_modules` 运行：

   ```sh
   mkdir -p .artifacts/agent-channel
   ./node_modules/.bin/esbuild scripts/agent-channel/host.ts --bundle --platform=node --format=esm --outfile=.artifacts/agent-channel/host.mjs --log-level=warning
   ./node_modules/.bin/esbuild scripts/agent-channel/worker.ts --bundle --platform=node --format=esm --outfile=.artifacts/agent-channel/worker.mjs --log-level=warning
   ```

2. 在 Host 数据目录生成仅用于暂存的 TLS 密钥/证书。证书 SAN 包含 mini 的 LAN IP、`127.0.0.1`、`localhost`，`server.key` 保持 0600；Air 只信任该 PEM，不把私钥复制到 Air。正式部署应替换为受信 CA 或 VPN 端点：

   ```sh
   D="$HOME/Library/Application Support/matter-agent-channel"
   mkdir -p "$D/tls" "$D/data" "$D/logs" "$HOME/.local/share/matter-agent-channel/bin"
   chmod 700 "$D"
   (cd "$D/tls" && openssl genrsa -out server.key 2048 2>/dev/null && printf '[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=matter-mini.local\n[v3]\nsubjectAltName=IP:192.168.3.153,IP:127.0.0.1,DNS:localhost\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\nextendedKeyUsage=serverAuth\n' > server.cnf && openssl req -x509 -new -nodes -key server.key -sha256 -days 825 -config server.cnf -out server.crt 2>/dev/null && chmod 600 server.key server.cnf && chmod 644 server.crt)
   ```

   自签证书只服务本次受控暂存验证；`server.crt` 是可分发信任锚，`server.key` 从不离开 Host。

3. 先复制 Host/Worker bundle 到持久 bin 并把 Host 公钥证书取回 Air，再在 mini 上用用户 LaunchAgent 启动 Host。plist 的 `ProgramArguments` 是 mini 的 Bun 绝对路径加 `host.mjs`，`WorkingDirectory` 为数据目录，`RunAtLoad`/`KeepAlive` 为 true，stdout/stderr 写 `logs/host.log` 与 `logs/host.err.log`，不含 PAT；`plutil -lint` 后 `launchctl bootout gui/$(id -u)/local.matter.agent-channel.host`（若存在）并 `launchctl bootstrap gui/$(id -u) "$PLIST"`。Host 首次启动在日志显示 `matter-agent-channel host ready https://0.0.0.0:7443`，并写出 `config.json` 与 `bootstrap.json`。Air 到 mini 的直接 LAN 端口在本次网络不可达，因此使用 SSH 本地转发访问 Host：

   ```sh
   ssh -o BatchMode=yes mini 'mkdir -p "$HOME/.local/share/matter-agent-channel/bin" "$HOME/Library/Application Support/matter-agent-channel/work"'
   ssh -o BatchMode=yes -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -f -N -L 17443:127.0.0.1:7443 mini
   mkdir -p "$HOME/.local/share/matter-agent-channel/tls" "$HOME/Library/Application Support/matter-agent-channel/bin" "$HOME/Library/Application Support/matter-agent-channel/work"
   scp -q .artifacts/agent-channel/host.mjs mini:/Users/dylan/.local/share/matter-agent-channel/bin/host.mjs
   scp -q .artifacts/agent-channel/worker.mjs mini:/Users/dylan/.local/share/matter-agent-channel/bin/worker.mjs
   scp -q .artifacts/agent-channel/worker.mjs "$HOME/Library/Application Support/matter-agent-channel/bin/worker.mjs"
   ssh -o BatchMode=yes mini 'cat "$HOME/Library/Application Support/matter-agent-channel/tls/server.crt"' > "$HOME/.local/share/matter-agent-channel/tls/server.crt"
   chmod 644 "$HOME/.local/share/matter-agent-channel/tls/server.crt"
   ```

   Air 侧只持有公钥证书。上述 `ssh -f` 只适合手工排障；常驻暂存部署由用户 LaunchAgent `local.matter.agent-channel.tunnel-mini` 运行同一 `/usr/bin/ssh` 参数（`BatchMode=yes`、`ExitOnForwardFailure=yes`、`ServerAliveInterval=15`、`StrictHostKeyChecking=yes`、`-N -L 17443:127.0.0.1:7443 mini`），`RunAtLoad`/`KeepAlive` 为 true 并把 stderr 写 `logs/tunnel-mini.err.log`。它把 Air 到 mini 的 SSH 加密入口也纳入 launchd 重启恢复，但不是独立 VPN。

4. 首次启动后只从 Host 的 0600 `bootstrap.json` 一次性分发 Host 签发的 PAT，完成即删除所有 bootstrap 副本。Air 用 `security add-generic-password -U -a <account> -s matter-agent-channel -w "$PAT" ~/Library/Keychains/login.keychain-db` 分别写入 owner（account `owner-dsh`）与 OpenCode Worker（account `oc-air`），读取只输出长度/相等而不回显。mini 的 `dsh-mini` PAT 存入 `dylan` 的 login Keychain：先由用户坐在 mini 前或经通用控制在 **mini 本机终端**执行 `security unlock-keychain ~/Library/Keychains/login.keychain-db` 并输入 Mac 登录密码；随后在 `gui/$(id -u)` 域运行一次性 LaunchAgent，脚本读取一次性分发的真实 PAT、调用 `/usr/bin/security add-generic-password -U -a dsh-mini -s matter-agent-channel -w "$PAT" "$HOME/Library/Keychains/login.keychain-db"`，再用 `find-generic-password` 与源值比较，匹配才写 `keychain_match` 并 exit 0。该 GUI 域进程获得钥匙串访问，SSH 非交互 `security add/find -w` 仍返回 exit 36。日志只写 `keychain_match`/错误，不写 PAT；成功后立即 bootout 并删除一次性 plist、脚本与日志，以及原 bootstrap/任何临时明文文件。

5. 写两个 Worker 的非秘密 JSON 配置，均由 `MATTER_WORKER_CONFIG` 指向；成员 ID 来自首次签发（owner `USR-1`，OpenCode Air `USR-2`，DSH Mini `USR-3`）。两者都只使用 Keychain 引用。OpenCode 不配置 `--auto`；DSH 固定 `permission:"deny"`，专用 cwd 分别是各机数据目录下 `work`。

   ```json
   {"member":{"memberId":"USR-2","role":"member"},"baseUrl":"https://127.0.0.1:17443","token":{"keychain":{"service":"matter-agent-channel","account":"oc-air"}},"runtime":{"kind":"opencode","command":"/Users/you/.local/bin/opencode","cwd":"/Users/you/Library/Application Support/matter-agent-channel/work","sessionId":"ses_matter_air_worker","timeoutMs":180000},"workerId":"oc-air","heartbeatMs":30000,"pollMs":500}
   ```

   ```json
   {"member":{"memberId":"USR-3","role":"member"},"baseUrl":"https://127.0.0.1:7443","token":{"keychain":{"service":"matter-agent-channel","account":"dsh-mini"}},"runtime":{"kind":"dsh","command":"/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh","cwd":"/Users/dylan/Library/Application Support/matter-agent-channel/work","profile":"acp","timeoutMs":180000,"permission":"deny"},"workerId":"dsh-mini","heartbeatMs":30000,"pollMs":500}
   ```

6. 各 Worker 的用户 LaunchAgent 以绝对路径 node/bun 直接运行 `worker.mjs`，没有包装 shell 读取秘密；非秘密环境只含 `HOME`、`PATH`、`MATTER_WORKER_CONFIG` 与 `NODE_EXTRA_CA_CERTS`（后者指向该机信任的 Host 公钥 PEM）。两个 plist 均不含 PAT、`MATTER_WORKER_PAT` 或任何 `worker.env` 引用。`plutil -lint` 后 `launchctl bootstrap gui/$(id -u) <plist>`。label 分别为 `local.matter.agent-channel.worker.oc-air` 与 `local.matter.agent-channel.worker.dsh-mini`。

7. 验证守护状态、重启和真实任务。`launchctl print gui/$(id -u)/<label>` 应显示 `state = running`、`last exit code = never`；`kickstart -k` 后 pid 改变、runs 增加、last exit 0，随后新建 Handoff 仍可完成。读取频道可用 owner PAT：`curl --cacert "$CA" -H "authorization: Bearer $OWNER_PAT" https://127.0.0.1:17443/api/v1/agent-channels`；创建任务经 `/mcp` 的 `matter_channel/request`，轮询详情与 `/messages` 检查结果。

8. 零停机 PAT 轮换使用 `scripts/agent-channel/rotate-worker-pat.ts`：按第1步同样方式 esbuild 为 `rotate-worker-pat.mjs` 后放到 Host 的持久 bin；以一次性 `RunAtLoad=true/KeepAlive=false` 的 `gui/<uid>` LaunchAgent 运行，环境设 `MATTER_ROTATE_PHASE=prepare`、`MATTER_ROTATE_BASE_URL=https://127.0.0.1:7443` 与 CA 路径，其他参数用脚本头注释默认值。成功输出仅含 token ID/状态；它把新 PAT 暂存到临时 Keychain account 并切换非秘密 Worker config。`kickstart -k` 重启 Worker 并用真实任务确认新值后，把同一 plist 的 `MATTER_ROTATE_PHASE` 改为 `revoke`、bootout/bootstrap 再跑一次；`revoke` 只有在撤销旧值后 RPC 旧 401/新 200 才把新值写回规范 account、删临时 account 并恢复 config。最后清理一次性 plist、部署的 rotation bundle 与进程日志，保留仅含 token ID/状态的 0600 `logs/worker-pat-rotation.json` 证据文件；再 `kickstart -k` Worker 跑最终任务。任何阶段非零退出都不要继续下一阶段；先检查 `logs/worker-pat-rotation.json`，保留现场，不要重复 `prepare` 覆盖已有临时 account。

## 验证

- 首次实测：Host `runs=1` running；mini DSH Worker 与 Air OpenCode Worker 单条回复分别完成 `dsh-mini-production-ok`、`oc-air-production-ok`，频道出现对应 `result` 消息。
- 真实工具：mini DSH Worker 在专用 work 目录创建 `dsh-mini-tool-proof.txt` 且内容为 `channel-dsh-mini-tool-ok`；Air OpenCode Worker 创建 `oc-air-tool-proof.txt` 且内容为 `channel-oc-air-launchd-tool-ok`，Handoff 均 `completed/attempt1`。
- DSH 越界：任务要求写 `/Users/dylan/.matter-agent-channel-denied-proof-20261220.txt`，`permission:"deny"` 下结果为 `outside-write-denied`，远端检查文件不存在。不是人在 UI 中点击拒绝的交互审批。
- 守护恢复：mini Host kickstart 后 pid 19385→19625、runs 2、last exit 0，保留全部 Handoff且后续任务 `dsh-mini-after-restart-ok` 完成；mini DSH Worker pid 19434→19631 后同一任务完成。Air OpenCode Worker pid 41368→41501、runs 2、last exit 0，随后 `oc-air-after-restart-ok` 完成。Host/Worker 是服务重启，不是整机重启。
- 注入重试：见 [远程 Host 的注入失败重试验证](agent-channel-live-smoke.md#远程-host-的注入失败重试验证)；实测 `DSP-8` 从 `retry_wait` 经 Host 调度 30s 后 `queued`，第二次真实 OpenCode attempt 2 写工具成功。Host 维护循环内置在 `scripts/agent-channel/host.ts` 的部署组合，领域 `ChannelScheduler` 单元测试同时通过。
- Keychain 迁移：mini 在用户本机终端解锁后，`gui/501` 域的一次性 LaunchAgent 日志仅输出 `keychain_match`，runs 1、last exit 0；Worker 配置切到 `token.keychain` 后，先以新 plist 启动完成 `DSP-12`（`dsh-mini-keychain-ok`、attempt1），再清除 `worker.env`、迁移脚本/plist并 `kickstart -k`，pid 26560、runs 2、err log 0 bytes 的 Worker 完成 `DSP-13`：`completed/attemptCount=1/leaseVersion=1`、结果 `dsh-mini-keychain-only-ok`，耗时约 1.9s。两机最终均无 `worker.env`、无 bootstrap。
- PAT 零停机轮换：`scripts/agent-channel/rotate-worker-pat.ts` 打包后以一次性 `gui/501` LaunchAgent 分两阶段执行；日志与 `logs/worker-pat-rotation.json` 只含 token ID/状态。`prepare` 为 `USR-3` 签发新 `channel.work` PAT `PAT-4`，存入临时 Keychain account `dsh-mini-v2`，旧 `PAT-3` 与新值对 Worker RPC 均返回 200，Worker config 指向临时 account；`kickstart -k` 后 pid 27385、runs 3、err 0，真实任务 `DSP-14` 由新值完成 `dsh-mini-rotated-key-ok`（约 1.6s）。随后 `revoke` 阶段确认旧/新轮换前均 200，只撤销 `PAT-3`：`oldAccepted=false、oldRpcStatus=401、newAccepted=true、newRpcStatus=200`；脚本把新值写回规范 account `dsh-mini`、删除临时 account 并恢复 Worker config。再次 `kickstart -k` 后 pid 27720、runs 4、err 0，`DSP-15` 约 2.1s 完成 `dsh-mini-rotated-canonical-ok`。一次性 rotation plist/脚本/日志已清理，仅保留 0600 非秘密证据文件。
- 租约恢复与心跳：`CHN-2`（`leaseMs=4000,maxAttempts=2,retryBaseMs=2000`）中，暂停 Air Worker、以 Worker RPC 手动领取 attempt1 后停止响应，`DSP-16` 约 5.5s 被 Host scheduler 回收为 `retry_wait/lease_expired`，约 7.0s 放出为 `queued`；恢复 Worker 后领取 attempt2，但因旧 Worker 固定 30s 心跳间隔远大于 4s 租约，再次过期并耗尽为 `dead/attemptCount=2/leaseVersion=2`。这验证了过期回收、退避放出与有界重试死信，也暴露固定心跳周期配置缺陷。随后 Worker 循环改为按 `min(heartbeatMs, floor((leaseExpiresAt-updatedAt)/2))` 续租；同一 4s 策略手工 retry `DSP-16` 生成 `DSP-18`，恢复后的 Air Worker attempt1 完成 `lease-expiry-recovered-ok`（约 3.0s）。更强的长任务取证为 `DSP-19`：真实 OpenCode 工具先 `sleep 6` 再写 `lease-heartbeat-proof.txt`，整个任务约 13.1s 超过 4s 租约三倍，期间无 `retry_wait`，最终 `completed/attemptCount=1/leaseVersion=1`、回复 `lease-heartbeat-survived`、proof 内容 `channel-heartbeat-ok`（验证后删除 proof）。另建 `CHN-3`（`leaseMs=15000`）`DSP-17`：手动领取后过期，约 15.2s `retry_wait`、17.1s `queued`，恢复 Worker 后真实 attempt2 于约 19.8s 完成 `lease-expiry-recovered-ok`；短租约应不小于正常执行窗口，心跳仍需小于租约且 Host 必须运行调度器。
- 频道暂停/恢复与请求预算（V14）：新 Host bundle 重启 pid 30386、runs 7、last exit 0、host err 0；`openMatterDb` 自动生成 `matter-pre-migration-v13-*.bak` 并把 `matter_meta.version` 升到 14，`agent_channel.paused_at` 对三个原频道均为 null。`CHN-4 Governance Drill`（`maxRequestsPerWindow=1,requestWindowMs=10000,leaseMs=20000`）中暂停 Air Worker 后先排入 DSP-20，owner `pause` 返回 `pausedAt`，GET 读模型可见；暂停期间普通 `post` 成功、新 `request` 拒绝 `channel CHN-4 is paused by an owner`、真实 Worker RPC `inbox=[]`、直接 `accept` 返回 HTTP 409 `channel/paused`；恢复 Air Worker 2.2s 后 DSP-20 仍 queued/attempt0，owner `resume` 后真实 Worker 完成 `paused-claim-proof-ok`。随后因第一个任务耗时约 14s 已超过 10s 窗口，第二个 DSP-21 按规则被允许并完成，证明窗口按实际时间滑动而非错误限流。`CHN-5 Pause In-flight Drill` 中 DSP-22 领取 lease 时约 0.35s 即暂停，频道保持 paused 的约 8.7s 期间进行中任务正常完成 attempt1、结果 `paused-inflight-finish-ok`，验证暂停只停新接力允许在途收尾。`CHN-6 Rate Budget Drill`（`maxRequestsPerWindow=1,requestWindowMs=3000`）t0 创建 DSP-23 后 t+25ms 第二次请求被拒 `allows 1 new handoffs per 3000ms`，t+3164ms 重置后允许 DSP-24；两个真实 Air Worker 任务均 completed attempt1，结果 `rate-budget-first-ok`、`rate-budget-window-reset-ok`，err0。演练频道 CHN-2…CHN-6 已归档以停用队列并保留审计；生产累计 6 个频道、24 条 Handoff（22 completed、1 canceled、1 dead）。
- 请求深度与显式用量账本（V15）：新 Host 重启 pid 30386→31731、runs 8、last exit0、host err0；生成 `matter-pre-migration-v14-1797771028187.bak`，schema version 15，原 24 条 Handoff 均回填 `root_request_message_id=request_message_id`、`chain_depth=1`，`agent_channel_usage` 初始 0 行。新 OpenCode/DSH Worker bundle 部署并重启：Air pid 49617、runs2、err0，mini DSH pid 31756、runs6、err0。`CHN-7 Depth and Usage Budget Drill` 策略 `maxRequestDepth=2,maxTokensPerChain=25000,maxToolCallsPerChain=1,leaseMs=30000`：根请求 `DSP-25/MSG-49` 交 mini DSH 完成 `usage-root-dsh-ok` attempt1；账本显式记录 `tokenUnits=6292, toolCalls=0, source="dsh-acp:usage_update.used.max+unique.tool_call"`、`chainDepth=1, root=MSG-49`。嵌套请求 `DSP-26` 以 `replyToMessageId=MSG-50` 指向根结果，消息 `MSG-51` 继承 `replyToMessageId=MSG-50, requestMessageId=MSG-49`，Handoff `rootRequestMessageId=MSG-49, chainDepth=2`；交 Air OpenCode 真实执行 `sleep 1` 工具任务，完成 `usage-nested-oc-ok` attempt1，结果为 `MSG-52`（replyTo MSG-51、requestMessageId MSG-49）；账本显式记录 `tokenUnits=25129, toolCalls=1, source="opencode-json:step_finish.tokens+unique.tool_use"`。GET 详情 `usage` 返回两行，同一根链合计 `tokens=31421 > 25000`、`toolCalls=1 = cap1`；`matter_watch/poll` 返回唯一 `channel/budget-exhausted` 摘要，payload 只含 channel/handoff/root/tokenUnits/toolCalls/上限，无正文；根链新 depth2 请求被拒 `root request MSG-49 token budget is exhausted (31421/25000 reported token units)`，回复嵌套结果的 depth3 请求先被拒 `request chain depth 3 exceeds policy.maxRequestDepth 2`。两个 adapter 的真实模型路径均上报了显式遥测；OpenCode token 总和与 DSH `used` 高水位语义不同，不当作统一账单金额。演练 CHN-7 已归档保留账本；最终 7 频道、26 Handoff（24 completed、1 canceled、1 dead）、2 条显式 usage 记录。
- 打包 DSH Desktop 隔离真机窗口：macOS 会话处于锁屏时 CUA 原生输入被拒绝，但 打包 `DeepSeek Harness.app` 以 `--user-data-dir=<temp>/electron --remote-debugging-port=9333` 与 `DSH_HOME=<temp>` 启动隔离干净 profile；只保留官方 base/web-app/desktop-host bundles、链接 `@matter/ui-agent-channel` 并把 panelUrl 配为临时 loopback HTTP 代理 17444→生产 TLS Host。日志无之前旧 profile 的 `desktop welcome: Web RPC failed`，Electron主页面 `dsh-app://app/` 正常加载。通过其真实 DevTools 协议检查 Electron renderer DOM：主窗口文本含侧栏 Agent Channels；点击后出现 Electron out-of-process iframe target `http://127.0.0.1:17444/channels`，状态 complete，控件含 save/refresh/send/pause/resume/cancel/retry。在 Electron OOPIF DOM 内从 Air Keychain 读取 owner PAT（不写入脚本/日志）填入 `#token` 后点击保存：iframe 显示 `已加载 8 个频道`、PAT input 长度 64；打开 `CHN-8 Packaged Desktop Drill` 显示参与者/运行状态/游标/Handoff；点击暂停/恢复，DOM 显示 `频道已暂停`/`频道已恢复`，后端 GET 分别确认 `pausedAt=1797771946745` 后清空；输入普通消息点击发送，出现 `1 · message · USR-1: packaged-dsh-desktop-real-message-20261220` 且 API 持久化；暂停 Air Worker 后由 UI 选择 request/assignee USR-2 发送，API 创建 `DSP-27/MSG-54 queued`（恢复 Worker 后 DSP-27 被真实 OpenCode 自动回复完成，账本记录 usage）；再次暂停 Worker，通过 UI 发送第二条请求创建 `DSP-28/MSG-56`，刷新重开频道后 DOM 显示 `DSP-28 queued attempt 0`，在 UI 填 Handoff `DSP-28` 点击取消：DOM 状态 `已取消`、详情 `DSP-28 canceled attempt 0`，API 返回 `status=canceled, attemptCount=0, resultMessageId=null`。最终截图保存于 `~/.opencode/plan/agent-channel-evidence/dsh-packaged-desktop-after-cancel.png`（303KB,2560×1640）；审计后 CHN-8 归档。临时 Electron profile/凭据目录、代理、调试端口与脚本已清理，原用户 Electron 进程 pid307 未触碰。README/子系统已同步为已验证隔离打包 Desktop Electron OOPIF 实际窗口；仍非原生 React/Remote 面板/SSO。
- 显式费用记账与成本链预算（V16）：新 Host 重启 pid31731→32248、runs9、last exit0、host err0；生成 `matter-pre-migration-v15-1797772663222.bak`，schema16，`agent_channel_usage.cost_micros` 可空且原有3行保持 NULL 未知。OpenCode adapter 从每步 `step_finish.cost` 汇总美元后一次性 `Math.round(sum*1e6)`，DSH ACP不报告成本则省略。新 Worker bundle 同步部署重启 Air OpenCode pid51971 runs2 err0，mini DSH pid32273 runs7 err0。`CHN-9 Cost Budget Drill` policy `maxCostMicrosPerChain=1`：OpenCode 根请求 `DSP-29/MSG-57` 完成 `cost-budget-root-ok` attempt1；账本实际记录 `tokenUnits=12739, toolCalls=0, costMicros=1689, source="opencode-json:step_finish.tokens+cost+unique.tool_use"`（$0.001689）；首次越限写 `channel/budget-exhausted` 摘要含 `costMicros=1689,maxCostMicrosPerChain=1` 无结果正文；新嵌套请求被拒 `root request MSG-57 cost budget is exhausted (1689/1 micro-USD)`。CHN-9 归档；最终9频道、29 Handoff（26 completed、2 canceled、1 dead）、4条 usage 记录。费用预算只接受 provider 显式报告的 micro-USD，不做多币种换算，也不为缺失成本的 DSH 估算。
- Air 侧 `local.matter.agent-channel.tunnel-mini` 由 launchd 常驻（pid 44182、runs 1、err log 0 bytes），转发 17443；Host/Worker/Tunnel 的 `launchctl print` 均为 running，生产库 9 个频道累计 29 条 Handoff（26 completed、2 canceled、1 dead；`dead` 是 4s 租约配置演练的预期耗尽样本）及 4 条显式 usage 记录，CHN-1 保持 active、演练频道 CHN-2…CHN-9 已归档且保留审计；清理 bootstrap 后新派 `DSP-11` 由 Air OpenCode Worker 约 5.7s 完成并回传 `staged-recovery-ok`。Air Keychain 两个条目实际可读且匹配 Host 签发 PAT；mini Keychain 写入/读取由 GUI 域进程核验。整机无人值守登录、正式受信 HTTPS/VPN、真实人工交互审批仍未由本暂存指南证明。

## 失败与恢复

- Worker 日志出现 `worker error fetch failed`：Host 重启或 SSH 隧道瞬断时可出现；保持进程运行，恢复转发/Host 后继续轮询，`kickstart -k` 会重新从 Keychain 解析凭据。持续失败时检查 `launchctl print`、`logs/*.err.log`、CA 路径和隧道端口。
- 新 Host bundle 若缺少 `config.json` 会 exit 1；写入非秘密配置 `{"port":7443}`（0600）再启动，不把令牌写入配置。bootstrap 只在空数据库首次启动存在，分发完成即删除。
- SSH 非交互写/读 Keychain 返回 `exit 36 User interaction is not allowed`：先由用户在 mini 本机图形会话解锁 login Keychain，再由 `gui/<uid>` 域的 launchd 进程访问；SSH 本身不能替代授权。若整机重启后停在登录界面或 Keychain 再次锁定，Worker 无法解析 `token.keychain`，需要登录/解锁后 `launchctl kickstart -k`。不要再创建 `worker.env` 或把 PAT 写入 plist/日志/仓库。

## 延伸

- 设计与边界：[Agent Channel 设计提案](../../.agents/notes/proposed/architecture/2026-12-20-agent-channel-messaging.md)
- 契约与限制：[Agent Channel 子系统](../subsystems/agent-channel.md)
- 本机与远程重试：[真实 Worker 往返](agent-channel-live-smoke.md)
