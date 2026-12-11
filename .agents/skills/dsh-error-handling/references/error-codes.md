# 错误类与错误码

新增或评审错误类、错误码，或某条失败路径的 `name` / `code` 会进入持久化记录时，用本指南。

## `name` 与 `code` 落在哪

统一错误基类（本仓尚未建立；示例记为 `AppError`）在 `message`、`cause` 之外携带 `name` 与 `code`。工具注册表把抛出的结构化错误的 `name` / `code` 复制进工具错误信息，日志持久化后供重试策略、UI、重放与分析路由；模型通常只看到渲染后的 `message`。因此 `name` 与 `code` 从第一次记录起就是兼容承诺。

| 字段 | 受众 | 内容 |
|---|---|---|
| `name` | 代码与分析 | 错误类；聚合一个域拥有的全部失败 |
| `code` | 代码与分析 | 消费者要针对的失败类别 |
| `message` | 模型与日志 | 可操作；点名操作与安全下一步 |
| `reason` | 用户向投影 | 可选原始细节，不进入模型可见内容 |
| `cause` | 调试 | 原始外部或底层错误 |

## 选类

1. 失败属于既有域时，复用该域的错误类，不要新建。
2. 参数 schema 表达不了的约束，用参数错误类 + `INVALID_ARGS`；缺少必需上下文（Agent、服务、打开的 turn），用上下文错误类 + `TOOL_CONTEXT_UNAVAILABLE`。
3. 只有新的拥有域才声明新类。优先「一个类 + 封闭 code 联合」，而不是每个失败一个类；只有调用方按类型 catch，或需要自有结构化字段时，才拆子类，并继承域类以便 `instanceof` 仍成立。
4. 不要声明继承裸 `Error` 的带码类。迁移既有类时改基类，保留全部 `name` 与 `code`。

## 命名类

- `name` 是 PascalCase 类名，以 `Error` 结尾，如 `JobError`、`SandboxEscalationError`。
- 构造函数里给 `this.name` 赋字符串字面量。基类可以用 `new.target.name` 兜底，但打包器可能重命名冲突的类绑定，重命名会改变持久化数据。
- 不复用其他域的类名，不把 code 编进类名。
- 取消是唯一例外：`name = AbortError`，`code = ABORTED`。

## 格式 code

- 匹配 `^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$`，即 ASCII `UPPER_SNAKE_CASE`。
- 新 code 用类共享的域前缀 + 条件：`<DOMAIN>_<CONDITION>`，如 `FS_NOT_FOUND`、`TEAM_TASK_STALE_REVISION`、`MCP_CONNECTION_CLOSED`。域内有多个主体时允许 `<DOMAIN>_<SUBJECT>_<CONDITION>`。
- 已有不带前缀的 code 保持原样；改名是破坏性变更。新 code 跟随该类的既有风格。
- code 是字面量。不要用模板串、状态数字、路径、id、工具名或外部 code 拼出来。

## 命名条件

条件按**消费者下一步做什么**选，不按失败发生在哪选。优先复用：

| 条件 | 含义 | 典型消费者动作 |
|---|---|---|
| `INVALID_<FIELD>` / `INVALID_ARGUMENT` | 调用方输入违反已记录约束 | 模型修正输入 |
| `NOT_FOUND` | 命名目标不存在 | 换目标 |
| `ALREADY_EXISTS` | 创建与现有目标冲突 | 复用或改名 |
| `PERMISSION_DENIED` | 宿主或平台拒绝访问 | 报告；不要原样重试 |
| `SANDBOX_DENIED` | 沙箱策略拒绝操作 | 请求升级或停止 |
| `REJECTED` | 人或策略拒绝请求 | 停止并解释；不要绕过 |
| `CANCELLED` / `ABORTED` | 用户或调用方取消 | 停止，不重试 |
| `TIMEOUT` | 截止时间到，结果确定不完整 | 仅幂等操作可重试 |
| `UNAVAILABLE` | 必需的服务/提供方/后端缺失或不可达 | 报告缺失或稍后重试 |
| `UNSUPPORTED_<FEATURE>` | 请求合法但当前实现不支持 | 换选项 |
| `LIMIT_REACHED` / `TOO_LARGE` | 触达数量、大小或速率上限 | 缩小请求 |
| `STALE_<STATE>` | 调用方基于过期版本操作 | 重读后重试 |
| `CONFLICT` | 并发或重复工作占用目标 | 等待或换目标 |
| `CORRUPT` | 持久化状态校验失败 | 报告；不要信任该状态 |
| `<OPERATION>_FAILED` | 依赖失败，拥有者无法进一步分类 | 附 cause 报告 |

`<OPERATION>_FAILED` 只在其他条件都不合适时用。一个 code 对应一种消费者动作：消费者需要不同处理就拆，所有消费者处理相同就合并。

## 声明 code

一个域拥有全部 code 时，在类旁声明封闭列表，并用它约束构造函数：

```ts
/** 所有可机器路由的 Job 失败。 */
export const JOB_ERROR_CODES = [
  'JOB_NOT_FOUND',
  'JOB_FOREIGN_SESSION',
  'JOB_LIMIT_REACHED',
] as const

/** 一个 Job 失败码。 */
export type JobErrorCode = typeof JOB_ERROR_CODES[number]

/** 类型化 Job 失败；`code` 是 {@link JOB_ERROR_CODES} 之一。 */
export class JobError extends AppError {
  override readonly code: JobErrorCode

  constructor(message: string, code: JobErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'JobError'
    this.code = code
  }
}
```

服务定义允许多个提供方追加 code 时，保留 `code: string`，用导出常量记录共享 code，并要求消费者容忍未知 code。每个 code 在类 JSDoc 或所属子系统页写清含义与消费者动作。

## 转换外部失败

在拥有依赖的包转换，原始错误放 `cause`，外部数字/厂商码进 `message`，不进 `code`。

| 外部失败 | 转换后 |
|---|---|
| `ENOENT`, `ENOTDIR` | `FS_NOT_FOUND` |
| `EACCES`, `EPERM` | `FS_PERMISSION_DENIED` |
| 要求文件但遇到目录 | `FS_NOT_REGULAR_FILE` |
| 其他文件系统 errno | `FS_IO_ERROR` |
| 进程启动 `ENOENT` | 启动域的 `*_NOT_FOUND`（如可执行文件缺失） |
| JSON-RPC、HTTP 或 SDK 状态 | 该状态对应的域条件，状态码进 `message` |
| Native / Win32 API 失败 | 调用域的 `<OPERATION>_FAILED`，API 名与 code 进 `message` |
| Worker 或进程边界 | 传输 `name` 与 `code`，再重建同一类 |

错误穿过多层时，最低的、理解该失败的层负责分类，上层保留。只在需要补上下文时包装结构化错误，并在包装上保留 `name` 与 `code`。

## 修改已有 code

新增 code 或类是兼容变更。重命名、拆分、合并或重分类已有的 `name` / `code` 会改变持久化数据与分析：写进升级说明，列出旧值与新值。退役的 code 不复用于不同含义。

## 检查清单

- [ ] 改动路径可达的每个预期失败都抛结构化错误子类。
- [ ] 类继承项目错误基类或域类，并赋字面量 `name`。
- [ ] 每个 code 是声明列表里的字面量，且命名一个消费者动作。
- [ ] 外部错误在拥有者处转换并保留 `cause`；没有层丢掉 `name` / `code`。
- [ ] `message` 可操作，且不含敏感内部细节。
- [ ] 测试对每个预期失败断言 `name` 与 `code`。
- [ ] 修改已有 `name` / `code` 时写了升级说明。
