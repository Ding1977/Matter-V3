# Agent Note: 模型网关管理面板（Matter 面板 + 同源代理）

Status: implemented

## Problem

统一模型网关只有 `/admin/*` JSON 接口，`/admin` 与未知路径返回 404 JSON，没有前端；DSH desktop/web 切到网关后停用了 `llm-controller-host`，设置页「账户与用量」为空。网关管理接口只接受回环请求且要求 `Origin` 为网关自身，而 DSH Web 与 Desktop 页面运行在别的源（`127.0.0.1:<dsh-port>` / `dsh-app://app`），浏览器直接 fetch 4320 会被 Origin 拒绝；管理员密钥也不能进入浏览器。老板拍板不做网关自带 HTML 单页，而在 Matter 面板里新增「模型网关」页，并明确用量改看该页，不恢复 `ui-llm` 设置页。

## Decision

- 新增 `packages/client/ui-gateway`（`@matter/ui-gateway`，product role `internal`），`cordis.patch.yml` 插入 `ui-gateway` 插件行，与 `@matter/ui-matter` 同样通过 profile symlink 加载。
- Host 半边在 `ctx.inject(["webServer"], ...)` 存在时注册 `kind: "prefix"`、`path: "/matter/gateway"`、`auth: "required"` 的同源代理；无 DSH webserver 的组合直接跳过注册且不报错。代理只接受白名单路径（overview/usage/balance/providers/models/keys/keys/<id>/catalog refresh），方法逐路径校验，查询参数只保留 `days`/`provider`，不暴露 `/v1/*`，不转发浏览器 `Origin`/`Cookie`/`Authorization`，服务端按 `adminKeyEnv`（默认 `MATTER_GATEWAY_ADMIN_KEY`）追加管理员 Bearer；网关不可达/超时映射 502/504，非 2xx 透传状态码并脱敏管理员密钥。代理配置只接受回环无凭据 `gatewayUrl`。
- Client 半边注册 `main` key `matter-gateway`、`sidebar.panellist` id `matter-gateway`（order 20，自画 SVG 图标）与 `matterGateway` zh/en 字典；面板四个标签覆盖供应商开关/凭据/目录刷新、模型目录搜索分组与 hidden/blocked/alias 修改、虚拟 Key 签发（明文只在只读弹窗 state 显示一次）与吊销、用量 totals/分桶/按天 SVG 小图与余额窗口。初始与每次变更后都并行重拉 `/overview`、`/usage`、`/balance`，保证 overview 为刷新后权威视图。
- 纯投影与格式化收敛在 `src/client/view-model.ts`（overview 归一化、模型分组/过滤、allow 解析、整数 micros 精确格式化、UTC 时间与额度值格式化、错误脱敏、按天柱状图比例）；组件不读存储、不写日志；签发得到的明文只存在于组件 state。
- 用量口径延续网关：费用按整数 micros 分币种展示，缺价计入 `unpriced` 不按 0 计；`ui-llm` 设置页的「账户与用量」不接同源代理，只在 README/cookbook 写明用量看「模型网关」页。

## Alternatives considered

- **网关自带 HTML 单页（`/admin` 返回静态页）**：老板明确不做；且页面需要直接处理网关 Origin 与管理员密钥，浏览器暴露面更大。
- **浏览器直接 fetch `127.0.0.1:4320/admin/*`**：会被网关的 Origin 校验拒绝（`admin_forbidden_origin`），也不应把管理员密钥放进浏览器或通过 CORS 放宽网关边界。
- **把 `ui-llm` 设置页改接到同源代理**：需要为 `llmModelsAdmin` 另做只读适配并重写账户/用量视图，成本高且与网关自身用量/余额口径分叉；先交付独立「模型网关」页，`ui-llm` 只标注入口迁移。
- **允许代理转发任意 `/admin/*` 或 `/v1/*`**：会把 `hidden`/`blocked`/`alias` 之外的路径或数据面暴露给同源面板；改为显式白名单，未知路径 404、错误方法 405。
- **把管理员密钥写入 profile/仓库或放 localStorage**：任何配置或浏览器存储都不应持有密钥；只从 Host 进程环境变量读取。

## Consequences

- DSH desktop/web 的侧栏出现「模型网关」，读取 9 家供应商、258 个模型、虚拟 Key、今日用量与余额，并在不重启的情况下完成供应商启停、模型 overlay、目录刷新、Key 签发/吊销；重启 DSH 后入口与数据仍在。
- DSH 设置页「账户与用量」保持空态，用户改看「模型网关」页；后续若恢复 `ui-llm` 账户页，需要另立方案做只读适配，不重新启用 `writeOfficialModels`。
- 新增代理路由依赖 DSH webserver 的 `auth: "required"` 与同源 Cookie；未配置 `MATTER_GATEWAY_ADMIN_KEY` 时仅依赖网关自身的回环+Origin 校验。
- 代理错误与面板错误均脱敏 `vk-*`/Bearer/Authorization 片段；面板不展示模型 `pinned`/`note` 字段，模型列表一次性渲染，无分页/虚拟滚动。
