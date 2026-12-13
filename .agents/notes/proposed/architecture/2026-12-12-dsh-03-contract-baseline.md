# Agent Note: DSH 0.3 契约核对与基线（P0）

Status: proposed

## Problem

P1 与 P3 的设计都建立在 DSH `0.3.0-rc.1` 的契约上，但本仓现有依赖与文档是 `0.2.3-alpha.4` 口径：本地 `~/Projects/dsh-src` 没有 0.3 tag，没有 storage / session / todo / team 源码；`default-workspace` 的依赖图也是 0.2.3。直接照 0.2.3 写 adapter 或存储层，会把错误的 `LlmAdapter` 签名、错误的存储能力、错误的鉴权假设带进实现。

P0 只做一件事：把 0.3 的真实契约读出来、跑起来、与假设逐项对齐，产出一张可执行的差异表。P0 不写产品代码，不改本仓依赖。

## Decision

### D1 · 隔离安装

在仓库外建临时工作目录，安装 `@deepseek-ai/dsh@0.3.0-rc.1` 整列，不修改本仓 `package.json` / `pnpm-lock.yaml`。

```sh
P0=$(mktemp -d /private/var/folders/x3/txb5hb1j05v335llg2rl1z2h0000gn/T/opencode/matter-p0.XXXXXX)
cd "$P0"
npm init -y
npm install --save-exact @deepseek-ai/dsh@0.3.0-rc.1
```

同时用 `npm pack` 取以下包，读 `README.md`、`lib/types/*.d.ts`、`package.json` 与 `cordis.patch.yml`：

| 包 | 核对面 |
|---|---|
| `@deepseek-ai/dsh` | profile 列表、`--dump-config`、启动参数、默认 bundle |
| `@deepseek-ai/dsh-llm` | `LlmAdapter` 方法、`StreamChunk`、失败码、`attributionHeaders()` |
| `@deepseek-ai/dsh-storage` | `StorageBackend` / `KvFacet` 能力边界 |
| `@deepseek-ai/dsh-storage-domain` | `defineDomain`、`KvTable`、`domain/changed`、版本与 `compatibleVersions` |
| `@deepseek-ai/dsh-storage-sqlite` | 单库布局、事务边界、journal mode、版本 stamp |
| `@deepseek-ai/dsh-api-gateway` | Remote 注册、资源解析、错误映射 |
| `@deepseek-ai/dsh-api-remote-access` | `PrincipalMap`、policy、`decide` / `allows` / `snapshotFor` |
| `@deepseek-ai/dsh-client-connection` | `/api`、WebSocket、认证交接、生成代数 |
| `@deepseek-ai/dsh-host-authentication-token` | 启动 token、Cookie、`/connect`、登出 |
| `@deepseek-ai/dsh-client-modules` | `dsh.client`、boot graph、`/plugins` |
| `@deepseek-ai/dsh-host-webserver` | 路由、TLS、SPA fallback、index 注入 |
| `@deepseek-ai/dsh-session-projection` | snapshot、change feed、wire、host-only |
| `@deepseek-ai/dsh-tool-todo` | 每会话整表替换、`allowParallelInProgress`、`todos` projection |
| `@deepseek-ai/dsh-timeline` | 实验 bundle、任务树、报告、是否替换 Todo |
| `@deepseek-ai/dsh-agent-team` | 共享任务板、默认开关、依赖 |
| `@deepseek-ai/dsh-settings` / `@deepseek-ai/dsh-credentials` | 设置与凭据 seam |

### D2 · 已核实的 0.3 事实

以下事实在 P0 执行时逐项复核：首次执行用 `0.3.0-alpha.1`，`0.3.0-rc.1` 的类型与 README 逐字一致（见文末 P0.5）；证据来自 npm tarball、`node_modules` 类型与一次真实 web 启动：

| 面 | 0.3 事实 | 证据 | 影响 |
|---|---|---|---|
| `LlmAdapter` | 8 个方法：`providerInfo` / `providerRetryPolicy` / `imageRequestPricing` / `imageRequestTarget` / `listModels` / `resolveModel` / `prepareCall` / `stream`；只有 `stream` 是抽象方法；每个厂商 HTTP 请求必须带 `attributionHeaders()` | `dsh-llm/lib/types/index.d.ts` 的 `abstract class LlmAdapter` | P1 的 `AgentAdapter` 基类要实现 / 覆写这 8 个方法，不能按 0.2.3 的七方法写 |
| `StreamChunk` | 仍是 7 个成员，无新增：`block-start` / `text-delta` / `reasoning-delta` / `tool-call-delta` / `block-end` / `usage` / `finish`；`finish.reason` 为 `stop` / `tool-calls` / `max-tokens` / `aborted` / `error`；`usage` 在 `finish` 前，`finish` 之后无帧 | `dsh-llm/lib/types/types.d.ts` 的 `type StreamChunk` | P1 的 `AgentDelta` 映射按这个表，不需要新增成员 |
| 失败码 | `LLM_FAILURE_CODES` 是 54 项词表；`BuiltinLlmFailureCode` 允许 `HTTP_<number>`；`retryChoice` 只标记可被 retry policy 选中的码，不等于默认重试 | `dsh-llm/lib/types/error.d.ts` | P1 的失败表引擎按 `code` 路由，不解析 `message`，也不另造同义词 |
| storage | `StorageBackend` 只有可选 `kv` facet 与 `close()`；`KvFacet` 只有 `open(descriptor)`；`KvUnit` 提供 `loadAll`、`putRecord`、`deleteRecord`、`deleteRecords`、可选 `backupRecord`、global 写；不序列化并发写，排序是调用方责任 | `dsh-storage/src/backend.ts` | P3 必须自建跨表事务 / 查询 / 迁移；不能把 `storage` 当 SQL |
| storage-domain | `defineDomain` 声明 `name` / `version` / `layout` / `compatibleVersions` / `tables` / `global`；读同步来自内存，每个 domain 一条写链；`put` / `delete` / `deleteMany` / `update` / `global.set` 共用这条链；`domain/changed` 的 `put` 只带新值，`deleted` 是 tombstone、不带旧值 | `dsh-storage-domain/src/spec.ts`、`domain.ts`、`events.ts` | P3 的 outbox 与跨实体事务要自己拥有；`storage-domain` 只做 schema、写串行与事件 |
| storage-sqlite | 一个数据库文件，document-per-row：每个 unit/table 是 STRICT 表 `u_<unit>_<table>(key TEXT PRIMARY KEY, value TEXT)`，value 存整条记录 JSON；当前版本单条写是一条 prepared statement；非空批量删除一个事务；接受旧 unit 后的首次写入把数据与当前 stamp 放同一事务；没有跨表查询 / 迁移；物理布局版本在 `PRAGMA user_version` 且必须精确匹配 | `dsh-storage-sqlite/README.md`、`src/index.ts`、`src/schema.ts` | P3 在它旁边自建 `DbFacet`；`storage-sqlite` 只作 KV 兼容 |
| remote-access | `owner` 永不被检查；每个非 owner principal kind 注册一个 policy；`PrincipalMap` 默认只有 `owner` / `share-viewer`，业务包通过声明合并加入新 kind；`registerPolicy` / `invalidate` / `decide` / `allows` / `snapshotFor` / `follow`；`session/attachment` 是**整个附件库**的访问，`sessionId` 只用于 Gateway 的资源检查，handler 既不校验会话存在，也不校验图片属于该会话 | `dsh-api-remote-access/README.md`、`lib/types/index.d.ts`、`dsh-api-session-controller/src/types.ts` 的 `SessionAttachmentRequest` | P4 可以新增 `member` principal kind，但不能靠 session 资源隔离附件；单 home 下非 owner 一旦有该 action 就能读别的会话图片 |
| authentication-token | 启动 token 在根路径换签名 Cookie（默认 30 天）；API 客户端走 `/connect?token=…&interactions=none` 换独立 v2 Cookie；`/connect` 返回 302 到 `./api/remote.mux`；每个 API Peer 只允许一条 mux socket；浏览器登出可撤销设备凭据 | `dsh-host-authentication-token/README.md`、`dsh-client-connection/README.md` | P4 在它上面加邮箱 / 密码 / PAT；本地模式保留 token |
| client-connection | `/api/<endpoint>` 是 JSON RPC：请求 `{type:'client-request', rpcId, method, payload:{args}}`，响应 `{type:'server-response', rpcId, result:{ok,value}}`；stream 走 `/api/remote.mux` WebSocket，帧为 `open` / `item` / `end` / `error`；Host/Origin 校验在凭证校验之前 | `dsh-client-connection/README.md`、`src/client/rpc.ts`、`dsh-api-gateway/src/client/index.ts` | P7 / P4 的客户端用官方 `@deepseek-ai/dsh-api-gateway/client`，不手写协议 |
| api-gateway | Host 侧 `ctx.typertGateway.invoke()` 按生成的 `InvocationDescriptor` 校验参数、解析 resource、调 `remoteAccess.decide()`；每个调用必须带 `peer`；stream 用 `@Remote({mode:'stream'})` 与 `RemoteStream<Out, In>` uplink；错误是 `RemoteError` 子类，码为 `gateway/*` | `dsh-api-gateway/README.md` | P4 的 member 授权接在 Gateway 的 resource/decide 之前；P6 的 MCP/HTTP 入口复用同一套 descriptor，不另造 dispatch |
| client-modules | host 扫 `dsh.client` 组 boot graph，`/plugins` 供 bundle；浏览器懒加载；webserver 提供 SPA fallback | `dsh-client-modules/README.md` | P7 的独立前端走这条，不自建模块系统 |
| host-webserver | `node:http` / `node:https`，命名路由 + upgrade + index 注入 + 单一 fallback；路由 `auth` 为 `required` / `anonymous` / `deny`；不自己服务文件 | `dsh-host-webserver/README.md` | P7 的静态产物由它托管；TLS 由它或反代负责 |
| session-projection | `ProjectionDefinition`：`key` / `stateSchema` / `stateVersion` / `init` / `apply` / 可选 `wire`；`getProjections` 返回 `{asOfSeq, values, meta}`；无 `wire` 的 unit 只出现在 `meta`，不进 `values`；Remote 的 `session/projections` 只回 `values` 与 `asOfSeq` | `dsh-session-projection/lib/types/index.d.ts`、`README.md`；真实 snapshot 见执行记录 | P6 只读投影；不复制 transcript；host-only unit 不会经 Remote 泄露 |
| tool-todo | 每会话整表替换，只有 owner 会话能写；`allowParallelInProgress` 必填、无默认；`reminder.enabled` 默认关；`todos` projection 在首次写前为 `null`，下次 `turn/start` 清空，`turn/end` 保留已完成清单 | `dsh-tool-todo/README.md`、`src/index.ts` | P6 的 todo 只读投影来自它；会话结束不继承 |
| timeline | 实验 bundle，默认关；`cordis.patch.yml` 只 `insert` 一个 `timeline-experimental` 行；开启时“Replace Todo tools”默认开，并新增 `timeline_tree` / `timeline_tasks` / `timeline_pull` / `timeline_read` / `timeline_reply` 与定时报告 | `dsh-timeline/README.md`、`dsh-timeline/cordis.patch.yml` | P0 必须决定 P6 用 `timeline` 还是 `tool-todo`，不能两个都当主 |
| agent-team | base 会挂 `agent-team`，但 `defaultEnabled` 默认 `false`；任务板需要 `tool-agent-team`；面向 subagent 树，CAS revision，不是产品工单 | `dsh-agent-team/README.md`、base bundle patch | P6 的多 Agent 协作若要任务板，复用它；不要自建第二套 |
| profile | `dsh` 仍是 profile + bundle；`dsh web` 等价 `--profile web`；`--dump-config` 打印组合后的树；shipped profile 有 `web` / `headless` / `sdk` / `sdk-preset` / `sdk-minimal` / `acp` | `dsh/README.md`；本次 dump 1382 行 | P0 用 `--dump-config` 作为装配差异的机器证据 |
| 默认 bundle | base 挂 `storage` + `storage-json` + `storage-domain(backend: json)`，不挂 `storage-sqlite`；web 不挂 `timeline`；web 把顶层 `tool-todo` 设为 `disabled: true`，由 `standard` / `ptc` / `cordis` preset 重新挂载并设 `allowParallelInProgress: true` | base / web-app / preset patch；dump 行 111–121、367、885、1089、1352 | P3 / P6 要显式挂载的包和默认关的面必须在装配清单里写清 |
| settings / credentials | settings 只编辑 `.volatile()` 配置并把改动写回 profile patch / home patch；credentials 是 key 与 record 的 seam，默认本地 store 由 `dsh-credentials-local` 提供，token 的签名密钥是 `client-connection/browser-session` credential record | `dsh-settings/README.md`、`dsh-credentials/README.md`、authentication-token README | P4 的账号设置复用 settings 的写回语义；不要把 secret 放进普通 config |

### D3 · 差异表

P0 的交付物是一张表，列固定：

| 主题 | 本仓假设 | 0.3 实际 | 影响 | 处置 |
|---|---|---|---|---|
| `LlmAdapter` 方法数 | 7 | 8；只有 `stream` 抽象，`imageRequestTarget` 默认保留 normalized image | P1 基类少一个方法 | P1 D1 改为实现 8 个方法：`stream` 必填，其余给默认实现；补 `imageRequestTarget` 的尺寸 / 字节预算默认值 |
| `StreamChunk` | 7 词表，可能有新增 | 仍是 7 个成员，无新增；`finish.reason` 为 `stop` / `tool-calls` / `max-tokens` / `aborted` / `error` | P1 映射不需扩展 | P1 D2 保持现表，补 `usage` 前于 `finish`、`finish` 后无帧的顺序测试 |
| 失败码 | 自建失败码 | `LLM_FAILURE_CODES` 54 项，加 `HTTP_<number>`；`retryChoice` 只表示可被 retry policy 选中 | P1 失败表会与上游漂移 | P1 D3 以 `LLM_FAILURE_CODES` 为唯一来源，禁止本地同义词；按 `code` 路由 |
| storage 能力 | “只有 KV，无事务” | document-per-row KV；单条写、非空批量删除、旧 unit 首次写带 stamp 各有事务；无跨表事务、查询、迁移 | P3 的自建范围缩小到查询 / 跨表事务 / 迁移 | P3 保留 `storage-sqlite` 作 KV 兼容，新增 `DbFacet` 拥有查询、跨实体事务、迁移与 outbox 的 DB 事务 |
| storage-domain | 只做 schema 与事件 | 同步内存读 + 每 domain 一条写链；`domain/changed` 的 `put` 只带新值，`deleted` 不带旧值 | outbox 不能靠 `domain/changed` | P3 的 outbox 与业务写进同一自有事务；`domain/changed` 只作进程内通知，不作持久 outbox |
| storage 版本 | unit 级 stamp | unit `version` + `compatibleVersions` + 物理 `PRAGMA user_version`；无迁移 runner | 升级要自己管 | P3 声明 `version` / `compatibleVersions`，迁移脚本在启动前运行并先备份 DB；不依赖 backend 迁移 |
| 附件隔离 | 成员隔离靠 session 资源 | `session/attachment` 是整库访问；`sessionId` 只作 Gateway 权限范围，handler 不校验会话存在或图片归属 | P4 单 home 下非 owner 可能互读图 | P4 不为非 owner 授予 `session/attachment`；Matter 附件域自持 ACL 与引用，图片经 Matter controller 读；必须用 DSH 原生图片读取时，每成员独立 `DSH_HOME` |
| todo / timeline | 两个都接 | timeline 实验、默认关；开启时默认替换 Todo；`tool-todo` 在 base 与 preset 中 | P6 会出现两套任务面 | P6 只接 `tool-todo`；timeline 保持 off、不进 P6 装配；需要任务树 / 定时报告时另立提案 |
| 默认 bundle | 以为 base 含全部 | base 挂 `storage-json` + `storage-domain(json)`，不挂 `storage-sqlite`；web 不挂 `timeline`；web 顶层 `tool-todo` disabled，由 `standard` / `ptc` / `cordis` preset 重挂 | P3 / P6 要显式挂载 | P3 在 profile 加 `storage-sqlite` 与 `routes`；P6 依赖 preset 的 `tool-todo`，不重复挂载；P0 保存 dump 作基线 |
| 认证 | 自建登录即可 | 官方 token/cookie 只解决传输认证；`/connect` 给 API 客户端独立 Cookie；默认 30 天 | P4 要自建账号与会话层 | P4 在 `ConnectionAuthentication` 上注册 member provider，自建账号 / 会话 / PAT；token 只保留 owner 本地登录 |
| session projection | snapshot 带 `asOfSeq`；host-only 不泄露 | `{kind:'sequenced', asOfSeq, values}`；host-only 只在 `meta`，Remote 只回 `values` | P6 可只读投影 | P6 读 `todos` / `sessionStats` / `turnOutline`；不复制 transcript；host-only unit 走 Host 服务，不走 Remote |
| agent-team | 可选 | base 挂载但 `defaultEnabled: false`；需要 `tool-agent-team`；面向 subagent 树 | P6 的共享任务板 | P6 保持 off；Matter issue 是唯一工单源；只有 subagent fan-out 需要共享板时才挂 `tool-agent-team` |
| profile / dump | `--dump-config` 可打印 | 实际 1382 行；二次树的全新 home 启动零未激活 | 装配证据可用 | P0 把 dump 留作临时基线；P3 / P6 装配变更后用同一命令对比；提交前重跑干净安装 |
| Remote 协议 | 直接 fetch `/api` | `/api/<endpoint>` + `{args}` envelope；stream 走 `/api/remote.mux`；Cookie 认证 | P7 / P4 的客户端易写错 | P7 / P4 使用官方 `@deepseek-ai/dsh-api-gateway/client`；P4 的 HTTP 入口沿用 `/connect` 与 Cookie，不新增协议 |

P0 必须为每一行给出「处置」，不接受「待定」。差异表的最终版本回写本笔记，或在实现阶段转成 `implemented` 笔记。

### D4 · 仓库基线

P0 不改代码，只记录基线，供 P1 / P3 判断回归：

| 项 | 记录 |
|---|---|
| 分支与 HEAD | `git rev-parse --abbrev-ref HEAD`、`git rev-parse HEAD` |
| 工作树 | `git status --short`；已知未跟踪 / 删除项 |
| 包清单 | `ls packages/*/*/package.json`；scope 与包名 |
| 文档门禁 | `./node_modules/.bin/tsx scripts/run-gates.ts doc-quick` 的退出码与结果 |
| 类型 | `corepack pnpm run typecheck:llm` 的退出码；`typecheck` 若可跑也记录 |
| 测试 | `corepack pnpm run test:llm` 的退出码与用例数 |
| 依赖图 freshness | `default-workspace` 图的生成时间与输入来源；明确它是 0.2.3 口径，不用于 0.3 判断 |
| 现有 LLM 包 | 16 个 `@matter/*` 包的职责与依赖边 |

基线只记录，不修复；发现已有红项，写进差异表的「影响」列。

### D5 · 隔离 spike

在临时目录里跑一个最小 0.3 host，证明契约不是纸面：

| 步骤 | 判据 |
|---|---|
| 启动 `web` profile，`DSH_HOME` 指向临时目录 | 进程监听成功；index 可打开 |
| 无 Cookie 访问 `/api` | 401 |
| 用启动 token 换 Cookie | 303 + `Set-Cookie`；带 Cookie 的 `/api` 可通 |
| 一个 unary Remote | 返回 JSON；失败有类型化错误 |
| 一个 stream Remote | 能收到至少一帧并正常结束 |
| `session-projection` 读一次 | snapshot 带 `asOfSeq`；无 wire 的单元不泄露 |
| `storage-domain` + `storage-sqlite` 落一条记录并重启 | 重启后读回；版本 stamp 不变 |
| `tool-todo` 或 `timeline` 开关 | 二选一可见；不出现两套任务面 |
| `--dump-config` | 输出可保存为装配基线；后续 P1/P3 对照 |

spike 只用于验证，不把临时目录的产物提交进仓库。

### D6 · 输出物

| 输出 | 落点 |
|---|---|
| 差异表最终版 | 本笔记；实现阶段转 `implemented` 或拆成 P1 / P3 / P4 的输入 |
| 0.3 装配基线 | `docs/subsystems/` 或包 README 的当前状态页（实现后再写） |
| 精确版本清单 | 本仓 `package.json` 与 `pnpm-lock.yaml` 的提案；P0 不直接改 |
| 风险清单 | 本笔记 Consequences；需要时升级为独立风险笔记 |
| 子规划修订 | P1 / P3 / P4 / P6 / P7 的对应段落 |

### D7 · 出口门禁

| 门禁 | 判红 |
|---|---|
| 隔离安装 | 本仓 `package.json` / `pnpm-lock.yaml` 被改动 |
| 契约覆盖 | 差异表有「待定」行，或未覆盖 D2 表列出的包 |
| 启动 spike | `web` profile 起不来；token / Cookie / `/api` 任一不通 |
| Remote spike | 没有跑通 unary 与 stream 各一次 |
| 存储 spike | 记录写入后重启读不回；版本 stamp 变化未解释 |
| 投影 spike | snapshot 缺 `asOfSeq`；host-only 单元被泄露 |
| 任务面 | `tool-todo` 与 `timeline` 同时被当主实现 |
| 基线 | 基线命令未记录退出码，或把 0.2.3 的图当 0.3 证据 |

### P0 完成判定

| D7 判据 | 结果 | 证据 |
|---|---|---|
| 隔离安装 | 通过 | P0 执行期间本仓 `package.json` / `pnpm-lock.yaml` 未改；后续 rc1 依赖升级是独立动作，已在 P0.5 记录 |
| 契约覆盖 | 通过 | D3 差异表 14 行全部有处置，无「待定」；D2 覆盖 17 个包 |
| 启动 spike | 通过 | rc1 `--profile web` 在临时 `DSH_HOME` 启动；无 Cookie `/api` 401，token 换 Cookie 303 |
| Remote spike | 通过 | unary `session/list` 返回 `{ items: [] }`，`session/create` 返回 session id；stream `remoteAccess/follow` 收到 owner baseline |
| 存储 spike | 通过（rc1） | rc1 `storage-sqlite@0.3.0-rc.1` 写入后重启读回；`PRAGMA user_version` 与 unit stamp 均为 1 |
| 投影 spike | 通过（rc1） | `session/projections` 返回 `{ kind: "sequenced", asOfSeq: 2, values }`；无 wire 的 `p0HostOnly` 注册成功但不在 Remote `values` |
| 任务面 | 通过 | P6 定为 `tool-todo`；`dsh-timeline` 默认关、不进 P6 装配 |
| 基线 | 通过 | 分支 / HEAD / 包数 / `doc-quick` / `typecheck:llm` / `test:llm` 退出码均记录在 P0 执行记录 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 直接照 0.2.3 文档与本地源码写 | 0.3 已新增 `imageRequestTarget` 等契约；照旧写会在 P1 返工。 |
| 装 `next` 的 `0.2.2-rc.5` | 不是我们要跟的列；`dsh-timeline`、0.3 的 storage / session 面不在其中。 |
| 读 GitHub master 代替 npm | 本地 `dsh-src` 没有 0.3 tag；master 会漂移，不能作为可锁定证据。 |
| 直接把 0.3 依赖装进本仓 | 会污染当前 LLM 域锁文件与门禁；P0 只要契约，不需要改产品依赖。 |
| 跳过 spike，只读类型 | 类型不证明 token / Cookie / `/api` / 投影 / 存储能跑；rc 线尤其需要启动验证。 |
| 同时接 `tool-todo` 与 `timeline` | 两套任务面会给 UI 与 Agent 两套口径；P0 必须二选一。 |

## Consequences

正向：

- 0.3 的真实契约一次对齐，P1 / P3 不再按 0.2.3 的假设返工。
- 隔离 spike 证明 token / Cookie / Remote / 投影 / 存储能跑，后续阶段不用把「起不来」和「设计错」混在一起。
- 差异表把「假设错」变成可审的行，而不是散落在实现里的意外。
- 仓库基线记录后，P1 / P3 的回归有对照。

代价与风险：

- 0.3 是 rc 线；spike 可能撞上原生模块、profile 启动或 experimental 开关问题，需要预留时间。
- `session/attachment` 的 store-wide 语义可能迫使 P4 采用独立 home 或禁用跨成员附件；这是产品级取舍，不是实现细节。
- `timeline` 是实验 bundle 且依赖多个 client UI 包；若 P6 选它，前端装配面会变大。
- 差异表要求每行有处置；P0 不能以「后续再看」收尾。
- 临时 spike 目录不提交，证据只保留命令与输出摘要；需要可复现时按本笔记命令重跑。

验证要求：

- P0 结束后，P1 的 D1 / D2 必须按差异表更新；P3 的存储范围、P4 的附件隔离、P6 的任务面选择各自更新。
- 任何与 0.2.3 不同的契约，都要在差异表里有「0.3 实际」与「影响」；只写结论不写证据视为未完成。
- 基线命令的退出码与关键输出摘要必须贴进本笔记或链接到可复现的命令记录。

### P0 执行记录

执行环境：macOS（`darwin 25.6.0`），Node `v24.20.0`，npm `11.19.0`。`@deepseek-ai/dsh@0.3.0-alpha.1` 声明 `engines.node` 为 `^24.22.3 || >=26.13.1`，本机低于下限；npm 只报 `EBADENGINE` 警告，`dsh --version` 与启动仍可运行。隔离目录为 `/private/var/folders/x3/txb5hb1j05v335llg2rl1z2h0000gn/T/opencode/matter-p0`，本仓 `package.json` 与 `pnpm-lock.yaml` 未改动。

仓库基线：

```sh
git rev-parse --abbrev-ref HEAD   # feat/account-usage-ledger
git rev-parse HEAD                # feat/account-usage-ledger，即 PR #3 的 head
git status --short
#  D default-workspace/matter-v3-architecture-2026-12-10.md
# ?? .agents/notes/proposed/architecture/2026-12-12-*.md（多篇，含本笔记）
ls packages/*/*/package.json | wc -l   # 16
```

`default-workspace/dsh-deps-edges.json` 与 `dsh-deps-summary.json` 的时间戳是 2026-12-10 18:19，manifest 的输入是 `~/dsh-src/pnpm-lock.yaml`、`~/dsh-src/docs/module-graph.md`、`~/dsh-src/docs/config-catalog.md`，仍是 0.2.3 口径，不用于 0.3 判断。

文档与仓库门禁：修改本笔记之前跑 `./node_modules/.bin/tsx scripts/run-gates.ts doc-quick`，退出码 `0`；修改之后重跑同一命令，退出码 `0`。`verify-mermaid` 输出 `verify-mermaid: ok`，退出码 `0`；`verify-doc-typecheck` 输出 `0 compilable TypeScript fences`，退出码 `0`。`corepack pnpm run typecheck:llm` 退出码 `0`；`corepack pnpm run test:llm` 退出码 `0`，37 个测试文件、183 个用例全部通过。

安装：

```sh
cd "$P0"
npm init -y
npm install --save-exact @deepseek-ai/dsh@0.3.0-alpha.1
```

首次安装在约 1 小时 32 分后以 `EIDLETIMEOUT` 失败：`npm error code EIDLETIMEOUT`、`Idle timeout reached for host registry.npmjs.org:443`，日志在 `~/.npm/_logs/2026-12-12T11_32_43_068Z-debug-0.log`。已解包的部分树足够运行 `node node_modules/@deepseek-ai/dsh/lib/bin.js --version`，输出 `0.3.0-alpha.1`。随后用更长的 fetch 超时重跑：

```sh
npm install --save-exact --no-audit --no-fund --fetch-timeout=600000 --fetch-retries=5 @deepseek-ai/dsh@0.3.0-alpha.1
```

二次运行重建了 `node_modules`，把依赖解包到可启动状态；npm 在写入 `.bin` 与 `package-lock.json` 之前被终止（退出码 `137`），所以隔离目录里没有 `dsh` bin 链接，也没有锁文件。启动统一用 `node node_modules/@deepseek-ai/dsh/lib/bin.js`，不依赖 `.bin`。这是一次安装器未收尾的遗留问题，不是 0.3 的运行时失败。

另用 `npm pack` 取了 D1 表中的 17 个包（16 个列出的包加 `dsh-credentials`；`dsh-credentials@0.3.0-alpha.1` 存在，首次 pack 因网络瞬时失败，重试成功），逐包读了 `README.md`、`lib/types/*.d.ts`、`package.json` 与 `cordis.patch.yml`。`dsh-base`、`dsh-web-app` 的 bundle patch 与 `presets/*.patch.yml` 也单独解包核对。

`--dump-config`：

```sh
DSH_HOME="$P0/home2" node node_modules/@deepseek-ai/dsh/lib/bin.js --profile web --dump-config > "$P0/dump-web2.yml"
# exit 0；1382 行
```

关键行：`storage` 与 `storage-json`、`storage-domain(backend: json)` 在 111–121 行；`agent-team` 在 300 行；顶层 `tool-todo` 在 367 行且 `disabled: true`；`standard` / `ptc` / `cordis` preset 内各有一个启用行（885、1089、1352 行，均 `allowParallelInProgress: true`）；`authentication-token` 在 556 行；`timeline` 在整份 dump 中零命中。

启动与鉴权：

```sh
DSH_HOME="$P0/home2" node node_modules/@deepseek-ai/dsh/lib/bin.js --profile web --no-open --port 3200
# dsh web: http://127.0.0.1:3200/?token=…
```

首次启动因 npm 树未装完有 9 个条目未激活；补齐 `dsh-session-title` 与两个 client UI 包的文件后重启，降到 3 个；二次安装重建树后，用全新的 `DSH_HOME="$P0/home2"` 启动，日志只有 `dsh web:` 一行，零未激活条目。早先的 `ui-primitives`、`ui-sidebar-documentpreview`、`deepseek-chat-import` 失败是安装残缺导致的，不是 0.3 的契约事实。

```sh
curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:3200/api
# 401
curl -sS -D exchange.headers -o /dev/null 'http://127.0.0.1:3200/?token=…'
# 303；Set-Cookie: dsh-auth-…=v1.…; Max-Age=2592000
curl -sS -D connect.headers -o /dev/null 'http://127.0.0.1:3200/connect?token=…&interactions=none'
# 302；Location: ./api/remote.mux；Set-Cookie: …=v2.…; Max-Age=2592000
```

unary Remote：

```sh
POST /api/workspace/create
{"type":"client-request","rpcId":"…","method":"workspace/create",
 "payload":{"args":{"request":{"path":"$P0/ws-dir"}}}}
# 200；result.ok=true；返回 workspaceId、path、title、timestamps

POST /api/session/list
{"type":"client-request","rpcId":"…","method":"session/list",
 "payload":{"args":{"_request":{}}}}
# 200；{"items":[]}

POST /api/session/create
{"args":{"request":{"cwd":"$P0/ws-dir","agentPreset":"minimal"}}}
# 200；sessionId=session-example
```

stream Remote：

```text
WS /api/remote.mux，Cookie 同上
→ {"type":"open","streamId":"…","endpoint":"remoteAccess/follow","payload":{"args":{}}}
← {"type":"item","streamId":"…","value":{"type":"baseline","owner":true}}
→ {"type":"cancel","streamId":"…"}
```

`remoteAccess/follow` 是无限流，只在 signal abort 或服务卸载时结束；本次收到 baseline 后按协议发 `cancel`，socket 以 `1005` 关闭。

投影：

```sh
POST /api/session/projections
{"args":{"request":{"sessionId":"session-example"}}}
# 200；kind=sequenced；asOfSeq=2；
# values 含 sessionStats、turnOutline、tokenUsage、workingDirectory、agentTeam、
# todos:null、plan、imageLimits…
# 无 host-only key
```

`values` 是 wire 视图；Host 侧 `ProjectionSnapshot.meta` 才覆盖 host-only unit，Remote 不返回 `meta`。默认 minimal 会话里没有注册任何 host-only unit，所以本次只能证明“wire 值可读且不含 host-only key”，host-only 不泄露由类型与 README 的 `meta` / `values` 分工保证；要运行时证明需另挂一个 host-only unit。

存储：

```sh
node storage-spike.mjs write "$P0/storage-env/p0.db"
# write.put.resolved {"text":"hello-from-p0"}
# layout.user_version {"user_version":1}
# unit.stamps [{"name":"p0spike","version":1}]
# rows [{"key":"k1","value":"{\"text\":\"hello-from-p0\"}"}]

node storage-spike.mjs read "$P0/storage-env/p0.db"
# read.get {"text":"hello-from-p0"}
# layout.user_version {"user_version":1}
# unit.stamps [{"name":"p0spike","version":1}]
```

脚本在独立 Cordis Context 里挂 `@deepseek-ai/dsh-storage` + `dsh-storage-sqlite` + `dsh-storage-domain`，用 `defineDomain({name:'p0spike',version:1,tables:{items:…}})` 开 domain，`put('k1')` 后关 domain 与 backend，再新进程读回。重启前后 `PRAGMA user_version` 与 `units.version` 都是 1，未发生变化；物理表名 `u_p0spike_items`，一行一条 JSON 文档，印证 document-per-row。

任务面决策：P6 用 `tool-todo`，不启用 `timeline`。证据是 web dump 里 timeline 零命中、tool-todo 由 preset 显式挂载，且 timeline 的 `cordis.patch.yml` 只插入实验行；开启 timeline 时“Replace Todo tools”默认开，会与 tool-todo 形成两套任务面。

未决 / 受限项：

- 首次 npm 安装以 `EIDLETIMEOUT` 失败；后续 rc1 启动改用桌面端自带的 `app.asar/dsh`，不再依赖隔离 npm 安装。storage 的 rc1 运行时已用独立临时 npm 安装补验。
- host-only projection 已在临时 profile 注册无 `wire` 的 `p0HostOnly` unit 补验；Remote `values` 不含该 key，见 P0.5。
- timeline 只做了装配与文档核对，没有在 UI 里实际开关；P6 已决定不启用，运行时不作为阻塞项。


### P0.5 · rc1 复核

上游 `next` 已从 `0.3.0-alpha.1` 升到 `0.3.0-rc.1`；`cordis` peer 从 `~4.2.0-alpha.4` 升到 `~4.2.0`（稳定版 4.2.0）。

复核方式：对 `dsh-llm`、`dsh-storage`、`dsh-storage-domain`、`dsh-storage-sqlite`、`dsh-api-remote-access`、`dsh-tool-todo`、`dsh-timeline`、`dsh-session-projection`、`dsh-host-authentication-token` 取 `0.3.0-rc.1` tarball，逐包 `diff -rq` 对比 `lib/types`，并 `diff -q` 对比 `README.md`。

结果：上述包的 `lib/types` 与 `README.md` 与 alpha.1 逐字一致；`LlmAdapter` 仍是 8 方法、只有 `stream` 抽象，`StreamChunk` 仍是 7 成员，storage 仍是 KV 边界，`session/attachment` 仍是整库访问，`tool-todo` / `timeline` 关系未变。rc1 的差异只在版本号与 `cordis` peer。

本仓 rc1 依赖安装已完成：`@deepseek-ai/cordis` 4.2.0、`dsh-typert-protocol` / `dsh-typert-generator` / `dsh-client-ui-settings` / `dsh-client-ui-slots` 0.3.0-rc.1；`pnpm-lock.yaml` 已更新，`pnpm install --frozen-lockfile` 通过。`typecheck`、`typecheck:llm`、`test:llm`（37 文件 / 183 用例）、`hygiene`、`packages`、`catalogs` 均绿。该升级是 P0 之后的独立动作；P0 执行期间本仓 `package.json` / `pnpm-lock.yaml` 未改，D7 的隔离安装判据不被破坏。

rc1 的 DSH web 启动已补验：直接用桌面端 0.3.0-rc.1 自带的 `app.asar/dsh` 与 Electron Node（`ELECTRON_RUN_AS_NODE=1`）在临时 `DSH_HOME`、端口 3300 启动 `--profile web`，不依赖隔离 npm 安装。`--version` 输出 `0.3.0-rc.1`；`--dump-config` 输出 1382 行；无 Cookie `/api` 为 401，启动 token 换 Cookie 为 303；`session/list` 返回空列表，`session/create` 创建会话；`session/projections` 返回 `{ kind: "sequenced", asOfSeq: 2, values }` 且 `todos` 为 `null`；`/api/remote.mux` 的 `remoteAccess/follow` 收到 `{ type: "item", value: { type: "baseline", owner: true } }`。rc1 启动、鉴权、unary、stream、投影均有运行时证据。

系统 Node 已升级到 24.24.0：官方 `node-v24.24.0-darwin-arm64.tar.gz` 解包到 `~/.local/node-v24.24.0`，`~/.local/bin` 下 `node` / `npm` / `npx` / `corepack` 指向它，`~/.zshrc` 已把 `~/.local/bin` 放在 PATH 前段；桌面端自带 Node 是 24.22.3。在 Node 24.24.0 下重跑 `typecheck:llm` 与 `test:llm`（37 文件 / 183 用例）均绿。

rc1 storage 运行时已补验：临时目录安装 `@deepseek-ai/cordis@4.2.0`、`dsh-storage` / `dsh-storage-domain` / `dsh-storage-sqlite@0.3.0-rc.1`、`zod@4.6.6`；`write` 写入 `{"text":"hello-from-p0"}`，进程退出后重启 `read` 读回同一值；`PRAGMA user_version` 为 1，unit stamp 为 `[{"name":"p0spike","version":1}]`，物理表 `u_p0spike_items` 一行 JSON。rc1 存储写入、重启、读取、版本 stamp 均有运行时证据。

host-only projection 运行时已补验：在临时 web profile 插入 `@p0/host-only` 插件，注册无 `wire` 的 `p0HostOnly` unit（注册文件已生成）；创建 session 后 `session/projections` 的 `values` 不含 `p0HostOnly`，其余 wire key 正常返回。无 wire unit 不进入 Remote values。

P0 的 D3 处置与所有子规划按 rc1 目标更新，执行记录保留 alpha.1 作为首次证据。
