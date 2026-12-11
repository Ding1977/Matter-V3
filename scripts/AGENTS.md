# AGENTS.md — 仓库脚本

门禁脚本用 `pnpm` / `node` 直接调用，不经过 shell。仓库相对路径统一用 `/`，平台差异留在需要它的门禁里。

## 门禁规则

- **空语料必须失败。** 发现范围为空或被意外收窄时 `exit 1`，不得恒绿。
- **每个门禁有自测。** 实现旁放 `*.spec.ts`，至少覆盖一个通过样例与一个失败样例；没有负向对照不算门禁。
- **语法感知。** Markdown 用 mdast，不靠正则猜结构；源码检查用 TypeScript AST。
- **只读。** 门禁不自动改写文件；修复由人或生成器完成。
- **幂等。** 同一输入重复运行结果一致，不依赖时间、网络或工作区外状态。
- **快速失败可诊断。** 报告文件、行号、规则与期望；不要只打印“失败”。

## 目录

```
scripts/
  run-gates.ts              # 模式 -> 门禁图
  doc-budgets.manifest.json # 字数上限
  lib/                      # 共用解析、文件发现、CLI 辅助
  verify-*.ts               # 门禁实现
  verify-*.spec.ts          # 门禁自测
```

## 校验

```sh
pnpm run check:docs    # 11 个免构建文档门禁
pnpm run doc-sync      # check:docs + mermaid / doc-typecheck / 配对 / 链接 / 引用 / type-equiv
pnpm run hygiene       # 类型检查 + 9 个代码卫生门禁
pnpm run packages      # 包门禁；packages/ 不存在时显式跳过
pnpm run packages:fixtures  # fixture 包与 vendor 树
pnpm run catalogs      # 生成目录门禁（19 个）
pnpm run catalogs:fixtures
pnpm run gate:tests    # fixture 覆盖率 / 期望输出 / 快照 / Node / 基准 / 构建产物 / Web 快照
pnpm run governance    # 升级指南 / 持久化 / 翻译提示词 / 许可证 / 治理策略
pnpm run governance:fixtures
pnpm run test:gates    # 门禁自测
pnpm run check-all     # 全部聚合 + build / build:web / contracts / compat / native / docs site / Windows 站点 / provider / lint / unit / test
```

未全局安装 pnpm 时用 `corepack pnpm run <script>`。
