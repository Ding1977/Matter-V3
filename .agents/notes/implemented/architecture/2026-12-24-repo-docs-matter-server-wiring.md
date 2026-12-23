# Agent Note: Repo 文档接入 matter-server 内置同步 loop

Status: implemented

## Problem

路线 A 拍板后，`source = repo` 文档行只存指针（`repoId` + `repoPath` + `contentHash` 等元数据），正文不存库。这留下两段接线空缺：一是读取侧还没有从仓库检出取正文的端口，旧行之外任何仓库文档视图都只能降级；二是独立服务没有同步调用方，真机上的 `matter.sqlite` 需要有人周期性地把仓库里的 `docs/` 与 `.agents/notes/` 对账成文档行，否则文档面板读不到仓库文档，搬家也无法保持 `DOC-N`。

## Decision

**读取端口放在 `@matter/references-controller`。** `ReferencesService` 构造器接受可选的 `DocumentContentReader`（`(record: DocumentRecord) => string | undefined`）。仓库文档先兼容旧行里可能残留的 `md`，否则调用 reader；reader 缺失、返回 `undefined` 或抛错都投影成 `contentStatus: "source-unavailable"`，仓库目标锚点解析同理，不让整个引用查询失败。`createRepoReader(repoRoots)` 是纯 `node:fs` 实现：只接受映射内的 `repoId`，规范化路径不得越出 root，读失败返回 `undefined`；`host.ts` 的 `Config.repoRoots` 可选注入它。

**同步 loop 内置在 `@matter/matter-server`。** `--repo-root` 与 `--repo-id` 成对参数（root 必须是绝对路径）配置 `MatterServerOptions.repos`，CLI 每次传入 0 或 1 个 repo，服务内部按数组顺序同步。HTTP 监听完成后延迟 1.5 秒跑首轮 tick，之后每 5 分钟 tick；in-flight 标志防止重入，定时器 `unref()`，`close()` 停止 loop 并等待在途 tick 结束。每轮调 `syncRepoDocs`，actor 固定为 `{ kind: "service", actorId: "repo-docs", workspaceId }`。每轮前从 `git -C <root> rev-parse HEAD` 取 head，与上次不同时用 `git diff -M --name-status <prev> <head>` 解析 rename 对；首次没有上次 head 就传 `undefined`，git 失败或非仓库时 warn 并继续同步。lastHead 只放内存，不建表、不写库。每轮输出一行只含计数、不含 key 与正文的日志。

**手动端点作为控制面路由。** `POST /api/v1/repo-docs/sync` 直接写在 `server.ts` 的请求处理器里，与 Agent 路由同级，不进 `@Remote`、`ENDPOINT_ACTIONS` 或端点 parity 校验。它用 Bearer PAT 认证：无令牌 401，非 `admin` / `owner` 403 `forbidden`，未启用 repo 404 `repo_docs_not_enabled`，已有 tick 在途 409 `sync_in_progress`，成功返回 `{ ok: true, value: RepoSyncReport }`。

**不建同步状态表。** `repoId`、`repoPath`、`contentHash` 已经在 `document` 行上；lastHead 只为 rename 优化，丢了还会退到索引器的语义键与内容指纹两级识别；同步报告按请求返回，不需要持久化游标。

## Alternatives considered

- **独立同步进程 / 定时脚本。** 放弃。真机部署会多一个常驻单元和一条额外的数据库写者通道；`matter-server` 本身就是唯一写者，把 loop 放进来不需要新进程、新锁或共享数据库访问。
- **在 DSH 宿主或客户端触发同步。** 放弃。Air 的 DSH 只连远程服务，不打开 `matter.sqlite`，也没有 mini 上的仓库检出；同步必须有仓库文件读取权限，只有服务所在主机具备。
- **`docs/` 正文在同步时写库（回到旧契约）。** 放弃。库内副本会与仓库漂移，文档与 Agent Note 还会产生重复真相；指针行加读盘 reader 让正文只在读取时从检出取。
- **把 lastHead 或同步状态写表。** 放弃。多一张表就多一份迁移与一致性负担；内存 head 失效只影响 Git rename 这一级识别，建筑在语义键与内容指纹上的搬家仍成立。
- **手动端点走 `@Remote` 与权限矩阵。** 放弃。它是运维触发同步的控制面动作，不面向 UI 客户端；加进控制器契约会扩大 DSH Remote 与 parity 门禁的表面积。

## Consequences

- 真机启动带 `--repo-root` 后，首轮会创建当前检出全部候选（阶段一基线 81 条，加入本 Note 后为 82 条）的仓库文档行并写 `document/created` 活动、outbox 事件与标题 FTS 索引（body 为空），派生边由候选 md 在同步期写入；次轮内容不变不写库。
- 仓库正文只在读取方配置了 `repoRoots` / reader 时才可见；未配置的本地 DSH 宿主或旧客户端看到 `source-unavailable`，这是明确降级而非 500。
- 删除 `packages/kb/*` 的语义不在本改动内；索引器幂等键仍为 `repo:<repoId>:<repoPath>`，删行后同路径再出现时可能复用旧幂等缓存的风险留待后续处理。
- 真机切换（重启服务、改 plist、切换 `matter.sqlite`）由部署流程执行，代码与测试不触碰真机数据库或 plist。
