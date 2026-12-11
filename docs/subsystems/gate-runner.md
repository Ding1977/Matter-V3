# 门禁运行器

## 职责

按模式组合门禁、控制并发与依赖顺序，并把退出码 2 解释为显式跳过。

## 类型定义

- `Gate`：`id`、`label`、`command`、可选 `needs` / `after`。
- `Status`：`passed | failed | skipped`。
- 模式：`doc-quick`、`doc-sync`、`hygiene`、`packages`、`catalogs`、`tests`、`governance`。

## 语义

- 按 `needs` 等待前置门禁通过，`after` 只等待其结束。
- 失败只跳过依赖它的门禁；独立错误继续报告。
- 退出码 2 记为 `skipped`，不计失败，也不伪装为通过。
- 默认并发 8，可用 `DSH_GATE_CONCURRENCY` 覆盖。

## 已知限制

- 当前没有持久化运行报告，只在 stdout 输出结果。
- 门禁图写在代码里，没有独立 manifest。
