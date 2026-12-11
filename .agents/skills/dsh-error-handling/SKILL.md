---
name: dsh-error-handling
description: 设计或评审失败处理时使用：错误类型与错误码、工具失败、捕获与恢复、重试、后台任务、用户可见错误报告、空 catch。强调按 name/code 路由，不解析 message。
---

# 错误处理

先定义失败、失败的所有者，以及失败之后什么仍然安全。

## 类型化、结构化的失败

预期失败需要声明类型、稳定判别字段与处理所需细节。复用所在包/域的既有约定，保留 `cause`，把机器身份与展示文本分开。**禁止靠解析 `message` 路由处理。**

意外缺陷（如 `assertNever` 分支）可以是普通 `Error`；隔离与兜底不得把缺陷变成成功。

携带机器码的错误类应继承项目统一错误基类（若尚未建立，先按 `name` / `code` / `cause` / `message` 的形状定义），不要裸 `Error`。优先「一个域一个错误类 + 封闭 code 联合」，而不是每个失败一个类；只有调用方按类型 catch，或该类携带自有结构化字段时，才拆子类。`name` 是类名；`code` 是稳定的 `UPPER_SNAKE_CASE` 字符串，按域前缀 + 条件命名。code 命名消费者要采取的动作，不命名调用点；含义不同就新增 code，不复用。类与 code 的完整规则见[错误类与错误码](references/error-codes.md)。

在拥有依赖的层转换外部失败：errno、SDK、协议、native、worker、跨 realm 错误 → 本域错误，原始错误放 `cause`；外部数字码或厂商码进 `message`，不进 `code`。跨层保留结构：不要把统一错误重新包成普通 `Error`，不要只存 `message` 后重抛，不要在脱敏时丢掉 `name` 与 `code`。进程/worker 边界传输 `name` 与 `code`，再重建同一错误。

## 工具失败

工具注册表在生产者提供时保留 `error.name` 与 `error.code` 到 `tool/result`。任何其他抛出值只留文本，重试策略、UI 与分析都无法路由。因此，工具体可达的每个预期失败都应抛结构化错误：

- 手工参数约束（schema 表达不了的空串、范围、跨字段规则）→ `INVALID_ARGS` 或域内等价码。
- 缺少组合或调用上下文（Agent、服务、打开的 turn）→ `TOOL_CONTEXT_UNAVAILABLE`。
- 调用方取消 → 传播 signal 的 reason，或抛 `name = AbortError`、`code = ABORTED` 的结构化错误；不要换成普通 `Error`。清理失败等独立失败保留自己的类与 code。
- 依赖失败按上节转换规则处理；文件系统 errno 映射到 `FS_NOT_FOUND`、`FS_PERMISSION_DENIED`、`FS_IO_ERROR` 等。

拒绝或阻断策略要提供 `info`（含 `name` 与 `code`）。模型不能当成成功的失败必须是 `isError` 结果；非理想但成功的域结果（非零退出、无匹配）保持成功值；只有输出 schema 明确记录时才允许「成功形状的失败值」。测试对每个预期失败路径断言 `name` 与 `code`，不只断言 `message`。

已有的 `name` / `code` 会进持久化日志与分析；改名或重分类是外部可感知变更，需要升级说明。

## 捕获、恢复或停止

对每个失败，在拥有者 API 文档里定义处理与报告的所有者、隔离范围，以及失败后的保证：哪些不变量仍成立、效果是缺失/部分/已提交/未知、谁负责清理。后台工作同样承担这些义务。

`catch` 限制的是异常传播，不是已经发生的修改。只有受影响状态的所有者能确认「可以安全继续」；否则停止依赖工作、丢弃无效状态/实例，或升级。**只打日志不是恢复。** 重试要求可安全重复、可取消、有明确所有者；有限操作要有预算，持续监督要有生命周期所有者与可观察降级。

### 空 catch

空 `catch` 的块里除 `;` 外没有任何语句，会丢弃 `try` 抛出的每个失败。只有同时满足以下条件才允许：

- 每个这种失败都让所有者状态保持有效；
- 没有调用方能对它采取动作。

例如删除一个没人读的临时文件失败。

**`try` 只放一个语句。** 一个语句指一个语法语句（一次调用或一次赋值），不是一行。多语句时，理由只覆盖一个预期失败，却同时丢弃其他失败（包括 `TypeError` 这类缺陷）；前面的语句失败还会跳过后面的语句，而调用方看到成功。

```ts
// 拒绝：一个 try 里三个语句。
try {
  await unlink(tempFile)
  registry.delete(id)
  emit('removed', id)
} catch (_cleanupFailed) {
  // 残留临时文件不承载任何被读取的状态。
}

// 接受：只丢弃 unlink 失败。
try {
  await unlink(tempFile)
} catch (_cleanupFailed) {
  // 残留临时文件不承载任何被读取的状态。
}
registry.delete(id)
emit('removed', id)
```

多个语句各自容忍失败时，各给一个 `try` 与理由。

**绑定名点出预期失败。** 写 `catch (_cleanupFailed)`，不写 `catch {}` 或 `catch (_)`；裸 `_` 什么都没命名。

**注释说明为什么丢弃是安全的。** 放在 `catch` 块内，或子句闭合 `}` 的同一行；放在 `try` 内或 `try` 上方不算。`// ignore`、`// expected` 只是复述空块，要写清哪个失败、为什么状态仍有效。

**只容忍部分失败时，用判断代替空 catch。** 例如只容忍文件不存在，权限错误仍要冒泡：

```ts
try {
  await unlink(tempFile)
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
}
```

本仓的 `verify-empty-catch` 门禁尚未建立；建门禁前由评审按上述四条检查形式，人判断绑定名与理由是否为真。

## 本地化、可操作、可见的报告

每个最终报告要有可读摘要、受影响操作与安全下一步。有 locale 机制就走接收方的机制；其他诊断沿用既有输出语言。敏感内部细节不进用户可见文本。

不可信状态或未知结果必须通过 UI 或默认开启、可访问的日志可见：影响、不确定性、系统处置、安全下一步。持续无效状态要持续可见。没有保证时，不得声称成功、回滚或可安全重试。报告失败本身要有独立兜底。

验证结果状态与可见结果，而不只是「异常被 catch 了」。

## 基础

Meyer《Object-Oriented Software Construction》(1997)：契约与不变量；Sutter《Exceptional C++》(1999)：异常安全保证；Armstrong [论文](https://www.erlang.org/download/armstrong_thesis_2003.pdf) (2003)：隔离与监督。
