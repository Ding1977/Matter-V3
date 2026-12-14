# Agent Note: 独立前端与桌面壳（P7）

Status: proposed

> **已被取代。** 前端形态改为借用 dsh 桌面端壳、全部以客户端插件接入，`apps/web` 不再产出独立站点。当前权威是[前端总体规划](2026-12-14-client-ui-master-plan.md)：布局、框架分层、规范、功能范围、技术栈与 F0–F6 阶段都在那里。本笔记只保留「不建自有壳」这条结论的形成理由。

## Problem

本仓 `apps/web` 当时是裸 Vite demo，不是 Matter 应用；DSH 的 client modules、boot graph、Remote client 与 UI 基础包都没有接。若把全部前端开发压到 P3–P6 全部结束后再启动，会带来漫长的无界面盲飞期，并放大前后端读面脱节与返工风险。

因此前端当时采用「壳子随 P3 同步起、UI 插件按阶段渐进上屏、P7 整合桌面壳与收口」策略，并保持独立构建、独立部署与服务端契约分离：客户端不做域规则、不读存储、不拼 SQL。后续实践放弃了自建壳那一半：独立构建保留，自有布局与路由取消。

## Decision

### D1 · 前端形态与渐进上屏节奏

`apps/web` 只做三件事：加载客户端插件树、挂载根组件、提供路由。它消费服务端渲染的 boot graph，按官方模块系统装配 `dsh.client` 插件；不自建模块系统，不把域实现打进 bundle。

渐进交付节奏（不写一次性废弃原型，每个阶段直接插装正式插件包）：

| 阶段 | 同步交付的前端范围 |
|---|---|
| **P3（首屏可交互）** | `apps/host` 最小本地宿主 + `apps/web` 插件壳 + `@matter/client-shared` + `@matter/client-data`（RPC 与查询缓存骨架）+ `@matter/ui-matter` V1（项目列表、工单列表/看板/详情、多成员指派、双源文档树预览与托管文档编辑、交付物区块、中文检索；接入已有主题与 `pele` 图表适配） |
| **P4（身份与权限）** | 插入 `@matter/ui-identity`（登录、邀请、Human + Agent 成员角色管理）与未登录路由门卫 |
| **P5（实时协作）** | `client-data` 接通事件流与断线续传；插入 `@matter/ui-notifications` 与详情页评论区、@ 提及、块级软锁提示、活动时间线 |
| **P6（Agent 与 GitHub）** | 插入 `@matter/ui-agent`（会话卡、Todo、仓库 14 层文档树视图、GitHub PR / CI / 加权审批分 / `AI Usage` 卡片） |
| **P7（整合与桌面壳收口）** | 整合已交付的 `@matter/ui-llm` 与外观主题、视觉与响应式统一收口、桌面壳团队 / 本地双模式切换、跨机双浏览器总验收 |

### D2 · 客户端数据层

新增 `@matter/client-data`，统一四件事：

| 能力 | 说明 |
|---|---|
| RPC | 包装 `ctx.remote.<域>.*`，统一错误映射、取消、重试 |
| 查询缓存 | 按 `(资源, 参数)` 缓存；事件到达按实体键失效 |
| 乐观更新 | 只允许可回滚的字段更新；失败回滚并提示 |
| 事件订阅 | 一条连接订阅工作区事件；断线按 `since` 续传 |

页面只消费 `client-data` 的查询与 mutation，不直接 `fetch`，不直接拼 RPC。

### D3 · 插件包

| 包 | 职责 |
|---|---|
| `ui-matter` | issue / project / document 列表、详情、文档树 |
| `ui-agent` | 会话卡、todo、Matter 时间线、DSH 任务树（若启用） |
| `ui-identity` | 登录、邀请、成员与角色 |
| `ui-notifications` | 收件箱、未读、@ 提及 |
| `ui-llm` | 模型设置、账目、用量（合并现有 settings / accounting） |

规则：`ui-*` 之间不互相 runtime-import；跨包行为走注入服务，UI 走 slot。

### D4 · 路由与认证

同源部署：服务端托管静态产物，`/api` 与页面同源；Cookie 由 `dsh-host-authentication-token` 与 Matter 账号层签发。登录失败跳登录页；未登录不渲染业务插件。

不做跨域 CDN 作为第一版；需要时把静态产物放 CDN，API 仍同源反代。

### D5 · 桌面壳

桌面壳只做窗口与本地服务进程管理：

- 团队模式：加载远程 URL，不持有数据。
- 本地模式：拉起同一个 `apps/host`，数据落本机 SQLite，单用户。
- 两种模式共用同一套服务端代码与 schema。

### D6 · 测试

| 测试 | 判据 |
|---|---|
| 双浏览器 | 两个上下文同时登录，A 改状态 → B 列表更新 |
| 契约 | 客户端 bundle 无 `node:` / SQL / `@matter/storage-*` |
| 认证 | 未登录跳登录；登出后 `/api` 401 |
| 文档树 | 展开 / 创建 / 重命名 / 移动可用 |
| 附件 | 上传 / 下载走 Matter 媒体 ACL |
| 构建 | `apps/web` 独立构建，产物可由 host 托管 |

### D7 · 门禁

| 门禁 | 判红 |
|---|---|
| 客户端越界 | bundle 出现 `node:`、SQL、`better-sqlite3`、服务端实现 |
| 域词表 | 客户端手写状态 / 优先级字面量 |
| 裸 fetch | 页面直接 `fetch` 或绕过 `client-data` |
| 路由 | 页面路由与服务端 boot graph 不匹配 |
| 认证 | 未登录可渲染业务插件，或登出后仍可调 RPC |
| 构建 | `apps/web` 依赖仓库源码而非构建产物 |

## Alternatives considered

| 备选 | 否决理由 |
|---|---|
| 保留裸 Vite demo 继续改 | 没有 Cordis client 插件树与 boot graph，后续 UI 会各自造装配。 |
| 自建 React SPA，不用 DSH client modules | 与 DSH 客户端生态脱节；slot / locale / theme 都要重写。 |
| 只做 Electron | 浏览器无法访问；团队协作需要 Web。 |
| SSR | 当前不需要 SEO；SSR 会增加服务端渲染与权限的耦合。 |
| 跨域 CDN 第一版 | CORS 与 Cookie 复杂度高；同源已满足。 |

## Consequences

正向：

- 前端与服务端独立构建、独立回滚；客户端只依赖生成的 RPC 契约。
- 客户端数据层统一缓存、乐观更新与事件续传，页面不各自造轮子。
- 插件包按功能拆分，UI 之间走 slot，不互相 import。
- 桌面壳与 Web 共用同一套客户端与服务端。

代价与风险：

- DSH client modules 与 boot graph 仍在 0.3 线上；升级时要重验。
- `ui-llm` 合并设置与账目会牵动现有 UI 包，需要视觉回归。
- 同源 Cookie 与 CSRF 要一起处理；跨域方案后置。
- 双浏览器测试需要稳定的登录与事件夹具。

验证要求：

- 两台机器浏览器直连服务端，刷新与换浏览器数据一致。
- 客户端 bundle 扫描零 `node:` / SQL / 服务端实现。
- 登录、登出、未登录三条路径都有测试。
- 文档树、会话卡、通知三个主要界面各有一个端到端用例。
