# 事故复盘（Post-mortem）

> 定位：**唯一允许战争故事叙事的层**。这里写 bug 如何到达不该到达的地方，重点不是一行修复，而是**为什么流程放它过去**。

## 与 Agent Note 的区别

[Agent Note](../../.agents/notes/README.md) 记录有意的设计决策、被否备选与未来工作；postmortem 是**向后看的事故记录**：坏了什么、机制、为什么每道安全网都漏了、加了什么护栏让同类 bug 下次大声失败。

## 触发条件

三条**同时**满足才写：

- **subtle**：机制不显然，细心的工程师也要重新推导。
- **systemic**：逃逸原因是测试/工具/约定的缺口，不是一次性笔误。
- **costly to rediscover**：真的花了调试时间，而且会再花一次。

同时链接这次事故催生的护栏（测试、`AGENTS.md` 规则、ADR）。

## 结构

开头必须是 **Executive summary**：一段话，30 秒可读完——坏了什么、根因、为何逃逸、长期教训。之后才是：

1. **Summary**
2. **Timeline**（只记录证据）
3. **Root cause**
4. **Guardrails**

## 索引

| # | 标题 | 日期 |
|---|---|---|
| 待填 | 待填 | 待填 |

## 命名

`docs/postmortem/NNNN-<kebab-topic>.md`，编号四位递增。
