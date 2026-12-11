# Agent Notes

> 定位：记录**决策本身**——为什么、放弃了什么、要求的验证。代码与文档能表达的事实不写在这里。 一个事实一个家：已有 Agent Note 拥有该决策时，更新它，不新建重复条目。

## 布局与命名

路径编码两个维度：`{lifecycle}/{class}/yyyy-mm-dd-topic-title.md`。

### Lifecycle

| 目录 | 含义 |
|---|---|
| `proposed/` | 已评审、尚未实现（或只实现一部分）的提案 |
| `implemented/` | 决策已发布；用现在时描述实际发布的样子，并随代码移动/改名同步更新事实 |
| `rejected/` | 考虑过并否决的提案；仅当理由能阻止一个诱人的错误时保留 |
| `archived/` | 已冻结的历史记录；只读，不作为当前权威 |

### Class

| 目录 | 覆盖 |
|---|---|
| `feature/` | 新的用户或模型可见能力 |
| `bug-fix/` | 修复缺陷，或补上 postmortem 暴露的缺口 |
| `simplification/` | 删代码/行为/接口面，不新增能力 |
| `architecture/` | 已发布源码的结构决策：包关系、运行时词汇 |
| `process/` | 代码周边的工具、策略、流程 |
| `testing/` | 测试基础设施与策略 |

## 何时写

只在「长期决策理由无法由代码、测试或现有文档解释」时写，并与实现同一变更提交。

- 机械性、局部编辑豁免（含局部 UI 表现与交互）。
- 已实现笔记只跟踪事实（路径、名称、结构），不得改写成另一个决策；改决策时新建一篇并互相链接。
- 已完全被取代的笔记可在保留全部独特理由、备选、后果与验证后合并删除。

## 文件格式

```markdown
# Agent Note: <title>

Status: <proposed|implemented|rejected>

## Problem

## Decision

## Alternatives considered

## Consequences
```

`Status` 必须与所在 lifecycle 目录一致。归档笔记在 `Status` 下加 `Archived: YYYY-MM-DD`，此后永久冻结。

## 索引

不建集中索引：浏览目录或搜索即可；索引会与路径元数据重复。
