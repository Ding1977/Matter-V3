# 模型显示名与标签规范

> 依据：`~/.dsh/llm-catalog.json` 快照与 `packages/client/ui-settings-models` 现状。事实来源：目录 `facts.badge`、模型名、价格册 `quote.applied`、`priceState`。
> 本规范只管显示，不改数据语义。

## 一、名字

- 系统名写在 `overlay.alias`；上游 `facts.name` / `facts.displayName` 保持原样，不回写、不改写。
- 显示取值顺序：`alias` → `facts.displayName` → `facts.name` → `id`。
- 名字 = 系列 + 版本 + 能力词 + 档位，Title Case，连字符改空格。
- 名字不含厂商、日期码、`(latest)/(exp)`、`Free/Contributor/Preview`。
- 同一供应商允许同名；同名靠下面的标签区分。

## 二、标签分类与来源

**A · 模型属性**（模型单元格，名字右侧，最多 2 个）

| 标签 | 色调 | 来源 | 规则 |
|---|---|---|---|
| Free | success | `facts.badge.text ≈ free`；缺数据时只读取 `facts.name` 识别 | 优先于 Contributor |
| Contributor | info | 只读取 `facts.name` 识别（目录无 badge 数据） | 与 Free 同时出现时只显示 Free |
| Preview | neutral | 只读取 `facts.name` 识别 | 只在模型仍可选时显示 |

**B · 价格与活动**（价格列下方，沿用现有 `.dsh-tag` 通道，最多 2 个）

| 标签 | 色调 | 来源 | 规则 |
|---|---|---|---|
| 活动名 | info | `quote.applied` 中 `kind=promotion` 的 label | 格式 `-NN%`，见下节；`title` 给全称与期限 |
| 高峰 | warning | `priceState=peak` 或窗口标签含 peak | 与活动并存时活动在前 |
| 低谷 | success | `priceState=off-peak` | 同上 |
| 仅参考价 | neutral | 无 `quote` 但有 `referenceCost` | 取代现在的「未配置」 |

**C · 系统状态**（供应商行或错误条，不进模型行）

| 标签 | 色调 | 来源 |
|---|---|---|
| 停用 | neutral | `provider.enabled=false` |
| 同步失败 | danger | `lastError` 非空 |
| 余额过期 | warning | `balance.stale` |

### 活动标签格式

- 主格式 `-NN%`：`五折` → `-50%`，`九折` → `-10%`。
- 全免显示 `Free`，不用 `-100%`；与属性标签 `Free` 重复时只显示一次，属性侧优先。
- 只用英文符号与数字，不用中文折数、不用 `×`、不用「限时」等词。
- 期限与全称放 `title`，不进标签。
- 解析失败或无法量化（如「新用户首月」）统一显示 `Promo`。
- 标签长度上限 8 个字符。

## 三、标签展示位置

- 显示：设置页模型列表、选择器的模型列表。
- 不显示：选定之后（当前模型展示处、输入区的模型名）不再显示 badge。
- 同一模型在两家供应商下各自显示自己的 badge，不跨行合并。

## 四、通用规则

1. 标签只从数据推导，推导不到就不显示，不猜。
2. 同一行同一文案只出现一次；同类超过上限时按上表顺序截断，低优先的丢弃。
3. 色调语义固定：success 免费/优惠/低谷；info 档位/活动；warning 高峰/过期；neutral 预览/停用；danger 失败。
4. 属性标签用英文原词（Free、Contributor、Preview），价格标签用中文（高峰、低谷、活动名），与价格册 label 一致。
5. 每个标签带 `title` 或 `aria-label`；文字本身有意义，不靠颜色传达状态。
6. 名字里出现标签词时，先由解析层抽成标签，再从名字删除，避免同一信息出现两次。

## 五、推导与渲染落点

- 命名：alias 写在目录 overlay 里，不改 `facts`；上游名保留作来源，可放 title 或详情。
- 标签推导：在投影层（`ModelRow` 生成处）只读 `facts.badge` 与 `facts.name`，产出 `badge` 字段，不回写 facts、不改名字。
- 透传层：`ModelRow` 增加 `badge`；admin 与客户端契约同步（`ModelCard` / `ModelsSectionData`）。
- 渲染层：模型单元格加属性标签；价格列沿用 `.dsh-tag` 并补 tone 类。
- 未处理：选择器的标签归属宿主，不在本仓；alias 与 badge 在选择器是否生效仍待验证。

## 六、已定与未决

已定：Preview 单独成 neutral 标签；高峰 warning、低谷 success；活动标签用 `-NN%`，解析失败显示 `Promo`。

未决：alias 是否在选择器生效（取决于装配路径，未验证）；价格册写入侧是否强制 `-NN%` 格式。
