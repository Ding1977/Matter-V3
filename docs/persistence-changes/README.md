# 持久化历史

> 定位：类型变更确认、版本对比与完整历史格式 schema。只记录**已观察到的历史**，不断言当前兼容性。 不放：仅行为变更；当前运行时契约（→ 包 README / [`subsystems/`](../subsystems/README.md)）。

## 目录

| 目录 | 内容 |
|---|---|
| `releases/` | 每个发布标签的历史类型重建与对比 |
| [`historical-formats/`](historical-formats/README.md) | 完整历史格式 schema 检查点 |

## 记录格式

每条记录写清：

1. 日期与来源版本/标签。
2. 涉及的持久化根。
3. 前置类型与变更后类型。
4. 迁移与兼容结论（只写观察到的事实）。
5. 验证方式（fixture、读取测试、生成器）。

## 变更记录

- [`2026-12-22-document-labels.md`](2026-12-22-document-labels.md)：`document.labels_json`（布局版本 15）。

## 命名

- 变更确认：`YYYY-MM-DD-<topic>.md`
- 发布对比：`releases/<tag>.md`
- 格式检查点：`historical-formats/<version>.md`
