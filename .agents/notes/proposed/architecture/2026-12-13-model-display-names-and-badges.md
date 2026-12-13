# Agent Note: 模型显示名与档位标签

Status: proposed

## Problem

模型设置页与选择器把上游事实直接当显示名。同一模型在两家供应商下名字不同（`DeepSeek V4.1 Flash 1017` 与 `DeepSeek V4.1 Flash (latest)`），厂商前缀、日期码、促销与档位词（`Free`、`Contributor`）也留在名字里。设置页没有能区分免费与配额档的标签，用户只能从名字猜；两家 id 形状又相反，`moonshotai/Kimi-K3` 这种 id 看上去比显示名更像名字。

需要一套只改显示、不改上游事实的规则。

## Decision

**D1 · 系统名只写 overlay。** 显示名取 `alias → facts.displayName → facts.name → id`。`facts.name` 与 `facts.displayName` 保持上游原样，不写回、不改写；目录同步只更新 facts，不覆盖 overlay。

**D2 · 名字规则。** 去厂商前缀、去四位日期码与 `(latest)/(exp)`、去 `Free/Contributor/Preview`；连字符改空格；Title Case，品牌与官方写法（GLM、GPT、Qwen、HighSpeed）保留原样。同一供应商允许同名，同名靠标签区分。

**D3 · 标签只读推导。** 投影层按 `facts.badge`（优先）或 `facts.name` 关键词产出标签：Free（success）、Contributor（info）、Preview（neutral），优先级 Free > Contributor > Preview。推导结果不写回 facts。

**D4 · 展示位置。** 标签只出现在设置页模型列表与选择器列表；选定之后（当前模型展示处）不显示。

**D5 · 价格标签。** 活动压缩成 `-NN%`（`五折` → `-50%`）、全免 `Free`、不可量化 `Promo`；峰时 warning、谷时 success；无报价但有参考价时显示中性「仅参考价」。每行最多两个，活动在前；与属性 Free 重复时只保留属性侧。

**D6 · 色调走 shell 令牌。** success / info / warning / neutral 分别取 `--dsw-alias-state-success-primary`、`--dsw-alias-state-business-primary`、`--dsw-alias-state-warn-primary` 与 `currentColor`，不写字面量颜色。

## Alternatives considered

**在解析层补 `facts.badge` 并从名字删词**：会让推导结果进入上游事实，目录同步后无法区分「上游说的」与「我们算的」，否决。

**用括号后缀代替标签**（`(Free)`、`(Contributor)`）：无 badge 来源时需要，但会在干净名字后加噪音；保留为日期快照的兜底（`Qwen 3.8 Max (0902)`）。

**保留全部日期码**：同类快照重复，名字变长；只在同家撞名时保留。

## Consequences

- alias 需要按模型维护；目录升级新增的模型先显示上游名，补齐 alias 后才进入系统名。
- 标签要穿透 `ModelRow → AdminModel → ModelCard` 才能到设置页；只在客户端拼名字无法实现。
- 名字与标签只影响显示，执行层仍以 catalog id 与 profile 的 `name` 为准；选择器是否显示标签由宿主决定，不在本仓。
