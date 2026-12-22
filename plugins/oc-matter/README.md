# @matter/oc-matter

Matter 工单的 OpenCode Desktop 插件：在会话侧栏里查看、筛选、看板拖动、编辑和新建工单，并关联文档、查看引用。界面只使用 OpenCode 原生 `ui.*` 节点与语义令牌；Matter 数据来自独立的 `@matter/matter-server`，桌面窗口不接触个人访问令牌。

## 它能做什么

- **工单列表**：按状态 / 优先级 / 负责人分组，搜索、筛选、多视图、排序与紧凑密度；视图与偏好保存在插件 Store。
- **看板**：按状态分列，用宿主拖放把工单移到别的状态；移到完成时检查关单门禁。
- **工单详情**：标题就地编辑，状态 / 优先级 / 类型 / 负责人 / 日期 / 项目 / 标签 / 领域 / 类别可按修订号编辑；Markdown 正文阅读与编辑（自动保存、冲突保留草稿）；关联文档按角色管理；引用与关联列表；GitHub 外链直接打开。
- **新建工单**：标题、Markdown 描述、类型、优先级、标签、截止日期与连续创建。
- **成员与令牌**：同一插件内提供成员面板，可查看与编辑组织名称 / 描述、查看成员名册、按角色切换成员、移除成员、生成与撤销邀请，以及创建/轮换/撤销个人令牌；邀请令牌与新令牌只在生成结果中显示一次，令牌区提示最小权限与轮换。写入受服务端权限约束（组织设置与成员管理需 owner/admin，个人令牌仅管理自己）。
- **连接诊断**：设置页显示服务地址、令牌环境变量名、事件流状态，并提供测试连接。
- **事件刷新**：服务端部分消费独立服务的 SSE；面板可见时轮询游标并在写操作后失效缓存。

## 安装与配置

1. 把插件目录加入 OpenCode 配置（全局或项目 `opencode.json(c)`）：

   ```jsonc
   {
     "plugins": [
       {
         "package": "./plugins/oc-matter",
         "options": {
           "url": "http://127.0.0.1:3211",
           "tokenEnv": "MATTER_TOKEN"
         }
       }
     ]
   }
   ```

   `url` 缺省读环境变量 `MATTER_URL`；`tokenEnv` 缺省为 `MATTER_TOKEN`。

2. 启动 OpenCode 前把签发给你的 Matter 个人访问令牌放进 `tokenEnv` 指向的环境变量。令牌只在 OpenCode 服务端进程读取，不写入配置、插件 Store 或日志；从图形界面启动时可参考 DSH 使用 `launchctl setenv` 一类方式注入环境变量。
3. 在会话的侧栏「＋ / 新标签」中选择「工单」，或使用命令面板 `/matter`（`/matter issue ISS-12` 直开详情，`/matter new` 新建）。
4. 连接设置或诊断见 Settings → Plugins → Matter / 命令打开的设置页。

后端使用现有的 `@matter/matter-server`（`POST /api/<namespace>/<method>`、`GET /api/v1/events`、`POST /mcp`）；插件不修改后端，也不在插件内保存令牌。

## 结构与接口

```text
plugins/oc-matter/
├── src/                 服务端部分：Plugin.define({ id: "matter" }) + RPC 契约 + HTTP/SSE 网关
│   ├── rpc.ts           matterIssues / matterProjects / matterDocuments / matterReferences / matterEvents / matterSystem
│   ├── index.ts         RPC 注册与 SSE 生命周期
│   ├── gateway.ts       转发与错误信封
│   ├── client.ts        与 @matter/matter-http-client 同协议的 fetch 客户端
│   ├── events.ts        SSE 解析、游标与有界缓冲
│   └── config.ts        options / 环境变量与诊断
├── gui-src/             桌面半 TypeScript 源码（views / controller / domain / source / init）
├── gui/                 桌面插件文件夹：plugin.toml、构建出的 init.js、icons、locales
├── scripts/build-gui.mjs  esbuild 打包 gui/init.js（@opencode/* 外置）
└── test/                服务端、界面逻辑与真实 matter-server 集成测试
```

- 服务端部分只依赖 `@opencode/plugin`，用内置 fetch 客户端保持与 `@matter/matter-http-client` 相同的信封、超时与 Bearer 协议；每个 RPC 方法返回 Matter 信封，领域错误码原样保留，连接类失败使用 `matter/not-configured`、`matter/unauthorized`、`matter/unreachable`、`matter/invalid-response`、`matter/rpc-unavailable`。
- RPC id 与后端命名空间对应（`matterIssues` 等），方法名与参数同名镜像后端端点；`matterEvents/poll({ since, limit? })` 返回 `{ events, next, reset }`，游标对调用方不透明；`reset` 表示需要全量重读。
- 桌面半只依赖 `MatterSource` 端口（`RpcMatterSource` 走宿主 `Server.RpcAsync`）；页面不直接访问网络或宿主 Server。`plugin.toml` 只声明 `server-rpc` 能力，Store 使用 `views`、`prefs`、`recent`、`eventsCursor`。
- 视觉与交互遵循 OpenCode 契约：只用 `ui.*` 节点、语义令牌、宿主 Dialog / Popover / Menu / Toast、文本控件与 `I18n.T` 词典；不注入 CSS，不使用 DSH 的令牌与几何常量。

## 开发与验证

```sh
npm install
npm run typecheck   # 服务端 tsconfig + OpenCode GUI 声明检查
npm test            # node --import tsx --test：单元、控制器、打包冒烟与真实 matter-server 集成
npm run build       # 重新生成 gui/init.js（改动 gui-src 后必须执行）
npm run check       # typecheck + test + build
```

- `gui/init.js` 是构建产物，随 `gui/` 一起提交；直接编辑它不会被 `gui-src` 覆盖前保留。
- 在运行中的 OpenCode Desktop 加载本地文件夹可用 `opencode-desktop --plugin-dir plugins/oc-matter/gui`；真实界面验收（浅色/深色、宽/窄面板、中英文、连接失败与令牌失效）仍以桌面端实际运行结果为准。
- 集成测试会启动临时 `matter-server`（`admin bootstrap`、随机端口与 `.test-data` 下的临时库），结束后关闭并清理。

## 已知限制

- 一期只覆盖工单、项目、文档与成员/令牌面板；交付物/评论/活动依赖后端补齐端点。
- 正文是 Markdown 源 + `ui.markdown` 预览，不含 BlockNote 富文本编辑器；表格、callout 等块只能只读预览。
- 列表是客户端过滤与虚拟滚动，后端尚无搜索与分页端点；负责人显示成员 id 与首字母头像。
- 事件是面板可见时的游标轮询（约 1.5 秒），不是推送；`matterEvents/poll` 的游标与 `reset` 语义由服务端部分维护。
- 依赖 OpenCode GUI 契约 `1.22`；后续面板/令牌接口变化需要跟随升级。
