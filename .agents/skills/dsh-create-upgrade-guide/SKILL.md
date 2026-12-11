---
name: dsh-create-upgrade-guide
description: 当变更破坏外部可感知表面（CLI、配置键、持久化数据、SDK/线上 API、已发布包入口）时使用；写或更新升级指南，告诉运行旧版本的人升级后要改什么。
---

# 编写升级指南

升级指南告诉运行 vT 版本的读者：要升到下一个版本，需要改什么。在引入破坏的同一个变更里写，一旦确认破坏就写，不要拖到发布准备。

## 范围

只为仓库外部的人升级后能观察到的破坏写指南：

- CLI 命令、参数、profile 名；
- 配置文件、patch、overlay、settings 的键或可接受值；
- 持久化用户数据：会话日志、SQLite 存储、用户数据目录；
- TypeScript / Python SDK 导出、JSON-RPC、HTTP、ACP 消息；
- 已发布包名与入口点。

预发布阶段的内部 API，消费者都在同一变更里更新时，不需要指南。会话格式变更仍走持久化类型变更记录；指南只写读者要做的动作，并链接该记录。

## 位置

`docs/upgrade-guide/v<version>/<item>/guide.md`

- `<version>` 是写指南时根 `package.json` 的 `version`，如 `v0.1.7-rc.2`；指南描述从该版本到下一个版本的升级。
- `<item>` 是变更表面的 kebab-case 名，如 `profile-flag-rename`。
- 每个 item 目录只放 `guide.md`；启用英文对照后加 `guide.zh.md` 与配对记录，不放索引与附件。

## 维护

根版本未变时，当前版本目录描述从 vT 到当前主干的增量。后续变更触及某指南覆盖的表面时，同一变更里更新该指南；破坏被回滚就删除指南。版本号提升后，旧版本目录冻结；新破坏进新版本目录。PR 未合入时发布落地，就把指南移到新版本目录。**一份指南不跨两个版本。**

## 格式

```markdown
# <变更标题>

## Change

旧行为、新行为、谁受影响。

## Migration

1. 改哪个文件 / 键 / 命令 / 符号。
2. 第二步。
3. 怎么确认迁移成功。

## 变更（中文对照，启用双语后）

## 迁移
```

- 开头一句话说清什么坏了。
- `Change` 写表面的旧/新行为与受影响者。
- `Migration` 按顺序列出精确文件、键、命令或符号，并给出确认方式。
- 正文不超过 500 词（含开头的 description）。
- 超过 500 词时把额外内容搬走：链接源码/符号而不复述代码；理由进 [Agent Note](../../notes/README.md)；重复机械步骤变成脚本或命令。
- 遵循 [dsh-prose-standard](../dsh-prose-standard/SKILL.md)。

## 验证

本仓升级指南门禁尚未建立，当前至少：

```sh
git diff --check
```

并人工核对：目录版本正确、`Change` / `Migration` 齐全、步骤可执行、字数未超、入链可解析。门禁建立后改跑 `verify-upgrade-guides`、配对检查与链接检查。
