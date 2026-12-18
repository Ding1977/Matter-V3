# Agent Notes

> 定位：记录**决策本身**——为什么、放弃了什么、要求的验证。代码与文档能表达的事实不写在这里。

## 布局与命名

路径编码两个维度：`{lifecycle}/{class}/yyyy-mm-dd-topic-title.md`。

| 目录 | 含义 |
|---|---|
| `implemented/` | 决策已落地；用现在时描述实际发布的样子 |
| `proposed/` | 已评审、尚未实现的提案 |
| `rejected/` | 考虑过并否决的提案；仅当理由能阻止一个诱人的错误时保留 |

## 何时写

只在「长期决策理由无法由代码、测试或现有文档解释」时写，并与实现同一变更提交。包契约归 README，操作步骤归 README 的开发验证一节。

## 文件格式

```markdown
# Agent Note: <title>

Status: <proposed|implemented|rejected>

## Problem

## Decision

## Alternatives considered

## Consequences
```
