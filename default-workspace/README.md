# DSH 依赖图与查询入口

> 这是一个 **lookup 工具**，不是阅读材料。不要整图读完，按包查 1-hop。

## 先查新鲜度

```sh
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace --check
```

- 退出 0：图与 `pnpm-lock.yaml` / `docs/module-graph.md` / `docs/config-catalog.md` 一致。
- 退出 1：stale。重生成：

```sh
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace
```

## 查一个包

```sh
# 1-hop 卡片：peer/runtime 上下游、bundle 根、dev 引用
node default-workspace/dsh-deps.mjs impact llm/llm

# 只要 bundle：这个包最终由哪些 bundle 组合
node default-workspace/dsh-deps.mjs bundles fs/tool-fs

# 按名字找路径
node default-workspace/dsh-deps.mjs search session-projection

# 机器可读
node default-workspace/dsh-deps.mjs impact core/tools --json
```

包路径是 `group/dir`，例如 `llm/llm`、`core/session`、`fs/tool-fs`。

## 三张图

| 图 | 回答 |
|---|---|
| peer | 谁依赖我的共享服务实例（契约） |
| runtime | 谁真正 import/加载我；我在哪个 bundle（实现） |
| dev | 谁在测试/类型里引用我（不要当架构） |

## 文件

| 文件 | 用途 |
|---|---|
| `dsh-deps.mjs` | 查询 CLI |
| `dsh-deps-edges.json` | 全部边（peer/runtime/dev/optional/external/outside） |
| `dsh-deps-summary.json` | 汇总与排名 |
| `dsh-peer-groups.mmd` / `dsh-runtime-groups.mmd` / `dsh-dev-groups.mmd` | 组级 Mermaid |
| `dsh-deps-gallery.html` / `.md` | 可视化画廊 |
| `dsh-deps-manifest.json` | 输入/输出 SHA-256 |
| `refresh-dsh-deps.mjs` | 唯一写入者 + `--check` |
| `dsh-deps-freshness.md` | freshness 细则 |
| `dsh-official-dependency-graphs-2026-12-10.md` | 完整报告 |

## 不要做的事

- 不要手改 `.mmd`、JSON、gallery。
- 不要把整份 `dsh-deps-edges.json` 或整张 `.mmd` 塞进上下文。
- 不要用 dev 图判断生产分层。
- 不要用全图代替 `docs/architecture.md` 的主循环与 `docs/capability-seams.md` 的单行契约。
