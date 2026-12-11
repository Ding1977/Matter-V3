---
name: dsh-package-graph
description: Use when changing DSH package dependencies, adding or moving a package, choosing which bundle must include a package, assessing the blast radius of a package API change, or reviewing package ownership. Queries the generated 1-hop dependency cards; do not read the whole graph.
---

# DSH Package Graph

This skill answers "who depends on this package, who does it depend on, and which bundle composes it" from generated edges. It is a lookup tool, not a reading artifact: query one package at a time.

## When to use

- 改 `package.json` 的 `dependencies` / `peerDependencies` / `devDependencies`
- 新增、拆分、移动 `packages/<group>/<pkg>`
- 判断某个包是否要挂进 `bundle/base` / `bundle/web-app` / `bundle/sdk-*`
- 改 `ctx.<key>`、Session event、tool 接口，评估影响面
- Review 包依赖方向或 bundle 组合

## First: check freshness

```sh
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace --check
```

- `0`：图与输入一致，可以查询。
- `1`：stale。先问是否允许重生成；需要时运行：

```sh
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace
```

Stale 时不要引用旧图下结论。

## Query one package

Package paths are `group/dir`, for example `llm/llm`, `core/session`, `fs/tool-fs`.

```sh
# 1-hop card: peer/runtime dependents and dependencies, bundle roots, dev sample
node default-workspace/dsh-deps.mjs impact llm/llm

# bundle roots only
node default-workspace/dsh-deps.mjs bundles fs/tool-fs

# find a path
node default-workspace/dsh-deps.mjs search session-projection

# machine-readable
node default-workspace/dsh-deps.mjs impact core/tools --json
```

## Read the result

| Section | Meaning | Use |
|---|---|---|
| `peer dependents` | packages that require this package's shared instance | API/contract blast radius |
| `peer dependencies` | shared services this package requires | what must be mounted beside it |
| `runtime dependents` | packages that import/load it | implementation blast radius |
| `runtime dependencies` | packages it imports directly | utilities/implementations it needs |
| `bundle roots` | reverse runtime paths to `bundle/*` | which composition roots must include it |
| `dev dependents` | tests, fixtures, type-only consumers | test impact; never architecture |

Rules:

- **peer = 契约，runtime = 实现，dev = 测试。**
- 不要用 dev 图判断生产分层。
- 不要把整份 `dsh-deps-edges.json` 或整张 `.mmd` 读进上下文；只取目标包的 1-hop。
- 架构主循环仍读 `docs/architecture.md`；单个 `ctx.<key>` 的 owner/impl/consumer 读 [`docs/subsystems/`](../../../docs/subsystems/README.md) 的那一行。

## Before changing dependencies

1. 查目标包的 `impact` 卡片。
2. 若是移动/拆分包，检查 `peer dependents` 与 `bundle roots` 是否要一起改。
3. 若是改接口，检查 `runtime dependents` 与 `dev dependents` 的测试面。
4. 改完 `package.json` 后重跑：

```sh
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace --check
```

5. 同一变更提交输入变化与重新生成的产物；不要手改产物。

## Files

- `default-workspace/README.md` — 查询入口
- `default-workspace/dsh-deps-freshness.md` — freshness 细则
- `default-workspace/dsh-official-dependency-graphs-2026-12-10.md` — 完整报告（低频阅读）
- `default-workspace/dsh-deps-gallery.html` — 可视化画廊（低频）
