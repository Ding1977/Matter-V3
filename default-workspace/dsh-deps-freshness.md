# DSH 依赖图 freshness（新鲜度）

> 目标：`dsh-deps-summary.json`、`dsh-deps-edges.json`、三个 `.mmd`、`dsh-deps-gallery.*` 与输入保持一致。

## 输入

| 输入 | 作用 |
|---|---|
| `~/dsh-src/pnpm-lock.yaml` | runtime / dev / optional / external 边 |
| `~/dsh-src/docs/module-graph.md` | peer 边 |
| `~/dsh-src/docs/config-catalog.md` | 包名 → 目录映射 |

官方 DSH 已经用 `verify-module-graph`、`verify-config-catalog`、`doc-sync` 保证前两个生成物与源码一致；本仓只消费它们。

## 输出

```
dsh-deps-summary.json
dsh-deps-edges.json
dsh-peer-groups.mmd
dsh-runtime-groups.mmd
dsh-dev-groups.mmd
dsh-deps-gallery.html
dsh-deps-gallery.md
dsh-deps-manifest.json   # 输入/输出 SHA-256
```

## 命令

```sh
cd <仓库根>

# 重新生成全部产物
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace

# 只检查新鲜度（不写盘；任一输入/输出变化即 exit 1）
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace --check
```

## 新鲜度判据

`refresh-dsh-deps.mjs --check`：

1. 重新计算 summary，与 `dsh-deps-summary.json` 比字节；
2. `export-dsh-edges.mjs --check` 比 `dsh-deps-edges.json`；
3. `render-group-mermaid.mjs --check` 比三个 `.mmd`；
4. `build-gallery.mjs --check` 比 gallery HTML/MD；
5. 重新计算 `dsh-deps-manifest.json` 的输入/输出 SHA-256，与已提交文件比。

任一项不同 ⇒ `stale: <file>` + exit 1。

## 接到门禁 / hook

本仓用 Corepack pnpm；该检查只调用 Node，不依赖 `node_modules`：

```sh
# pre-push 示例（.git/hooks/pre-push，需自行安装）
node default-workspace/refresh-dsh-deps.mjs ~/dsh-src default-workspace --check
```

CI 里加一个 job 即可；注意 `~/dsh-src` 是外部稀疏副本，CI 需要自己检出或改成 vendored 输入。

## 什么时候跑

- `pnpm-lock.yaml` 变化（改 `package.json` 依赖）；
- `docs/module-graph.md` 变化（peer 依赖变化）；
- `docs/config-catalog.md` 变化（包名/路径变化）；
- 发布前 / 架构评审前。

不需要每次提交都跑：这三份输入不变，图就不会变。

## 与官方 DSH 的关系

| 层 | 机制 |
|---|---|
| 官方生成物 | `gen-*` 写、`gen-* --check` 判；`doc-sync` / `hygiene` 聚合；字节比较 |
| 本仓依赖图 | `refresh-dsh-deps.mjs` 写、`--check` 判；输入 hash + 输出 hash |
| 共同原则 | 唯一写入者；不手改；源变则同 PR 更新；CI 只跑 `--check` |

## 已知边界

- `--check` 不做语义 diff，只做字节比较；任何格式调整都会判 stale。
- `dsh-deps-edges.json` 刻意不含 `generatedAt`，否则每次运行都会 stale。
- `dsh-deps-gallery.html` 依赖同目录的 `mermaid.min.js`；换版本时一并更新。
