# 在隔离 profile 里验证 Matter Remote

## 你会得到

一个只听本地端口的 `dsh` 进程，挂着 Matter 的存储 provider 与三个控制器；经 `/api` 调用 `matterProjects`、`matterIssues`、`matterDocuments` 都能拿到 `ok: true`，过期 `baseRev` 会返回 `project/conflict`。

## 前置条件

- 桌面端 `DeepSeek Harness.app` 自带 `dsh 0.3.0-rc.3`；记 `DSH_APP` 为应用内可执行文件，`DSH_BIN` 为 `Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js`。
- 四个包已构建：`@matter/storage-sqlite` 与三个控制器。
- 知道当前仓库绝对路径，用于 `link:` 安装。

## 步骤

1. 建隔离 home 与空 profile：

   ```sh
   H=$(mktemp -d)/matter-host
   mkdir -p "$H/profiles/web"
   printf '[]\n' > "$H/profiles/web/cordis.yml"
   ```

2. 写 `profiles/web/package.json`，只声明官方 bundle：

   ```json
   {
     "name": "dsh-profile-web",
     "private": true,
     "dependencies": {},
     "dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app"] } }
   }
   ```

3. 写 `profiles/web/cordis.patch.yml`，用 insert 追加四个 Host 条目；`name` 指向包或 `/host` 子路径，存储条目给出数据库绝对路径与 `workspaceId`：

   ```yaml
   - insert:
       - id: matter-storage-sqlite
         name: '@matter/storage-sqlite/host'
         config:
           file: /absolute/path/to/matter.sqlite
           workspaceId: default
       - id: matter-project-controller
         name: '@matter/project-controller/host'
       - id: matter-issue-controller
         name: '@matter/issue-controller/host'
       - id: matter-document-controller
         name: '@matter/document-controller/host'
   ```

   `@matter/ui-matter` 是标准 bundle：包内 `cordis.patch.yml` 自带 `matter-ui-matter` 行，`dsh.client` 让浏览器加载 `lib/client.js` 并注册三个中央面板与右栏启动器；不要把 `matter-ui-matter` 再写进手写 patch。

4. 把四个 Host 包与 Matter 客户端 bundle 装进 profile；`dsh plugin add` 会读取 ui-matter 的 `dsh.bundle.patch`，并把 bundle 加入 profile 选择：

   ```sh
   dsh plugin --profile web add link:<repo>/packages/storage/storage-sqlite
   dsh plugin --profile web add link:<repo>/packages/api/project-controller
   dsh plugin --profile web add link:<repo>/packages/api/issue-controller
   dsh plugin --profile web add link:<repo>/packages/api/document-controller
   dsh plugin --profile web add link:<repo>/packages/client/ui-matter
   ```

5. 启动进程，从输出取一次性 token，换成 Cookie：

   ```sh
   DSH_HOME="$H" ELECTRON_RUN_AS_NODE=1 "$DSH_APP" "$DSH_BIN" --profile web --no-open --port 3823
   curl -D cookies.txt "http://127.0.0.1:3823/?token=<token>"
   ```

6. 调用 Remote。请求体是 `{type:'client-request', rpcId, method, payload:{args}}`；**`args` 的字段名就是方法参数名**，带参数的方法用 `{"request": …}`，无参方法用 `{}`：

   ```sh
   call() { curl -s -X POST "http://127.0.0.1:3823/api/$1" -H "Cookie: $COOKIE" \
     -H 'Content-Type: application/json' \
     -d "{\"type\":\"client-request\",\"rpcId\":\"r\",\"method\":\"$1\",\"payload\":{\"args\":$2}}"; }
   call matterProjects/create '{"request":{"requestId":"r1","title":"验证","key":"HOST"}}'
   call matterIssues/list '{}'
   call matterDocuments/tree '{}'
   ```

## 验证

1. 无 Cookie 访问 `/api` 返回 `401`；token 换 Cookie 返回 `303` 并下发 `dsh-auth-…`。
2. 三个调用都返回 `{"result":{"ok":true,…}}`；`matterProjects/create` 给出 `PRJ-1`，`matterDocuments/tree` 返回数组。
3. 用过期 `baseRev` 调 `matterProjects/update`，返回 `{"ok":false,"error":{"code":"project/conflict"}}`，`details.rev` 是当前值。
4. 重启进程后 `DSH_HOME/data/matter.sqlite` 仍在，之前的项目可再读到。

## 失败与恢复

- `gateway/arguments-invalid` 且消息含 `unexpected "x"` → `args` 字段名与方法参数名不一致；改成 `request` 或去掉多余包裹。
- 进程日志出现 `protects required token` 或 `/api` 始终 `401` → Cookie 没带或已过期，重新用启动 token 换一次。
- 插件未激活 → 检查 `cordis.patch.yml` 的 `name` 是否带 `/host`，profile 的 `dsh.profile.bundles` 是否包含 `@matter/ui-matter`，以及五个包是否真的 `link:` 进 profile。
- 插件列表报 `cannot get property "x" without inject` → `apply` 用到的客户端服务必须写进 `inject`（例如 `locale`、`layout`）。
- 系统导航栏没有工单/项目/文档入口 → 检查 bundle 是否启用、客户端是否加载 `lib/client.js`；不要把手写 `matter-ui-matter` insert 与 bundle 同时保留。右栏引导页的 Matter 卡片只作启动器，点击后切到中央工单面板。

## 延伸

- Cordis `Context` 级装配与 Remote 边界由 `pnpm run smoke:matter-host` 覆盖，可在无桌面端的机器上跑。
