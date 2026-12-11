# DSH 官方包完整依赖图：peer / runtime / dev 三张图

> 日期：2026-12-10 ｜ 对象：`deepseek-ai/deepseek-harness`（本地稀疏副本 `~/dsh-src`）
> 数据源：`docs/module-graph.md`（peer）、根 `pnpm-lock.yaml` 的 `importers`（runtime / dev / optional）
> 覆盖：435 个 `packages/<group>/<pkg>`、56 个组、623 条外部 npm 引用、883 条指向 `apps/` / `vendor/` / `native/` 的 workspace link
> 配套数据：`dsh-deps-summary.json`（汇总）、`dsh-deps-edges.json`（全部边）
> 前一份报告：`dsh-official-package-dependency-map-2026-12-10.md`（peer-only 视角）

---

## 0. 结论先行

| # | 结论 |
|---|---|
| 1 | **peer 与 runtime 几乎是两张互不重叠的图**：1236 条 peer 边里，只有 **1 条**同时是 runtime 边（`experimental/tool-worktree → experimental/worktree`）。 |
| 2 | **peer 图是“契约/共享服务”图**：1236 条边，DAG，0 环；核心汇点是 `core/session`、`llm/llm`、`core/agent`、`core/tools`。 |
| 3 | **runtime 图是“实现/组合”图**：814 条边，DAG，0 环；轴线是 `util` 基础包，组合根是 `bundle/web-app`（160）与 `bundle/base`（102）。 |
| 4 | **dev 图是“测试/工具链”图**：4577 条边，含 4 个强连通分量；它反映测试互引，不是生产架构，不能拿来判分层。 |
| 5 | **组合根只有 6 个 bundle**：`web-app`、`base`、`sdk-minimal`、`sdk-app`、`headless`、`acp-app`；前两个承担 262/814 条 runtime 边。 |

---

## 1. 方法

### 1.1 三张图分别从哪里来

| 图 | 来源 | 语义 | 边数 |
|---|---|---|---:|
| **peer** | 生成的 `docs/module-graph.md` | 消费端要求提供同一个共享实例 | 1236 |
| **runtime** | `pnpm-lock.yaml` 的 `importers.*.dependencies` + `optionalDependencies` | 运行时要 import/加载的实现依赖 | 814 |
| **dev** | `pnpm-lock.yaml` 的 `importers.*.devDependencies` | 测试、类型、fixture、构建期依赖 | 4577 |
| **optional** | `pnpm-lock.yaml` 的 `optionalDependencies` | 可选实现 | 4 |
| **external** | lockfile 里非 workspace 的依赖 | 外部 npm 包引用 | 623 |
| **outside** | lockfile 里指向 `packages/*/*` 之外的 `link:` | `apps/` / `vendor/` / `native/` 引用 | 883 |

### 1.2 名称归一

`module-graph.md` 的节点标签是**包短名**，不是目录名（例如 `host-webserver` 的目录是 `packages/host/webserver`，`experimental-liveshare` 的目录是 `packages/experimental/liveshare`）。

本次用生成的 `docs/config-catalog.md` 建立 `包名 → 源路径` 映射，435 个包全部命中，再把 peer 边映射到目录路径。

### 1.3 复现

```sh
# 生成三张图的汇总与全部边
node default-workspace/analyze-dsh-deps.mjs ~/dsh-src \
  > default-workspace/dsh-deps-summary.json

node default-workspace/export-dsh-edges.mjs ~/dsh-src \
  default-workspace/dsh-deps-edges.json
```

---

## 2. 总览

| 指标 | peer | runtime | dev |
|---|---:|---:|---:|
| 边数 | 1236 | 814 | 4577 |
| 强连通分量（>1） | 0 | 0 | 4 |
| 与 peer 重叠 | — | 1 | — |
| 主要方向 | 叶子 → core | bundle → 实现 | 测试 → 被测包 |

**最重要的结构事实：peer 与 runtime 不重叠。**

- `peer` 边是“我需要你提供一个共享服务实例”；
- `runtime` 边是“我直接 import 你的实现/工具”；
- 同一个包很少既 peer 又 runtime 依赖同一个目标；435 个包里只有一对例外。

⇒ **不能只看 `module-graph.md` 就以为看到了全部依赖；也不能只看 lockfile 就以为看到了架构契约。**

---

## 3. Runtime 图

### 3.1 Runtime in-degree：真正被 import 最多的包

| 包 | runtime in | 角色 |
|---|---:|---|
| `util/brand` | 101 | branded id 类型 |
| `util/values` | 74 | 值/JSON 工具 |
| `typert/protocol` | 30 | Remote 协议类型 |
| `util/timeout` | 22 | 超时 |
| `llm/llm` | 12 | LLM 词汇/类型 |
| `session/session-format` | 10 | Session 格式 |
| `util/crypto` | 8 | 哈希/加密 |
| `util/deque` | 8 | 双端队列 |
| `util/atomic-write` | 7 | 原子写 |
| `util/lazy-require` | 7 | 惰性 require |
| `boot/app-boot` | 6 | 启动/配置 |
| `util/official-bundles` | 6 | 官方 bundle 元数据 |
| `util/package-manifest` | 6 | `package.json.dsh` 类型 |
| `boot/cmdline` | 5 | 命令行 |
| `core/tool-registry-native` | 5 | 原生工具注册 |
| `storage/storage-domain` | 5 | 域数据设施 |
| `subprocess/subprocess` | 5 | 进程 seam |
| `util/home-paths` | 5 | Home 路径 |
| `util/native-command` | 5 | 原生命令 |

> 与 peer 图对比：peer 的 top 是 `core/session`、`llm/llm`、`core/agent`；runtime 的 top 变成 `util/brand`、`util/values`、`typert/protocol`。
>
> 这正是“契约图”与“实现图”的差别。

### 3.2 Runtime out-degree：组合根

| 包 | runtime out | 说明 |
|---|---:|---|
| `bundle/web-app` | 160 | Web 应用组合根：客户端 + Web/Host + API |
| `bundle/base` | 102 | 后端基础组合根：模型、工具、持久化、沙箱、审批、设置 |
| `bundle/sdk-minimal` | 36 | 最小 SDK 组合根 |
| `experimental/cua-mcp` | 28 | CUA MCP 组合 |
| `ssh/ssh-helper-runtime` | 27 | SSH helper 运行时 |
| `bundle/sdk-app` | 24 | SDK 应用组合根 |
| `boot/plugin-market` | 8 | 插件市场 |
| `experimental/forge-bundle` | 7 | Forge 实验 bundle |
| `experimental/liveshare` | 7 | Liveshare |
| `session/session-format-catalog` | 7 | Session 格式目录 |
| `boot/plugin-manager` | 6 | 插件管理 |
| `experimental/client-ui-environment` | 6 | 环境 UI |
| `experimental/im-bundle` | 6 | IM bundle |
| `experimental/webworker-packer` | 6 | WebWorker 打包 |
| `session/session-persistence-sqlite` | 6 | SQLite 持久化 |

### 3.3 六个 bundle 组合根

| bundle | runtime deps | 组合内容 |
|---|---:|---|
| `bundle/web-app` | 160 | 客户端 79 + session 21 + core 16 + llm 14 + shell 11 + 其他 |
| `bundle/base` | 102 | 模型、工具、持久化、沙箱、审批、设置、MCP、skills |
| `bundle/sdk-minimal` | 36 | 独立 SDK 树，不应用 `dsh-base` |
| `bundle/sdk-app` | 24 | SDK JSON-RPC 服务 |
| `bundle/headless` | 4 | 无服务器一次性运行器 |
| `bundle/acp-app` | 2 | ACP 自动化服务 |

> 这解释了为什么 `bundle/*` 在 peer 图里几乎孤立：**组合根用 runtime dependencies 拉包，不用 peer 契约。**

### 3.4 Runtime 组间流向

| 流向 | 边数 |
|---|---:|
| `bundle → client` | 79 |
| `experimental → util` | 70 |
| `experimental → experimental` | 50 |
| `bundle → session` | 21 |
| `session → session` | 19 |
| `boot → util` | 18 |
| `api → util` | 17 |
| `bundle → core` | 16 |
| `session → util` | 16 |
| `bundle → llm` | 14 |
| `core → util` | 12 |
| `experimental → typert` | 12 |
| `bundle → shell` | 11 |
| `connector → util` | 11 |
| `llm → util` | 11 |
| `bundle → boot` | 10 |
| `bundle → context` | 10 |
| `bundle → extensions` | 10 |
| `client → typert` | 9 |
| `subagent → util` | 9 |

---

## 4. Peer 图（对照）

### 4.1 Peer in-degree top

| 包 | peer in |
|---|---:|
| `core/session` | 120 |
| `llm/llm` | 110 |
| `core/agent` | 91 |
| `core/tools` | 73 |
| `util/error` | 47 |
| `core/system-prompt` | 42 |
| `session/session-projection` | 36 |
| `subprocess/subprocess` | 35 |
| `session/working-directory` | 32 |
| `typert/protocol` | 30 |
| `fs/fs` | 28 |
| `core/scope` | 27 |
| `subagent/subagent` | 26 |
| `sandbox/sandbox` | 25 |
| `util/timeout` | 24 |
| `sandbox/sandbox-policy` | 21 |
| `credentials/credentials` | 19 |
| `session/session-persistence` | 18 |
| `attachment/attachment` | 17 |
| `core/session-store` | 17 |

### 4.2 Peer 组间流向

| 流向 | 边数 |
|---|---:|
| `experimental → core` | 90 |
| `session → core` | 32 |
| `core → core` | 28 |
| `experimental → experimental` | 27 |
| `experimental → session` | 23 |
| `subagent → core` | 21 |
| `experimental → llm` | 20 |
| `experimental → util` | 18 |
| `context → core` | 16 |
| `interaction → core` | 16 |
| `session → session` | 13 |
| `llm → llm` | 11 |
| `shell → core` | 11 |
| `shell → shell` | 11 |
| `experimental → subprocess` | 10 |
| `llm → util` | 10 |
| `session → llm` | 10 |

---

## 5. Dev 图

### 5.1 规模

- 4577 条边；
- 4 个强连通分量；
- 主要因为测试、fixture、类型检查互相引用。

### 5.2 强连通分量

| 大小 | 成员（示例） | 含义 |
|---:|---|---|
| 130 | `api/gateway`、`api/job-controller`、`api/remote-access`、`api/remotes`、`api/session-controller`、`api/settings-controller`、`api/terminal-controller`、`api/workspace-controller` … | API controller 测试簇 |
| 4 | `ssh/fs-ssh`、`ssh/sandbox-ssh`、`ssh/ssh`、`ssh/subprocess-ssh` | SSH 测试簇 |
| 3 | `client/connection`、`host/authentication-token`、`host/frontend-static` | 认证/静态前端测试簇 |
| 3 | `experimental/forge-github`、`experimental/forge-gitlab`、`experimental/forge-session` | Forge 测试簇 |

**结论：dev 图不要用来判生产分层。** 它是“谁在测试里引用了谁”，环是正常的。

---

## 6. 组级汇总（packages / peerIn / runtimeIn / devIn）

| 组 | 包数 | peerIn | runtimeIn | devIn |
|---|---:|---:|---:|---:|
| `experimental` | 87 | 27 | 50 | 60 |
| `client` | 81 | 21 | 85 | 899 |
| `util` | 26 | 124 | 270 | 375 |
| `session` | 24 | 103 | 53 | 427 |
| `core` | 12 | 384 | 32 | 886 |
| `host` | 11 | 10 | 11 | 34 |
| `shell` | 10 | 17 | 12 | 41 |
| `api` | 9 | 8 | 9 | 191 |
| `connector` | 9 | 6 | 2 | 6 |
| `fs` | 9 | 32 | 21 | 112 |
| `llm` | 9 | 123 | 24 | 231 |
| `subagent` | 9 | 26 | 9 | 53 |
| `test-support` | 8 | 1 | 2 | 335 |
| `boot` | 7 | 12 | 19 | 67 |
| `context` | 7 | 2 | 10 | 9 |
| `bundle` | 6 | 0 | 1 | 4 |
| `extensions` | 6 | 1 | 10 | 7 |
| `interaction` | 6 | 36 | 12 | 65 |
| `compaction` | 5 | 9 | 10 | 23 |
| `skill` | 5 | 12 | 11 | 21 |
| `ssh` | 5 | 3 | 1 | 9 |
| `web` | 5 | 5 | 6 | 10 |
| `goal` | 4 | 4 | 6 | 12 |
| `mcp` | 4 | 6 | 8 | 21 |
| `sandbox` | 4 | 47 | 12 | 112 |

> 读法：
> - `core` 的 `peerIn` 384，`runtimeIn` 32 ⇒ 它是契约中心，不是 import 中心。
> - `util` 的 `runtimeIn` 270，`peerIn` 124 ⇒ 它是实现基础。
> - `client` 的 `devIn` 899 ⇒ 大量测试/类型引用，不代表生产耦合。
> - `bundle` 的 `peerIn` 0 ⇒ 组合根不在 peer 图里。

---

## 7. 配套数据文件

| 文件 | 内容 |
|---|---|
| `default-workspace/dsh-deps-summary.json` | 三张图的计数、top in/out、组级汇总、bundle 组合、SCC |
| `default-workspace/dsh-deps-edges.json` | 全部 peer / runtime / dev / optional / external 边，短路径形式 |
| `default-workspace/analyze-dsh-deps.mjs` | 汇总脚本（lockfile + module-graph + config-catalog） |
| `default-workspace/export-dsh-edges.mjs` | 全边导出脚本 |
| `default-workspace/dsh-peer-groups.mmd` | peer 图的组级 Mermaid（含边计数） |
| `default-workspace/dsh-runtime-groups.mmd` | runtime 图的组级 Mermaid（含边计数） |
| `default-workspace/dsh-dev-groups.mmd` | dev 图的组级 Mermaid（只保留 >=5 的组间边） |
| `default-workspace/render-group-mermaid.mjs` | 组级 Mermaid 生成脚本 |

### 查询示例

```sh
# 渲染组级图（需要 @mermaid-js/mermaid-cli）
npx @mermaid-js/mermaid-cli -i default-workspace/dsh-runtime-groups.mmd -o runtime-groups.svg

# 谁 runtime 依赖 llm/llm
jq -r '.runtime[] | select(.to == "llm/llm") | .from' \
  default-workspace/dsh-deps-edges.json | sort -u

# bundle/base 的 runtime 组合
jq -r '.runtime[] | select(.from == "bundle/base") | .to' \
  default-workspace/dsh-deps-edges.json | sort

# 某个包的 peer 上游
jq -r '.peer[] | select(.to == "core/session") | .from' \
  default-workspace/dsh-deps-edges.json | sort -u

# dev 图里的环（示例）
jq -r '.dev[] | select(.from == "api/gateway") | .to' \
  default-workspace/dsh-deps-edges.json
```

---

## 8. 怎么用这三张图

| 你的问题 | 看哪张图 |
|---|---|
| 这个包改接口会惊动谁？ | **peer 图**（共享服务契约） |
| 这个包被谁真正 import？ | **runtime 图** |
| 哪个 bundle 负责把包装起来？ | **runtime 图** 的 `bundle/*` out-degree |
| 为什么测试里一改就红一片？ | **dev 图**（但不要当架构） |
| 架构分层是否干净？ | **peer 图** 是否 DAG + 跨组方向是否单向 |
| 新增包应该挂哪里？ | peer 图找 service owner；runtime 图找组合根 |

**最有用的一条**：

> **peer 图看“契约”，runtime 图看“实现”，dev 图看“测试”。**
> 三张图都 DAG（dev 除外），但 peer 与 runtime 几乎不重叠——这不是数据错误，而是 dsh 的依赖模型：共享服务走 peer，具体实现走 runtime。

---

## 9. 已知边界

- `pnpm-lock.yaml` 的 importers 覆盖 435 个 `packages/*/*`；`apps/*`、`vendor/*` 不在本文统计内。
- `peerDependencies` 不从 lockfile 读取，使用生成的 `docs/module-graph.md`；两者版本一致性由 `verify-module-graph` 门禁保证。
- `optionalDependencies` 只有 4 条内部边，本文未展开。
- 外部 npm 引用 623 条、指向 `apps/` / `vendor/` / `native/` 的 workspace link 883 条；本文只对 package 之间的边做图，外部依赖请用 `docs/dependency-catalog.json`。
- 本地 `~/dsh-src` 是稀疏检出；本文数据全部来自根 `pnpm-lock.yaml`、`docs/module-graph.md`、`docs/config-catalog.md`，不需要 `packages/` 物化。
