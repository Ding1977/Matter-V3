# 防御模式（评审强制规则）

> 定位：本仓在评审中强制执行的规则，按产物拆分：一篇通用 bug 类页面 + 各领域页面。 不放：类型定义与语义（→ [`subsystems/`](../subsystems/README.md)）、决策理由（→ [Agent Notes](../../.agents/notes/README.md)）、写代码的设计规则（→ [`core-guidelines/`](../core-guidelines/README.md)）。

## 页面索引

| 页面 | 覆盖的 bug 类 |
|---|---|
| `general.md` | 跨领域的通用失效模式 |
| 待填 | 按领域拆分（如 client、session、llm、tools） |

## 每条规则的格式

- **症状**：出错时看到什么。
- **机制**：为什么会这样。
- **检查**：门禁名或评审问题；能机检就写门禁。
- **反例**：一段最小错误写法（可选）。

## 维护规则

- 只收「评审必须拦住」的规则；纯风格偏好进 `core-guidelines/`。
- 规则与门禁同名；门禁未建时标注「待建」，不假装已强制。
