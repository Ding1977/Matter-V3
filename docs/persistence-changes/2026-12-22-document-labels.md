# 2026-12-22 文档用户标签列

1. 日期与来源：2026-12-22，`matter` 仓库 `docs-tag-ui` 分支。
2. 持久化根：Matter SQLite（`matter.sqlite`）`document` 表。
3. 变更：布局版本 26 → 27，追加 `labels_json TEXT` 可空列；旧行没有标签数据，读面统一按 `labels: []` 处理 SQL NULL。
4. 迁移与兼容：`ALTER TABLE document ADD COLUMN labels_json TEXT` 不重写旧数据；旧行读出空标签列表，读取路径与写入路径都兼容缺省 NULL；用户标签写入只推进 `rev`，不推进 `contentRev`。用户标签列 `labels_json` 只存用户标签，不含来源、层级与生命周期系统标签。
5. 验证：`packages/storage/storage-sqlite/tests/db.spec.ts` 断言布局版本为 27，`packages/kb/document/tests/document.spec.ts` 覆盖标签规范化与清空，`packages/api/document-controller/tests/service.spec.ts` 覆盖 `labels`/`docTier` 往返。
