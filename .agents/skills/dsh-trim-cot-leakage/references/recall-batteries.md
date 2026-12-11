# 检索式

用于[分类](../SKILL.md#分类)的探针。命中必须逐条语义判断：探针天然会过匹配，也一定会漏；每轮审计都要再加一次不带模式的密集阅读。

## 调用规则

- 加 `--hidden`，否则 ripgrep 跳过 `.agents/`，而 Agent Notes 正是最容易漏的区域。
- 排除项放最后，避免后面的 include 再次放进来：`--glob '!vendor/**' --glob '!node_modules/**' --glob '!.agents/notes/archived/**' --glob '!.agents/skills/dsh-trim-cot-leakage/**'`（本 skill 自己引用泄漏措辞作校准，会被自命中，按证据判断）。
- 自然语言探针加 `-i`，让句首大写也能命中；匹配代码模式的探针保持大小写敏感，否则 `\bT\d\b` 会变成噪声。
- 完整短语要加边界：`\bthis PR\b` 不应命中 `this project` / `this process`。
- 零命中不证明干净，直到它能命中一个已知正例；高噪声不证明有问题，直到它能拒绝一个近似反例。
- 本仓中文权威：工作语言碎片的主要方向是**中文文档里的英文变更叙事**，以及**英文代码注释里的中文叙事**。

## 中文叙事

```sh
# 变更 / 版本戳
rg -n --hidden -i '以前|不再|旧版|老的|曾经|后来|改成|本次|本版|这一版' docs .agents AGENTS.md

# PR / 评审视角
rg -n --hidden -i '本 ?PR|这个 ?PR|上一轮|下一轮|评审时|评审者|后续 ?PR|这个栈' docs .agents AGENTS.md

# 含糊 / 规划残留
rg -n --hidden -i '暂时|先这样|应该够|大概|后续再说|待定' docs .agents AGENTS.md
```

## 死引用与阶段标签

```sh
rg -n --hidden '\(decision \d|\(audit [A-Z]\d|设计 ?§|plan §|设计稿|评审意见|\bP-I\b|\b[TW]\d\b' docs .agents AGENTS.md
```

## 英文残留

```sh
rg -n --hidden -i '\bused to\b|\bno longer\b|\bpreviously\b|\bthe old\b|\bwas renamed\b|\bthis PR\b|\bthis branch\b|\brejected in review\b|\bfor now\b|\bprobably\b' --glob '*.md' docs .agents AGENTS.md
```

## 代码注释里的中文叙事

```sh
rg -n --hidden '(//|/\*|\*)[^\r\n]*(以前|不再|旧版|评审|设计稿|本次|改成|上一轮)' --glob '*.{ts,tsx,js,jsx,mjs,cjs,css,py}' .
```

## 常见误报（判定后保留）

- **运行时否定**：「超过 5 次后不再重试」是当前行为，不是「以前重试」。
- **运行时旧/新**：「旧连接排空后新连接才接受」是生命周期。
- **`TODO` 与 issue 引用**：可解析的跟进项，不是规划残留。
- **迁移文档**：`docs/persistence-changes/` 允许写历史类型与前驱版本。
- **Agent Note / postmortem 的变更故事区**：历史阶段名在该区合法；索引式「本次」仍禁。
- **`§N` 有归属**：外部标准与拥有编号的已提交文档可按节引用。
- **`v1` 作为协议或路径段**：`/v1/chat` 是标识符，不是版本戳。
- **准确的技术「以前」**：描述算法先验状态（如「以前的实现假设单线程」）只在历史层合法；当前状态页要改成现在时条件。
