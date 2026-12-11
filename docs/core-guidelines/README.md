# 代码设计规则

> 定位：写代码的编号设计规则，按领域一文件。评审时直接引用编号。 不放：业务域规则（→ 包 README、[`subsystems/`](../subsystems/README.md)、[Agent Notes](../../.agents/notes/README.md)）；产物 bug 类检查（→ [`defensive-patterns/`](../defensive-patterns/README.md)）。

## 领域文件

| 文件 | 覆盖 |
|---|---|
| `general.md` | 跨领域通用规则 |
| `frontend.md` | 客户端 / UI |
| `backend.md` | 服务端 / 运行时 |
| `data-exchange.md` | 序列化、协议、持久化格式 |
| `prompt.md` | 提示词与模型可见内容 |

## 规则格式（G.1）

每条规则使用同一结构，编号 `G.<领域>.<序号>`：

```markdown
### G.general.1 <一句话规则>

- **Rule**：必须 / 禁止什么。
- **Why**：为什么这条规则存在；一段话，不写故事。
- **Apply**：怎么检查（门禁、评审、测试）。
- **Exceptions**：唯一允许的例外及理由。
```

## 现有规则

待填：按领域文件登记编号与标题，避免跨文件重复。
