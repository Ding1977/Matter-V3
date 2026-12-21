# 部署 Matter 独立数据服务

## 你会得到

mini 上一个常驻的 `@matter/matter-server` 进程独占 `matter.sqlite` 并提供 HTTP JSON、SSE 与 MCP 接口；Air 上的 DSH 桌面 App 只把 Matter 面板的数据源指向 mini，DSH 其他功能仍在本机；OpenCode 通过远程 MCP 读同一份数据。服务端不依赖 DSH，也不带 LLM 能力。

## 前置条件

- mini 上有 Node 24+、pnpm 与仓库检出，已执行 `pnpm install`；以下命令默认在仓库根目录执行。
- mini 与 Air 在同一可信局域网，知道 mini 的具体局域网 IP（本文以 `192.168.3.153` 为例）。
- 切换前停止所有会打开旧 Matter 数据库的 DSH 进程（桌面 App 与隔离 profile 的宿主）；一个数据库只能有一个写者。
- 准备把现有数据库复制到独立目录（例如 `~/.dsh-matter-v3/data/matter.sqlite`），原文件在验收通过前保留。

## 步骤

1. 在 mini 上准备数据目录并复制现有数据库；没有旧库时跳过 `sqlite3` 这一步，给目录留出写权限：

   ```sh
   mkdir -p ~/.dsh-matter-v3/data
   sqlite3 ~/.dsh/data/matter.sqlite ".backup '$HOME/.dsh-matter-v3/data/matter.sqlite'"
   ```

2. 初始化首个 owner 并附着到 `default` 工作区，记下输出的 `workspaceId`、`userId` 与只显示一次的 `token`：

   ```sh
   pnpm exec tsx packages/api/matter-server/src/cli.ts admin bootstrap \
     --db ~/.dsh-matter-v3/data/matter.sqlite --workspace default \
     --email owner@example.com --name Owner
   ```

3. 按需创建只读客户端账号并签发个人访问令牌（Air 上的 OC 只读客户端用 `viewer` 就够）：

   ```sh
   pnpm exec tsx packages/api/matter-server/src/cli.ts admin member add \
     --db ~/.dsh-matter-v3/data/matter.sqlite --workspace default \
     --email viewer@example.com --name Viewer --role viewer
   pnpm exec tsx packages/api/matter-server/src/cli.ts admin token issue \
     --db ~/.dsh-matter-v3/data/matter.sqlite --workspace default \
     --login viewer@example.com --name air-mcp
   ```

4. 启动服务（前台占用这个终端；正式常驻可交给 launchd）。`--host` 必须是 mini 本机的具体地址，通配地址会被拒绝：

   ```sh
   pnpm exec tsx packages/api/matter-server/src/cli.ts \
     --host 192.168.3.153 --port 3211 \
     --db ~/.dsh-matter-v3/data/matter.sqlite --workspace default
   ```

   输出一行 `matter-server: listening on http://192.168.3.153:3211 (workspace default, db …)`。

5. 在 mini 另开终端，用 owner 令牌验证健康检查与 JSON 接口（把 `$MATTER_TOKEN` 换成第 2 步输出的令牌）：

   ```sh
   curl -s http://192.168.3.153:3211/healthz
   curl -s -X POST http://192.168.3.153:3211/api/matterIssues/list \
     -H "Authorization: Bearer $MATTER_TOKEN" -H 'Content-Type: application/json' -d '{"args":{}}'
   ```

   期望分别得到 `{"ok":true}` 与 `{"ok":true,"value":[...]}`。

6. 在 Air 的 DSH 桌面 profile（`~/.dsh/profiles/desktop/cordis.patch.yml`）里停用本机 Matter 数据后端、启用远程模式：删除 `matter-storage-sqlite`、`matter-tool-issue` 以及任何 `@matter/auth-host` 行；保留 `matter-project-controller`、`matter-issue-controller`、`matter-document-controller`、`matter-realtime-controller` 与两个界面插件，并给每个控制器 host 行加相同的 `remote` 配置：

   ```yaml
   config:
     workspaceId: default
     remote:
       url: http://192.168.3.153:3211
       tokenEnv: MATTER_TOKEN
   ```

   给 DSH 进程提供 `MATTER_TOKEN`（填有读写权限的令牌；macOS 从 Finder 启动时可在 `launchctl setenv MATTER_TOKEN <令牌>` 后重启桌面 App），重启 DSH 并打开工单/项目/文档面板。Air 本机不再产生 Matter 的 SQLite 文件。

7. 在 Air 的 OpenCode 配置里加一个只读远程 MCP 服务器，令牌填第 3 步签发的 viewer 令牌；用 `legacy` 协议避免新版探测，重启 OC 后其 Agent 即可看到六个 `matter_*` 工具：

   ```jsonc
   {
     "mcp": {
       "servers": {
         "matter": {
           "type": "remote",
           "url": "http://192.168.3.153:3211/mcp",
           "protocol": "legacy",
           "headers": { "Authorization": "Bearer <viewer PAT>" }
         }
       }
     }
   }
   ```

   不经 OC 时可直接验证 MCP 入口：

   ```sh
   curl -s -X POST http://192.168.3.153:3211/mcp \
     -H "Authorization: Bearer $MATTER_VIEWER_TOKEN" -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"initialize"}'
   ```

   期望 `result.serverInfo.name` 为 `matter-mcp`。

8. 若 mini 上的旧 DSH 桌面 profile 也还挂着 Matter 面板，按第 6 步同样改成远程模式或删掉 Matter 后端行；确认全系统只剩本服务打开 `matter.sqlite`。

## 验证

- mini 上 `lsof -nP -iTCP:3211 -sTCP:LISTEN` 只显示 `matter-server` 监听在 `192.168.3.153:3211`。
- mini 上 `lsof ~/.dsh-matter-v3/data/matter.sqlite` 只有 `matter-server` 一个进程打开该库；停掉并重启服务后数据仍在。
- Air 的 DSH Matter 面板读到 mini 的数据；在 Air 新建一个工单，mini 上再用第 5 步的 `curl` 列表能查到；Air 本机没有新的 `matter.sqlite`。
- 用 viewer 令牌 `curl` 调 `matterIssues/create` 返回 HTTP 200 信封 `{"ok":false,"error":{"code":"remote-access/denied",…}}`。
- OC 的 `tools/list` 返回六个工具，`matter_issue` 的 `list` 结果与 mini 接口一致。
- 停掉 mini 服务时，Air 的 Matter 面板明确报连接失败，不退回到本地样例数据；DSH 的会话、模型与工作区在本机仍可用。

## 失败与恢复

- 返回 `401 identity/unauthorized` → 令牌缺失、写错或已撤销；停止服务后用 `admin token issue` 重签，并确认 `MATTER_TOKEN` 真的进入 DSH/客户端进程环境。
- `admin` 命令报 `matter-server is running …` → 离线管理命令要求先停掉服务；停服务后再改成员或令牌。
- 启动报 `already running … (pid …)` → 同一数据库已有存活服务；先确认并停止旧进程。锁文件残留但 pid 已死时，下次启动会自动回收。
- Air 面板出现的仍是样例数据或空数据 → profile 没有加载带 `remote` 配置的四个控制器 host，或改完未重启 DSH；同时确认 `@matter/ui-matter` 与 `@matter/client-data` 仍在启用集合中。
- 返回 `http/invalid-request` → 请求体必须是 `{"args":{…}}` 且参数名与控制器方法形参一致；多余字段会被拒绝。
- 返回 `an account … is not a member of workspace …` → `--workspace` 与服务端启动参数不一致；重新核对 `workspaceId` 后重签令牌。

## 延伸

- 独立服务与远程模式契约见[独立数据服务](../subsystems/standalone-server.md)。
- 令牌与角色矩阵见[身份与权限](../subsystems/identity.md)。
- 部署服务与迁移决策见 [Agent Note](../../.agents/notes/implemented/architecture/2026-12-20-matter-standalone-data-service.md)。
