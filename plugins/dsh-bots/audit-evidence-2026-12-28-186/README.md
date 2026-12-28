# #186 收尾证据索引（2026-12-28）

| 文件 | 内容 |
|---|---|
| `outputs.txt` | 逐项判据 PASS/FAIL 摘要（与 [收尾报告](../audit-2026-12-28-186-closeout-report.md) 结论摘要表对应） |
| `deletion-greps.txt` | 删除清单逐项 grep 与文件清单核对输出（R1/R3/R4/R5/R6、旧测试文件、旧常量、13 张声明表） |
| `domain-legacy-dirs.txt` | 带旧表目录（`group_messages`/`group_requests`/`group_matter_links`/`counters`/`worktrees`/`activity_sidecar`）的 v5 域打开、写入、关闭后旧文档 SHA-256 不变、`migrate-v1` dry-run 与冻结导出输出 |
| `scripts/verify-domain-legacy-dirs.mjs` | 上项的复现脚本（`node audit-evidence-2026-12-28-186/scripts/verify-domain-legacy-dirs.mjs`，需先 `npm run build`） |
| `migrate-dryrun/` | `scripts/migrate-v1.mjs --source <v1 fixture> --report migrate-dryrun --json` 产物（`migration-report.{json,md}`、`activity-export.jsonl`、`groups-export.jsonl`、`automations-export.jsonl`、`outbox-export.jsonl`、`worktrees-export.json`、`stdout.json`） |
| `check.txt` | `cd plugins/dsh-bots && npm run check` 完整输出（build/typecheck/test：225 tests pass, 0 fail） |
| `docs-gate.txt` | 根 `pnpm run check:docs` 输出（`verify-doc-refs` 34 条基线既有；其余 10 个门禁 ok） |
| `i18n-gate.txt` | `PACKAGES_ROOT=plugins pnpm exec tsx scripts/verify-client-ui-i18n.ts` 输出（26 条全部基线既有，dsh-bots 0） |
| `ui-gates.txt` | `verify-css-selectors`（4 条基线既有 dsh-calendar，dsh-bots 0）、`verify-theme-attributes`、`verify-client-ui-i18n` 输出 |
| `git-diff-check.txt` | `git diff --check` 输出（空） |
